import { tr } from "./i18n.mjs";
import { SITE, codeUrl, escapeHtml } from "./html.mjs";
import { SUBMIT_CHANNEL_URL } from "./channel-gate.mjs";

const MAX_ITEMS = 12;

function linkedCode(code) {
  return '<b><a href="' + escapeHtml(codeUrl(code)) + '">' + escapeHtml(code) + "</a></b>";
}

export function notificationView(language, headline, items) {
  const visible = items.slice(0, MAX_ITEMS);
  const more = items.length - visible.length;
  const title = "<b>" + escapeHtml(headline) + "</b>";
  const note = "<i>" + escapeHtml(tr(language, "notifyDisclaimer")) + "</i>";

  const hint = "<i>" + escapeHtml(tr(language, "notifyActionHint")) + "</i>";

  const hasDetails = visible.some(item => item.detail);
  const cols = visible.length === 2 || visible.length === 4 ? 2 : 3;
  const bodyLines = [];
  if (hasDetails) {
    for (const { code, detail } of visible) {
      bodyLines.push("• " + linkedCode(code) + (detail ? " — " + escapeHtml(detail) : ""));
    }
  } else {
    for (let i = 0; i < visible.length; i += cols) {
      const group = visible.slice(i, i + cols);
      bodyLines.push(group.map(({ code }) => linkedCode(code)).join("  ·  "));
    }
  }

  const keyboard = [];
  for (let i = 0; i < visible.length; i += cols) {
    keyboard.push(visible.slice(i, i + cols).map(({ code }) => ({
      text: code,
      copy_text: { text: code }
    })));
  }
  if (visible.length > 0) {
    keyboard.push([{
      text: tr(language, "browseAll") + (more > 0 ? " (+" + more + ")" : ""),
      url: SITE + "/#codes"
    }]);
    keyboard.push([{
      text: tr(language, "joinChannel"),
      url: SUBMIT_CHANNEL_URL
    }]);
  }

  return {
    text: [title, "", ...bodyLines, ...(visible.length ? ["", hint, note] : ["", note])].join("\n"),
    reply_markup: { inline_keyboard: keyboard }
  };
}

export function notificationTransport(call) {
  const payload=(text,view)=>({
    text,parse_mode:"HTML",disable_web_page_preview:true,reply_markup:view.reply_markup
  });
  return {
    send:(chat_id,text,view)=>call("sendMessage",{chat_id,...payload(text,view)}),
    edit:(chat_id,message_id,text,view)=>call("editMessageText",{chat_id,message_id,...payload(text,view)})
  };
}
