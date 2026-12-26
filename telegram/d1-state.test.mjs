import test from "node:test";
import assert from "node:assert/strict";
import { fakeD1 } from "./test-d1.mjs";
import { makeBotStateStore } from "./d1-state.mjs";
import { makeStoredProfiles } from "./profiles.mjs";
import { makeWorkerNotifyState } from "./notify-worker.mjs";
import { publishNotifications } from "./notifications.mjs";

test("D1 store: put/get/delete round-trip with no existing KV", async () => {
  const store = makeBotStateStore(fakeD1());
  assert.equal(await store.get("upd:1"), null);
  await store.put("upd:1", "1", { expirationTtl: 3600 });
  assert.equal(await store.get("upd:1"), "1");
  await store.put("upd:1", "2");
  assert.equal(await store.get("upd:1"), "2", "upsert overwrites");
  await store.delete("upd:1");
  assert.equal(await store.get("upd:1"), null);
});

test("D1 store: TTL expiry is enforced on read", async () => {
  let clock = 1_000_000;
  const store = makeBotStateStore(fakeD1(), () => clock);
  await store.put("rl:42", "[]", { expirationTtl: 60 });
  await store.put("profile:42", "{}", {});
  clock += 59_000;
  assert.equal(await store.get("rl:42"), "[]");
  clock += 2_000;
  assert.equal(await store.get("rl:42"), null, "expired key reads as missing");
  assert.equal(await store.get("profile:42"), "{}", "no-TTL key survives");
  const listed = await store.list({ prefix: "rl:" });
  assert.deepEqual(listed.keys, [], "expired keys are not listed");
});

test("D1 subscriber pages survive removal of the cursor key", async () => {
  const store = makeBotStateStore(fakeD1());
  for (const key of ["profile:1","profile:2","profile:3","other"]) await store.put(key,"{}");
  const first = await store.list({prefix:"profile:",limit:2});
  assert.equal(first.cursor,"profile:2");
  await store.delete(first.cursor);
  assert.deepEqual(await store.list({prefix:"profile:",limit:2,cursor:first.cursor}),
    {keys:[{name:"profile:3"}],cursor:null,list_complete:true});
});

test("profiles and notifications reuse existing D1 data", async () => {
  const db = fakeD1();
  const seed = makeBotStateStore(db);
  await seed.put("profile:7", JSON.stringify({subscribed:true,language:"en"}));
  await seed.put("notify:baseline",JSON.stringify(["DPNIHH"]));
  const store = makeBotStateStore(db);
  const profiles = makeStoredProfiles(store);
  const loaded = await profiles.get(7);
  assert.equal(loaded.subscribed, true, "existing subscriber survives cutover");
  loaded.subscribed = false;
  await profiles.set(7, loaded);
  assert.equal((await profiles.get(7)).subscribed, false);

  const notify = makeWorkerNotifyState(store);
  assert.deepEqual(await notify.getBaseline(), ["DPNIHH"],
    "existing baseline survives cutover (no re-notify of old codes)");
  await notify.setBaseline(["DPNIHH", "TEST42"]);
  assert.deepEqual(await notify.getBaseline(), ["DPNIHH", "TEST42"]);
  assert.equal(await notify.wasSent(7, "TEST42"), false);
  await notify.markSent(7, "TEST42");
  assert.equal(await notify.wasSent(7, "TEST42"), true);
  const listed = await notify.listProfiles(null, 10);
  assert.deepEqual(listed.profiles.map(p => p.chatId), [7]);
});

test("D1 store requires a database binding", () => {
  assert.throws(() => makeBotStateStore(null), /BOT_DB/);
  assert.throws(() => makeBotStateStore({}), /BOT_DB/);
});

