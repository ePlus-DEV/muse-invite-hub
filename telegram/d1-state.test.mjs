import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { makeBotStateStore } from "./d1-state.mjs";
import { makeKvProfiles } from "./profiles.mjs";
import { makeWorkerNotifyState } from "./notify-worker.mjs";

/* Real SQLite behind the D1 prepare/bind/first/all/run surface, so the
 * adapter's actual SQL (upsert, expiry filter, prefix scan) is exercised. */
function fakeD1() {
  const sqlite = new DatabaseSync(":memory:");
  return {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      let params = [];
      const bound = {
        bind(...args) { params = args; return bound; },
        async first() { return stmt.get(...params) ?? null; },
        async all() { return { results: stmt.all(...params) }; },
        async run() { stmt.run(...params); return { success: true }; }
      };
      return bound;
    }
  };
}

class FakeKv {
  constructor(seed = {}) {
    this.map = new Map(Object.entries(seed));
    this.puts = 0;
    this.deletes = 0;
  }
  async get(key) { return this.map.has(key) ? this.map.get(key) : null; }
  async put(key, value) { this.puts++; this.map.set(key, value); }
  async delete(key) { this.deletes++; this.map.delete(key); }
  async list({ prefix = "", limit = 1000, cursor = null } = {}) {
    const names = [...this.map.keys()]
      .filter(name => name.startsWith(prefix)).sort();
    const from = cursor ? names.findIndex(name => name > cursor) : 0;
    const page = names.slice(from === -1 ? names.length : from,
      (from === -1 ? names.length : from) + limit);
    const complete = (from === -1 ? names.length : from) + page.length >= names.length;
    return {
      keys: page.map(name => ({ name })),
      list_complete: complete,
      cursor: complete ? null : page.at(-1)
    };
  }
}

test("D1 store: put/get/delete round-trip with no legacy KV", async () => {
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
  const store = makeBotStateStore(fakeD1(), null, () => clock);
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

test("cutover: legacy profile is read from KV, migrated to D1, KV never written", async () => {
  const profile = JSON.stringify({ subscribed: true, language: "vi" });
  const kv = new FakeKv({ "profile:42": profile });
  const store = makeBotStateStore(fakeD1(), kv);
  assert.equal(await store.get("profile:42"), profile);
  assert.equal(kv.puts, 0, "migration must not write KV");
  // Second read comes from D1 even if the KV copy disappears.
  kv.map.delete("profile:42");
  assert.equal(await store.get("profile:42"), profile);
  // Writes go to D1 only.
  await store.put("profile:42", JSON.stringify({ subscribed: false }));
  assert.equal(kv.puts, 0);
  assert.equal(kv.map.has("profile:42"), false);
});

test("cutover: ephemeral legacy keys are read but not migrated", async () => {
  const kv = new FakeKv({ "upd:99": "1", "rl:42": "[1,2]" });
  const store = makeBotStateStore(fakeD1(), kv);
  assert.equal(await store.get("upd:99"), "1", "dedup still sees pre-cutover updates");
  assert.equal(await store.get("rl:42"), "[1,2]");
  kv.map.clear();
  assert.equal(await store.get("upd:99"), null,
    "ephemeral keys are not copied; they expire in KV");
  assert.equal(kv.puts, 0);
});

test("cutover: delete erases both stores so profiles cannot resurrect", async () => {
  const kv = new FakeKv({ "profile:42": JSON.stringify({ subscribed: true }) });
  const store = makeBotStateStore(fakeD1(), kv);
  await store.get("profile:42"); // migrate to D1
  await store.delete("profile:42");
  assert.equal(await store.get("profile:42"), null);
  assert.equal(kv.map.has("profile:42"), false, "legacy copy deleted too");
  assert.equal(kv.puts, 0);
});

test("cutover: list merges D1 and legacy KV profiles without duplicates", async () => {
  const kv = new FakeKv({
    "profile:1": JSON.stringify({ subscribed: true }),
    "profile:2": JSON.stringify({ subscribed: true }),
    "upd:5": "1"
  });
  const store = makeBotStateStore(fakeD1(), kv);
  await store.put("profile:2", JSON.stringify({ subscribed: false }));
  await store.put("profile:3", JSON.stringify({ subscribed: true }));
  const page1 = await store.list({ prefix: "profile:", limit: 2 });
  assert.deepEqual(page1.keys.map(k => k.name), ["profile:1", "profile:2"]);
  assert.equal(page1.list_complete, false);
  const page2 = await store.list(
    { prefix: "profile:", limit: 2, cursor: page1.cursor });
  assert.deepEqual(page2.keys.map(k => k.name), ["profile:3"]);
  assert.equal(page2.list_complete, true);
  assert.equal(kv.puts, 0);
});

test("profiles + notify adapters run unchanged on the D1 store", async () => {
  const kv = new FakeKv({
    "profile:7": JSON.stringify({ subscribed: true, language: "en" }),
    "notify:baseline": JSON.stringify(["DPNIHH"])
  });
  const store = makeBotStateStore(fakeD1(), kv);
  const profiles = makeKvProfiles(store);
  const loaded = await profiles.get(7);
  assert.equal(loaded.subscribed, true, "legacy subscriber survives cutover");
  loaded.subscribed = false;
  await profiles.set(7, loaded);
  assert.equal((await profiles.get(7)).subscribed, false);

  const notify = makeWorkerNotifyState(store);
  assert.deepEqual(await notify.getBaseline(), ["DPNIHH"],
    "legacy baseline survives cutover (no re-notify of old codes)");
  await notify.setBaseline(["DPNIHH", "TEST42"]);
  assert.deepEqual(await notify.getBaseline(), ["DPNIHH", "TEST42"]);
  assert.equal(await notify.wasSent(7, "TEST42"), false);
  await notify.markSent(7, "TEST42");
  assert.equal(await notify.wasSent(7, "TEST42"), true);
  const listed = await notify.listProfiles(null, 10);
  assert.deepEqual(listed.profiles.map(p => p.chatId), [7]);
  assert.equal(kv.puts, 0, "zero KV puts across the whole flow");
});

test("D1 store requires a database binding", () => {
  assert.throws(() => makeBotStateStore(null), /BOT_DB/);
  assert.throws(() => makeBotStateStore({}), /BOT_DB/);
});
