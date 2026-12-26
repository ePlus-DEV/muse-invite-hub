import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { channelDigestView, runChannelDigest } from "./channel-digest.mjs";
import { publishNotifications } from "./notifications.mjs";
import { makeNodeNotifyState } from "./notify-oci.mjs";
import { makeWorkerNotifyState } from "./notify-worker.mjs";

const HOUR = 3600000;
const T0 = 1800000000000;
const codes = n => Array.from({ length: n }, (_, i) => "CD" + String(i).padStart(4, "0"));

function channelState(seed = null) {
  let digest = seed;
  return {
    get digest() { return digest; },
    async getChannelDigest() { return digest; },
    async setChannelDigest(value) { digest = JSON.parse(JSON.stringify(value)); }
  };
}

test("channel digest view: singular, fifteen-code cap, links and buttons", () => {
  const one = channelDigestView(["AAA111"], 2583);
  assert.match(one.text, /1 new Muse invite code<\/b>/);
  assert.match(one.text, /https:\/\/muse\.eplus\.dev\/codes\/AAA111\//);
  assert.doesNotMatch(one.text, /more on the site/);
  assert.match(one.text, /📚 2,583 codes listed on muse\.eplus\.dev/);
  assert.match(one.text, /⏰ Redeem within 48 hours of joining Muse/);

  const all = channelDigestView(codes(15));
  assert.equal((all.text.match(/🔑/g) || []).length, 15);
  assert.doesNotMatch(all.text, /more on the site/);
  assert.doesNotMatch(all.text, /📚/, "no total line without a catalog count");

  const many = channelDigestView(codes(19));
  assert.match(many.text, /19 new Muse invite codes<\/b>/);
  assert.equal((many.text.match(/🔑/g) || []).length, 15);
  assert.match(many.text, /…and 4 more on the site\./);
  assert.match(many.text, /community-reported; availability isn't guaranteed/);
  const buttons = many.reply_markup.inline_keyboard.flat();
  assert.deepEqual(buttons.map(b => b.url),
    ["https://muse.eplus.dev/", "https://t.me/muse_invite_hub_bot"]);
});

test("accumulates below threshold, flushes after one hour with no new codes", async () => {
  const state = channelState({ pending: [], posted: [], lastPostAt: T0 });
  const sent = [];
  const send = async (chat, text) => { sent.push({ chat, text }); };
  let result = await runChannelDigest({ state, send, newCodes: codes(2), now: T0 + HOUR / 2 });
  assert.deepEqual(result, { held: true, pending: 2 });
  assert.equal(sent.length, 0);
  result = await runChannelDigest({ state, send, newCodes: [], totalListed: 2583, now: T0 + HOUR });
  assert.deepEqual(result, { posted: 2, pending: 0 });
  assert.equal(sent[0].chat, "@muse_invite_hub");
  assert.match(sent[0].text, /📚 2,583 codes listed/);
  assert.equal(state.digest.lastPostAt, T0 + HOUR);
  assert.deepEqual(state.digest.posted, codes(2));
});

test("three codes post after the hard thirty-minute cap, never sooner", async () => {
  const state = channelState({ pending: [], posted: [], lastPostAt: T0 });
  const sent = [];
  const send = async (chat, text) => { sent.push(text); };
  let result = await runChannelDigest({ state, send, newCodes: codes(3), now: T0 + HOUR / 4 });
  assert.deepEqual(result, { held: true, pending: 3 });
  assert.equal(sent.length, 0, "hard cap holds burst even at threshold");
  result = await runChannelDigest({ state, send, newCodes: [], now: T0 + HOUR / 2 });
  assert.deepEqual(result, { posted: 3, pending: 0 });
  assert.equal(sent.length, 1);
});

test("replayed publication never re-posts or re-accumulates codes", async () => {
  const state = channelState(null);
  const sent = [];
  const send = async (chat, text) => { sent.push(text); };
  // First ever digest: no last post, posts immediately, no backfill of
  // anything that was not in newCodes.
  assert.deepEqual(
    await runChannelDigest({ state, send, newCodes: ["AAA111"], now: T0 }),
    { posted: 1, pending: 0 });
  assert.deepEqual(
    await runChannelDigest({ state, send, newCodes: ["AAA111"], now: T0 + 24 * HOUR }),
    { held: false, pending: 0 });
  assert.equal(sent.length, 1);
});

test("send failure keeps codes pending; next trigger posts them", async () => {
  const state = channelState({ pending: [], posted: [], lastPostAt: T0 });
  let fail = true;
  const sent = [];
  const send = async (chat, text) => {
    if (fail) throw Error("Bad Request: chat not found");
    sent.push(text);
  };
  let result = await runChannelDigest({ state, send, newCodes: codes(5), now: T0 + HOUR / 2 });
  assert.deepEqual(result, { error: true, pending: 5 });
  assert.deepEqual(state.digest.pending, codes(5));
  assert.equal(state.digest.lastPostAt, T0);
  fail = false;
  result = await runChannelDigest({ state, send, newCodes: [], now: T0 + HOUR });
  assert.deepEqual(result, { posted: 5, pending: 0 });
  assert.equal(sent.length, 1);
});

test("corrupt state and busy lease skip posting without accumulating", async () => {
  const sent = [];
  const send = async () => { sent.push(1); };
  const corrupt = channelState({ pending: ["bad"], posted: [], lastPostAt: null });
  assert.deepEqual(
    await runChannelDigest({ state: corrupt, send, newCodes: ["AAA111"], now: T0 }),
    { error: true });
  const busy = {
    ...channelState(null),
    async acquireChannelLease() { throw Error("Notification delivery busy"); }
  };
  assert.deepEqual(
    await runChannelDigest({ state: busy, send, newCodes: ["AAA111"], now: T0 }),
    { busy: true });
  assert.equal(sent.length, 0);
});

function fakePublishState(profiles = []) {
  let baseline = null, digest = null;
  const sentMarkers = new Set(), digests = new Map();
  return {
    get channelDigest() { return digest; },
    async getDigest(id) { return digests.get(id) || null; },
    async setDigest(id, value) { digests.set(id, value); },
    async getBaseline() { return baseline; },
    async setBaseline(value) { baseline = [...value]; },
    async listProfiles(cursor, limit) {
      const index = Number(cursor || 0);
      return {
        profiles: profiles.slice(index, index + limit),
        cursor: index + limit < profiles.length ? String(index + limit) : null
      };
    },
    async wasSent(id, code) { return sentMarkers.has(id + ":" + code); },
    async markSent(id, code) { sentMarkers.add(id + ":" + code); },
    async getChannelDigest() { return digest; },
    async setChannelDigest(value) { digest = JSON.parse(JSON.stringify(value)); }
  };
}
const user = (chatId, values = {}) => ({
  chatId, profile: { subscribed: true, watching: [], submitted: [], ...values }
});

test("publication flow: baseline never backfills, first new code posts", async () => {
  const state = fakePublishState([user(42)]);
  let items = [{ code: "AAA111" }, { code: "BBB222" }];
  const sent = [];
  const args = {
    event: { sha: "a".repeat(40) }, state, catalog: async () => items,
    send: async (chat, text) => { sent.push({ chat, text }); return { message_id: sent.length }; },
    now: T0
  };
  assert.equal((await publishNotifications(args)).initialized, true);
  assert.equal(sent.length, 0, "historic codes are not posted to the channel");
  let result = await publishNotifications({ ...args, now: T0 + HOUR });
  assert.equal(sent.length, 0, "unchanged catalog posts nothing");
  items = [...items, { code: "CCC333" }];
  result = await publishNotifications({ ...args, now: T0 + 2 * HOUR });
  assert.equal(result.sent, 1);
  assert.deepEqual(result.channel, { posted: 1, pending: 0 });
  assert.deepEqual(sent.map(x => x.chat), [42, "@muse_invite_hub"]);
  assert.match(sent[1].text, /CCC333/);
  result = await publishNotifications({ ...args, now: T0 + 3 * HOUR });
  assert.equal(sent.length, 2, "replay duplicates neither subscriber nor channel");
});

test("channel send failure does not affect subscriber delivery", async () => {
  const state = fakePublishState([user(42)]);
  let items = [{ code: "AAA111" }];
  const sent = [];
  const args = {
    event: { sha: "a".repeat(40) }, state, catalog: async () => items,
    send: async (chat, text) => {
      if (chat === "@muse_invite_hub") throw Error("Forbidden: bot is not a member");
      sent.push({ chat, text });
      return { message_id: 7 };
    },
    now: T0
  };
  await publishNotifications(args);
  items = [...items, { code: "BBB222" }];
  const result = await publishNotifications({ ...args, now: T0 + HOUR });
  assert.equal(result.complete, true);
  assert.equal(result.sent, 1);
  assert.deepEqual(result.channel, { error: true, pending: 1 });
  assert.deepEqual(state.channelDigest.pending, ["BBB222"]);
});

test("quota updates never accumulate into the channel digest", async () => {
  const state = fakePublishState([]);
  let items = [{ code: "AAA111" }];
  const sent = [];
  const args = {
    event: { sha: "a".repeat(40) }, state, catalog: async () => items,
    send: async (chat, text) => { sent.push(chat); return { message_id: 1 }; },
    now: T0
  };
  await publishNotifications(args);
  items = [{ code: "AAA111", reportedRemaining: 29, usageReportedAt: "2026-12-25" }];
  const result = await publishNotifications({ ...args, now: T0 + HOUR });
  assert.deepEqual(result.channel, { held: false, pending: 0 });
  assert.equal(sent.length, 0);
});

test("channel posts once, after the last subscriber page", async () => {
  const state = fakePublishState([user(42), user(43)]);
  state.pageSize = 1;
  state.maxProfilePages = 1;
  let items = [{ code: "AAA111" }];
  const sent = [];
  const args = {
    state, catalog: async () => items,
    send: async (chat) => { sent.push(chat); return { message_id: sent.length }; },
    now: T0
  };
  await publishNotifications({ ...args, event: { sha: "a".repeat(40) } });
  items = [...items, { code: "BBB222" }];
  const first = await publishNotifications({ ...args, event: { sha: "a".repeat(40) } });
  assert.equal(first.complete, false);
  assert.ok(!sent.includes("@muse_invite_hub"), "no channel post mid-pagination");
  const second = await publishNotifications({
    ...args, event: { sha: "a".repeat(40), cursor: first.nextCursor }
  });
  assert.equal(second.complete, true);
  assert.deepEqual(second.channel, { posted: 1, pending: 0 });
  assert.equal(sent.filter(chat => chat === "@muse_invite_hub").length, 1);
});

test("OCI and Worker adapters persist channel digest state", async () => {
  const dir = mkdtempSync(join(tmpdir(), "channel-digest-"));
  try {
    const value = { pending: ["AAA111"], posted: [], lastPostAt: T0 };
    await makeNodeNotifyState(dir).setChannelDigest(value);
    assert.deepEqual(await makeNodeNotifyState(dir).getChannelDigest(), value);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const store = new Map();
  const leases = [];
  const worker = makeWorkerNotifyState({
    async get(key) { return store.get(key) ?? null; },
    async put(key, value) { store.set(key, value); },
    async acquireLease(key, ttl) { leases.push([key, ttl]); return { key, token: "t" }; },
    async releaseLease() {}
  });
  assert.equal(await worker.getChannelDigest(), null);
  const value = { pending: [], posted: ["AAA111"], lastPostAt: T0 };
  await worker.setChannelDigest(value);
  assert.deepEqual(await worker.getChannelDigest(), value);
  assert.ok(store.has("channel:digest"));
  await worker.acquireChannelLease();
  assert.deepEqual(leases, [["channel:lease", 60000]]);
});
