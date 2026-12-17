/* GitHub is the only review queue; Telegram identity never becomes code ownership. */
import { CODE_PATTERN, TELEGRAM_USERNAME } from "./bot.mjs";

const REPO="ePlus-DEV/muse-invite-hub";
const API="https://api.github.com/repos/"+REPO+"/";
const SITE="https://muse.eplus.dev";
// Read-only bot mirrors the catalog's 30-slot per-code maximum.
const MAX_INVITES_PER_CODE=30;
const submissionLocks=new Map();

async function request(url, options={}) {
  const response=await fetch(url,{
    ...options,
    headers:{"Accept":"application/vnd.github+json","User-Agent":"muse-invite-hub-telegram",...options.headers},
    signal:AbortSignal.timeout(12000)
  });
  if(!response.ok)throw Error("Upstream API HTTP "+response.status);
  return response.json();
}
async function github(path,token,method="GET",body) {
  if(!token)throw Error("GitHub Issues credential is not configured");
  return request(API+path,{
    method,
    headers:{
      Authorization:"Bearer "+token,
      "X-GitHub-Api-Version":"2022-11-28",
      ...(body===undefined?{}:{"Content-Type":"application/json"})
    },
    ...(body===undefined?{}:{body:JSON.stringify(body)})
  });
}
export async function rawPublishedCatalog() {
  const data=await request(SITE+"/data/invites.json");
  if(!Array.isArray(data))throw Error("Invalid published catalog");
  // Reconciliation must see malformed rows to reject an incomplete snapshot.
  return data;
}
export async function publishedCatalog() {
  const data=await rawPublishedCatalog();
  return data.filter(row=>row&&CODE_PATTERN.test(row.code||""));
}
export async function listRecentCodes() {
  const catalog=await publishedCatalog();
  return [...catalog].sort((a,b)=>Number(b.featured===true)-Number(a.featured===true)||
    String(b.addedAt||"").localeCompare(String(a.addedAt||""))).slice(0,6)
    .map(entry=>entry.code);
}

export async function browseCodes({query="",newest=false,limit=5,offset=0}={}) {
  const catalog=await publishedCatalog();
  const needle=String(query).trim().toLowerCase().slice(0,80);
  return catalog.filter(row=>!needle||
    row.code.toLowerCase().includes(needle)||
    String(row.submittedBy||"").toLowerCase().includes(needle))
    .sort((a,b)=>newest
      ? String(b.addedAt||"").localeCompare(String(a.addedAt||""))
      : Number(b.featured===true)-Number(a.featured===true)||
        String(b.addedAt||"").localeCompare(String(a.addedAt||"")))
    .slice(Math.min(500,Math.max(0,Number.isSafeInteger(offset)?offset:0)),
      Math.min(500,Math.max(0,Number.isSafeInteger(offset)?offset:0))+
      Math.min(50,Math.max(1,Number.isSafeInteger(limit)?limit:5)))
    .map(row=>{
      const dated=/^\d{4}-\d{2}-\d{2}$/.test(row.usageReportedAt||"");
      const remaining=Number.isSafeInteger(row.reportedRemaining)&&row.reportedRemaining>=0&&row.reportedRemaining<=MAX_INVITES_PER_CODE
        ? row.reportedRemaining
        : Number.isSafeInteger(row.reportedCapacity)&&Number.isSafeInteger(row.reportedUses)&&
          row.reportedCapacity>=row.reportedUses&&row.reportedCapacity<=MAX_INVITES_PER_CODE&&row.reportedCapacity>0&&row.reportedUses>=0
          ? row.reportedCapacity-row.reportedUses : null;
      // Public, already validated catalog metadata only. Never assume live availability.
      let platform="GitHub";
      if(typeof row.sourceUrl==="string"){
        try {
          const host=new URL(row.sourceUrl).hostname.toLowerCase();
          if(["threads.com","www.threads.com","threads.net","www.threads.net"].includes(host))platform="Threads";
          else if(["x.com","www.x.com","twitter.com","www.twitter.com"].includes(host))platform="X";
          else if(["facebook.com","www.facebook.com","m.facebook.com","mbasic.facebook.com","web.facebook.com","fb.com","www.fb.com","fb.watch"].includes(host))platform="Facebook";
          else if(["t.me","www.t.me"].includes(host))platform="Telegram";
        } catch { /* Ignore malformed catalog provenance. */ }
      }
      const policy=row.quotaDisplay;
      const hasDefault=policy?.basis==="default" && policy.capacity===MAX_INVITES_PER_CODE &&
        policy.remaining===MAX_INVITES_PER_CODE && policy.reportedAt===null;
      return {code:row.code,status:row.status,
        remaining:dated?remaining:hasDefault?MAX_INVITES_PER_CODE:null,
        basis:dated?"reported":hasDefault?"default":"unknown",
        usageReportedAt:dated?row.usageReportedAt:null,platform,
        submittedBy:typeof row.submittedBy==="string"?row.submittedBy.slice(0,80):
          platform==="Telegram"?new URL(row.sourceUrl).pathname.split("/")[1]||null:null,
        addedAt:/^\d{4}-\d{2}-\d{2}$/.test(row.addedAt||"")?row.addedAt:null};
    });
}

