/* Localized Telegram keyboards; callback values remain stable across languages. */
import { LOCALES, MENU_KEYS, ENTRY_MENU_KEYS, ROLE_MENU_KEYS, menuText, tr } from "./i18n.mjs";
import { codeUrl, escapeHtml } from "./html.mjs";
export const MENU = MENU_KEYS.map(row=>row.map(key=>menuText("en",key)));
export function replyKeyboard(language="en",role="legacy") {
  const layout=role===null?ENTRY_MENU_KEYS:ROLE_MENU_KEYS[role]||MENU_KEYS;
  return {
    keyboard:layout.map(row=>row.map(key=>menuText(language,key))),
    resize_keyboard:true,
    is_persistent:true,
    one_time_keyboard:false,
    input_field_placeholder:tr(language,"placeholder")
  };
}
export const REPLY_KEYBOARD=replyKeyboard("en");
const actions=new Map();
for(const lang of LOCALES){
  for(const row of [...MENU_KEYS,...ENTRY_MENU_KEYS,
    ...ROLE_MENU_KEYS.seeker,...ROLE_MENU_KEYS.contributor]){
    for(const key of row) {
      const type={
        browse:"browse",newest:"newest",search:"prompt-search",
        submit:"prompt-submit",mine:"my-codes",report:"prompt-report",
        notifications:"notifications",watchlist:"watchlist",settings:"settings",
        need:"need-code",status:"prompt-status",roleSwitch:"choose-role",
        roleSeeker:"set-role-seeker",roleContributor:"set-role-contributor",
        languageButton:"choose-language",refresh:"refresh"
      }[key];
      actions.set(menuText(lang,key),type);
    }
  }
  // Telegram clients can keep a previously sent custom keyboard indefinitely.
  // Removed shortcuts remain accepted, but are no longer shown as duplicate keys.
  for(const [key,type] of [
    ["refresh","refresh"],["need","need-code"],["notifications","notifications"],
    ["report","prompt-report"],["roleSwitch","choose-role"]
  ])actions.set(menuText(lang,key),type);
}
export function menuChoice(text) { return actions.get(text)||null; }
export function codeButtons(code,language="en") {
  return [
    [{text:tr(language,"copy",{code}),copy_text:{text:code},style:"primary"},
     {text:tr(language,"openOnWeb"),url:codeUrl(code)}],
    [{text:tr(language,"worked"),data:"t:pick:"+code+":worked",style:"success"},
     {text:tr(language,"failed"),data:"t:pick:"+code+":failed",style:"danger"}],
    [{text:tr(language,"watch"),data:"t:watch:"+code},
     {text:menuText(language,"refresh"),data:"t:refresh-code:"+code}],
    [{text:tr(language,"backList"),data:"t:back-list"},
     {text:tr(language,"backMenu"),data:"t:home"}]
  ];
}
export function codeDescription(entry,language="en") {
  const code=entry.code;
  if(!/^[A-Z0-9]{6}$/.test(code))throw Error("Invalid published code");
  const status=entry.status==="reported-working"?"statusWorking":
    entry.status==="reported-not-working"?"statusFailed":"statusUnverified";
  const count=entry.remaining===null||entry.remaining===undefined
    ? tr(language,"cardUnknown")
    : entry.basis==="default" && entry.remaining===30 && !entry.usageReportedAt
      ? tr(language,"listDefaultCount")
      : tr(language,"cardRemaining",{count:entry.remaining,date:entry.usageReportedAt});
  const meta=[
    "• "+escapeHtml(tr(language,"statusLabel"))+" "+escapeHtml(tr(language,status)),
    "• "+escapeHtml(tr(language,"platformLabel"))+" "+escapeHtml(entry.platform||"GitHub"),
    ...(entry.submittedBy?["• "+escapeHtml(tr(language,"contributorLabel"))+" "+escapeHtml(entry.submittedBy)]:[]),
    ...(entry.addedAt?["• "+escapeHtml(tr(language,"addedLabel"))+" "+escapeHtml(entry.addedAt)]:[]),
    "• "+escapeHtml(tr(language,"remainingLabel"))+" "+escapeHtml(count)
  ];
  return "🎟 <b>"+escapeHtml(tr(language,"detailTitle"))+"</b> · <code>"+escapeHtml(code)+"</code>\n\n"+
    meta.join("\n")+"\n\n<i>"+escapeHtml(tr(language,"cardDisclaimer"))+"</i>";
}
