/* Trusted post-Pages notifications. Chat IDs exist only in private server/D1 storage.
 * A signed Pages event never establishes Muse validity or code ownership.
 */
import { notificationView } from "./notification-view.mjs";
import { runChannelDigest } from "./channel-digest.mjs";
import { tr } from "./i18n.mjs";
import { notificationSettings } from "./profiles.mjs";
export const NOTIFY_PATH="/telegram/notify";
const CODE=/^[A-Z0-9]{6}$/;
const SHA=/^[a-f0-9]{40}$/;
const MAX_BYTES=4096;
function hex(bytes){return Array.from(bytes,v=>v.toString(16).padStart(2,"0")).join("");}
export async function hmacSignature(secret,timestamp,body) {
  if(typeof secret!=="string"||secret.length<24)throw Error("Missing private notification secret");
  const enc=new TextEncoder();
  const key=await crypto.subtle.importKey("raw",enc.encode(secret),
    {name:"HMAC",hash:"SHA-256"},false,["sign"]);
  return hex(new Uint8Array(await crypto.subtle.sign("HMAC",key,
    enc.encode(String(timestamp)+"."+body))));
}
function sameHex(a,b) {
  if(!/^[0-9a-f]{64}$/.test(a||"")||!/^[0-9a-f]{64}$/.test(b||""))return false;
  const one=Uint8Array.from(a.match(/../g),h=>parseInt(h,16));
  const two=Uint8Array.from(b.match(/../g),h=>parseInt(h,16));
  let different=0;
  for(let i=0;i<one.length;i++)different|=one[i]^two[i];
  return different===0;
}
export async function parseSignedEvent(request,secret,now=Date.now()) {
  if(request.method!=="POST"||!secret)return null;
  const raw=await request.text();
  if(new TextEncoder().encode(raw).length>MAX_BYTES)return null;
  const ts=request.headers.get("x-muse-notify-timestamp");
  const signature=request.headers.get("x-muse-notify-signature");
  if(!/^\d{13}$/.test(ts||"")||Math.abs(now-Number(ts))>300000)return null;
  const expected=await hmacSignature(secret,ts,raw);
  if(!sameHex(signature?.replace(/^sha256=/,""),expected))return null;
  let input;
  try {input=JSON.parse(raw);}catch{return null;}
  if(input?.event!=="pages-published"||typeof input.sha!=="string"||!SHA.test(input.sha)||
     (input.cursor!==null&&input.cursor!==undefined&&
      (typeof input.cursor!=="string"||input.cursor.length>512)))return null;
  return {sha:input.sha,cursor:input.cursor||undefined};
}
// Existing baselines are arrays of bare codes. Keep accepting them and
// initialize quota snapshots silently on the first upgraded publication.
const QUOTA=/^Q:([A-Z0-9]{6}):([0-9]|[12][0-9]|30):(\d{4}-\d{2}-\d{2}):([0-9]+)$/;
function validDate(value) {
  return typeof value==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
    Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
}
export function isNotificationKey(value){
  if(typeof value!=="string")return false;
  const q=QUOTA.exec(value);
  return CODE.test(value)||!!(q&&validDate(q[3])&&/^(0|[1-9]\d{0,3})$/.test(q[4]));
}
function quotaKey(row){
  const {reportedRemaining,reportedCapacity,reportedUses,usageReportedAt,quotaUpdateCount}=row;
  const full=reportedCapacity!==undefined||reportedUses!==undefined;
  if(!full&&reportedRemaining===undefined&&usageReportedAt===undefined&&quotaUpdateCount===undefined)return null;
  const valid=v=>Number.isSafeInteger(v)&&v>=0&&v<=30;
  const countsOK=full
    ? reportedRemaining===undefined&&valid(reportedCapacity)&&reportedCapacity>0&&
      valid(reportedUses)&&reportedUses<=reportedCapacity
    : valid(reportedRemaining);
  if(!countsOK||!validDate(usageReportedAt)||(quotaUpdateCount!==undefined&&
    (!Number.isSafeInteger(quotaUpdateCount)||quotaUpdateCount<1||quotaUpdateCount>9999)))
    throw Error("Invalid published quota");
  const remaining=full?reportedCapacity-reportedUses:reportedRemaining;
  return "Q:"+row.code+":"+remaining+":"+usageReportedAt+":"+(quotaUpdateCount??0);
}
function normalizeCatalog(catalog) {
  if(!Array.isArray(catalog))throw Error("Invalid published catalog");
  const codes=catalog.map(row=>row?.code);
  if(codes.some(code=>typeof code!=="string"||!CODE.test(code))||
     new Set(codes).size!==codes.length)throw Error("Invalid/duplicate published code");
  return [...catalog].sort((a,b)=>String(b.addedAt||"").localeCompare(String(a.addedAt||"")) ||
    (b.feedbackIssueNumber||0)-(a.feedbackIssueNumber||0)).map(row=>quotaKey(row)||"U:"+row.code);
}
const UNKNOWN=/^U:([A-Z0-9]{6})$/;
const codeOf=key=>QUOTA.exec(key)?.[1]||UNKNOWN.exec(key)?.[1]||key;
function validateKeys(keys,legacy=false) {
  const seen=new Set();
  if(!Array.isArray(keys))throw Error("Invalid notification state");
  for(const key of keys) {
    const valid=typeof key==="string"&&(UNKNOWN.test(key)||
      (isNotificationKey(key)&&(legacy||!CODE.test(key))));
    if(!valid||seen.has(codeOf(key)))throw Error("Invalid or duplicate notification key");
    seen.add(codeOf(key));
  }
}
function notice(profile,keys) {
  const settings=notificationSettings(profile);
  if(!settings.enabled)return null;
  const personal=key=>settings.personal&&profile.submitted?.some(x=>x.code===key);
  const watched=key=>profile.watching?.includes(key);
  const relevant=keys.filter(key=>QUOTA.test(key)
    ?settings.quota&&watched(codeOf(key))
    :profile.subscribed===true||personal(key)||(settings.watched&&watched(key)));
  if(!relevant.length)return null;
  const language=profile.language||"en";
  const count=relevant.length;
  const hasQuota=relevant.some(key=>QUOTA.test(key));
  const hasPersonal=relevant.some(personal);
  const hasWatched=settings.watched&&relevant.some(watched);
  const headlineKey=hasQuota
    ? (count>1?"notifyQuotaHeadlineMany":"notifyQuotaHeadline")
    : hasPersonal?"notifyPersonal"
    : hasWatched?"notifyWatched"
    : (count>1?"notifyNewMany":"notifyNew");
  const headline=tr(language,headlineKey,{count});
  const view=notificationView(language,headline,relevant.map(key=>{
    const q=QUOTA.exec(key);
    return {code:codeOf(key),detail:q?tr(language,"notifyQuotaRemaining",{count:q[2]})+" ("+q[3]+")":""};
  }));
  return {codes:relevant,...view};
}
function recipientUnavailable(error){
  // Only recipient-specific permanent failures, not generic auth errors,
  // rate limits, network failures or other Telegram API failures.
  const message=String(error?.message||"");
  return /bot was blocked by the user|user is deactivated|bot can.t initiate conversation with a user|chat not found/i.test(message)&&
    (error?.status===403||error?.status===400||/\b(?:403|400)\b|Forbidden:|Bad Request:/i.test(message));
}
// Edit a recent notification instead of generating a new chat bubble for
// every separate Pages deployment. Fixed window (not sliding) so subsequent
// codes eventually produce a fresh Telegram push as expected.
export const DIGEST_WINDOW_MS=30*60*1000;
const MAX_DIGEST_CODES=25;
const EDIT_FALLBACK=/message to edit not found|message can't be edited|message identifier is not specified|message_id_invalid/i;
const NOT_MODIFIED=/message is not modified/i;

