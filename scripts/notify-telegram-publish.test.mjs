import test from "node:test";
import assert from "node:assert/strict";
import { reconcileTelegramNotifications } from "./notify-telegram-publish.mjs";
import { parseSignedEvent } from "../telegram/notifications.mjs";

const endpoint="https://bot.example.com/telegram/notify";
const secret="0123456789abcdef0123456789abcdef0123456789abcdef";
const sha="a".repeat(40);
const noop=async()=>{};
const logger={warn:()=>{},info:()=>{}};
const settings={endpoint,secret,sha,sleep:noop,logger};

test("HTTP 503 retries keep a valid signature and the same cursor",async()=>{
  const seen=[];
  const fetchImpl=async(url,options)=>{
    assert.equal(url.toString(),endpoint);
    const event=await parseSignedEvent(new Request(endpoint,{
      method:options.method,headers:options.headers,body:options.body
    }),secret);
    assert.deepEqual(event,{sha,cursor:undefined});
    seen.push(JSON.parse(options.body));
    return seen.length<3
      ? new Response("retry",{status:503})
      : Response.json({complete:true});
  };
  const result=await reconcileTelegramNotifications({...settings,fetchImpl});
  assert.deepEqual(result,{complete:true,pages:1});
  assert.equal(seen.length,3);
  assert.deepEqual(seen.map(item=>item.cursor),[null,null,null]);
});

test("pagination retries only the failing page without skipping subscribers",async()=>{
  const seen=[];
  const fetchImpl=async(_url,options)=>{
    seen.push(JSON.parse(options.body).cursor);
    if(seen.length===1)return Response.json({complete:false,nextCursor:"opaque-page-2"});
    if(seen.length===2)return new Response("retry",{status:503});
    return Response.json({complete:true});
  };
  const result=await reconcileTelegramNotifications({...settings,fetchImpl});
  assert.deepEqual(result,{complete:true,pages:2});
  assert.deepEqual(seen,[null,"opaque-page-2","opaque-page-2"]);
});

test("persistent 503 reports failure after bounded retry attempts",async()=>{
  let attempts=0;
  await assert.rejects(()=>reconcileTelegramNotifications({
    ...settings,fetchImpl:async()=>{attempts++;return new Response("retry",{status:503});}
  }),/Bot notification API HTTP 503 \(page 1, attempt 4\/4\)/);
  assert.equal(attempts,4);
});

test("HTTP 403 is a configuration problem and never retries",async()=>{
  let attempts=0;
  await assert.rejects(()=>reconcileTelegramNotifications({
    ...settings,fetchImpl:async()=>{attempts++;return new Response("forbidden",{status:403});}
  }),/Bot notification API HTTP 403/);
  assert.equal(attempts,1);
});

test("transient fetch timeouts retry the same signed event",async()=>{
  let attempts=0;
  const result=await reconcileTelegramNotifications({...settings,fetchImpl:async()=>{
    attempts++;
    if(attempts===1)throw new DOMException("timeout","TimeoutError");
    return Response.json({complete:true});
  }});
  assert.equal(attempts,2);
  assert.equal(result.complete,true);
});

test("missing credentials and invalid continuation cursor fail closed",async()=>{
  await assert.rejects(()=>reconcileTelegramNotifications({
    ...settings,secret:""
  }),/secret and deployed SHA are required/);
  await assert.rejects(()=>reconcileTelegramNotifications({
    ...settings,fetchImpl:async()=>Response.json({complete:false,nextCursor:""})
  }),/Invalid notification continuation cursor/);
});