test("offline import preserves newer data, skips transient state and safely handles quotes", async () => {
  const {missingStateSql} = await import("./import-state.mjs");
  const db = fakeD1();
  const state = makeBotStateStore(db);
  await state.put("profile:7",'{"subscribed":false}');
  const value = JSON.stringify({name:"O'Brien 雪"});
  const sql = missingStateSql([
    {key:"profile:7",value:'{"subscribed":true}'},
    {key:"profile:8",value},
    {key:"notify:baseline",value:"[]"},
    {key:"notify:sent:7:ABC123",value:"1"},
    {key:"upd:99",value:"1"}
  ]);
  for (let i=0;i<2;i++) for (const line of sql.trim().split("\n")) await db.prepare(line).run();
  assert.equal(await state.get("profile:7"),'{"subscribed":false}');
  assert.equal(await state.get("profile:8"),value);
  assert.equal(await state.get("notify:baseline"),"[]");
  assert.equal(await state.get("notify:sent:7:ABC123"),"1");
  assert.equal(await state.get("upd:99"),null);
  assert.throws(()=>missingStateSql([{key:"profile:7",value:"bad"}]),/Invalid stored/);
});

async function deliveryFixture() {
  const db=fakeD1(),store=makeBotStateStore(db);
  await store.put("profile:7",JSON.stringify({subscribed:true,watching:["BBB222"],notifications:{quota:true}}));
  await store.put("notify:baseline",'["U:AAA111"]');
  const event={sha:"a".repeat(40)};
  const catalog=async()=>[{code:"AAA111"},{code:"BBB222"}];
  const run=options=>publishNotifications({
    event,catalog,state:makeWorkerNotifyState(makeBotStateStore(db)),...options
  });
  return {store,run,event};
}

test("overlapping D1 workers send once and only success advances the baseline",async()=>{
  const {store,run}=await deliveryFixture();
  const started=Promise.withResolvers(),finish=Promise.withResolvers();
  let attempts=0;
  const send=async()=>{attempts++;started.resolve();return finish.promise;};
  const first=run({send});
  await started.promise;
  await assert.rejects(run({send:async()=>{attempts++;return {message_id:2};}}),/busy/);
  assert.equal(await store.get("notify:baseline"),'["U:AAA111"]');
  finish.resolve({message_id:1});
  assert.equal((await first).sent,1);
  assert.equal(await store.get("notify:sent:7:BBB222"),"1");
  assert.equal(JSON.parse(await store.get("notify:digest:7")).messageId,1);
  assert.equal((await run({send})).sent,0);
  assert.equal(attempts,2,"one subscriber send plus one channel digest post");
});

test("D1 rejects stale lease writes and releases only the current owner's lock",async()=>{
  let clock=100;
  const store=makeBotStateStore(fakeD1(),()=>clock),state=makeWorkerNotifyState(store);
  const stale=await state.acquireDelivery(7);
  clock+=61000;
  const active=await state.acquireDelivery(7);
  await state.releaseDelivery(stale);
  await assert.rejects(state.acquireDelivery(7),/busy/);
  const digest={messageId:1,codes:["BBB222"],at:clock};
  await assert.rejects(state.markDelivered(7,digest.codes,digest,stale),/expired/);
  assert.equal(await state.getDigest(7),null);
  assert.equal(await state.wasSent(7,"BBB222"),false);
  await state.markDelivered(7,digest.codes,digest,active);
  await state.releaseDelivery(active);
  assert.deepEqual(await state.getDigest(7),digest);
  clock+=3600001;
  assert.equal(await state.getDigest(7),null);
  assert.equal(await state.wasSent(7,"BBB222"),true);
});

test("failed sends release D1 leases and quota edits keep one button for the latest count",async()=>{
  const {store,run}=await deliveryFixture();
  await assert.rejects(run({send:async()=>{throw Error("timeout");}}),/timeout/);
  await assert.rejects(run({send:async()=>({})}),/message ID/);
  assert.equal(await store.get("notify:sent:7:BBB222"),null);
  await run({send:async()=>({message_id:7})});
  for(const count of [30,0]){
    const catalog=async()=>[{code:"AAA111"},{code:"BBB222",reportedRemaining:count,usageReportedAt:"2026-12-17"}];
    let edits=0;
    const edit=async(id,messageId,text,view)=>{
      edits++;
      assert.equal(messageId,7);
      assert.ok(text.includes("Reported remaining: "+count));
      const flat=view.reply_markup.inline_keyboard.flat();
      assert.deepEqual(flat.filter(b=>b.copy_text).map(b=>b.copy_text.text),["BBB222"]);
      assert.ok(text.includes('<a href="https://muse.eplus.dev/codes/BBB222/">BBB222</a>'));
      assert.deepEqual(flat.filter(b=>b.url).map(b=>b.url),["https://muse.eplus.dev/#codes","https://t.me/muse_invite_hub"]);
    };
    assert.equal((await run({catalog,edit})).sent,1);
    assert.equal((await run({catalog,edit})).sent,0);
    assert.equal(edits,1);
  }
});