function mergedDigest(profile,prior,due,now,edit) {
  if(typeof edit!=="function"||!Number.isSafeInteger(prior?.messageId)||
     prior.messageId<=0||!Number.isSafeInteger(prior.at)||now<prior.at||
     now-prior.at>=notificationSettings(profile).minutes*60*1000||
     !Array.isArray(prior.codes)||!prior.codes.length)return null;

  // Keep the latest quota revision per invite. Render newest first even
  // when the history rolls over, without starting another push window.
  const latest=new Map();
  for(const key of [...prior.codes,...[...due].reverse()]) {
    latest.delete(codeOf(key));
    latest.set(codeOf(key),key);
  }
  return notice(profile,[...latest.values()].reverse());
}

/* State optionally supports getDigest(chatId) and setDigest(chatId,digest).
 * Adapter send returns Telegram Message {message_id}; edit returns the result
 * from editMessageText. Missing digest support retains old send-once behavior.
 * One profile gets at most one action per Pages event and all new codes retain
 * per-chat, per-code markers. Partial delivery is retryable after failures.
 */
export async function publishNotifications({event,state,catalog,send,edit,now=Date.now(),logger=()=>{}}) {
  const resume=event.cursor && state.loadSnapshot;
  const current=resume ? await state.loadSnapshot(event.sha,event.cursor) : normalizeCatalog(await catalog());
  if(resume)validateKeys(current);
  const previous=await state.getBaseline();
  if(previous===null){
    if(resume)throw Error("Missing notification baseline");
    await state.setBaseline(current);
    return {initialized:true,sent:0,complete:true};
  }
  validateKeys(previous,true);
  if(previous.length&&!current.length)throw Error("Empty notification catalog");
  const old=new Map(previous.map(key=>[codeOf(key),key]));
  const newCodes=current.flatMap(key=>{
    const code=codeOf(key),prior=old.get(code);
    if(!prior)return [code]; // first listing, not a quota change
    if(QUOTA.test(key)&&(UNKNOWN.test(prior)||
      (QUOTA.test(prior)&&QUOTA.exec(key)[2]!==QUOTA.exec(prior)[2])))return [key];
    return [];
  });
  if(!newCodes.length){
    // A held channel digest flushes on any later publication event, even
    // one with no new listings, once its cadence window has passed.
    const channel=await runChannelDigest({state,send,now,logger,totalListed:current.length});
    if(JSON.stringify(current)!==JSON.stringify(previous))await state.setBaseline(current);
    return {sent:0,complete:true,...(channel?{channel}:{})};
  }
  // Keep each Worker request short: Telegram API/D1 latency can trigger 503
  // when a single request attempts too many subscribers.
  // Skip empty pages in one request without increasing the send budget.
  // Stop at the first matching page so retries replay exactly that page range.
  let cursor=event.cursor;
  const recipients=[];
  for(let i=0;i<(state.maxProfilePages ?? 1);i++){
    const page=await state.listProfiles(cursor,state.pageSize ?? 5);
    for(const {chatId,profile} of page.profiles){
      const info=notice(profile,newCodes);
      if(info)recipients.push({chatId,profile,info});
    }
    cursor=page.cursor;
    if(recipients.length || !cursor)break;
  }
  if(cursor && !event.cursor && state.saveSnapshot)await state.saveSnapshot(event.sha,current);
  let sent=0;
  for(const {chatId,profile,info} of recipients) {
    const lease=await state.acquireDelivery?.(chatId);
    try{
      const due=state.pendingCodes ? await state.pendingCodes(chatId,info.codes,lease) : [];
      if(!state.pendingCodes)for(const code of info.codes){
        if(!await state.wasSent(chatId,code))due.push(code);
      }
      if(!due.length)continue;
      const relevant=notice(profile,due);
      if(!relevant)continue;
      const prior=typeof state.getDigest==="function"
        ? await state.getDigest(chatId):null;
      const digestView=mergedDigest(profile,prior,due,now,edit);
      let edited=false, messageId=null, codes=[...due].reverse(), at=now;
      if(digestView) {
        try {
          await edit(chatId,prior.messageId,digestView.text,digestView);
          edited=true;
        } catch(error) {
          if(NOT_MODIFIED.test(String(error.message||"")))edited=true;
          else if(!EDIT_FALLBACK.test(String(error.message||"")))throw error;
        }
        if(edited) {
          messageId=prior.messageId;codes=[...digestView.codes].reverse();at=prior.at;
        }
      }
      if(!edited) {
        // An obsolete/deleted notification is not fatal: a new notification
        // still delivers every due code instead of silently skipping them.
        const result=await send(chatId,relevant.text,relevant);
        if(Number.isSafeInteger(result?.message_id)&&result.message_id>0)
          messageId=result.message_id;
      }
      // Bound the editable history only. Delivery markers cover the entire batch.
      const digest={messageId,codes:codes.slice(-MAX_DIGEST_CODES),at};
      if(state.markDelivered)await state.markDelivered(chatId,due,digest,lease);
      else {
        if(messageId&&state.setDigest)await state.setDigest(chatId,digest);
        for(const code of due)await state.markSent(chatId,code);
      }
      sent++;
    }catch(error) {
      // Do not log Telegram identity. An aborted send can be retried.
      if(recipientUnavailable(error)){
        logger("Notification skipped: recipient unavailable.");
        continue;
      }
      logger("Notification delivery failed.");
      throw error;
    }finally{
      if(lease)await state.releaseDelivery(lease);
    }
  }
  if(cursor)return {sent,complete:false,nextCursor:cursor};
  // Channel digest runs once, after the last subscriber page: first
  // listings only (bare codes), never quota updates. A channel send
  // failure keeps codes pending and does not fail this request.
  const channel=await runChannelDigest({state,send,now,logger,totalListed:current.length,
    newCodes:newCodes.filter(code=>CODE.test(code))});
  await state.setBaseline(current);
  return {sent,complete:true,...(channel?{channel}:{})};
}

