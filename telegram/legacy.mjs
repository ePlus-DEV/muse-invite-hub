/* Shared localized command responses for OCI and Cloudflare Workers.
 * Commands and callback values remain stable; public GitHub writes still need consent.
 */
import { formatCodeStatus } from "./bot.mjs";
import { mutateProfile } from "./profiles.mjs";
import { tr } from "./i18n.mjs";
import { SITE, codeUrl, escapeHtml, formatResourceLink } from "./html.mjs";

const ISSUE=/^https:\/\/github\.com\/ePlus-DEV\/muse-invite-hub\/issues\/[1-9]\d*$/;

export async function handleLegacy({action,profiles,send,complete,services,githubToken,allowWrite}) {
  const {chatId,type,code,result,updateId}=action;
  const language=(await profiles.get(chatId)).language||"en";
  const msg=(key,params)=>tr(language,key,params);
  switch(type) {
    case "private-only":
      return send(chatId,escapeHtml(msg("privateOnly")));
    case "codes": {
      const latest=await services.listRecentCodes();
      return send(chatId,latest.length
        ? "🎟 <b>"+escapeHtml(msg("browseHeading"))+"</b>\n\n"+
            latest.map(x=>"• "+formatResourceLink(codeUrl(x),x)).join("\n")
        : escapeHtml(msg("emptyCodes")),[[{text:msg("browseAll"),url:SITE+"/#codes"}]]);
    }
    case "status": {
      const entry=await services.getCodeStatus(code,githubToken);
      const actionRow=entry.kind==="listed"
        ? [{text:msg("copy",{code}),copy_text:{text:code},style:"primary"},
           {text:msg("openOnWeb"),url:entry.url||codeUrl(code)}]
        : [{text:msg(["pending","closed"].includes(entry.kind)?"viewIssue":"openDirectory"),url:entry.url||SITE+"/#codes"}];
      return send(chatId,formatCodeStatus(code,entry,language),[
        actionRow,
        [{text:msg("backList"),data:"t:back-list"},
         {text:msg("backMenu"),data:"t:home"}]
      ]);
    }
    case "usage-code":return send(chatId,escapeHtml(msg("usageCode")));
    case "usage-status":return send(chatId,escapeHtml(msg("usageStatus")));
    case "privacy":return send(chatId,escapeHtml(msg("privacy")));
    case "count":return send(chatId,escapeHtml(msg("count")),[
      [{text:msg("openDirectory"),url:SITE+"/#codes"}]
    ]);
    case "usage-submit":return send(chatId,escapeHtml(msg("usageSubmit")));
    case "usage-report":return send(chatId,escapeHtml(msg("usageReport")));
    case "confirm-submit":
      if(!action.telegramUsername)return send(chatId,escapeHtml(msg("submitNeedsUsername")));
      return send(chatId,escapeHtml(msg("confirmSubmit",{code,user:"@"+action.telegramUsername})),[
        [{text:msg("confirmSubmission"),data:"t:submit:"+code,style:"primary"}],
        [{text:msg("cancel"),data:"t:cancel"},
         {text:msg("backMenu"),data:"t:home"}]
      ]);
    case "confirm-report":
      return send(chatId,escapeHtml(msg("confirmReport",{
        code,outcome:msg(result==="worked"?"worked":"failed")
      })),[
        [{text:msg("confirmReportButton"),data:"t:report:"+code+":"+result,style:"primary"}],
        [{text:msg("cancel"),data:"t:cancel"},
         {text:msg("backMenu"),data:"t:home"}]
      ]);
    case "cancel":return complete(escapeHtml(msg("cancelled")));
    case "submit": {
      if(!action.telegramUsername)return complete(escapeHtml(msg("submitNeedsUsername")));
      if(!await allowWrite(chatId,code))return complete(escapeHtml(msg("rateSubmit")));
      const outcome=await services.submitNewCode(code,updateId,githubToken,action.telegramUsername);
      if(outcome.kind==="submitted"&&ISSUE.test(outcome.url||"")){
        await mutateProfile(profiles,chatId,p=>{
          if(!p.submitted.some(x=>x.code===code))p.submitted.push({code,url:outcome.url});
          p.submitted=p.submitted.slice(-50);
          return p;
        });
      }
      const key={
        listed:"submitListed",pending:"submitPending",closed:"submitClosed",submitted:"submitSubmitted"
      }[outcome.kind]||"submitOther";
      return complete(escapeHtml(msg(key))+(outcome.url?"\n\n"+formatResourceLink(outcome.url,msg("openOnWeb")):""));
    }
    case "report": {
      if(!await allowWrite(chatId,code))return complete(escapeHtml(msg("rateReport")));
      const outcome=await services.submitFeedback(code,result,updateId,githubToken);
      const key={
        unknown:"reportUnknown",unmapped:"reportUnmapped",
        "already-reported":"reportDuplicate",reported:"reportSubmitted"
      }[outcome.kind]||"reportOther";
      return complete(escapeHtml(msg(key))+(outcome.url?"\n\n"+formatResourceLink(outcome.url,msg("openOnWeb")):""));
    }
  }
}
