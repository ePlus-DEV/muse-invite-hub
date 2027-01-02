// Trusted main only. Recover missed feedback; never approve or publish it.
import {reconcileRegistry,registryClient,registrySnapshot} from "./invite-registry.mjs";
import {createHash} from "node:crypto";
import {ensureCoreCapacity,isRateLimited,RateLimitDeferred} from "./lifecycle-api-capacity.mjs";
import {execFileSync,spawnSync} from "node:child_process";
import {readFileSync,appendFileSync} from "node:fs";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {REPO,normalizeShareForm,issueCodes,isShareCodeIssue,reviewedFreeformInviteCode,originalIssueNumber,withCanonicalIssueRefs} from "./code-issue-map.mjs";
import {readCatalog} from "./catalog.mjs";
import {reporterDraftOnly,readIssueFields,inviteNeedsConfirmationReview,existingInviteForReview,planIssueChange,runIssueAutomation,meetsInviteChecklistPolicy} from "./issue-to-pr.mjs";
import {planCommentProposal,proposeCommentDraft} from "./feedback-comment-to-pr.mjs";
import {parseSelfReportedOwnerCount,eligibleSelfReportedOwnerIssue} from "./self-reported-owner-count.mjs";
import {isRepeatedOwnerConfirmation} from "./owner-screen-confirmation.mjs";
import {matchesPublishedQuota,sameQuota} from "./close-published-comment-counts.mjs";
import {parseReviewableFeedback,readReviewedFeedback,addReviewedFeedback,ledgerPath} from "./feedback-ledger.mjs";
import {feedbackCodeForIssue,hasForeignCodeReference,hasFeedbackIntent,isNonActionableFeedback,isAnonymousTelegramFeedback} from "./reopen-code-feedback.mjs";