export async function getCodeStatus(code,token) {
  if(!CODE_PATTERN.test(code))throw Error("Invalid public invite code");
  const entry=(await publishedCatalog()).find(item=>item.code===code);
  if(entry) {
    const dated=typeof entry.usageReportedAt==="string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(entry.usageReportedAt);
    const explicit=Number.isSafeInteger(entry.reportedRemaining)&&entry.reportedRemaining>=0&&entry.reportedRemaining<=MAX_INVITES_PER_CODE
      ? entry.reportedRemaining : null;
    const calculated=Number.isSafeInteger(entry.reportedCapacity)&&
      Number.isSafeInteger(entry.reportedUses)&&entry.reportedCapacity>=entry.reportedUses&&
      entry.reportedUses>=0&&entry.reportedCapacity>0&&entry.reportedCapacity<=MAX_INVITES_PER_CODE ? entry.reportedCapacity-entry.reportedUses : null;
    const policy=entry.quotaDisplay;
    const hasDefault=policy?.basis==="default" &&
      policy.capacity===MAX_INVITES_PER_CODE &&
      policy.remaining===MAX_INVITES_PER_CODE && policy.reportedAt===null;
    return {kind:"listed",status:entry.status,
      reportedRemaining:dated?(explicit??calculated):null,
      policyDefaultRemaining:hasDefault?MAX_INVITES_PER_CODE:null,
      usageReportedAt:dated?entry.usageReportedAt:null,
      url:SITE+"/codes/"+encodeURIComponent(code)+"/"};
  }
  // Read-only lookup: a failed Issue scan (upstream GitHub error, bad
  // credential) must degrade to "unavailable" instead of throwing. Throwing
  // here makes the webhook return 503, Telegram retries the same update
  // forever and every later update queues behind it (2026-11-17 outage).
  // Write paths keep failing closed inside findExistingTelegramSubmission.
  let issue;
  try {
    issue=await findExistingTelegramSubmission(code,token);
  } catch {
    return {kind:"unavailable",url:SITE+"/#codes"};
  }
  if(issue)return {kind:issue.state==="open"?"pending":"closed",url:issue.html_url};
  return {kind:"unknown",url:SITE+"/#codes"};
}