export async function notificationResponse(request,{secret,state,catalog,send,edit,logger}) {
  if(typeof secret!=="string"||secret.length<24)return new Response("notifications not configured",{status:503});
  const event=await parseSignedEvent(request,secret);
  if(!event)return new Response("forbidden",{status:403});
  // Only expose fixed diagnostic labels to the authenticated Pages caller.
  // D1/Telegram errors can contain private chat IDs or request URLs.
  let stage="catalog";
  const track=(label,fn)=>fn && (async (...args)=>{
    try { return await fn(...args); }
    catch(error){ stage=label; throw error; }
  });
  const tracked=new Proxy(state,{get(target,key){
    const fn=target[key];
    return typeof fn==="function"?track("state-"+String(key),fn.bind(target)):fn;
  }});
  try {
    const result=await publishNotifications({event,state:tracked,catalog:track("catalog",catalog),
      send:track("send",send),edit:track("edit",edit),logger});
    return new Response(JSON.stringify(result),{
      status:200,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}
    });
  }catch(error){
    const message=String(error?.message||"")+" "+String(error?.cause?.message||"");
    const reason=/SQLITE_FULL|exceeded maximum (?:db|database) size|account storage limit|database or disk is full|database (?:size|storage) limit|storage capacity/i.test(message)?"storage":
      /daily (?:row )?(?:read |write )?(?:quota|limit)|quota exceeded/i.test(message)?"limit":
      /SQLITE_BUSY|overload|locked|timeout/i.test(message)?"busy":
      /SQLITE_CONSTRAINT|constraint failed/i.test(message)?"constraint":
      error?.message==="D1_LARGE_SNAPSHOT"?"large":
      /D1_ERROR|D1_EXEC_ERROR/i.test(message)?"database":
      /busy|lease expired/i.test(message)?"lease":
      /Invalid|duplicate|Empty/.test(message)?"invalid":"failure";
    logger?.("Notification reconciliation failed: "+stage+" "+reason);
    return new Response("retry",{status:503,headers:{"X-Muse-Notify-Error":stage+":"+reason}});
  }
}
