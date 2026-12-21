import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fakeD1 } from "../telegram/test-d1.mjs";
import { inviteRegistry, REGISTRY_PATH } from "../telegram/invite-registry.mjs";
import { handleWebhookRequest } from "../telegram/worker.mjs";
import { submitNewCode } from "../telegram/github.mjs";
import { planIssueChange } from "./issue-to-pr.mjs";
import { inspectProposal, releaseOrphan, claimProposal, registryClient, registrySnapshot, syncPublished, reconcileRegistry } from "./invite-registry.mjs";

function setup(){
  const env={BOT_DB:fakeD1(),TELEGRAM_NOTIFY_URL:"https://bot.example.org/telegram/notify",
    TELEGRAM_NOTIFY_SECRET:"unit-test-only-registry-secret"};
  const request=(url,init)=>handleWebhookRequest(new Request(url,init),env);
  const client=registryClient(env,request);
  const read=async code=>(await client({action:"read",codes:[code]})).rows[0];
  return {client,read,env,request};
}

test("signed Worker route rejects forged requests, bad configuration and invalid batches",async()=>{
  const {client,request,env}=setup();
  const url=new URL(REGISTRY_PATH,env.TELEGRAM_NOTIFY_URL);
  assert.equal((await request(url,{method:"POST",body:"{}"})).status,403);
  assert.throws(()=>registryClient({}),/configured/);
  assert.throws(()=>registryClient({...env,TELEGRAM_NOTIFY_URL:"http://bot.example.org/telegram/notify"}),/endpoint/);
  const forged=registryClient({...env,TELEGRAM_NOTIFY_SECRET:"another-test-only-registry-secret"},request);
  await assert.rejects(forged({action:"list",after:""}),/403/);
  for(const codes of [["ABC123","ABC123"],["abc123"],["12345"],["ABCDEFG"],[123456],[]])
    await assert.rejects(client({action:"read",codes}),/400/);
  await assert.rejects(client({action:"write",rows:[{code:"ABC123",state:"published",issue:-1,pr:null,version:null}]}),/400/);
  assert.equal((await registrySnapshot(client)).existing.size,0);
});