test("invalid catalog, duplicate snapshot and corrupt baseline abort before delivery",async()=>{
  const {store,run,event}=await deliveryFixture();
  const date="2026-12-17";
  for(const rows of [[],[{code:123456}],[{code:["AAA111"]}],[{code:"AAA111"},{code:"AAA111"}],
    [{code:"BBB222",usageReportedAt:date,reportedRemaining:31}],
    [{code:"BBB222",usageReportedAt:"2026-02-30",reportedRemaining:1}],
    [{code:"BBB222",usageReportedAt:date,reportedCapacity:10,reportedUses:11}],
    [{code:"BBB222",usageReportedAt:date,reportedRemaining:1,quotaUpdateCount:-1}]]){
    await assert.rejects(run({catalog:async()=>rows}),/Invalid|Empty/);
  }
  for(const keys of [["U:BBB222","Q:BBB222:0:2026-12-17:1"],["Q:BBB222:0:2026-02-30:1"],["Q:BBB222:31:2026-12-17:1"]]){
    await store.put("notify:snapshot:"+event.sha,JSON.stringify(keys));
    await assert.rejects(run({event:{...event,cursor:"profile:1"}}),/Invalid/);
  }
  assert.equal(await store.get("notify:baseline"),'["U:AAA111"]');
  await store.put("notify:baseline",'["AAA111","U:AAA111"]');
  await assert.rejects(run({}),/duplicate/);
  assert.equal(await store.get("notify:sent:7:BBB222"),null);
});

test("a batch commits two rows and retries honor packed and individual markers",async()=>{
  const {store,run}=await deliveryFixture();
  await store.put("notify:sent:7:OLD111","1");
  const catalog=async()=>["AAA111","OLD111","BBB222","CCC333"].map(code=>({code}));
  let sends=0;
  const send=async()=>({message_id:++sends});
  await run({catalog,send});
  assert.deepEqual(JSON.parse(await store.get("notify:batch:v1:7")).sort(),["BBB222","CCC333"]);
  assert.equal(await store.get("notify:sent:7:CCC333"),null);
  await store.put("notify:baseline",'["U:AAA111"]');
  await run({catalog,send});
  assert.equal(sends,2,"subscriber batch plus one channel digest; retry sends neither");
  const state=makeWorkerNotifyState(store);
  assert.deepEqual(await state.pendingCodes(7,["OLD111","BBB222","CCC333","DDD444"]),["DDD444"]);
  assert.deepEqual(await state.pendingCodes(8,["CCC333"]),["CCC333"]);
});

test("prune superseded expiring history generations, keep current head",async()=>{
  let now=1000;
  const store=makeBotStateStore(fakeD1(),()=>now);
  const ttl={expirationTtl:2*24*3600};
  const current=crypto.randomUUID(),old=crypto.randomUUID(),root="github-index:v1:issues:";
  await store.put(root+"head",JSON.stringify({generation:current}),ttl);
  await store.put(root+current+":0","active",ttl);
  await store.put(root+old+":1","stale",ttl);
  await store.put(root+old+":2","durable");
  await store.put("notify:baseline","[]");
  now+=1000;
  const recent=root+crypto.randomUUID()+":1";
  await store.put(recent,"pending",ttl);
  await store.put(root+crypto.randomUUID()+":0","new",ttl);
  assert.equal(await store.get(root+old+":1"),null);
  assert.equal(await store.get(root+current+":0"),"active");
  assert.equal(await store.get(root+old+":2"),"durable");
  assert.equal(await store.get(recent),null,"staged non-head generation reclaimed");
  assert.equal(await store.get("notify:baseline"),"[]");
});

