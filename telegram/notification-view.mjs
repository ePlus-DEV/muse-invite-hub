import { tr } from "./i18n.mjs";
import { SITE, codeUrl, escapeHtml } from "./html.mjs";

const MAX_ITEMS = 12;

export function notificationView(language, headline, items) {
  const visible = items.slice(0, MAX_ITEMS);
  const more = items.length - visible.length;
  const title = "<b>" + escapeHtml(headline) + "</b>";
  const note = "<i>" + escapeHtml(tr(language, "notifyDisclaimer")) + "</i>";

  if (visible.length === 1) {
    const [{ code, detail }] = visible;
    const body = ["<code>" + escapeHtml(code) + "</code>"];
    if (detail) body.push(escapeHtml(detail));
    return {
      text: [title, "", ...body, "", note].join("\n"),
      reply_markup: {
        inline_keyboard: [[
          { text: tr(language, "copy", { code }), copy_text: { text: code }, style: "primary" },
          { text: tr(language, "details"), url: codeUrl(code) }
        ]]
      }
    };
  }

  const hasDetails = visible.some(item => item.detail);
  const cols = visible.length === 2 || visible.length === 4 ? 2 : 3;
  const bodyLines = [];
  if (hasDetails) {
    for (const { code, detail } of visible) {
      const linked = '<b><a href="' + escapeHtml(codeUrl(code)) + '">' + escapeHtml(code) + "</a></b>";
      bodyLines.push("• " + linked + (detail ? " — " + escapeHtml(detail) : ""));
    }
  } else {
    for (let i = 0; i < visible.length; i += cols) {
      const group = visible.slice(i, i + cols);
      bodyLines.push(group.map(({ code }) =>
        '<b><a href="' + escapeHtml(codeUrl(code)) + '">' + escapeHtml(code) + "</a></b>"
      ).join("  ·  "));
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
  }

  const hint = visible.length > 0 ? "<i>" + escapeHtml(tr(language, "notifyActionHint")) + "</i>" : null;
  return {
    text: [title, "", ...bodyLines, ...(hint ? ["", hint, note] : ["", note])].join("\n"),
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
