/* Channel-subscription gate for bot code contributions.
 *
 * Contributing a code through the bot (/submit, the menu prompt flow and
 * the final t:submit:CODE confirmation) requires subscribing to the
 * public channel below. Browsing, /report, notifications, watchlist and
 * settings stay ungated. The bot must be an administrator of the channel
 * for getChatMember to answer for other users; it already is
 * (Post/Edit/Delete messages only).
 *
 * Membership is re-checked server-side at every gated stage, including
 * the final submit, so an old confirmation button cannot bypass the
 * gate after unsubscribing. A Telegram API error fails closed with a
 * distinct retry message: no submission is accepted while membership
 * cannot be verified.
 */
import { tr } from "./i18n.mjs";
import { escapeHtml } from "./html.mjs";

// The one place the required channel is named. No env var: changing the
// channel is a code change reviewed like any other.
export const SUBMIT_CHANNEL_USERNAME = "muse_invite_hub";
export const SUBMIT_CHANNEL_URL = "https://t.me/" + SUBMIT_CHANNEL_USERNAME;

const GATED_TYPES = new Set(["prompt-submit", "confirm-submit", "submit", "channel-recheck"]);

// Returns "member", "not-member" (Telegram answered: not subscribed) or
// "error" (membership could not be verified; callers must fail closed).
export async function checkSubmitChannel(call, userId) {
  let member;
  try {
    member = await call("getChatMember", {
      chat_id: "@" + SUBMIT_CHANNEL_USERNAME,
      user_id: userId
    });
  } catch {
    return "error";
  }
  switch (member?.status) {
    case "creator":
    case "administrator":
    case "member":
      return "member";
    case "restricted":
      return member.is_member === true ? "member" : "not-member";
    case "left":
    case "kicked":
      return "not-member";
    default:
      // Unknown/malformed answer: not proof of membership.
      return "error";
  }
}

function gateButtons(msg, code) {
  return [
    [{ text: msg("joinChannel"), url: SUBMIT_CHANNEL_URL, style: "primary" }],
    [{ text: msg("channelRecheck"), data: "t:gate" + (code ? ":" + code : "") }],
    [{ text: msg("backMenu"), data: "t:home" }]
  ];
}

// Applies the gate to one parsed action. Returns the action to continue
// with (a successful re-check becomes the normal confirm/prompt step,
// never an automatic submission), or null when the gate message was
// sent and nothing else must run for this update.
export async function applySubmitChannelGate({ action, profiles, send, call }) {
  if (!GATED_TYPES.has(action.type)) return action;
  const result = await checkSubmitChannel(call, action.chatId);
  if (result === "member") {
    if (action.type !== "channel-recheck") return action;
    return { ...action, type: action.code ? "confirm-submit" : "prompt-submit" };
  }
  const language = (await profiles.get(action.chatId)).language || "en";
  const msg = (key, params) => tr(language, key, params);
  const channel = "@" + SUBMIT_CHANNEL_USERNAME;
  let text = escapeHtml(msg(result === "error" ? "channelGateError" : "channelGate", { channel }));
  if (action.code)
    text += "\n\n" + escapeHtml(msg("channelGateCodeKept", { code: action.code }));
  await send(action.chatId, text, gateButtons(msg, action.code));
  return null;
}
