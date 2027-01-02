/* Trusted main-only Issue comment handler. Feedback never edits public code status. */
import { readFileSync, appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { issueCodes, issueMarker, originalIssueNumber, withCanonicalIssueRefs, REPO } from "./code-issue-map.mjs";
import { readCatalog } from "./catalog.mjs";
import { fetchGitHubJson, GitHubRateLimitError, GitHubRequestDeadlineError, githubRequestTimeout } from "./github-api.mjs";
import { isRateLimited } from "./lifecycle-api-capacity.mjs";

import {planCommentProposal} from "./feedback-comment-to-pr.mjs";
import {parseReviewableFeedback} from "./feedback-ledger.mjs";

const ACK_MARKER = "<!-- muse-code-feedback-reopened -->";
// Reserve the rest of the five-minute job for reporting and the proposal step.
const MODERATION_BUDGET_MS = 90_000;

export function feedbackCodeForIssue(issue, catalog, commentBody="") {
  if (!issue || issue.pull_request || !Number.isSafeInteger(issue.number)) return null;
  const codes = issueCodes(issue);
  // A multi-code Issue may be the canonical thread for several separate
  // listings. Prefer the explicitly named code in the user's feedback.
  const requested = /^Code:\s*([A-Z0-9-]{4,32})\s*$/mi.exec(commentBody)?.[1];
  const ordered = requested && codes.includes(requested)
    ? [requested,...codes.filter(code=>code!==requested)] : codes;
  for (const code of ordered) {
    const item = catalog.find(entry=>entry.code===code);
    if (!item) continue;
    const canonicalNumber = originalIssueNumber(item);
    if (canonicalNumber !== null) {
      if (canonicalNumber===issue.number) return code;
      continue;
    }
    if (String(issue.body || "").includes(issueMarker(code)) ||
        String(issue.body || "").includes("<!-- muse-code-feedback-root:" + code + " -->")) return code;
  }
  return null;
}

// Extract explicitly labelled codes and inline Markdown referral codes.
// Do not treat arbitrary six-character words in ordinary feedback as codes.
function commentCodeReferences(body) {
  if (typeof body !== "string") return [];
  const labels = [...body.matchAll(/^[ \t]*(?:邀请码|邀请代码|Invite\s+code|Code|C[oó]digo|Mã\s*mời)\s*[:：]\s*(?:\*\*|`)?([A-Z0-9]{6})(?:\*\*|`)?[ \t]*$/gimu)]
    .map(match=>match[1].toUpperCase());
  // In natural-language promotions (e.g. Portuguese), a code often follows
  // a colon mid-sentence as bold or inline-code Markdown.
  if (/(?:\b(?:code|c[oó]digo|codice|invite)\b|mã\s*mời|邀请码|邀请代码)/iu.test(body)) {
    for (const match of body.matchAll(/[:：][ \t]*(?:\*\*([A-Z0-9]{6})\*\*|`([A-Z0-9]{6})`)(?![A-Z0-9])/gu)) {
      labels.push(match[1] || match[2]);
    }
  }
  return [...new Set(labels)];
}

export function hasForeignCodeReference(body, canonicalCodes) {
  if (!Array.isArray(canonicalCodes) || !canonicalCodes.length) return false;
  const allowed = new Set(canonicalCodes.map(code=>code.toUpperCase()));
  return commentCodeReferences(body).some(code=>!allowed.has(code));
}

// Delete only unmistakable single-code referral promotions with the official
// join URL and no mention of the canonical code. Ambiguous mismatches are
// preserved for moderation but must not reopen an unrelated Issue.
export function unrelatedReferralCode(body, canonicalCodes) {
  if (typeof body !== "string" || body.length > 3500 ||
      !Array.isArray(canonicalCodes) || !canonicalCodes.length ||
      !/https:\/\/muse\.ai\/join(?:[/?#]|\s|$)/i.test(body)) return null;
  const codes=commentCodeReferences(body);
  if (codes.length !== 1) return null;
  const candidate=codes[0];
  if (canonicalCodes.some(code=>code.toUpperCase()===candidate ||
      new RegExp("(^|[^A-Z0-9])"+code+"([^A-Z0-9]|$)","i").test(body))) return null;
  return candidate;
}

// Bare codes and promotional/thank-you comments are not actionable feedback.
// Keep malformed but relevant reports visible for correction, including narrative
// reports; do not infer ownership or a quota from this intent check.
// A bare code, thanks, or an unmistakable referral advertisement without a
// new report is not a reason to keep an already-published discussion open.
export function isNonActionableFeedback(body) {
  const text=String(body||"").trim();
  if(/^[A-Z0-9]{6}$/i.test(text)||/^(?:thanks|thank you|great work)[!. ]*$/i.test(text))return true;
  // A free-form promotional pitch with an incidental remaining-count claim is
  // not a structured quota update. Keep it on the existing thread but do not
  // reopen a published Issue or elevate the number to catalog data. Deliberate
  // reports using the supported owner forms are handled below as before.
  if(/^Update:\s*\d+\s+(?:uses?|invites?|slots?|spots?)\s+left\b/i.test(text) &&
    /\b(?:redeem|join(?:ing)?|bonus|reward(?:ed)?|free|never pay)\b/i.test(text) &&
    /\b(?:muse\.ai\/join|48\s*h(?:ours?)?|tokens?)\b/i.test(text) &&
    !/\b(?:tried|failed|rejected|expired|invalid|exhausted|not work|could not|cannot|fully redeemed)\b/i.test(text) &&
    !/^(?:\s*(?:Code|Update type|Remaining invites|Total invites|Used invites|Owner confirmation)\s*:)/im.test(text))return true;

  if(!text)return false;
  // Preserve any actual count, result, ownership confirmation, or report of
  // a redemption problem, even if the comment also contains an advertisement.
  if(/^(?:\s*(?:Result|Update type|Remaining invites|Total invites|Used invites|Owner confirmation)\s*:)/im.test(text)||
    /\b(?:tried|worked|failed|rejected|accepted|exhausted|expired|invalid|not work|could not|remaining|redeemed|used|uses? left|invites? left|slots? left|owner count|owner update)\b/i.test(text)||
    /\b\d+\s+(?:uses?|invites?|slots?|spots?)\b/i.test(text))return false;
  return /\b(?:still active|still open for new users|still available|still works)\b/i.test(text)&&
    /\b(?:redeem|join)\b/i.test(text)&&
    /\b(?:48 hours|billion tokens|muse\.ai\/join)\b/i.test(text);
}
export function hasFeedbackIntent(body) {
  const text=String(body||"").trim();
  if(!text || isNonActionableFeedback(text))return false;
  if(/^\/remaining (?:0|[1-9]\d?)(?:\r?\n|$)/.test(text))return true;
  return /^(?:\s*(?:Result|Update type|Remaining invites|Total invites|Used invites|Owner confirmation)\s*:)/im.test(text) ||
    /\b(?:tried|worked|works|failed|rejected|accepted|exhausted|expired|invalid|not work|could not redeem|remaining|owner update|owner count|redeemed|fully used|uses? left|invites? left|slots? left)\b/i.test(text) ||
    /(?:剩余|剩餘|用完|已满|失效|無效|兑换失败|兌換失敗|残り|期限切れ|利用でき|使え|còn lại|hết lượt|không dùng được|đã dùng|funcionou|falhou|restantes|esgotado|agotado|no funciona|verbleibend|abgelaufen|échoué|restant)/iu.test(text);
}

// Anonymous Telegram reports are preserved on the canonical Issue for manual
// review. The service credential is not the identity of the reporting user.
// Match the existing bot envelope AND an authorized GitHub author, not a
// user-controlled marker alone. Ordinary maintainer comments stay actionable.
export function isAnonymousTelegramFeedback(comment) {
  if (!["hoangsvit","eplus-bot"].includes(comment?.user?.login) ||
      typeof comment.body !== "string") return false;
  return /^<!-- muse-telegram-feedback-update:\d+ -->\r?\nCode: [A-Z0-9]{6}\r?\nResult: (?:Muse accepted my code|Muse rejected or could not redeem my code)\r?\nSource: Telegram community report \(anonymous; not verified\)\r?\n\r?\nA user reported this result through Telegram\. This bot-authored comment\r?\nis for \*\*maintainer review only\*\*\. It does not validate redemption,\r?\nverify ownership or update the published catalog automatically\.\s*$/.test(comment.body);
}

export function shouldReopen(issue, comment, catalog) {
  if (isAnonymousTelegramFeedback(comment)) return false;
  if (!comment || !Number.isSafeInteger(comment.id) ||
      !comment.body?.trim() || !comment.user?.login ||
      comment.user.type === "Bot" ||
      comment.user.login.endsWith("[bot]") || comment.user.login === "eplus-bot") return false;
  // A queued publication comment can arrive after the maintainer closed the
  // thread. Never treat that older notice as new feedback. Keep later edits
  // actionable and do not suppress reports from other contributors.
  const closedAt=Date.parse(issue?.closed_at);
  const postedAt=Date.parse(comment.updated_at || comment.created_at);
  if(comment.user.login==="hoangsvit" && postedAt<=closedAt &&
      /\b(?:is live after #\d+|published|publication confirmed|updated via #\d+ and verified on the)\b/i.test(comment.body) &&
      /https:\/\/muse\.eplus\.dev\/codes\/[A-Z0-9]{6}\//.test(comment.body))return false;
  return issue?.state === "closed" && hasFeedbackIntent(comment.body) && Boolean(feedbackCodeForIssue(issue, catalog)) &&
    !hasForeignCodeReference(comment.body,issueCodes(issue));
}

async function github(method, path, token, body, request=fetch, retryOptions={}) {
  if(method==="GET")return fetchGitHubJson("repos/"+REPO+"/"+path,token,{...retryOptions,fetchImpl:request});
  const response = await request("https://api.github.com/repos/" + REPO + "/" + path, {
    method,
    headers: {
      Authorization: "Bearer " + token,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(body === undefined ? {} : { "Content-Type": "application/json" })
    },
    ...(body === undefined ? {} : {body: JSON.stringify(body)}),
    signal: AbortSignal.timeout(githubRequestTimeout(retryOptions.deadline,retryOptions.now))
  });
  if (!response.ok) {
    let message="";
    try { if(typeof response.text==="function")message=await response.text(); }
    catch { /* Status and headers still classify throttling when the body fails. */ }
    if(isRateLimited(response.status,response.headers,message))
      throw new GitHubRateLimitError(response.status,path,"write throttled; reprocess original event",
        response.headers?.get("x-ratelimit-reset"),response.headers?.get("retry-after"));
    throw Error("GitHub " + method + " " + path + ": HTTP " + response.status);
  }
  return response.status === 204 ? null : response.json();
}

export async function reopenOnFeedback({
  repository=process.env.GITHUB_REPOSITORY,
  token=process.env.GH_TOKEN,
  issueNumber=Number(process.env.ISSUE_NUMBER),
  commentId=Number(process.env.COMMENT_ID),
  request=fetch,
  retryOptions={},
  catalog
} = {}) {
  if (repository !== REPO || !token ||
      !Number.isSafeInteger(issueNumber) || issueNumber <= 0 ||
      !Number.isSafeInteger(commentId) || commentId <= 0) {
    throw Error("Trusted repository, token, issue and comment identifiers required");
  }
  const now=retryOptions.now??Date.now;
  const deadline=Math.min(retryOptions.deadline??Infinity,now()+MODERATION_BUDGET_MS);
  const options={...retryOptions,now,deadline};
  const api=async(method,path,body)=>{
    try { return await github(method,path,token,body,request,options); }
    catch(error) {
      // A write may time out at the shared deadline. Its outcome is unknown;
      // report deferral, never replay a possibly committed write automatically.
      if(now()>=deadline && ["AbortError","TimeoutError"].includes(error?.name))
        throw new GitHubRequestDeadlineError();
      throw error;
    }
  };
  // No retries between revalidation and destructive moderation. A throttled
  // fresh read fails closed so a later run reclassifies the event from scratch.
  const fresh=path=>github("GET",path,token,undefined,request,{...options,maxAttempts:1});
  const rawEntries = catalog ?? readCatalog();
  const roots = catalog ? {} : JSON.parse(readFileSync(new URL("../data/code-issues.json", import.meta.url), "utf8"));
  const entries = withCanonicalIssueRefs(rawEntries, roots);
  const issue = await api("GET", "issues/" + issueNumber);
  const comment = await api("GET", "issues/comments/" + commentId);
  if (comment.issue_url?.split("/").at(-1) !== String(issueNumber)) {
    return {outcome:"ignored",reason:"Comment does not belong to this Issue."};
  }
  if (isAnonymousTelegramFeedback(comment)) {
    console.log("Anonymous Telegram report retained for manual review on Issue #" + issueNumber);
    return {outcome:"ignored",reason:"Anonymous Telegram feedback; no automated lifecycle or catalog change."};
  }
  // Moderate only unmistakably unrelated referral promotions (single labelled
  // code + official Muse join URL, excluding the canonical Issue's code).
  // Delete through trusted main; never reopen the Issue, create a candidate,
  // assign an arbitrary contributor, or publish a catalog record from a comment.
  const human=comment?.user?.login && comment.user.type!=="Bot" &&
    !comment.user.login.endsWith("[bot]") && comment.user.login!=="eplus-bot";
  const foreign=human ? unrelatedReferralCode(comment.body,issueCodes(issue)) : null;
  if (foreign && feedbackCodeForIssue(issue,entries)) {
    const [latestIssue,latestComment]=await Promise.all([
      fresh("issues/"+issueNumber),fresh("issues/comments/"+commentId)
    ]);
    // Require unchanged classification inputs and the same association.
    // GitHub has no atomic conditional comment DELETE; minimize the race
    // window and preserve the comment whenever either snapshot changed.
    if(latestIssue.number!==issueNumber || latestIssue.pull_request ||
       latestIssue.title!==issue.title || latestIssue.body!==issue.body ||
       latestIssue.state!==issue.state || latestIssue.locked!==issue.locked ||
       latestIssue.updated_at!==issue.updated_at ||
       latestComment.id!==commentId || latestComment.issue_url!==comment.issue_url ||
       latestComment.body!==comment.body || latestComment.updated_at!==comment.updated_at ||
       latestComment.user?.id!==comment.user?.id ||
       latestComment.user?.login!==comment.user?.login ||
       latestComment.user?.type!==comment.user?.type ||
       !feedbackCodeForIssue(latestIssue,entries) ||
       unrelatedReferralCode(latestComment.body,issueCodes(latestIssue))!==foreign) {
      console.log("Preserved comment: Issue or comment changed during moderation; review current state.");
      return {outcome:"blocked",issueNumber,reason:"Moderation inputs changed; reprocess original event."};
    }
    await api("DELETE","issues/comments/"+commentId);
    console.log("Removed unrelated invite promotion on Issue #"+issueNumber);
    return {outcome:"deleted",issueNumber,code:foreign};
  }
  if (human && feedbackCodeForIssue(issue,entries) &&
      hasForeignCodeReference(comment.body,issueCodes(issue))) {
    console.log("Blocked mismatched code feedback on Issue #"+issueNumber);
    return {outcome:"blocked",issueNumber};
  }
  if (!shouldReopen(issue, comment, entries)) {
    console.log("No action: not new community feedback on a closed canonical code Issue.");
    return { outcome:"ignored" };
  }
  const code = feedbackCodeForIssue(issue, entries, comment.body);
  // The proposal step still runs on closed Issues and posts correction advice.
  // Never suppress a reviewable redemption or a valid quota change.
  const plan=planCommentProposal(issue,comment,entries);
  if (!parseReviewableFeedback(issue,comment,entries) &&
      (plan.outcome==="duplicate" ||
       (plan.outcome==="needs-review" && /^(Owner confirmation is required|Duplicate owner-count field|Provide an actual quota figure)/.test(plan.reason)))) {
    return {outcome:"ignored",reason:plan.reason};
  }
  // Marker prevents the older accepted-Issue reconciler from closing the
  // reopened feedback thread during the next Pages deployment.
  const note = ACK_MARKER + "\nNew community feedback for **" + code +
    "** by @" + comment.user.login + " has been received. Reopening this existing " +
    "Issue for maintainer review. A comment is **not** verification by Muse.";
  const comments = await api("GET", "issues/" + issueNumber + "/comments?per_page=100");
  if (!comments.some(x => x.user?.login === "github-actions[bot]" &&
       x.body?.includes(ACK_MARKER))) {
    await api("POST", "issues/" + issueNumber + "/comments", {body:note});
  }
  await api("PATCH", "issues/" + issueNumber, {state:"open"});
  console.log("Reopened original Issue #" + issueNumber + " for " + code);
  return { outcome:"reopened", issueNumber, code };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let result;
  try { result=await reopenOnFeedback(); }
  catch(error) {
    if(error instanceof GitHubRateLimitError || error instanceof GitHubRequestDeadlineError) {
      const throttled=error instanceof GitHubRateLimitError;
      const message=throttled
        ?"Feedback processing deferred by GitHub rate limit. Rerun after the indicated reset; inspect any earlier completed writes."
        :"Feedback processing deferred by the shared request deadline. Reprocess the original event; inspect any earlier completed writes.";
      console.warn("::warning title=Feedback deferred::"+message+" No subsequent proposal step was started.");
      if(process.env.GITHUB_STEP_SUMMARY)appendFileSync(process.env.GITHUB_STEP_SUMMARY,"### Feedback deferred\n"+message+"\n");
    }
    throw error;
  }
  // Never propose feedback from a deleted or mismatched comment.
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT,
    "deleted="+(result.outcome==="deleted"?"true":"false")+"\n"+
    "blocked="+(result.outcome==="blocked"?"true":"false")+"\n");
}
