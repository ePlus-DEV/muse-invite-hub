/* Issue-comment -> review-only PR. Never treat a public comment as Muse verification.
 * Only a human-submitted, strictly formatted comment on the single mapped Issue is eligible.
 */
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { planIssueChange } from "./issue-to-pr.mjs";
import { MAX_INVITES_PER_CODE } from "./invite-quota-policy.mjs";
import { feedbackCodeForIssue, hasForeignCodeReference, isAnonymousTelegramFeedback } from "./reopen-code-feedback.mjs";
import { REPO, withCanonicalIssueRefs, issueCodes } from "./code-issue-map.mjs";
import { listedPlatform } from "./source-platform.mjs";
import { validateCatalog } from "./validate.mjs";
import { readCatalog, readCommittedCatalog, changedRecord } from "./catalog.mjs";
import { addReviewedFeedback, ledgerPath, parseReviewableFeedback } from "./feedback-ledger.mjs";

import {parseConfirmedOwnerProse,parseScreenExhaustionProse} from "./confirmed-owner-prose.mjs";
import {parseSelfReportedOwnerCount,eligibleSelfReportedOwnerIssue,matchesSelfReportedQuota} from "./self-reported-owner-count.mjs";
import {confirmsOwnerScreen} from "./owner-screen-confirmation.mjs";
const CODE = /^[A-Z0-9]{6}$/;
const API = "https://api.github.com/repos/" + REPO + "/";
const MAX_COMMENT = 3500;
const outcomes = new Map([
  ["Muse accepted my code", "Muse accepted the code (worked for me)"],
  ["Muse rejected or could not redeem my code", "Muse did not accept the code"]
]);

function lines(body) {
  const result = {};
  for (const line of body.split(/\r?\n/)) {
    const match = /^([A-Za-z][A-Za-z ]{1,48}):\s*(.*)$/.exec(line.trim());
    if (match && !Object.hasOwn(result,match[1])) result[match[1]]=match[2].trim();
  }
  return result;
}