test("a full D1 snapshot gets one recovery attempt but a daily cap does not",async()=>{
  for(const [detail,recover] of [["SQLITE_FULL",true],["Exceeded maximum DB size.",true],["maximum account storage limit",true],["daily row write limit",false]]){
    const db=fakeD1(),store=makeBotStateStore(db),prepare=db.prepare.bind(db);
    await store.put("notify:baseline","[]");
    let attempts=0;
    db.prepare=sql=>{
      const stmt=prepare(sql);
      if(sql.startsWith("INSERT INTO bot_state (key, value")){
        const run=stmt.run;
        stmt.run=async()=>{if(++attempts===1)throw Error("D1_ERROR",{cause:Error(detail)});return run();};
      }
      return stmt;
    };
    const write=store.put("notify:snapshot:test","[]");
    if(recover)await write;
    else await assert.rejects(write,/D1_ERROR/);
    assert.equal(attempts,recover?2:1);
    assert.equal(await store.get("notify:baseline"),"[]");
  }
});

test("generic failed snapshot checks allocation and reclaims orphan chunks only under pressure",async()=>{
  for(const size of [1000,500_000_000]){
    let now=0;
    const db=fakeD1(),store=makeBotStateStore(db,()=>now),prepare=db.prepare.bind(db);
    const orphan="github-index:v1:issues:"+crypto.randomUUID()+":1";
    await store.put(orphan,"stale",{expirationTtl:7*86400});
    now+=3600001;
    let writes=0;
    db.prepare=sql=>{
      if(sql==="SELECT 1")return {all:async()=>({meta:{size_after:size}})};
      const stmt=prepare(sql);
      if(sql.startsWith("INSERT INTO bot_state (key, value")){
        stmt.run=async()=>{writes++;throw Error("D1_ERROR");};
      }
      return stmt;
    };
    const large=size>490_000_000;
    await assert.rejects(store.put("notify:snapshot:test","[]"),large?/D1_LARGE_SNAPSHOT/:/D1_ERROR/);
    assert.equal(writes,large?2:1);
    assert.equal(await store.get(orphan),large?null:"stale");
  }
});

test("publishHistory single generation retires predecessor chunks",async()=>{
  const store=makeBotStateStore(fakeD1(),()=>5000);
  const root="github-index:v1:closed-prs:",ttl={expirationTtl:2*24*3600};
  const g1=crypto.randomUUID(),g2=crypto.randomUUID();
  await store.put(root+g1+":0","a",ttl);await store.put(root+g1+":1","b",ttl);
  const h1=JSON.stringify({generation:g1,count:2,since:1,fullAt:1});
  await store.publishContributors(root,h1,null,2*24*3600);
  await store.put(root+g2+":0","c",ttl);
  const h2=JSON.stringify({generation:g2,count:1,since:2,fullAt:1});
  await store.publishContributors(root,h2,h1,2*24*3600);
  assert.equal(await store.get(root+g1+":0"),null);
  assert.equal(await store.get(root+g1+":1"),null);
  assert.equal(await store.get(root+g2+":0"),"c");
  assert.equal(await store.get(root+"head"),h2);
});

test("notification pages seek after the cursor and read values in one query", async () => {
  const db = fakeD1();
  const store = makeBotStateStore(db);
  for (let id = 100; id < 112; id++) await store.put("profile:"+id, JSON.stringify({id}));
  const prepare = db.prepare;
  const reads = [];
  db.prepare = sql => {
    if (/^SELECT/i.test(sql)) reads.push(sql);
    return prepare(sql);
  };
  const state = makeWorkerNotifyState(store);
  let cursor = null;
  const ids = [];
  do {
    const page = await state.listProfiles(cursor, state.pageSize);
    for (const {chatId, profile} of page.profiles) {
      assert.equal(profile.id, chatId);
      ids.push(chatId);
    }
    cursor = page.cursor;
  } while (cursor);
  assert.deepEqual(ids, Array.from({length:12}, (_,i) => 100+i));
  assert.equal(reads.length, 4);
  for (const sql of reads.slice(1)) {
    assert.match(sql, /WHERE key > /);
    assert.doesNotMatch(sql, /key >= /);
  }
});