test("signed Worker paging batches D1 markers and resumes after a lost first response",async t=>{
  const {fakeD1}=await import("../telegram/test-d1.mjs");
  const {makeBotStateStore}=await import("../telegram/d1-state.mjs");
  const {handleWebhookRequest}=await import("../telegram/worker.mjs");
  const db=fakeD1(),store=makeBotStateStore(db);
  const env={BOT_DB:db,TELEGRAM_NOTIFY_SECRET:secret,TELEGRAM_BOT_TOKEN:"test"};
  const catalog=Array.from({length:1600},(_,i)=>({code:String(i).padStart(6,"0")}));
  await store.put("notify:baseline",JSON.stringify(catalog.slice(0,1500).map(x=>"U:"+x.code)));
  for(let id=1;id<=8;id++)await store.put("profile:"+id,JSON.stringify({subscribed:id!==4}));
  const delivered=[],counts=[],logs=[];
  let reads=0,queries=0;
  const prepare=db.prepare.bind(db);
  db.prepare=sql=>{queries++;return prepare(sql);};
  t.mock.method(globalThis,"fetch",async (url,init)=>{
    if(url==="https://muse.eplus.dev/data/invites.json"){
      reads++;
      return Response.json(catalog);
    }
    assert.match(url,/\/sendMessage$/);
    delivered.push(JSON.parse(init.body).chat_id);
    return Response.json({ok:true,result:{message_id:123}});
  });
  const fetchImpl=async (url,init)=>{
    queries=0;
    const response=await handleWebhookRequest(new Request(url,init),env);
    counts.push(queries);
    if(counts.length===1){
      assert.equal(JSON.parse(await store.get("notify:baseline")).length,1500);
      throw new DOMException("lost response","TimeoutError");
    }
    return response;
  };
  const result=await reconcileTelegramNotifications({...settings,fetchImpl,
    logger:{warn:m=>logs.push(m),info:m=>logs.push(m)}});
  assert.equal(result.pages,3);
  assert.equal(reads,2,"only first page and its retry read the full catalog");
  assert.deepEqual(delivered,[1,2,3,5,6,7,8,"@muse_invite_hub"],"subscribers plus exactly one channel digest");
  assert.ok(counts.every(n=>n<30),JSON.stringify(counts));
  const {makeWorkerNotifyState}=await import("../telegram/notify-worker.mjs");
  const deliveredState=makeWorkerNotifyState(store);
  assert.equal(await deliveredState.wasSent(8,"001599"),true);
  assert.equal(await deliveredState.wasSent(4,"001599"),false);
  assert.equal(JSON.parse(await store.get("notify:batch:v1:8")).length,100);
  assert.equal(await store.get("notify:sent:4:001599"),null);
  assert.equal(JSON.parse(await store.get("notify:baseline")).length,1600);
  assert.doesNotMatch(logs.join(" "),/profile:|notify:sent:/);
  await reconcileTelegramNotifications({...settings,fetchImpl});
  assert.equal(delivered.length,8,"replay sends neither subscriber nor channel duplicates");
});

test("timeout while reading the response body retries the same page",async()=>{
  let calls=0;
  await reconcileTelegramNotifications({...settings,fetchImpl:async()=>{
    if(++calls===1)return {ok:true,json:async()=>{throw new DOMException("timeout","AbortError");}};
    return Response.json({complete:true,sent:0});
  }});
  assert.equal(calls,2);
});

test("Pages reports only allowlisted failure labels, never raw response data",async()=>{
  for(const code of ["state-saveSnapshot:limit","state-saveSnapshot:storage","send:failure","state-chat1234:failure"]){
    const logs=[];
    await assert.rejects(reconcileTelegramNotifications({...settings,
      logger:{warn:x=>logs.push(x)},fetchImpl:async()=>new Response("private profile:42",
        {status:503,headers:{"X-Muse-Notify-Error":code}})}),error=>{
      const output=[...logs,error.message].join(" ");
      assert.doesNotMatch(output,/private|profile:42|chat1234/);
      if(!code.includes("1234"))assert.ok(output.includes(code));
      assert.equal(logs.length,code.endsWith(":limit")?0:3);
      return true;
    });
  }
});

test("a Pages retry selects only its own uploaded artifact",async()=>{
  const {readFileSync}=await import("node:fs");
  const workflow=readFileSync(new URL("../.github/workflows/pages.yml",import.meta.url),"utf8");
  const name="github-pages-${{ github.run_attempt }}";
  const step=action=>workflow.split("uses: actions/"+action+"@")[1].split("\n      - name:")[0].split("\n").map(line=>line.trim());
  assert.ok(step("upload-pages-artifact").includes("name: "+name));
  assert.ok(step("deploy-pages").includes("artifact_name: "+name));
});

test("delivery summary counts only acknowledged pages and reports missing metadata",async()=>{
  for(const measured of [true,false]){
    let count=0,summary="";
    await reconcileTelegramNotifications({...settings,summary:s=>{summary=s;},fetchImpl:async()=>{
      if(++count===1)return new Response(null,{status:503});
      return Response.json({complete:count===3,nextCursor:"private",sent:1},
        {headers:measured?{"X-Muse-D1-Read":"4","X-Muse-D1-Written":"2"}:{}});
    }});
    assert.match(summary,/pages: 2 .*edits: 2 .*Retries: 1/);
    assert.match(summary,measured?/8 \/ 4/:/unavailable/);
    assert.doesNotMatch(summary,/private/);
  }
});

test("Pages reconciles Issues independently of Telegram and confirms both jobs",async()=>{
  const {readFileSync}=await import("node:fs");
  const flow=readFileSync(new URL("../.github/workflows/pages.yml",import.meta.url),"utf8");
  const [deploy,rest]=flow.split("\n  notification_health:");
  const [notify,remaining]=rest.split("\n  reconcile_issues:");
  const [issues,finish]=remaining.split("\n  follow_up:");
  assert.doesNotMatch(deploy,/notify-telegram-publish/);
  for(const job of [notify,issues]){
    assert.match(job,/needs: deploy\n/);
    assert.match(job,/ref: \$\{\{ needs.deploy.outputs.verified_sha \}\}/);
  }
  assert.match(notify,/notify-telegram-publish/);
  assert.match(issues,/recheck-published-issues/);
  assert.match(finish,/needs: \[deploy, reconcile_issues, notification_health\]/);
  assert.match(finish,/needs.reconcile_issues.outputs.settled == 'true'/);
});