// Recognize one narrow, owner-authored count-summary format without rewriting
// their comment or forging a Muse-screen confirmation. Such reports create
// REVIEW-ONLY PRs; an explicit screen confirmation remains a review task.
function narrativeOwnerCount(issue, comment, catalog, code, item) {
  const rows = comment.body.trim().split(/\r?\n/).map(row => row.trim());
  const header = /^Owner count update\s*[—–:-]\s*([A-Z0-9]{6})\s*$/i.exec(rows[0] || "");
  const screenReport = parseScreenExhaustionProse(comment,code);
  if (!header && !screenReport) return null;
  const review = reason => ({outcome:"needs-review",kind:"count",code,reason});
  if (header && header[1].toUpperCase() !== code) return review("Owner count header does not match the canonical Issue code.");
  if (listedPlatform(item) !== "GitHub" || (screenReport && item.sourceUrl)) return review("Social-source ownership cannot be established from a GitHub comment.");
  if (item.reporterOnly === true || /GitHub reporter is not a verified code owner/.test(item.note || "")) return review("Reporter-only attribution cannot authorize owner quota.");
  const sameOwner = Number.isSafeInteger(item.submittedById)
    ? item.submittedById === comment.user?.id
    : Boolean(item.submittedBy) && item.submittedBy.toLowerCase() === comment.user.login.toLowerCase();
  if (!sameOwner || (screenReport && !Number.isSafeInteger(item.submittedById))) return review("Only the original GitHub code owner may report owner-only quota.");
  if (!screenReport && !rows.slice(1).some(row => /^I am the owner of this invite code\b/i.test(row))) {
    return review("The commenter must explicitly claim ownership of this code.");
  }

  const values = new Map(screenReport ? [["total invites",screenReport.total],["used invites",screenReport.used],["remaining invites",screenReport.remaining]] : []);
  for (const row of rows.slice(1)) {
    const match = /^(?:[-*]\s*)?(Total invites|Remaining invites|Used invites):\s*(.+)$/i.exec(row);
    if (!match) continue;
    const key = match[1].toLowerCase();
    if (values.has(key)) return review("Duplicate owner-count field; no number was selected.");
    if (!/^(?:0|[1-9][0-9]{0,3})$/.test(match[2])) {
      return review("Owner-count fields must be non-negative whole numbers.");
    }
    const number = Number(match[2]);
    if (number > MAX_INVITES_PER_CODE) return review("Invite count cannot exceed "+MAX_INVITES_PER_CODE+" per code.");
    values.set(key, number);
  }
  if (!values.has("remaining invites")) {
    return review("Report the remaining invites shown in Muse (0–30).");
  }
  const remaining = values.get("remaining invites");
  const hasUsed=values.has("used invites"),hasTotal=values.has("total invites");
  // The one-number route is valid only with an existing complete, dated,
  // owner-approved total. Never infer allocation from max=30 alone.
  const knownTotal=Number.isSafeInteger(item.reportedCapacity) &&
    Number.isSafeInteger(item.reportedUses) && item.reportedCapacity>0 &&
    item.reportedCapacity<=MAX_INVITES_PER_CODE && item.reportedUses>=0 &&
    item.reportedUses<=item.reportedCapacity &&
    typeof item.usageReportedAt==="string" ? item.reportedCapacity : null;
  const total=hasTotal?values.get("total invites"):
    hasUsed?remaining+values.get("used invites"):knownTotal;
  // A first owner report may contain only Remaining, even when no earlier
  // actual capacity exists. Record it as reportedRemaining, never as a
  // fabricated complete 30-slot report. The public display policy is separate.
  const remainingOnly=total===null;
  const used=remainingOnly?null:hasUsed?values.get("used invites"):total-remaining;
  if (!remainingOnly && (total <= 0 || total > MAX_INVITES_PER_CODE ||
      used > total || remaining > total || total - used !== remaining)) {
    return review("Owner-count figures do not reconcile (total - used must equal remaining).");
  }
  if (!Number.isFinite(Date.parse(comment.created_at || ""))) {
    return review("Comment is missing a reliable timestamp.");
  }
  const date = new Date(comment.created_at).toISOString().slice(0,10);
  if (item.usageReportedAt && item.usageReportedAt > date) {
    return review("A newer owner report is already published.");
  }
  if (item.usageReportedAt===date &&
      (remainingOnly?item.reportedRemaining===remaining:
        item.reportedCapacity===total && item.reportedUses===used)) {
    return {outcome:"duplicate",kind:"count",code,
      reason:"This dated owner report is already published."};
  }
  const data = structuredClone(catalog);
  const target = data.find(entry => entry.code === code);
  const hadSnapshot = typeof target.usageReportedAt === "string" &&
    [target.reportedCapacity,target.reportedUses,target.reportedRemaining]
      .some(value => value !== undefined);
  delete target.reportedCapacity;
  delete target.reportedUses;
  delete target.reportedRemaining;
  if (remainingOnly) target.reportedRemaining=remaining;
  else {
    target.reportedCapacity=total;
    target.reportedUses=used;
  }
  target.usageReportedAt = date;
  if (hadSnapshot) target.quotaUpdateCount = (target.quotaUpdateCount || 0) + 1;
  return {
    outcome:"proposal",kind:"count",code,action:"review owner-reported count",data,
    branch:"auto/comment-"+issue.number+"-"+comment.id+"-count",
    issueNumber:issue.number,commentId:comment.id,reporter:comment.user.login,
    notice:screenReport
      ? "The original same-owner comment explicitly reports that the Muse invite screen shows "+total+
        " maximum redemptions and "+used+" friends redeemed. Review the original wording and source before merging. This is not live or independently Muse-verified."
      : remainingOnly
      ? "The owner-authored comment reports "+remaining+" remaining only. No actual "+
        "total or used count is independently known; the site's 30-slot maximum "+
        "is only a display-policy estimate and must NOT become reportedCapacity "+
        "or reportedUses. Obtain the owner's Muse-screen confirmation before merging."
      : "The original owner-authored comment reports "+remaining+" remaining. Total "+total+" is "+
        (hasTotal?"explicitly reported":hasUsed?"calculated from remaining + used":"retained from an earlier reviewed dated snapshot")+
        "; used "+used+" is "+(hasUsed?"owner-reported":"derived from that total")+
        ". The comment does NOT explicitly say the figures came from the owner's own Muse invite screen. "+
        "Obtain that confirmation before merging. This is not a live or Muse-verified balance."
  };
}