test("one overlapping group wins atomically, no partial claim or stale write",async()=>{
  const {client,read}=setup();
  const results=await Promise.allSettled([claimProposal(["ABC123","DEF456"],1,null,client),
    claimProposal(["DEF456","XYZ789"],2,null,client)]);
  assert.equal(results.filter(r=>r.status==="fulfilled"&&!r.value.conflict).length,1);
  const winner=(await read("DEF456")).issue;
  assert.equal(await read(winner===1?"XYZ789":"ABC123"),undefined);
  const claim=results[winner-1].value;
  await claim.renew();
  await claim.opened(99);
  await assert.rejects(claim.opened(100),/concurrently/);
  assert.match((await claimProposal(["DEF456"],3,null,client)).conflict,/PR #99/);
  assert.match((await claimProposal(["DEF456"],winner,100,client)).conflict,/PR #99/);
});

test("a Telegram reservation expires, then a stale sender cannot overwrite a new claim",async()=>{
  let time=100;
  const client=inviteRegistry(fakeD1(),()=>time);
  const r=await client({action:"write",rows:[{code:"ABC123",state:"reserved",issue:null,pr:null,version:null}]});
  await assert.rejects(claimProposal(["ABC123"],7,null,client),/busy/);
  time+=120001;
  await claimProposal(["ABC123"],7,null,client);
  assert.equal((await client({action:"write",rows:[{code:"ABC123",state:"issue_open",issue:9,pr:null,version:r.version}]})).ok,false);
});

test("Telegram checks GitHub and D1 before POST, then Actions track Issue, PR, merge and publication",async t=>{
  const {client,read}=setup();
  let posts=0,source;
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    if(url.endsWith("/data/invites.json")||url.includes("issues?"))return Response.json([]);
    if(url.endsWith("/issues/230"))return Response.json(source);
    assert.equal(options.method,"POST");
    assert.equal((await read("ABC123")).state,"reserved");
    posts++;
    source={...JSON.parse(options.body),number:230,state:"open",user:{login:"eplus-bot"},
      created_at:"2026-12-17T00:00:00Z",html_url:"https://github.com/ePlus-DEV/muse-invite-hub/issues/230"};
    return Response.json(source);
  });
  const submit=()=>submitNewCode("ABC123",91,"test","alice_dev",client);
  assert.equal((await submit()).kind,"submitted");
  assert.equal((await read("ABC123")).state,"issue_open");
  assert.equal((await submit()).kind,"pending");
  assert.equal(posts,1);
  const plan=planIssueChange(source,[]);
  assert.equal(plan.outcome,"proposal");
  const claim=await claimProposal([plan.code],230,null,client);
  await claim.opened(231);
  assert.equal((await read("ABC123")).state,"pr_open");
  const gate=await claimProposal([plan.code],230,231,client);
  await gate.merged();
  assert.equal((await read("ABC123")).state,"merged");
  await syncPublished(plan.data,client);
  assert.equal((await read("ABC123")).state,"published");
  assert.match((await claimProposal([plan.code],232,null,client)).conflict,/PR #231/);
  assert.doesNotMatch(JSON.stringify(await read("ABC123")),/alice_dev|chat|token/);
});

test("lifecycle repairs closed, reopened and withdrawn Issues without overriding publication",async()=>{
  const {client,read}=setup();
  const issue={number:4,state:"open",title:"[Invite] ABC123"};
  const pr={number:5,base:{ref:"main"},head:{repo:{full_name:"ePlus-DEV/muse-invite-hub"},
    ref:"auto/issue-4-invite"},user:{login:"eplus-bot"}};
  const plan=i=>{if(!i.title)throw Error("malformed");return {outcome:"proposal",kind:"invite",code:"ABC123"};};
  const run=(issues,prs=[],catalog=[])=>reconcileRegistry({issues,prs,catalog,plan,client});
  await run([{number:2,state:"open"},issue],[pr]);
  assert.equal((await read("ABC123")).state,"pr_open");
  await run([issue]);
  assert.equal((await read("ABC123")).state,"issue_open");
  await run([]);
  assert.equal((await read("ABC123")).state,"rejected");
  await run([issue]);
  assert.equal((await read("ABC123")).state,"issue_open");
  await run([{...issue,title:"[withdrawn]"}]);
  assert.equal((await read("ABC123")).state,"withdrawn");
  await run([issue],[pr]);
  const catalog=[{code:"ABC123",feedbackIssueNumber:4}];
  await run([],[],catalog);
  assert.equal((await read("ABC123")).state,"merged");
  await syncPublished(catalog,client);
  await run([issue]);
  assert.equal((await read("ABC123")).state,"published");
});

test("production sync pages through rows, rejects incomplete mappings and writes only changes",async()=>{
  const {client,read}=setup();
  const catalog=Array.from({length:1100},(_,i)=>({code:String(i).padStart(6,"0"),feedbackIssueNumber:i+1}));
  assert.equal(await syncPublished(catalog,client),1100);
  assert.equal(await syncPublished(catalog,client),0);
  await assert.rejects(syncPublished([...catalog,catalog[0]],client),/Invalid/);
  await assert.rejects(syncPublished([{code:"ABC123"}],client),/Invalid/);
  assert.equal(await syncPublished(catalog.slice(1),client),1);
  assert.equal((await read("000000")).state,"withdrawn");
});

test("trusted workflows pass existing credentials only to the intended steps",()=>{
  for(const name of ["issue-to-pr","issue-lifecycle","auto-merge","pages","close-deleted-issue-prs"]){
    const yaml=readFileSync(new URL("../.github/workflows/"+name+".yml",import.meta.url),"utf8");
    assert.match(yaml,/vars\.TELEGRAM_NOTIFY_URL/);
    assert.match(yaml,/secrets\.TELEGRAM_NOTIFY_SECRET/);
    if(name==="pages")assert.ok(yaml.indexOf("node scripts/verify-production.mjs")<yaml.indexOf("node scripts/sync-invite-registry.mjs"));
    if(name==="auto-merge"){
      assert.ok(yaml.indexOf("await claimProposal(")<yaml.indexOf("await github.rest.pulls.merge("));
      assert.ok(yaml.indexOf("await registryClaim.merged()")>yaml.indexOf("if (!merged.data.merged)"));
    }
  }
});

test("registry failure stops a new Telegram Issue before any GitHub POST",async t=>{
  let writes=0;
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    if(init.method==="POST")writes++;
    return Response.json([]);
  });
  const offline=async()=>{throw Error("D1 unavailable");};
  await assert.rejects(submitNewCode("ABC123",92,"test","alice_dev",offline),/unavailable/);
  assert.equal(writes,0);
});