export function submissionContainsCode(issue,code) {
  if(issue?.pull_request)return false;
  const body=String(issue?.body||"");
  const title=String(issue?.title||"");
  if(/^\[(?:Count update|Code feedback)\]/i.test(title))return false;
  const canonical=/<!-- (?:muse-code-feedback-thread:\s*|muse-code-feedback-root:)([A-Z0-9]{6})\s*-->/.exec(body)?.[1];
  if(canonical===code)return true;
  if((title==="[Telegram submission] "+code||title==="[Invite] "+code)&&
      body.includes("<!-- muse-telegram-submission:"+code+" -->"))return true;
  if(!/^### Code source[ \t]*\r?$/m.test(body)||!/^### Contributor checklist[ \t]*\r?$/m.test(body))return false;
  const heading=/^### Invite code[ \t]*\r?$/m.exec(body);
  if(!heading)return false;
  const rest=body.slice(heading.index+heading[0].length).replace(/^\r?\n/,"");
  const next=rest.search(/^### /m);
  const value=(next<0?rest:rest.slice(0,next)).trim();
  const tokens=value.toUpperCase().split(/[\s,;，；]+/).filter(Boolean);
  if(tokens.length>=1&&tokens.length<=10&&tokens.every(x=>CODE_PATTERN.test(x))&&new Set(tokens).size===tokens.length)
    return tokens.includes(code);
  const labels=value.split(/\r?\n/).filter(line=>/^\s*(?:Invite\s+code|Code|C[oó]digo)\s*:/iu.test(line));
  return labels.length===1&&/^\s*(?:Invite\s+code|Code|C[oó]digo)\s*:\s*([A-Z0-9]{6})\s*$/iu.exec(labels[0])?.[1].toUpperCase()===code;
}
async function findExistingTelegramSubmission(code,token) {
  // GitHub's /issues collection includes PRs; skip those. Fail closed rather
  // than creating a duplicate when the repo grows beyond our scan budget.
  for(let page=1;page<=45;page++){
    const batch=await github("issues?state=all&per_page=100&page="+page,token);
    const match=batch.find(issue=>submissionContainsCode(issue,code));
    if(match)return match;
    if(batch.length<100)return null;
  }
  throw Error("Issue scan exceeded safe pagination limit");
}
export async function submitNewCode(code,updateId,token,username,registry) {
  if(typeof code!=="string"||!CODE_PATTERN.test(code)||!Number.isSafeInteger(updateId)||
      !TELEGRAM_USERNAME.test(username||""))throw Error("Invalid public contribution identity");
  // Serialize repeated submissions within this process.
  const previous=submissionLocks.get(code)||Promise.resolve();
  const work=previous.catch(()=>{}).then(()=>submitNewCodeUnlocked(code,token,username,registry));
  submissionLocks.set(code,work);
  try{return await work;}finally{
    if(submissionLocks.get(code)===work)submissionLocks.delete(code);
  }
}
async function submitNewCodeUnlocked(code,token,username,registry) {
  const existing=(await publishedCatalog()).find(item=>item.code===code);
  if(existing)return {kind:"listed",url:SITE+"/codes/"+encodeURIComponent(code)+"/"};
  let previous;
  if(registry){
    const {rows,time}=await registry({action:"read",codes:[code]});
    previous=rows[0];
    // A released row may still reference a deleted Issue. Never dereference
    // that stale pointer. The normal GitHub history scan still runs below.
    if(previous?.issue&&!["withdrawn","rejected"].includes(previous.state)){
      const source=await github("issues/"+previous.issue,token);
      if(submissionContainsCode(source,code))
        return {kind:source.state==="open"?"pending":"closed",url:source.html_url};
    }
    if(previous&&(previous.expires>time||!["reserved","rejected","withdrawn"].includes(previous.state)))
      throw Error("Invite registry awaiting reconciliation");
  }
  const prior=await findExistingTelegramSubmission(code,token);
  if(prior)return {kind:prior.state==="open"?"pending":"closed",url:prior.html_url};
  // Reserve immediately before POST. Ambiguous network failures keep the
  // short lease, and every retry still checks GitHub for an accepted write.
  let reservation;
  if(registry){
    reservation=await registry({action:"write",rows:[{code,state:"reserved",issue:null,pr:null,
      version:previous?.version??null}]});
    if(!reservation.ok)throw Error("Concurrent invite submission");
  }
  // Use the same [Invite] Issue Form as other platforms. The internal Telegram
  // marker instructs the trusted planner to avoid GitHub-bot owner attribution
  // and to propose a Ready PR eligible for independent, trusted validation.
  const issue=await github("issues",token,"POST",{
    title:"[Invite] "+code,
    body:[
      "### Invite code",
      "",
      code,
      "",
      "### Code source",
      "",
      "Telegram (community code shared through bot)",
      "",
      "### Social post or profile URL (optional)",
      "",
      "_No response_",
      "",
      "### Public confirmation or context (optional)",
      "",
      "https://t.me/"+username,
      "",
      "### Remaining invites (optional; self-reported)",
      "",
      "_No response_",
      "",
      "### Notes (optional)",
      "",
      "Submitted via Telegram by @"+username+". Community report; public profile is not proof of code ownership, redemption or quota.",
      "",
      "### Contributor checklist",
      "",
      "- [x] I am authorized to share this code publicly; I understand this Issue is public.",
      "- [x] This code is not a password, 2FA code, session token or private credential.",
      "",
      "<!-- muse-telegram-submission:"+code+" -->",
    ].join("\n")
  });
  if(registry){
    // The public Issue already exists. A lost acknowledgment must not
    // turn a successful submission into a second POST.
    try {
      const result=await registry({action:"write",rows:[{code,state:"issue_open",
        issue:issue.number,pr:null,version:reservation.version}]});
      if(!result.ok)throw Error("Reservation changed");
    } catch { console.warn("Invite registry update deferred to lifecycle reconciliation"); }
  }
  return {kind:"submitted",url:issue.html_url};
}
async function containsCommentMarker(issueNo,marker,token) {
  for(let page=1;page<=20;page++){
    const batch=await github("issues/"+issueNo+"/comments?per_page=100&page="+page,token);
    if(batch.some(item=>item.body?.includes(marker)))return true;
    if(batch.length<100)return false;
  }
  throw Error("Comment scan exceeded safe pagination limit");
}
export async function submitFeedback(code,outcome,updateId,token) {
  if(!CODE_PATTERN.test(code)||!["worked","failed"].includes(outcome)||
      !Number.isSafeInteger(updateId))throw Error("Invalid public feedback");
  const existing=(await publishedCatalog()).find(item=>item.code===code);
  if(!existing)return {kind:"unknown",url:SITE+"/#codes"};
  const mapping=existing.feedbackIssueNumber;
  const number=Number.isSafeInteger(mapping)&&mapping>0 ? mapping : null;
  if(!number)return {kind:"unmapped",url:SITE+"/codes/"+encodeURIComponent(code)+"/"};
  const marker="<!-- muse-telegram-feedback-update:"+updateId+" -->";
  const url="https://github.com/"+REPO+"/issues/"+number;
  if(await containsCommentMarker(number,marker,token))return {kind:"already-reported",url};
  const line=outcome==="worked"?"Muse accepted my code":"Muse rejected or could not redeem my code";
  await github("issues/"+number+"/comments",token,"POST",{
    body:[
      marker,"Code: "+code,"Result: "+line,
      "Source: Telegram community report (anonymous; not verified)",
      "",
      "A user reported this result through Telegram. This bot-authored comment",
      "is for **maintainer review only**. It does not validate redemption,",
      "verify ownership or update the published catalog automatically."
    ].join("\n")
  });
  // Existing bot-comment protections intentionally prevent auto Draft PRs.
  return {kind:"reported",url};
}