// Auto-review only exact literal self-reports from the stable original GitHub
// owner. The optional path never synthesizes a screen confirmation.
function selfReportedOwnerProposal(issue,comment,catalog,code,item) {
  const report=parseSelfReportedOwnerCount(comment,code);
  if(!report || !eligibleSelfReportedOwnerIssue(issue,item,comment))return null;
  if(item.usageReportedAt && item.usageReportedAt>report.date)
    return {outcome:"needs-review",kind:"count",code,reason:"A newer owner report is already published."};
  if(report.total===undefined && Number.isInteger(item.reportedCapacity) &&
      report.remaining>item.reportedCapacity)
    return {outcome:"needs-review",kind:"count",code,reason:"Remaining invites exceed the previously published total."};
  if(matchesSelfReportedQuota(report,item))
    return {outcome:"duplicate",kind:"count",code,reason:"This dated owner report is already published."};
  const data=structuredClone(catalog);
  const target=data.find(row=>row.code===code);
  const previous=target.reportedRemaining??(Number.isInteger(target.reportedCapacity)&&Number.isInteger(target.reportedUses)
    ? target.reportedCapacity-target.reportedUses:null);
  // Repeating the same remainder without a changed complete report should
  // never re-date the previously reviewed figure or increment its revisions.
  if(report.total===undefined && previous===report.remaining && target.usageReportedAt)
    return {outcome:"duplicate",kind:"count",code,reason:"The reported remaining count is already published."};
  if(report.total===undefined && Number.isInteger(target.reportedCapacity) && Number.isInteger(target.reportedUses))
    return {outcome:"needs-review",kind:"count",code,reason:"Existing complete quota requires explicit total and used figures or a confirmed legacy report; no historical total was discarded."};
  delete target.reportedCapacity;
  delete target.reportedUses;
  delete target.reportedRemaining;
  if(report.total===undefined)target.reportedRemaining=report.remaining;
  else {target.reportedCapacity=report.total;target.reportedUses=report.used;}
  if(target.usageReportedAt)target.quotaUpdateCount=(target.quotaUpdateCount||0)+1;
  target.usageReportedAt=report.date;
  const errors=validateCatalog(data);
  if(errors.length) return {outcome:"needs-review",kind:"count",code,reason:errors.join("; ")};
  return {outcome:"proposal",kind:"count",code,action:"update quota",data,
    branch:"auto/comment-"+issue.number+"-"+comment.id+"-count",
    issueNumber:issue.number,commentId:comment.id,reporter:comment.user.login,
    notice:"Dated self-report from the original GitHub contributor matched by numeric ID. Muse-screen confirmation is optional; no confirmation was fabricated. No live Muse balance or unreported total/used figure is asserted."};
}

