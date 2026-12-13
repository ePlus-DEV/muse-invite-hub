import test from "node:test";
import assert from "node:assert/strict";
import { fakeD1 } from "./test-d1.mjs";
import { makeBotStateStore } from "./d1-state.mjs";
import { makeStoredProfiles } from "./profiles.mjs";
import { makeWorkerNotifyState } from "./notify-worker.mjs";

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
