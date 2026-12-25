import test from "node:test";
import assert from "node:assert/strict";
import { parseUpdate } from "./bot.mjs";
import {
  SUBMIT_CHANNEL_USERNAME, SUBMIT_CHANNEL_URL,
  checkSubmitChannel, applySubmitChannelGate
} from "./channel-gate.mjs";

test("channel gate names the required public channel in one place", () => {
  assert.equal(SUBMIT_CHANNEL_USERNAME, "muse_invite_hub");
  assert.equal(SUBMIT_CHANNEL_URL, "https://t.me/muse_invite_hub");
});

test("membership statuses: subscribed roles pass, left/kicked fail", async () => {
  const seen = [];
  const call = status => async (method, payload) => {
    seen.push({ method, payload });
    return typeof status === "object" ? status : { status };
  };
  for (const status of ["creator", "administrator", "member"])
    assert.equal(await checkSubmitChannel(call(status), 42), "member", status);
  assert.equal(await checkSubmitChannel(call({ status: "restricted", is_member: true }), 42), "member");
  assert.equal(await checkSubmitChannel(call({ status: "restricted", is_member: false }), 42), "not-member");
  assert.equal(await checkSubmitChannel(call({ status: "restricted" }), 42), "not-member");
  for (const status of ["left", "kicked"])
    assert.equal(await checkSubmitChannel(call(status), 42), "not-member", status);
  assert.deepEqual(seen[0], {
    method: "getChatMember",
    payload: { chat_id: "@muse_invite_hub", user_id: 42 }
  });
});

test("membership API errors and malformed answers fail closed as error", async () => {
  assert.equal(await checkSubmitChannel(async () => { throw Error("Telegram getChatMember HTTP 400"); }, 42), "error");
  assert.equal(await checkSubmitChannel(async () => undefined, 42), "error");
  assert.equal(await checkSubmitChannel(async () => ({ status: "something-new" }), 42), "error");
});

test("gate re-check callbacks parse with and without a preserved code", () => {
  const update = data => ({ update_id: 1, callback_query: {
    id: "cb", data, from: { id: 42, username: "alice_dev" },
    message: { message_id: 7, chat: { id: 42, type: "private" } }
  } });
  assert.equal(parseUpdate(update("t:gate")).type, "channel-recheck");
  assert.equal(parseUpdate(update("t:gate")).code, undefined);
  const withCode = parseUpdate(update("t:gate:TEST42"));
  assert.equal(withCode.type, "channel-recheck");
  assert.equal(withCode.code, "TEST42");
  assert.equal(parseUpdate(update("t:gate:BAD-1")).type, "cancel");
  assert.equal(parseUpdate(update("t:gate:TOOLONG7")).type, "cancel");
});

test("ungated actions never call getChatMember", async () => {
  let calls = 0;
  const call = async () => { calls++; return { status: "left" }; };
  const profiles = { get: async () => ({ language: "en" }) };
  const send = async () => { throw Error("must not send"); };
  for (const type of ["report", "confirm-report", "browse", "codes", "subscribe",
      "watchlist", "settings", "prompt-report", "usage-submit"]) {
    const action = { type, chatId: 42, code: "TEST42" };
    assert.equal(await applySubmitChannelGate({ action, profiles, send, call }), action, type);
  }
  assert.equal(calls, 0);
});