// This parser never promotes an informal conversation into a verified report.
export function planCommentProposal(issue, comment, catalog) {
  if (isAnonymousTelegramFeedback(comment)) return {outcome:"ignored",reason:"Anonymous Telegram feedback is manual-review only."};
  if (!Array.isArray(catalog) || typeof comment?.body !== "string" ||
      comment.body.length > MAX_COMMENT || !comment.user?.login ||
      comment.user?.type === "Bot" || comment.user?.login.endsWith("[bot]") ||
      comment.user?.login === "eplus-bot" ||
      !Number.isSafeInteger(comment.id) || comment.id <= 0) return {outcome:"ignored"};
  if (hasForeignCodeReference(comment.body,issueCodes(issue))) return {outcome:"ignored"};
  const code = feedbackCodeForIssue(issue,catalog,comment.body);
  if (!code) return {outcome:"ignored"};
  const fields = lines(comment.body);
  // This format is meant to be unambiguous. Previously the first repeated
  // field silently won, so a copied/edited owner report could publish the
  // wrong count even though a conflicting value appeared later in the text.
  if (fields["Update type"] === "Owner count") {
    const relevant=new Set(["Code","Update type","Remaining invites","Total invites",
      "Used invites","Owner confirmation"]);
    const seen=new Set();
    for(const row of comment.body.split(/\r?\n/)) {
      const match=/^([A-Za-z][A-Za-z ]{1,48}):\s*(.*)$/.exec(row.trim());
      if (!match || !relevant.has(match[1])) continue;
      if (seen.has(match[1])) return {outcome:"needs-review",kind:"count",code,
        reason:"Duplicate owner-count field: "+match[1]+". Keep exactly one value."};
      seen.add(match[1]);
    }
  }
  const item = catalog.find(entry=>entry.code===code);
  if (!item) return {outcome:"ignored"};
  const selfReport=selfReportedOwnerProposal(issue,comment,catalog,code,item);
  if(selfReport)return selfReport;
  if (fields.Code !== code) {
    const prose=parseConfirmedOwnerProse(comment,code);
    if(prose) {
      // Delegate identity, quota and catalog validation to the same structured
      // planner. Keep the actual source comment ID and timestamp in the PR.
      const normalized="Code: "+code+"\nUpdate type: Owner count\nRemaining invites: "+prose.remaining+
        "\nTotal invites: "+prose.total+"\nUsed invites: "+prose.used+
        "\nOwner confirmation: "+prose.confirmation;
      return planCommentProposal(issue,{...comment,body:normalized},catalog);
    }
    return narrativeOwnerCount(issue,comment,catalog,code,item) || {outcome:"ignored"};
  }
  let kind, body, title;
  const header = "### Invite code\n\n"+code+"\n\n### Listing platform\n\n"+listedPlatform(item)+"\n\n";
  if (fields.Result) {
    if (!outcomes.has(fields.Result)) return {outcome:"needs-review",code,reason:"No standard redemption outcome was selected."};
    kind="feedback";
    title="[Code feedback] "+code;
    body=header+"### What happened?\n\n"+outcomes.get(fields.Result)+"\n";
    // A later comment cannot silently overwrite a newer dated catalog report.
    const posted=String(comment.created_at||"").slice(0,10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(posted) ||
        (item.checkedAt && item.checkedAt > posted)) {
      return {outcome:"needs-review",code,reason:"Feedback is older than the latest catalog check."};
    }
  } else if (fields["Update type"] === "Owner count") {
    kind="count";
    title="[Count update] "+code;
    if (!confirmsOwnerScreen(fields["Owner confirmation"])) {
      return {outcome:"needs-review",code,reason:"Owner confirmation is required for quota updates."};
    }
    if (!CODE.test(code) || !fields["Remaining invites"] && !fields["Total invites"]) {
      return {outcome:"needs-review",code,reason:"Provide an actual quota figure."};
    }
    // The current comment form only asks for Remaining. Preserve optional
    // historical Total/Used lines for genuinely legacy comments, without
    // injecting two empty, obsolete headings into new Issue proposals.
    body=header+
      "### Remaining invites shown by Muse\n\n"+(fields["Remaining invites"]||"_No response_")+"\n\n"+
      (fields["Total invites"]
        ? "### Total invite quota shown by Muse (if known)\n\n"+fields["Total invites"]+"\n\n" : "")+
      (fields["Used invites"]
        ? "### Already used invites (if known)\n\n"+fields["Used invites"]+"\n\n" : "")+
      "### Confirmation\n\n- [x] I confirm that these figures came from a Muse invite screen, not from copy-click counts or guesses.\n";
  } else {
    return {outcome:"ignored"};
  }
  if (!Number.isFinite(Date.parse(comment.created_at||""))) {
    return {outcome:"needs-review",code,reason:"Comment is missing a reliable timestamp."};
  }
  const synthetic={
    number:comment.id,title,body,user:comment.user,
    created_at:comment.created_at,updated_at:comment.created_at,
    state:"open"
  };
  try {
    const proposed=planIssueChange(synthetic,catalog,{commentReport:true});
    if (proposed.outcome!=="proposal") {
      return {...proposed,code,kind};
    }
    return {...proposed,kind,code,
      branch:"auto/comment-"+issue.number+"-"+comment.id+"-"+kind,
      issueNumber:issue.number,commentId:comment.id,reporter:comment.user.login};
  } catch(error) {
    return {outcome:"needs-review",code,kind,
      reason:String(error.message).slice(0,250)};
  }
}