test("a stale lifecycle snapshot cannot replace a newly opened PR",async()=>{
  const {client,read}=setup();
  const issue={number:45,state:"open",title:"[Invite] ABC123"};
  const snapshot=await registrySnapshot(client);
  const claim=await claimProposal(["ABC123"],45,null,client);
  await claim.opened(46);
  await assert.rejects(reconcileRegistry({client,snapshot,issues:[issue],prs:[],catalog:[],
    plan:()=>({outcome:"proposal",kind:"invite",code:"ABC123"})}),/concurrently/);
  assert.equal((await read("ABC123")).pr,46);
});

test("early lookup is read-only, respects whole groups and loses races safely",async()=>{
  const {client,read}=setup();
  const codes=["ABC123","DEF456"];
  const pending=await inspectProposal(codes,20,client);
  assert.equal(await read(codes[0]),undefined);
  const claim=await claimProposal(codes,10,null,client);
  await claim.opened(11);
  await assert.rejects(pending.claim(),/concurrently/);
  assert.equal((await inspectProposal(codes,20,client)).earlierIssue,10);
  assert.equal((await inspectProposal(codes,10,client)).earlierIssue,null);
  assert.equal((await inspectProposal(["ABC123","XYZ789"],20,client)).earlierIssue,null);
  assert.equal((await read(codes[1])).pr,11);
});

test("orphan cleanup releases only matching pending records, never published or reassigned codes",async()=>{
  const {client,read}=setup();
  const pr={state:"closed",merged:false,merged_at:null,number:43,head:{ref:"auto/issue-42-invite"},
    title:"data: review ABC123, DEF456 invite (issue #42)"};
  await (await claimProposal(["ABC123","DEF456"],42,null,client)).opened(43);
  for(const patch of [{number:44},{merged:true},{state:"open"},{title:"unrelated"}])
    assert.equal(await releaseOrphan({...pr,...patch},42,client),0);
  await syncPublished([{code:"DEF456",feedbackIssueNumber:42}],client);
  assert.equal(await releaseOrphan(pr,42,client),1);
  assert.equal((await read("DEF456")).state,"published");
  assert.equal((await read("ABC123")).state,"withdrawn");
  await (await claimProposal(["ABC123"],50,null,client)).opened(51);
  assert.equal(await releaseOrphan(pr,42,client),0);
  assert.equal((await read("ABC123")).pr,51);
});

test("Telegram skips deleted pointers but still checks GitHub for another submission",async t=>{
  const {client}=setup();
  await client({action:"write",rows:[{code:"ABC123",issue:42,pr:43,state:"withdrawn",version:null}]});
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    if(url.endsWith("/data/invites.json"))return Response.json([]);
    assert.ok(url.includes("issues?"));
    assert.notEqual(options.method,"POST");
    return Response.json([{title:"[Invite] ABC123",body:"<!-- muse-telegram-submission:ABC123 -->",
      state:"open",html_url:"https://github.com/ePlus-DEV/muse-invite-hub/issues/51"}]);
  });
  assert.equal((await submitNewCode("ABC123",91,"test","alice_dev",client)).kind,"pending");
});

test("refresh moves a reservation only from the same open Issue/PR pair",async()=>{
  const {client,read}=setup();
  await (await claimProposal(["ABC123"],42,null,client)).opened(43);
  await (await claimProposal(["DEF456"],42,43,client)).opened(43,"ABC123");
  assert.equal((await read("ABC123")).state,"withdrawn");
  assert.equal((await read("DEF456")).pr,43);
  await (await claimProposal(["XYZ789"],51,null,client)).opened(52,"DEF456");
  assert.equal((await read("DEF456")).state,"pr_open");
});