test("list respects cursors before and after the requested prefix", async () => {
  const store = makeBotStateStore(fakeD1());
  const prefix = "profile:";
  await store.put(prefix, "root");
  await store.put("profile:1", "one");
  assert.deepEqual(await store.list({ prefix, cursor: "a", limit: 1 }), {
    keys: [{ name: prefix }], list_complete: false, cursor: prefix
  });
  assert.deepEqual(await store.list({ prefix, cursor: "z", limit: 1 }), {
    keys: [], list_complete: true, cursor: null
  });
});

test("shared D1 setup retries failure, throttles sweeps and preserves TTL changes", async () => {
  const db = fakeD1();
  let time = 1000;
  const open = () => makeBotStateStore(db, () => time);
  const prepare = db.prepare;
  let creates = 0, sweeps = 0;
  db.prepare = sql => {
    if (sql.startsWith("CREATE") && ++creates === 1) throw Error("setup failed");
    if (sql.startsWith("DELETE")) sweeps++;
    return prepare(sql);
  };
  await assert.rejects(open().get("k"), /setup failed/);
  await open().put("k", "x", {expirationTtl: 2});
  await open().put("k", "x", {expirationTtl: 2});
  assert.equal((await prepare("SELECT changes() AS n").first()).n, 0);
  time += 1000;
  await open().put("k", "x", {expirationTtl: 2});
  time += 1000;
  assert.equal(await open().get("k"), "x");
  time += 1000;
  assert.equal(await open().get("k"), null);
  assert.equal(creates, 3);
  assert.equal(sweeps, 1);
  time += 60000;
  await open().put("other", "x");
  assert.equal(sweeps, 2);
  assert.equal(await prepare("SELECT key FROM bot_state WHERE key='k'").first(), null);
  assert.equal(await makeBotStateStore(fakeD1()).get("other"), null);
});

test("sparse pages retain signed snapshot, delivery cap and retry deduplication", async () => {
  const db = fakeD1(), store = makeBotStateStore(db);
  for (let id=100; id<122; id++)
    await store.put("profile:"+id, JSON.stringify({subscribed:id>=118}));
  await store.put("notify:baseline", '["U:AAA111"]');
  const sent = [];
  const run = cursor => publishNotifications({
    event:{sha:"a".repeat(40),cursor},
    state:makeWorkerNotifyState(makeBotStateStore(db)),
    catalog:async () => {
      assert.ok(!cursor);
      return [{code:"AAA111"},{code:"BBB222"}];
    },
    send:async id => { sent.push(id); return {message_id:1}; }
  });
  const first = await run(null);
  assert.equal(first.nextCursor, "profile:114");
  assert.equal(first.sent, 0);
  const second = await run(first.nextCursor);
  assert.equal(second.sent, 3);
  assert.equal(second.nextCursor, "profile:120");
  assert.equal((await run(first.nextCursor)).sent, 0);
  assert.equal(await store.get("notify:baseline"), '["U:AAA111"]');
  assert.equal((await run(second.nextCursor)).complete, true);
  assert.deepEqual(sent, [118,119,120,121,"@muse_invite_hub"]);
});

test("notification telemetry retains first-row and lease behavior without extra queries",async()=>{
  const db=fakeD1(), prepare=db.prepare;
  let count=0;
  db.prepare=sql=>{
    const statement=prepare(sql);
    for(const method of ["all","run"]){
      const original=statement[method];
      statement[method]=async()=>{
        count++;
        const result=await original();
        return {...result,meta:{...result.meta,rows_read:2,rows_written:1}};
      };
    }
    return statement;
  };
  const usage={read:0,written:0,complete:true};
  const store=makeBotStateStore(db,Date.now,usage);
  assert.equal(await store.get("key"),null);
  await store.put("key","value");
  assert.equal(await store.get("key"),"value");
  const lease=await store.acquireLease("lease",60000);
  await assert.rejects(store.acquireLease("lease",60000),/busy/);
  await store.releaseLease(lease);
  assert.equal(count,9);
  assert.deepEqual(usage,{read:18,written:9,complete:true});
});
