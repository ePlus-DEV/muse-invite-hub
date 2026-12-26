/* Automatic new-code digest posts to the public Telegram channel.
 *
 * The channel is one more recipient of the signed publication pipeline:
 * newly listed codes accumulate in private state and post in batches, so
 * the channel sees regular digests instead of one message per code.
 * Only first listings accumulate — quota updates never post. State is
 * initialized empty, so deploying this never backfills historic codes.
 * The bot must stay a channel administrator with Post messages permission.
 */
import { SUBMIT_CHANNEL_USERNAME } from "./channel-gate.mjs";
import { SITE, codeUrl, escapeHtml } from "./html.mjs";

export const CHANNEL_POST_THRESHOLD = 3;
export const CHANNEL_MIN_INTERVAL_MS = 30 * 60 * 1000;
export const CHANNEL_MAX_INTERVAL_MS = 60 * 60 * 1000;
export const CHANNEL_MAX_VISIBLE_CODES = 15;
const MAX_PENDING = 100;
const MAX_POSTED = 200;
const CODE = /^[A-Z0-9]{6}$/;

export function channelDigestView(codes, totalListed = null) {
  const visible = codes.slice(0, CHANNEL_MAX_VISIBLE_CODES);
  const more = codes.length - visible.length;
  const lines = [
    "🚀 <b>" + codes.length + " new Muse invite code" +
      (codes.length === 1 ? "" : "s") + "</b>",
    "",
    ...visible.map(code =>
      "🔑 <a href=\"" + escapeHtml(codeUrl(code)) + "\">" +
      escapeHtml(code) + "</a>"),
    ...(more > 0 ? ["…and " + more + " more on the site."] : []),
    "",
    ...(Number.isSafeInteger(totalListed) && totalListed > 0
      ? ["📚 " + totalListed.toLocaleString("en-US") +
        " codes listed on muse.eplus.dev"]
      : []),
    "⏰ Redeem within 48 hours of joining Muse — both sides get " +
      "1 billion tokens.",
    "<i>Codes are community-reported; availability isn't guaranteed.</i>"
  ];
  return {
    text: lines.join("\n"),
    reply_markup: { inline_keyboard: [[
      { text: "🌐 Browse all codes", url: SITE + "/" },
      { text: "🤖 Share your code", url: "https://t.me/muse_invite_hub_bot" }
    ]] }
  };
}

function validState(value) {
  return value && typeof value === "object" &&
    Array.isArray(value.pending) && value.pending.length <= MAX_PENDING &&
    value.pending.every(code => CODE.test(code)) &&
    new Set(value.pending).size === value.pending.length &&
    Array.isArray(value.posted) && value.posted.length <= MAX_POSTED &&
    value.posted.every(code => CODE.test(code)) &&
    (value.lastPostAt === null ||
      (Number.isSafeInteger(value.lastPostAt) && value.lastPostAt > 0));
}

function due(state, now) {
  if (!state.pending.length) return false;
  if (state.lastPostAt === null) return true;
  const elapsed = now - state.lastPostAt;
  if (elapsed < CHANNEL_MIN_INTERVAL_MS) return false;
  return state.pending.length >= CHANNEL_POST_THRESHOLD ||
    elapsed >= CHANNEL_MAX_INTERVAL_MS;
}

/* Accumulate first-listing codes and post when the cadence allows.
 * Never throws for a channel send failure: codes stay pending for the
 * next publication trigger and subscriber delivery is unaffected.
 * Accumulation persistence failures DO throw, so the caller retries the
 * whole event (subscriber markers make that replay duplicate-safe)
 * instead of advancing the baseline past codes the channel never saved.
 */
export async function runChannelDigest({ state, send, newCodes = [], totalListed = null, now = Date.now(), logger = () => {} }) {
  if (typeof state?.getChannelDigest !== "function" ||
      typeof state?.setChannelDigest !== "function" ||
      typeof send !== "function") return null;
  let lease = null;
  if (typeof state.acquireChannelLease === "function") {
    try {
      lease = await state.acquireChannelLease();
    } catch {
      logger("Channel digest skipped: another publication is posting.");
      return { busy: true };
    }
  }
  try {
    const stored = await state.getChannelDigest();
    if (stored !== null && !validState(stored)) {
      // Corrupt state must not turn into a spam or backfill incident.
      logger("Channel digest skipped: invalid stored state.");
      return { error: true };
    }
    const digest = stored ?? { pending: [], posted: [], lastPostAt: null };
    const known = new Set([...digest.pending, ...digest.posted]);
    const fresh = newCodes.filter(code => CODE.test(code) && !known.has(code));
    if (fresh.length) {
      // Newest first, matching the catalog order newCodes arrives in.
      digest.pending = [...fresh, ...digest.pending].slice(0, MAX_PENDING);
      await state.setChannelDigest(digest);
    }
    if (!due(digest, now))
      return { held: digest.pending.length > 0, pending: digest.pending.length };

    const codes = digest.pending;
    const view = channelDigestView(codes, totalListed);
    try {
      await send("@" + SUBMIT_CHANNEL_USERNAME, view.text, view);
    } catch {
      logger("Channel digest post failed; codes stay pending.");
      return { error: true, pending: codes.length };
    }
    digest.posted = [...codes, ...digest.posted].slice(0, MAX_POSTED);
    digest.pending = [];
    digest.lastPostAt = now;
    try {
      await state.setChannelDigest(digest);
    } catch {
      // One retry: if recording the post is lost, the next trigger would
      // re-post this batch. A duplicate is possible only if both writes
      // fail after Telegram accepted the message.
      await state.setChannelDigest(digest).catch(() =>
        logger("Channel digest posted but state save failed."));
    }
    return { posted: codes.length, pending: 0 };
  } finally {
    if (lease && typeof state.releaseChannelLease === "function")
      await state.releaseChannelLease(lease).catch(() => {});
  }
}