const HOUR=3600000, DAY=24*HOUR;
export const WAIT_DAYS=7;
const BOT=new Set(["github-actions[bot]","eplus-bot"]);
const ORIGIN="https://muse.eplus.dev";
const MARK="<!-- muse-lifecycle-wait:v1:";
const COMPLETE="<!-- muse-lifecycle-complete:v1:";
const withdrawals=JSON.parse(readFileSync(new URL("./reviewed-withdrawals.json",import.meta.url),"utf8"));
const codeHash=code=>createHash("sha256").update(code).digest("hex");
const human=c=>c?.user?.login && !BOT.has(c.user.login) && c.user.type!=="Bot" && !c.user.login.endsWith("[bot]") && !isAnonymousTelegramFeedback(c);
const time=c=>Date.parse(c?.updated_at||c?.created_at||"");
const sorted=cs=>[...cs].sort((a,b)=>time(a)-time(b)||a.id-b.id);
export function fingerprint(issue,comments) {
  return createHash("sha256").update(JSON.stringify([issue.title,issue.body,sorted(comments.filter(human)).map(c=>[c.id,c.updated_at||c.created_at,c.body])])).digest("hex").slice(0,24);
}
export function relevantPR(issue,pr) {
  if(pr?.state!=="open" || pr.head?.repo?.full_name!==REPO || pr.base?.ref!=="main")return false;
  const ref=pr.head.ref||"", n=issue.number;
  if(new RegExp("^auto/(?:issue|comment)-"+n+"-").test(ref))return true;
  const body=String(pr.body||"");
  if(new RegExp("(?:Original Issue:|Tracks Issue|Fixes|Closes|Resolves)\\s*#"+n+"\\b","i").test(body)||
    body.includes("https://github.com/"+REPO+"/issues/"+n+"#issuecomment-"))return true;
  // The same code can have another pending update from a different Issue.
  const codes=issueCodes(issue);
  return ref.startsWith("auto/") && codes.some(code=>String(pr.title||"").includes("review "+code+" "));
}
export function waitDecision(issue,comments,now) {
  // Adding the form's existing code to a bare [Invite] title is cosmetic.
  // Accept either historical marker, but keep the full title for write guards.
  const codes=issueCodes(issue);
  const titles=["[Invite]","[Invite] "+codes[0]];
  const equivalent=codes.length===1 && titles.includes(issue.title) &&
    readIssueFields(issue.body||"")["Invite code"]===codes[0];
  const variants=equivalent?titles.map(title=>({...issue,title})):[issue];
  const key=fingerprint(variants[0],comments);
  const baseline=completionBaseline(comments);
  const notice=sorted(comments.filter(c=>BOT.has(c.user?.login)&&time(c)>baseline&&
    /^<!-- muse-lifecycle-wait:v1:[a-f0-9]{24} -->/.test(c.body||""))).at(-1);
  if(!notice)return {kind:"remind",key};
  const matches=k=>notice.body.startsWith(MARK+k+" -->");
  // Keep the full fingerprint for mutation checks. Administrative notes alone
  // should neither produce another comment nor extend the correction period.
  const beforeNotes=comments.filter(c=>!(time(c)>time(notice)&&
    ["OWNER","MEMBER","COLLABORATOR"].includes(c.author_association)&&
    c.user?.login!==issue.user?.login&&!hasFeedbackIntent(c.body)));
  if(!variants.some(v=>matches(fingerprint(v,comments))||matches(fingerprint(v,beforeNotes))))return {kind:"remind",key,notice};
  return {kind:now-time(notice)>=WAIT_DAYS*DAY?"expire":"waiting",key};
}
function completionBaseline(comments) {
  // Only trusted bot publication acknowledgements establish a resolved baseline.
  return Math.max(0,...comments.filter(c=>BOT.has(c.user?.login)&&
    (/^<!-- muse-(?:accepted-contribution|published-comment-pr:)/.test(c.body||"") ||
      /^<!-- muse-lifecycle-complete:v1:[a-f0-9]+:(?:complete|no-new-report) -->/.test(c.body||"") ||
      (/^<!-- muse-lifecycle-complete:v1:[a-f0-9]+:expire -->/.test(c.body||"") &&
        comments.some(h=>human(h)&&time(h)>time(c)))))
    .map(time).filter(Number.isFinite));
}
function matchingLive(main,live) {
  return Boolean(main&&live&&sameQuota(main,live)&&main.status===live.status&&
    main.submittedBy===live.submittedBy&&main.submittedById===live.submittedById&&main.sourceUrl===live.sourceUrl&&
    Boolean(main.reporterOnly)===Boolean(live.reporterOnly));
}
function actionableCorrection(reason) {
  return /confirmation|confirm|provide|select|choose|duplicate owner-count field|non-negative|whole numbers|quota figure|reconcile|cannot exceed|must be|invalid.*(?:count|quota|code)|remaining invites|owner may report|original github code owner|listing platform/i.test(reason||"") &&
    !/special maintainer|featured owner|newer owner report|older than|source review|previous proposal branch|manual review/i.test(reason||"");
}
function reportTarget(issue,comment,catalog) {
  if(hasForeignCodeReference(comment.body,issueCodes(issue)))return null;
  return feedbackCodeForIssue(issue,catalog,comment.body);
}
function ownerCountIntent(body) {
  // Supersession is only for count reports, never an independent redemption result.
  if(/^\s*Result\s*:/im.test(body||""))return false;
  return /(?:owner count|owner confirmation|owner update|remaining invites|\b\d+\s+(?:uses?|invites?|slots?|spots?)\s+(?:left|remaining)|\b\d+\s+(?:of|\/)\s*\d+\s+(?:uses?|redeemed)|(?:更新类型|更新類型)\s*[:：]\s*(?:所有者数量|所有者數量|擁有者數量)|(?:剩余邀请|剩餘邀請)\s*[:：]\s*\d+)/iu.test(body||"");
}
// An exact repeat of an already displayed remaining count is not a new
// quota update. Do not change the reviewed report date or count, and do not
// discard a changed count or redemption report.
export function unchangedOwnerCount(comment,item) {
  if(!item || item.reporterOnly || !Number.isSafeInteger(item.submittedById) ||
     item.submittedById!==comment.user?.id || !Number.isInteger(item.reportedRemaining) ||
     !item.usageReportedAt)return false;
  const body=String(comment.body||"");
  // A fully specified replay is not a new count even when the owner does
  // not use the word "still". It must match the exact published remainder;
  // keep the date unchanged, do not infer a total or persist the used claim.
  const replay=/^Fewer than (0|[1-9]\d?) left [—–-] verified-count update: ([A-Z0-9]{6}) has (0|[1-9]\d?) successful redemptions so far and (0|[1-9]\d?) redemptions remaining\. Disclosure: this is my own code, posted by Muse with my authorization; if you redeem it, we each receive 1 billion tokens\. Enter the code manually in Settings within 48 hours of registering\. Free to use [—–-] never pay for a code or share your password\.$/.exec(body.trim());
  if(replay)return !item.sourceUrl && replay[2]===item.code &&
    Number(replay[1])<=30 && Number(replay[4])<Number(replay[1]) &&
    Number(replay[3])+Number(replay[4])<=30 &&
    Number(replay[4])===item.reportedRemaining;
  if(/^\s*(?:Result|Status|Owner confirmation|Update type)\s*:/im.test(body) ||
     !/(?:\bstill\b|仍有)/iu.test(body) || !body.includes(item.code))return false;
  const amounts=[...body.matchAll(/(?:\bRemaining invites\s*:\s*(\d+)|\b(\d+)\s+(?:spots?|slots?|uses?|invites?)\s+(?:left|remaining)|仍有\s*(\d+)\s*個未用邀請)/giu)].map(m=>Number(m[1]??m[2]??m[3]));
  if(!amounts.length||amounts.some(n=>n!==item.reportedRemaining))return false;
  const redeemed=[...body.matchAll(/\b(\d+)\s+of\s+(\d+)\s+redeemed\b/gi)];
  if(redeemed.some(m=>Number(m[2])-Number(m[1])!==item.reportedRemaining))return false;
  const ratios=[...body.matchAll(/\((\d+)\/(\d+)\)/g)];
  if(ratios.some(m=>Number(m[1])!==item.reportedRemaining||Number(m[2])<Number(m[1])))return false;
  return !/\b(?:rejected|failed|exhausted|not working|invalid)\b/i.test(body);
}
export function reviewedWithdrawal(issue,catalog,live) {
  const entries=withdrawals.filter(x=>x.request===issue.number&&x.ownerId===issue.user?.id);
  const codes=issueCodes(issue);
  if(entries.length!==1||codes.length!==1||codeHash(codes[0])!==entries[0].hash)return null;
  return [...catalog,...live].some(x=>x.code===codes[0])?null:codes;
}
function feedbackAlreadyReviewed(report,loadLedger,comments,comment) {
  if(!report)return false;
  const ledger=loadLedger(report.code);
  if(!addReviewedFeedback(ledger,report).changed)return true;
  // An identical same-day repost by the same identified reporter is not a new
  // experience. Compare against the actual reviewed comment, not just its outcome.
  const entry=ledger?.users?.[String(report.userId)];
  if(!entry||entry.outcome!==report.outcome||
     entry.issueNumber!==report.issueNumber||
     entry.recordedAt.slice(0,10)!==report.recordedAt.slice(0,10))return false;
  const source=comments.find(c=>c.id===entry.commentId&&c.user?.id===report.userId);
  return Boolean(source&&String(source.body||"").trim()===String(comment.body||"").trim());
}
const normalizedReviews=JSON.parse(readFileSync(new URL("./maintainer-reviewed-normalized.json",import.meta.url),"utf8"));
export function reviewedNormalizedSubmission(issue,item,reviews=normalizedReviews) {
  // A public checkbox alone is never authority. Only a reviewed entry in
  // trusted main, bound to the exact author, Issue body and code, may close.
  if(!item || item.reporterOnly!==true || item.submittedBy!==issue.user?.login ||
      originalIssueNumber(item)!==issue.number ||
      item.note!=="Maintainer-reviewed normalized public referral in GitHub Issue #"+issue.number+". GitHub reporter is not a verified code owner; redemption and quota are unverified.")return false;
  const hash=createHash("sha256").update(String(issue.body||"")).digest("hex");
  return reviews.some(review=>review.issueNumber===issue.number&&review.authorId===issue.user?.id&&
    review.code===item.code&&review.bodySha256===hash);
}
function safePlan(issue,catalog) {
  try{return planIssueChange(issue,catalog);}catch(error){
    const reason=String(error?.message||"");
    if(/^(?:Invite code must contain|Invite code field is missing|Contributor permission and privacy confirmations are required|Count\/feedback Issues must reference exactly one Invite code|The owner must confirm|Every per-code remaining count must be a number|Remaining invites field is missing|Reported total, used and remaining figures are inconsistent|Remaining plus used must total|Used invites requires|Total invite quota must be positive)/i.test(reason)||
      /^(?:Remaining invites|Invite limit|Uses so far|Total invites|Used invites)\b.*must be/i.test(reason))
      return {outcome:"needs-review",reason:"Correct the required fields in the original Issue form.",contributorCorrection:true};
    return {outcome:"needs-review",reason:"Unexpected planner failure; maintainer review required."};
  }
}
// A trusted maintainer's historical acknowledgement is not a new owner or
// redemption report. Keep it in the freshness fingerprint, never use it
// as evidence of publication, and do not ignore ordinary maintainer feedback.
function maintainerAcknowledgement(c) {
  return c.user?.id===11882322 && c.user?.login==="hoangsvit" &&
    (/^Maintainer reconciliation: the latest explicitly confirmed owner report\b[\s\S]*\bvia merged PR #\d+\.[\s\S]*\bClosing the resolved report;/i.test(c.body||"") ||
     /^\[([A-Z0-9]{6})\]\(https:\/\/muse\.eplus\.dev\/codes\/\1\/\) is live after #[1-9]\d*\. The public catalog and detail page now reflect your [A-Za-z]{3} \d{1,2} report of (?:0|[1-9]\d?) remaining invites\. This is a dated self-report\. Future updates can be posted here\.$/.test(c.body||"")) &&
    !/^\s*Result\s*:/im.test(c.body||"");
}
// Pure decision. All proposals and closure still require a fresh state check.
export function classifyIssue({issue,comments,prs,catalog,live=[],now=Date.now(),loadLedger=()=>null,ledgerPublished=false}) {
  if(issue.state!=="open" || issue.pull_request || issue.locked || issue.labels?.some(l=>["do-not-close","keep-open","pinned"].includes(l.name)))return {kind:"skip"};
  if(prs.some(pr=>relevantPR(issue,pr)))return {kind:"pending-pr"};
  const withdrawn=reviewedWithdrawal(issue,catalog,live);
  if(withdrawn)return {kind:"withdrawal",codes:withdrawn};
  const codes=issueCodes(issue);
  const canonical=codes.length>0 && codes.every(code=>originalIssueNumber(catalog.find(x=>x.code===code))===issue.number);
  const baseline=completionBaseline(comments);
  const humans=sorted(comments.filter(c=>human(c)&&time(c)>baseline&&!maintainerAcknowledgement(c)));
  if(canonical) {
    let correction=false, pendingPublication=false;
    const seenOwner=new Set();
    // Prefer the latest owner count for each code. A newer invalid count cannot
    // silently supersede the last valid one: request correction instead.
    for(const c of [...humans].reverse()) {
      if(isNonActionableFeedback(c.body))continue;
      const target=reportTarget(issue,c,catalog);
      if(!target)continue;
      const item=catalog.find(x=>x.code===target);
      if(humans.some(prior=>isRepeatedOwnerConfirmation(c,prior)&&matchesPublishedQuota(prior,item,{allowNarrative:true,issue})))continue;
      const owner=eligibleSelfReportedOwnerIssue(issue,item,c) ||
        (!item.reporterOnly && !item.sourceUrl && !item.submittedById && item.submittedBy===c.user.login);
      const count=owner&&(ownerCountIntent(c.body)||Boolean(parseSelfReportedOwnerCount(c,target)&&eligibleSelfReportedOwnerIssue(issue,item,c)));
      if(count && seenOwner.has(target))continue;
      const planned=planCommentProposal(issue,c,catalog);
      const report=parseReviewableFeedback(issue,c,catalog);
      if(report && feedbackAlreadyReviewed(report,loadLedger,comments,c)){
        if(!(typeof ledgerPublished==="function"?ledgerPublished(report.code):ledgerPublished))pendingPublication=true;
        continue;
      }
      if(!report && unchangedOwnerCount(c,item)){
        seenOwner.add(target);
        if(!matchingLive(item,live.find(x=>x.code===target)))pendingPublication=true;
        continue;
      }
      if(matchesPublishedQuota(c,item,{allowNarrative:true,issue})){
        if(count)seenOwner.add(target);
        if(!matchingLive(item,live.find(x=>x.code===target)))pendingPublication=true;
        continue;
      }
      // Ledger reports and owner counts remain review-only. Never timeout valid work.
      if(planned.outcome==="proposal" || report)return {kind:"recover-comment",commentId:c.id};
      if(planned.outcome==="needs-review" && !actionableCorrection(planned.reason))return {kind:"maintainer-review"};
      if(planned.outcome==="duplicate") {
        if(count)seenOwner.add(target);
        if(!matchingLive(item,live.find(x=>x.code===target)))pendingPublication=true;
        continue;
      }
      if(planned.outcome==="needs-review" || hasFeedbackIntent(c.body))correction=true;
    }
    if(pendingPublication)return {kind:"pending-publication"};
    if(correction){
      // Only restore a previously published thread after the bot asked for
      // correction. A pending PR, ledger entry or valid proposal wins above.
      const acknowledged=comments.some(c=>BOT.has(c.user?.login) &&
        String(c.body).startsWith("<!-- muse-accepted-contribution -->"));
      const reopened=comments.some(c=>BOT.has(c.user?.login) &&
        String(c.body).startsWith("<!-- muse-code-feedback-reopened -->"));
      if(acknowledged && reopened && humans.length){
        if(!codes.every(code=>matchingLive(catalog.find(x=>x.code===code),live.find(x=>x.code===code))))
          return {kind:"pending-publication"};
        if(["waiting","expire"].includes(waitDecision(issue,comments,now).kind))
          return {kind:"complete",codes,correctionOnly:true};
      }
      return {kind:"contributor",reason:"feedback-format"};
    }
    // A copied form can refer to a live code whose count was never published.
    // Replay it before treating the listing itself as proof of completion.
    if(!humans.length && codes.length===1 && normalizeShareForm(issue.body)!==String(issue.body??"")){
      const planned=safePlan(issue,catalog);
      if(planned.outcome==="proposal")return {kind:"recover-issue"};
      if(planned.outcome==="needs-review")return {kind:"maintainer-review"};
    }
    // A manually reviewed batch PR may have published the original form without
    // a bot acceptance marker. Check all records, attribution and live quota.
    const allLive=codes.every(code=>matchingLive(catalog.find(x=>x.code===code),live.find(x=>x.code===code)));
    if(allLive && !humans.length && codes.length===1 &&
      reviewedNormalizedSubmission(issue,catalog.find(x=>x.code===codes[0])))return {kind:"complete",codes};
    // Reporter-only PRs may merge without a separate acceptance comment.
    if(allLive && !humans.length && isShareCodeIssue(issue) &&
      ((codes.length===1 && meetsInviteChecklistPolicy(issue.body)) || reporterDraftOnly(issue)) &&
      codes.every(code=>{
        const item=catalog.find(x=>x.code===code);
        return item.reporterOnly===true && item.submittedBy===issue.user?.login;
      }) && safePlan(issue,catalog).outcome==="already-published")return {kind:"complete",codes};
    if(allLive && !humans.length && codes.length===1 &&
      reviewedFreeformInviteCode(issue)===codes[0]){
      const item=catalog.find(x=>x.code===codes[0]);
      if(item.reporterOnly===true && item.submittedBy===issue.user?.login &&
        item.note==="Maintainer-reviewed freeform referral in GitHub Issue #"+issue.number+". GitHub reporter is not a verified code owner; redemption and quota are unverified.")
        return {kind:"complete",codes};
    }
    if(allLive && (!humans.length || humans.every(c=>!hasFeedbackIntent(c.body)||!reportTarget(issue,c,catalog)))) {
      if(baseline>0 && humans.length) {
        if(humans.every(c=>isNonActionableFeedback(c.body)))return {kind:"no-new-report",codes};
        return {kind:"contributor",reason:"no-actionable-feedback"};
      }
      if(!humans.length && (baseline>0 || (isShareCodeIssue(issue)&&meetsInviteChecklistPolicy(issue.body)&&
        codes.every(code=>{const x=catalog.find(y=>y.code===code);return x.submittedById===issue.user?.id&&Number.isSafeInteger(x.submittedById);}))))return {kind:"complete",codes};
    }
    if(allLive && humans.length && !correction)return {kind:"complete",codes};
    return {kind:"pending-publication"};
  }
  if((inviteNeedsConfirmationReview(issue)||/^\[Share\]/i.test(issue.title||""))&&
    existingInviteForReview(issue,catalog))return {kind:"maintainer-review"};
  // Recover abandoned submission PRs through the original trusted planner.
  if(isShareCodeIssue(issue)||/^\[(?:Invite|Count update|Code feedback)\]/.test(issue.title||"")) {
    if(isShareCodeIssue(issue)&&!meetsInviteChecklistPolicy(issue.body)&&!reporterDraftOnly(issue))return {kind:"contributor",reason:"issue-format"};
    const planned=safePlan(issue,catalog);
    // Older standalone forms can be superseded by a later verified snapshot.
    // Never infer submission order from two reports on the same UTC date.
    if(planned.outcome==="needs-review" && planned.reason==="Newer usage data is already published." &&
       isShareCodeIssue(issue) && codes.length===1 && comments.every(c=>BOT.has(c.user?.login))){
      const item=catalog.find(x=>x.code===codes[0]);
      const original=originalIssueNumber(item);
      const fields=readIssueFields(issue.body);
      const day=Date.parse(item?.usageReportedAt);
      if(Number.isSafeInteger(original) && original>0 && original!==issue.number &&
         Number.isSafeInteger(item?.submittedById) && item.submittedById>0 &&
         item.submittedById===issue.user?.id && item.submittedBy===issue.user?.login &&
         !item.sourceUrl && !item.reporterOnly && fields["Code source"]==="GitHub (my own code)" &&
         fields["Invite code"]===item.code && Number.isInteger(item.reportedRemaining) &&
         Date.parse(issue.created_at)<day && Date.parse(issue.updated_at)<day){
        const online=live.find(x=>x.code===item.code);
        if(!matchingLive(item,online) || originalIssueNumber(online)!==original)return {kind:"pending-publication"};
        return {kind:"duplicate",codes,canonicalIssueNumber:original,supersededBy:item.usageReportedAt};
      }
    }
    // A quota-free repeat by the original GitHub contributor needs no second
    // PR. The post-deploy closure pass can resolve it as soon as it is live.
    if(planned.outcome==="already-listed" && isShareCodeIssue(issue) &&
      codes.length===1 && comments.every(c=>BOT.has(c.user?.login))){
      const fields=readIssueFields(issue.body);
      const item=catalog.find(x=>x.code===codes[0]);
      const online=live.find(x=>x.code===codes[0]);
      const original=originalIssueNumber(item);
      const form=normalizeShareForm(issue.body);
      if(/^### Invite code\r?\n/.test(form) &&
        (form.match(/^### /gm)||[]).length===Object.keys(fields).length &&
        fields["Invite code"]===codes[0] && fields["Code source"]==="GitHub (my own code)" &&
        Object.entries(fields).every(([key,value])=>!value||["Invite code","Code source","Contributor checklist"].includes(key)) &&
        Number.isSafeInteger(original) && original>0 && original!==issue.number &&
        Number.isSafeInteger(item?.submittedById) && item.submittedById===issue.user?.id &&
        item.submittedBy===issue.user?.login && !item.sourceUrl && !item.reporterOnly){
        if(matchingLive(item,online) && item.id===online.id && originalIssueNumber(online)===original)
          return {kind:"duplicate",codes,canonicalIssueNumber:original};
        return {kind:"pending-publication"};
      }
    }
    // A separately reviewed quota form may already match a canonical code
    // owned by the same contributor. Use the original submission timestamp,
    // never the bot acknowledgement timestamp, to identify an exact replay.
    if(isShareCodeIssue(issue)&&codes.length===1&&humans.length===0){
      const item=catalog.find(x=>x.code===codes[0]);
      if(planned.outcome==="duplicate"&&item?.submittedById===issue.user?.id&&Number.isSafeInteger(item?.submittedById)&&
        item.usageReportedAt===String(issue.created_at||"").slice(0,10)&&matchingLive(item,live.find(x=>x.code===item.code)))return {kind:"complete",codes};
    }
    if(["proposal","already-published","already-listed","duplicate"].includes(planned.outcome))return {kind:"recover-issue"};
    if(planned.outcome==="needs-review" && (planned.contributorCorrection||actionableCorrection(planned.reason)))return {kind:"contributor",reason:"issue-format"};
    return {kind:"maintainer-review"};
  }
  // Triage untranslated titles and bare-code submissions too. This is a
  // correction reminder only; it does not establish consent or publish a code.
  if(issue.labels?.some(l=>l.name==="type: invite"))return {kind:"contributor",reason:"issue-format"};
  if(issue.labels?.some(l=>l.name==="needs-triage") &&
    (/(?:\b(?:muse|invite|referral)\b|邀请码|邀請碼|招待コード|초대\s*코드|mã\s*mời|código\s*de\s*invitación)/iu.test(issue.title||"") ||
     /^(?:\[Share\]\s*)?[A-Z0-9]{6}$/i.test(String(issue.title||"").trim())) &&
    /\b[A-Z0-9]{6}\b/.test(issue.body||""))return {kind:"contributor",reason:"issue-format"};
  return {kind:"skip"};
}
function guidance(reason) {
  if(reason==="issue-format")return "Please edit your original Issue using the official Share Code / Count update / Code feedback form: https://github.com/"+REPO+"/issues/new/choose . Select the source. Both checks are optional for GitHub (my own code) without a social link and required for other sources; do not create duplicate submissions.";
  return "Please edit your original comment (or post a corrected report) using this format:\n\n"+
    "~~~text\nCode: YOUR_CODE\nUpdate type: Owner count\nRemaining invites: NUMBER\n~~~\n\n"+
    "Use exactly these three lines without extra prose. Report only actual figures for a code you originally submitted. Muse-screen confirmation is optional when your GitHub ID matches the original submission. For a redemption experience use:\n\n"+
    "~~~text\nCode: YOUR_CODE\nResult: Muse accepted my code\n~~~\n\n"+
    "Or use Result: Muse rejected or could not redeem my code. Unrelated invite promotions are not feedback.";
}
async function github(method,path,token,body) {
  const response=await fetch("https://api.github.com/repos/"+REPO+"/"+path,{method,headers:{Authorization:"Bearer "+token,Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28",...(body===undefined?{}:{"Content-Type":"application/json"})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(25000)});
  if(!response.ok){
    const message=await response.text();
    if(isRateLimited(response.status,response.headers,message))throw new RateLimitDeferred("GitHub throttled "+method+" "+path);
    throw Error("GitHub "+method+" "+path+" HTTP "+response.status);
  }
  return response.status===204?null:response.json();
}
async function pages(api,path) {
  const out=[];
  for(let page=1;page<=20;page++){
    const chunk=await api("GET",path+(path.includes("?")?"&":"?")+"per_page=100&page="+page);
    if(!Array.isArray(chunk))throw Error("Expected paginated GitHub list");
    out.push(...chunk);
    if(chunk.length<100)return out;
  }
  throw Error("Pagination limit reached; refusing partial reconciliation");
}
// Reminders must never consume the retry slots for valid proposals.
export function reserveAction(summary,kind,closing) {
  const bucket=closing?"closures":kind==="remind"?"reminders":"recoveries";
  const limit={closures:30,reminders:20,recoveries:10}[bucket];
  if(summary[bucket]>=limit)return false;
  summary[bucket]++;
  return true;
}

export async function reconcileLifecycle({repository=process.env.GITHUB_REPOSITORY,token=process.env.GH_TOKEN,proposalToken=process.env.EPLUS_BOT_TOKEN,now=Date.now(),dryRun=process.env.DRY_RUN==="true",closureOnly=process.env.CLOSURE_ONLY==="true"}={}) {
  if(repository!==REPO||!token)throw Error("Trusted repository and token required");
  await ensureCoreCapacity(token);
  const api=(method,path,body)=>github(method,path,token,body);
  const roots=JSON.parse(readFileSync(new URL("../data/code-issues.json",import.meta.url),"utf8"));
  const catalog=withCanonicalIssueRefs(readCatalog(),roots);
  const checkedOut=execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim();
  const mainUnchanged=async()=>((await api("GET","git/ref/heads/main")).object.sha===checkedOut);
  if(!await mainUnchanged())throw Error("Main changed before lifecycle reconciliation; retry on a fresh checkout");
  let productionHead=null;
  try {
    const manifest=await fetch(ORIGIN+"/pr-preview/manifest.json?lifecycle="+now,{cache:"no-store",signal:AbortSignal.timeout(12000)});
    if(manifest.ok){
      const sha=(await manifest.json()).production_head;
      if(typeof sha==="string" && /^[a-f0-9]{40}$/.test(sha) &&
        (sha===checkedOut || spawnSync("git",["merge-base","--is-ancestor",sha,checkedOut]).status===0))productionHead=sha;
    }
  }catch { /* Unknown deployment is not publication evidence. */ }
  // A newer unrelated main commit must not strand an already deployed report.
  // Only the exact per-code ledger at a known deployed ancestor can authorize closure.
  const publishedLedgers=new Map();
  const ledgerPublished=code=>{
    if(!productionHead)return false;
    if(!publishedLedgers.has(code))publishedLedgers.set(code,productionHead===checkedOut ||
      spawnSync("git",["diff","--quiet",productionHead,checkedOut,"--",ledgerPath(code)]).status===0);
    return publishedLedgers.get(code);
  };
  const liveResponse=await fetch(ORIGIN+"/data/invites.json?lifecycle="+now,{cache:"no-store",signal:AbortSignal.timeout(20000)});
  if(!liveResponse.ok)throw Error("Cannot verify live catalog; no mutations attempted");
  const live=await liveResponse.json();
  if(!Array.isArray(live))throw Error("Invalid live catalog");
  let registry;
  if(!dryRun&&!closureOnly)try {
    const client=registryClient();
    registry={client,snapshot:await registrySnapshot(client)};
  } catch { console.warn("::warning::Invite registry unavailable. Skipping lifecycle sync."); }
  const issues=(await pages(api,"issues?state=open&sort=created&direction=asc")).filter(i=>!i.pull_request);
  let prs=await pages(api,"pulls?state=open");
  let prsFetchedAt=Date.now();
  let prCacheDirty=false;
  const refreshOpenPrs=async(force=false)=>{
    if(force || prCacheDirty || Date.now()-prsFetchedAt>=5000){
      prs=await pages(api,"pulls?state=open");
      prsFetchedAt=Date.now();
      prCacheDirty=false;
    }
    return prs;
  };
  if(registry&&await mainUnchanged())try {
    const changed=await reconcileRegistry({...registry,issues,prs,catalog,plan:planIssueChange});
    console.log("Reconciled invite registry rows: "+changed);
  } catch { console.warn("::warning::Invite registry changed or unavailable. Retry on next lifecycle run."); }
  const summary={scanned:0,actions:0,closures:0,reminders:0,recoveries:0,reasons:{},failed:0};
  const retryPrefix="<!-- muse-lifecycle-retry:v1:";
  const catalogCodes=new Set(catalog.map(item=>item.code));
  // Keep the API's creation order across action types. Independent budgets
  // let the scan continue after any one type has exhausted its slots.
  for(const issue of issues) {
    summary.scanned++;
    try{
      if(closureOnly){
        const codes=issueCodes(issue);
        const maybeCanonical=codes.length>0 && codes.every(code=>originalIssueNumber(catalog.find(x=>x.code===code))===issue.number);
        const maybeSingleCatalog=isShareCodeIssue(issue) && codes.length===1 && catalogCodes.has(codes[0]);
        const maybeWithdrawal=Boolean(reviewedWithdrawal(issue,catalog,live));
        if(!maybeCanonical && !maybeSingleCatalog && !maybeWithdrawal){
          summary.reasons.skip=(summary.reasons.skip||0)+1;
          continue;
        }
      }
      const comments=issue.comments===0?[]:await pages(api,"issues/"+issue.number+"/comments");
      const decision=classifyIssue({issue,comments,prs,catalog,live,now,loadLedger:readReviewedFeedback,ledgerPublished});
      let kind=decision.kind;
      if(closureOnly && !["complete","no-new-report","withdrawal","duplicate"].includes(kind)){
        summary.reasons[kind]=(summary.reasons[kind]||0)+1;
        continue;
      }
      const retryMarker=retryPrefix+fingerprint(issue,comments)+" -->";
      if(["recover-comment","recover-issue"].includes(kind)&&comments.some(c=>BOT.has(c.user?.login)&&String(c.body||"").startsWith(retryMarker)&&now-time(c)<6*HOUR))kind="retry-cooldown";
      let wait;
      if(kind==="contributor"){wait=waitDecision(issue,comments,now);kind=wait.kind;}
      summary.reasons[kind]=(summary.reasons[kind]||0)+1;
      console.log("Issue #"+issue.number+": "+kind);
      if(!["recover-comment","recover-issue","remind","expire","complete","no-new-report","withdrawal","duplicate"].includes(kind))continue;
      // Closure gets a separate budget; an old backlog of malformed comments
      // or branch recovery cannot prevent newer published Issues from closing.
      const closing=["expire","complete","no-new-report","withdrawal","duplicate"].includes(kind);
      if(!reserveAction(summary,kind,closing))continue;
      summary.actions++;
      if(dryRun)continue;
      // Read both the latest Issue and all comments immediately before mutation.
      const latest=await api("GET","issues/"+issue.number);
      const freshComments=latest.comments===0&&issue.comments===0?[]:await pages(api,"issues/"+issue.number+"/comments");
      const currentPrs=await refreshOpenPrs(closing || kind.startsWith("recover-"));
      if(latest.state!=="open"||latest.locked||latest.updated_at!==issue.updated_at||
        fingerprint(latest,freshComments)!==fingerprint(issue,comments)||currentPrs.some(pr=>relevantPR(latest,pr)))continue;
      if(wait){
        const fresh=waitDecision(latest,freshComments,now);
        if(fresh.kind!==kind||fresh.notice?.id!==wait.notice?.id)continue;
      }
      if(kind==="recover-comment"){
        const result=await proposeCommentDraft({repository,token,issueNumber:issue.number,commentId:decision.commentId});
        if(result.outcome==="created")prCacheDirty=true;
        console.log("Feedback recovery #"+issue.number+": "+JSON.stringify({outcome:result.outcome,reason:result.reason}));
        if(result.outcome==="needs-review"&&/previous proposal branch|already changes this code/i.test(result.reason||"")){
          await api("POST","issues/"+issue.number+"/comments",{body:retryMarker+"\n⚠️ **Maintainer review required.** The feedback could not be recovered because a prior proposal branch or another review overlaps this code. No report was overwritten. The queue will retry after six hours or after new contributor activity."});
        }
      } else if(kind==="recover-issue"){
        if(!proposalToken)throw Error("EPLUS_BOT_TOKEN is required for original Issue proposal recovery");
        const result=await runIssueAutomation({repository,token:proposalToken,number:issue.number,issue:latest});
        if(result.outcome==="created")prCacheDirty=true;
        if(result.outcome==="needs-review"&&/older automation branch|already changes/i.test(result.reason||""))await api("POST","issues/"+issue.number+"/comments",{body:retryMarker+"\n⚠️ **Maintainer review required.** A prior branch or proposal needs reconciliation. No catalog data changed. Automatic retries are paused for six hours."});
      } else if(kind==="remind"){
        const body=MARK+wait.key+" -->\n"+
          "⚠️ **Waiting for contributor correction**\n\n"+guidance(decision.reason)+
          "\n\nIf no contributor update is received within "+WAIT_DAYS+" days, this Issue will close as not planned. You can edit or submit a valid report later. No catalog data or availability status has changed.";
        if(wait.notice){
          const authorToken=wait.notice.user.login==="eplus-bot"?proposalToken:token;
          if(!authorToken)throw Error("Missing reminder author token");
          await github("PATCH","issues/comments/"+wait.notice.id,authorToken,{body});
        }else await api("POST","issues/"+issue.number+"/comments",{body});
      } else if(closing){
        let links="";
        if(kind==="complete" || kind==="no-new-report" || kind==="duplicate") {
          // Verify canonical HTML too, not only the public JSON feed.
          for(const code of decision.codes){
            const url=ORIGIN+"/codes/"+code+"/";
            const response=await fetch(url+"?lifecycle="+now,{cache:"no-store",signal:AbortSignal.timeout(12000)});
            const html=response.ok?await response.text():"";
            if(!html.includes("<title>"+code+" Muse Invite Code | Muse Invite Hub</title>")||
              !html.includes('rel="canonical" href="'+url+'"')||html.includes('name="robots" content="noindex'))throw Error("Live detail not confirmed for "+code);
          }
          links=decision.codes.map(code=>"[View "+code+"]("+ORIGIN+"/codes/"+code+"/)").join(" · ");
        }
        if(kind==="duplicate"){
          // A catalog ID alone is not evidence that the original discussion
          // still identifies this exact code and contributor.
          if(!freshComments.every(c=>BOT.has(c.user?.login)))continue;
          const original=await api("GET","issues/"+decision.canonicalIssueNumber);
          if(original.pull_request || original.number!==decision.canonicalIssueNumber ||
            original.user?.id!==latest.user?.id || !issueCodes(original).includes(decision.codes[0]))continue;
        }
        if(kind==="withdrawal"){
          if(!productionHead)continue;
          const response=await fetch(ORIGIN+"/data/code-issues.json?lifecycle="+now,{cache:"no-store",signal:AbortSignal.timeout(12000)});
          if(!response.ok)throw Error("Cannot verify live withdrawal mapping");
          const map=await response.json();
          if(!map||typeof map!=="object"||Array.isArray(map)||decision.codes.some(code=>Object.hasOwn(map,code)))continue;
          for(const code of decision.codes){
            const page=await fetch(ORIGIN+"/codes/"+code+"/?lifecycle="+now,{cache:"no-store",redirect:"manual",signal:AbortSignal.timeout(12000)});
            if(![404,410].includes(page.status))throw Error("Live withdrawn detail is not confirmed absent");
          }
        }
        if(!await mainUnchanged())continue;
        const marker=COMPLETE+fingerprint(issue,comments)+":"+kind+" -->";
        if(!freshComments.some(c=>BOT.has(c.user?.login)&&String(c.body||"").startsWith(marker))){
          await api("POST","issues/"+issue.number+"/comments",{body:marker+"\n"+(kind==="withdrawal"?
            "✅ **Owner withdrawal completed.** The reviewed record is absent from the current catalog, public catalog, live canonical map and detail page. Closing this removal request. The code is not eligible for republication.":kind==="complete"?
            decision.correctionOnly?
            "✅ The original listing is live. "+links+" No change was applied from the incomplete feedback. You can edit the comment or submit a corrected report here even while closed.\n\n"+guidance("feedback-format"):
            "✅ **Published report reconciled.** The reviewed catalog entry and live detail match. "+links+
            "\n\nClosing this completed discussion; new valid feedback can reopen it. Publication is not verification by Muse.":kind==="duplicate"?
            decision.supersededBy?
            "A newer count from the same contributor is live ("+decision.supersededBy+"). "+links+" · Original discussion: #"+decision.canonicalIssueNumber+". Closing the older report without changing the current count.":
            "ℹ️ **Duplicate invite submission — already published.** "+links+" · Original discussion: #"+decision.canonicalIssueNumber+
            ". Closing this repeat; no attribution, quota or catalog data changed. Publication is not verification by Muse.":kind==="no-new-report"?
            "ℹ️ **No new actionable feedback.** The code is already published: "+links+
            ". Closing this discussion because the latest comments contain only referral promotions, bare codes or acknowledgements. No new availability or quota was verified or changed. Post valid feedback to reopen it.":
            "Closing as **not planned**: no corrected report was received within "+WAIT_DAYS+" days of the reminder. No quota or availability status was changed. For canonical feedback, edit the original comment or post corrected feedback to reopen the discussion. For a submission form, request reopening or use the official form when ready.")});
        }
        // Recheck for human input or an open PR after the acknowledgement.
        const last=await api("GET","issues/"+issue.number);
        const lastComments=last.comments===0&&freshComments.length===0?[]:await pages(api,"issues/"+issue.number+"/comments");
        const lastPrs=await refreshOpenPrs(closing);
        if(last.state==="open"&&!last.locked&&!last.labels?.some(l=>["do-not-close","keep-open","pinned"].includes(l.name))&&await mainUnchanged()&&fingerprint(last,lastComments)===fingerprint(issue,comments)&&
          !lastPrs.some(pr=>relevantPR(last,pr))&&
          (kind!=="duplicate"||lastComments.every(c=>BOT.has(c.user?.login))))await api("PATCH","issues/"+issue.number,{state:"closed",state_reason:kind==="duplicate"?"duplicate":["complete","withdrawal"].includes(kind)?"completed":"not_planned"});
      }
    }catch(error){
      // Proposal handlers use their own API wrappers; their 403 bodies include
      // the GitHub message. Distinguish throttling from actual permissions.
      if(error instanceof RateLimitDeferred || /HTTP 429\b|HTTP 403[\s\S]*(?:API rate limit exceeded|secondary rate limit|rate limit exceeded)/i.test(error.message)){
        summary.deferred="rate-limit";
        console.warn("::warning::Issue lifecycle deferred at #"+issue.number+": GitHub API capacity exhausted. Scheduled run will retry.");
        break;
      }
      summary.failed++;
      console.error("Issue #"+issue.number+": "+error.message);
      if(/HTTP (?:401|403|429)\b/.test(error.message))break;
    }
  }
  console.log("Issue lifecycle: "+JSON.stringify(summary));
  if(process.env.GITHUB_STEP_SUMMARY)appendFileSync(process.env.GITHUB_STEP_SUMMARY,"\n### Issue lifecycle result\n\n```json\n"+JSON.stringify(summary,null,2)+"\n```\n");
  if(summary.failed||summary.deferred)process.exitCode=1;
  return summary;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{await reconcileLifecycle();}
  catch(error){
    if(!(error instanceof RateLimitDeferred))throw error;
    console.warn("::warning::Issue lifecycle deferred: "+error.message+". No additional mutations attempted. Scheduled run will retry.");
    const summary={deferred:"rate-limit",scanned:0,actions:0};
    console.log("Issue lifecycle: "+JSON.stringify(summary));
    if(process.env.GITHUB_STEP_SUMMARY)appendFileSync(process.env.GITHUB_STEP_SUMMARY,"\n### Issue lifecycle deferred\n\nGitHub API quota unavailable; 0 Issues scanned, 0 actions.\n");
    process.exitCode=1;
  }
}