async function api(method,path,token,body,allow404=false) {
  const response=await fetch(API+path,{
    method,
    headers:{
      Authorization:"Bearer "+token,
      Accept:"application/vnd.github+json",
      "X-GitHub-Api-Version":"2022-11-28",
      ...(body===undefined?{}:{"Content-Type":"application/json"})
    },
    ...(body===undefined?{}:{body:JSON.stringify(body)}),
    signal:AbortSignal.timeout(25000)
  });
  if(allow404&&response.status===404)return null;
  if(!response.ok)throw Error("GitHub "+method+" "+path+" HTTP "+response.status+
    " "+(await response.text()).slice(0,180));
  return response.status===204?null:response.json();
}

// A recognized but rejected report must not disappear behind a green workflow.
async function notifyReviewRequired(issueNumber,commentId,reason,token) {
  const marker="<!-- muse-comment-needs-review:"+commentId+" -->";
  for(let page=1;page<=10;page++){
    const comments=await api("GET","issues/"+issueNumber+"/comments?per_page=100&page="+page,token);
    if(comments.some(row=>row.user?.login==="github-actions[bot]" &&
        row.body?.includes(marker)))return;
    if(comments.length<100)break;
    if(page===10)throw Error("Too many comments to deduplicate feedback notices.");
  }
  const instructions=reason==="Owner confirmation is required for quota updates."
    ? "If you are the original GitHub owner, edit your comment to contain only the three lines Code, Update type: Owner count, and Remaining invites (no extra prose). For the legacy form enter the exact confirmation line: " +
      "\`Owner confirmation: I confirm these figures came from my own Muse invite screen.\` " +
      "Only do this if you actually checked the numbers in your own Muse account."
    : "Please edit your original comment to correct the report or ask a maintainer to review it.";
  await api("POST","issues/"+issueNumber+"/comments",token,{
    body:marker+"\n⚠️ **No PR created for comment #"+commentId+"**: "+
      String(reason||"Requires maintainer review.").slice(0,250)+"\n\n"+
      instructions+"\n\nNo public catalog data was changed."
  });
}

export async function proposeCommentDraft({
  repository=process.env.GITHUB_REPOSITORY,
  token=process.env.GH_TOKEN,
  issueNumber=Number(process.env.ISSUE_NUMBER),
  commentId=Number(process.env.COMMENT_ID),
  catalog
}={}) {
  if(repository!==REPO || !token || !Number.isSafeInteger(issueNumber)||issueNumber<=0||
    !Number.isSafeInteger(commentId)||commentId<=0) throw Error("Trusted repository, token and comment IDs required.");
  const roots=JSON.parse(readFileSync(new URL("../data/code-issues.json",import.meta.url),"utf8"));
  const entries=withCanonicalIssueRefs(catalog??readCatalog(),roots);
  const [issue,comment]=await Promise.all([
    api("GET","issues/"+issueNumber,token),
    api("GET","issues/comments/"+commentId,token)
  ]);
  if(comment.issue_url?.split("/").at(-1)!==String(issueNumber) || issue.pull_request) {
    return {outcome:"ignored",reason:"Comment does not belong to a canonical Issue"};
  }
  const eligible=parseReviewableFeedback(issue,comment,entries);
  // Even when a subjective report does not change the current catalog status
  // (same outcome, an older report or a negative owner claim), it deserves a
  // review-only JSON ledger proposal, not an invisible uncounted comment.
  const proposalForReport=(catalog,change)=>({
    outcome:"proposal",kind:"feedback",code:eligible.code,
    branch:"auto/comment-"+issue.number+"-"+comment.id+"-feedback",
    data:catalog,reporter:comment.user.login,
    action:"review community experience for persistent feedback ledger",
    notice:"Review the original comment before merging. This records a self-reported experience, not a Muse-verified redemption."+
      (change?.reason ? " Status was not changed: "+change.reason : "")
  });
  let planned=planCommentProposal(issue,comment,entries);
  if(eligible && planned.outcome!=="proposal") {
    planned=proposalForReport(entries,planned);
  }
  if(planned.outcome!=="proposal") {
    if(planned.outcome==="needs-review") {
      await notifyReviewRequired(issueNumber,commentId,planned.reason,token);
    }
    console.log(JSON.stringify(planned));
    return planned;
  }
  const {code,kind,branch}=planned;
  const existing=await api("GET","pulls?state=open&per_page=100",token);
  const own=existing.filter(pr=>pr.head?.repo?.full_name===REPO);
  const same=own.find(pr=>pr.head.ref===branch);
  if(same)return {outcome:"already-open",url:same.html_url,code};
  // Reject overlapping unreviewed changes to the SAME entry from other PRs.
  const ref=await api("GET","git/ref/heads/main",token);
  const mainSha=ref.object.sha;
  // The workflow already has a trusted checkout of main. Reading committed
  // Git objects avoids one REST request per catalog record (hundreds today).
  // If main advanced after checkout, do not fall back to a full API crawl:
  // the scheduled reconciler can retry on a fresh checkout.
  const committed=readCommittedCatalog(mainSha);
  if(!committed)return {outcome:"retry-main-changed",reason:"Main advanced; retry on a fresh trusted checkout."};
  const committedRoots=JSON.parse(execFileSync("git",["show",mainSha+":data/code-issues.json"],{encoding:"utf8"}));
  const mainCatalog=withCanonicalIssueRefs(committed,committedRoots);
  const mainReport=parseReviewableFeedback(issue,comment,mainCatalog);
  let current=planCommentProposal(issue,comment,mainCatalog);
  if(mainReport && current.outcome!=="proposal") {
    current=proposalForReport(mainCatalog,current);
  }
  if(current.outcome!=="proposal") {
    if(current.outcome==="needs-review") {
      await notifyReviewRequired(issueNumber,commentId,current.reason,token);
    }
    return current;
  }
  // Independent branches from main only; never stack on an unmerged PR.
  for(const pr of own) {
    if(!pr.head.ref.startsWith("auto/"))continue;
    const title=/^data: review (.+) (?:invite|count|feedback) \(issue #[1-9][0-9]*\)$/.exec(String(pr.title||""));
    const grouped=title ? title[1].split(", ") : [];
    if (grouped.includes(code) ||
        String(pr.title||"").startsWith("data: review "+code+" ")) {
      return {outcome:"needs-review",code,kind,reason:"A PR already changes this code: "+pr.html_url};
    }
  }
  // Existing leftover branches are never modified. Repeated event delivery is idempotent.
  const existingBranch=await api("GET","git/ref/heads/"+branch.split("/").map(encodeURIComponent).join("/"),token,undefined,true);
  if(existingBranch)return {outcome:"needs-review",code,reason:"Previous proposal branch exists; review before retry: "+branch};
  const parent=await api("GET","git/commits/"+mainSha,token);
  const entriesToCommit=[];
  const addFile=async(path,content)=>{
    const blob=await api("POST","git/blobs",token,{content,encoding:"utf-8"});
    entriesToCommit.push({path,mode:"100644",type:"blob",sha:blob.sha});
  };
  if(kind==="feedback") {
    // This JSON update is part of the exact PR reviewed by a maintainer.
    // The count only changes after merge; a page build never recounts comments.
    if(!mainReport)throw Error("Cannot record an unvalidated feedback comment");
    const path=ledgerPath(code);
    const published=await api("GET","contents/"+path+"?ref="+mainSha,token,undefined,true);
    if(published && published.encoding!=="base64")throw Error("Unexpected reviewed ledger encoding");
    const previous=published ? JSON.parse(Buffer.from(
      published.content.replace(/\s/g,""),"base64").toString("utf8")) : null;
    const updated=addReviewedFeedback(previous,mainReport);
    if(!updated.changed) return {outcome:updated.reason,kind,code};
    await addFile(path,JSON.stringify(updated.ledger,null,2)+"\n");
  }
  // A second user's same-outcome report changes the ledger, even if it does
  // not change catalog status. First reports can update both files atomically.
  if(JSON.stringify(mainCatalog)!==JSON.stringify(current.data)) {
    const record=changedRecord(mainCatalog,current.data,code);
    await addFile(record.path,record.content);
  }
  if(!entriesToCommit.length)throw Error("No reviewed feedback or catalog change to commit");
  if((await api("GET","git/ref/heads/main",token)).object.sha!==mainSha)return {outcome:"retry-main-changed",reason:"Main advanced before proposal creation."};
  const tree=await api("POST","git/trees",token,{base_tree:parent.tree.sha,
    tree:entriesToCommit});
  const commit=await api("POST","git/commits",token,{
    message:"data: review "+code+" community "+kind+" (comment "+commentId+")",
    tree:tree.sha,parents:[mainSha]});
  await api("POST","git/refs",token,{ref:"refs/heads/"+branch,sha:commit.sha});
  const countCandidate=kind==="count" && current.action==="update quota";
  const pr=await api("POST","pulls",token,{
    title:"data: review "+code+" "+kind+" from comment #"+commentId,
    head:branch,base:"main",draft:false,maintainer_can_modify:true,
    body:[
      countCandidate ? "## Owner count — pending automated validation" : "## Community feedback — requires human review","",
      "Original Issue: #"+issueNumber,
      "Source comment: https://github.com/"+REPO+"/issues/"+issueNumber+"#issuecomment-"+commentId,
      "Reporter: @"+current.reporter,"Code: **"+code+"**",
      "Action: "+current.action,"",
      current.notice||"Self-reported community data, never Muse-verified.","",
      "### Before merging",
      "- [ ] Confirm source, reporter, date, and consistency with newer reports",
      "- [ ] Verify ownership before accepting any quota claim",
      countCandidate ? "- [ ] Check the literal dated owner-reported count; screen confirmation is optional for matching original contributors" : "- [ ] Confirm the source if additional human review is required",
      "- [ ] Check CI and preview",
      "- [ ] Review the resulting catalog diff and per-code feedback JSON ledger",
      "",
      countCandidate ? "Eligible for automatic review after source, owner, record and CI checks." :
      "No auto-merge and no automatic Issue closure. The original Issue stays available for discussion."
    ].join("\n")
  });
  await api("POST","issues/"+issueNumber+"/comments",token,{
    body:"<!-- muse-comment-draft-pr:"+commentId+" -->\nPrepared [PR #"+pr.number+"]("+pr.html_url+
      ") for the report on **"+code+"**. "+(countCandidate ? "Automatic review requires matching owner, source, record and CI." :
        "A maintainer must approve it before any website status changes.")
  });
  try {
    await api("POST","actions/workflows/validate.yml/dispatches",token,{ref:branch});
  } catch(error) {
    console.warn("Validation dispatch needs manual retry: "+error.message);
  }
  console.log("Created PR #"+pr.number+" from comment "+commentId+" on Issue #"+issueNumber);
  return {outcome:"created",number:pr.number,url:pr.html_url,code};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  await proposeCommentDraft();
}
