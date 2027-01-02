import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { loadDeployedAncestry } from "./deployed-ancestry.mjs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { planTelegramIssue } from "./issue-to-pr.mjs";
import { readCatalog, recordPath } from "./catalog.mjs";
import { isShareCodeIssue, issueCodes, originalIssueNumber, parseInviteCodes } from "./code-issue-map.mjs";
import { CHANNEL_PROMO_LINE } from "./channel-promo.mjs";

const REPO = "ePlus-DEV/muse-invite-hub";
const ORIGIN = "https://muse.eplus.dev";
const MARKER = "<!-- muse-accepted-contribution -->";
const SHA = /^[a-f0-9]{40}$/;
const CODE = /^[A-Z0-9]{6}$/;

export function acceptedCandidate(pr) {
  const match = /^auto\/issue-([1-9][0-9]*)-(invite|count|feedback)$/.exec(pr?.head?.ref || "");
  if (!match || !pr.merged_at || !SHA.test(pr.merge_commit_sha || "") ||
      pr.head?.repo?.full_name !== REPO || pr.base?.ref !== "main" ||
      !["github-actions[bot]","eplus-bot"].includes(pr.user?.login)) return null;
  const issueNumber = Number(match[1]), kind = match[2];
  if (!Number.isSafeInteger(issueNumber)) return null;
  const single=/\bCode: \*\*([A-Z0-9]{6})\*\*\. Change:/.exec(pr.body || "")?.[1];
  const group=/\bCodes: \*\*([A-Z0-9]{6}(?:, [A-Z0-9]{6}){1,9})\*\*\. Change:/.exec(pr.body || "")?.[1];
  if (!single && !group || (group && kind!=="invite")) return null;
  let codes;
  try {
    codes = parseInviteCodes(group || single);
  } catch { return null; }
  if ((group && codes.length<2) || (single && codes.length!==1)) return null;
  const code=codes[0], label=codes.join(", ");
  const body=pr.body||"";
  const githubSource=body.includes("Prepared from public Issue #" + issueNumber + " by @");
  // Bot-created Telegram submissions use a different, reviewed-only PR header.
  // Historical PRs wrote "undefined" instead of the public sender handle;
  // the original Issue and exact published source are verified below, never
  // the untrusted header's claim about Telegram account ownership.
  const telegramSource=kind==="invite" && codes.length===1 &&
    body.includes("Prepared from consented Telegram contributor ") &&
    body.includes(" in public Issue #"+issueNumber+". GitHub Issue author @") &&
    body.includes("Change: **add Telegram source**.");
  if (!CODE.test(code) ||
      pr.title !== "data: review " + label + " " + kind + " (issue #" + issueNumber + ")" ||
      (!githubSource && !telegramSource)) return null;
  return { issueNumber, kind, code, ...(group?{codes}:{}),
    ...(telegramSource?{telegram:true}:{}),
    prNumber:pr.number, mergeSha:pr.merge_commit_sha };
}

export function acceptanceComment({ code, codes=[code], prNumber }) {
  const links = codes.map(value =>
    "[View " + value + "](" + ORIGIN + "/codes/" + value + "/)");
  return [
    MARKER,
    "✅ **Your contribution has been accepted and published on Muse Invite Hub.**",
    "",
    (codes.length===1?"**Invite code:** ":"**Invite codes:** ") + codes.join(", "),
    (codes.length===1?"**Published detail:** ":"**Published details:** ") + links.join(" · "),
    "**Reviewed PR:** #" + prNumber,
    "",
    "This confirms your contribution was added to our public directory (or its report was updated). " +
      "It does **not** mean Muse has verified redemption, eligibility, or remaining slots.",
    "",
    "We are closing this Issue now. Thank you for contributing!",
    "",
    CHANNEL_PROMO_LINE
  ].join("\n");
}

export function githubApi(request, token, sleep = ms => new Promise(resolve => setTimeout(resolve,ms))) {
  return async (method, path, body) => {
    const options = {
      method,
      headers:{
        "Accept":"application/vnd.github+json",
        "Authorization":"Bearer " + token,
        "X-GitHub-Api-Version":"2022-11-28",
        ...(body === undefined ? {} : {"Content-Type":"application/json"})
      },
      ...(body === undefined ? {} : {body:JSON.stringify(body)}),
    };
    // Only retry reads; never replay a potentially committed comment or state
    // mutation. A transient 502 during comment lookup used to abort closure
    // of every subsequent contribution in the batch.
    let response;
    for (let attempt=0; attempt<5; attempt++) {
      response=await request("https://api.github.com/repos/" + REPO + "/" + path,
        {...options,signal:AbortSignal.timeout(25000)});
      if (method !== "GET" || ![502,503,504].includes(response.status) || attempt===4) break;
      await response.body?.cancel().catch(()=>{});
      await sleep(1000 * 2**attempt + Math.floor(Math.random()*250));
    }
    if (!response.ok) throw Error("GitHub API " + method + " " + path + ": HTTP " + response.status);
    return response.status === 204 ? null : response.json();
  };
}

export async function listOpenIssueNumbers(api) {
  const numbers=new Set();
  for(let page=1;;page++){
    const batch=await api("GET","issues?state=open&sort=created&direction=asc&per_page=100&page="+page);
    if(!Array.isArray(batch)) throw Error("Invalid open Issue list");
    for(const item of batch) if(!item.pull_request && Number.isSafeInteger(item.number)) numbers.add(item.number);
    if(batch.length<100) return numbers;
  }
}

async function issueCommentFlags(api, issueNumber) {
  let accepted = false, feedbackReopened = false, followup = false;
  for (let page = 1; page <= 10; page++) {
    const comments = await api("GET", "issues/" + issueNumber + "/comments?per_page=100&page=" + page);
    for (const entry of comments) {
      if (!["github-actions[bot]","eplus-bot"].includes(entry.user?.login)) {
        if (entry.user?.type!=="Bot" && !entry.user?.login?.endsWith("[bot]") &&
            String(entry.body||"").trim()) followup=true;
        continue;
      }
      if (entry.body?.includes(MARKER)) accepted = true;
      if (entry.body?.includes("<!-- muse-code-feedback-reopened -->")) feedbackReopened = true;
      // Even if the source comment was removed, an outstanding comment proposal
      // belongs to the feedback/owner-count reconciler, not this initial PR.
      if (/^<!-- muse-comment-draft-pr:[1-9][0-9]* -->/.test(entry.body||"")) followup=true;
    }
    if (comments.length < 100) return { accepted, feedbackReopened, followup };
  }
  throw Error("Too many comments to confirm idempotency on Issue #" + issueNumber);
}

// Read the open proposal inventory once per reconciliation pass, rather than
// rescanning it for each published Issue. Unreadable or partial data fails closed.
async function openProposalIssues(api) {
  const numbers=new Set();
  for(let page=1;page<=20;page++){
    const prs=await api("GET","pulls?state=open&sort=created&direction=asc&per_page=100&page="+page);
    if(!Array.isArray(prs))throw Error("Invalid open PR list");
    for(const pr of prs){
      if(pr.state!=="open" || pr.head?.repo?.full_name!==REPO || pr.base?.ref!=="main")continue;
      const ref=/^auto\/(?:issue|comment)-([1-9][0-9]*)-/.exec(pr.head.ref||"");
      if(ref && ["github-actions[bot]","eplus-bot"].includes(pr.user?.login))numbers.add(Number(ref[1]));
      if(["github-actions[bot]","eplus-bot","hoangsvit"].includes(pr.user?.login)){
        const linked=/(?:^|\n)(?:Original Issue:|Tracks Issue)\s*#([1-9][0-9]*)\b/i.exec(pr.body||"");
        if(linked)numbers.add(Number(linked[1]));
      }
    }
    if(prs.length<100)return numbers;
  }
  throw Error("Too many open PRs to confirm outstanding proposals");
}

// Give Pages caches time to converge. A unique probe prevents reusing
// a prior deployment's cached miss. Injected test transports run immediately.
export async function publicationProbe(request, attempt) {
  if (request !== fetch) return attempt;
  if (attempt > 1) await new Promise(resolve => setTimeout(resolve, 1000 * (attempt - 1)));
  return Date.now() + "-" + attempt;
}

async function liveDetailReady(request, code) {
  const url = ORIGIN + "/codes/" + code + "/";
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await request(url + "?accepted-check=" + await publicationProbe(request, attempt), {
        cache:"no-store", signal:AbortSignal.timeout(12000)
      });
      if (response.ok) {
        const html = await response.text();
        if (html.includes("<title>" + code + " Muse Invite Code | Muse Invite Hub</title>") &&
            html.includes('rel="canonical" href="' + url + '"') &&
            !html.includes('name="robots" content="noindex')) return true;
      }
    } catch { /* Retry public pages only; a missing page is never considered live. */ }
  }
  return false;
}

// New merges and comments reorder updated-time pages. Traverse immutable
// creation order, then prefer the latest merge for each Issue. A PR can
// appear twice at a page boundary when an older open PR is merged.
export async function reviewQueue(api, classify) {
  const queue = new Map();
  for (let page = 1;; page++) {
    const prs = await api("GET", "pulls?state=closed&sort=created&direction=asc&per_page=100&page=" + page);
    if (!Array.isArray(prs)) throw Error("Invalid closed PR list");
    for (const pr of prs) {
      const candidate = classify(pr);
      if (candidate) queue.set(pr.number, {pr,candidate});
    }
    if (prs.length < 100) break;
  }
  return [...queue.values()].sort((a,b) => Date.parse(b.pr.merged_at) - Date.parse(a.pr.merged_at));
}

const DIFF_STATUS = new Map([["A","added"],["M","modified"],["D","removed"]]);
export function gitPullFiles(mergeSha) {
  if (!SHA.test(mergeSha || "")) return null;
  try {
    const out = execFileSync("git", [
      "diff-tree","--root","--no-commit-id","--name-status","-z","-r","-m","--first-parent","--no-renames",mergeSha
    ], { encoding:"utf8", maxBuffer:4*1024*1024, timeout:15000, stdio:["ignore","pipe","pipe"] });
    const parts = out.split("\0").filter(Boolean);
    const files = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      files.push({ status: DIFF_STATUS.get(parts[i][0]) || "changed", filename: parts[i + 1] });
    }
    return files;
  } catch { return null; }
}
export function gitCommittedFile(mergeSha, filePath) {
  if (!SHA.test(mergeSha || "") || typeof filePath !== "string" || !filePath || filePath.startsWith("-")) return null;
  try {
    return execFileSync("git", ["show", mergeSha + ":" + filePath], {
      encoding:"utf8", maxBuffer:512*1024, timeout:10000, stdio:["ignore","pipe","pipe"]
    });
  } catch { return null; }
}

// A reviewed duplicate may have been removed in a later cleanup commit.
// Verify both historical and canonical ownership before acknowledging it.
async function duplicateSource(api, candidate, issue, files, record, mapping, readCommittedFile) {
  const {issueNumber,code,mergeSha,kind} = candidate;
  const original = originalIssueNumber(record);
  const owner = issue.user?.id;
  const id = "community-issue-" + issueNumber;
  if (kind !== "invite" || candidate.telegram || candidate.codes || issueCodes(issue).length !== 1 ||
      !Number.isSafeInteger(owner) || owner <= 0 || record.submittedById !== owner ||
      !Number.isSafeInteger(original) || original === issueNumber || mapping?.[code] !== original ||
      files.length !== 1 || files[0].status !== "added" ||
      files[0].filename !== recordPath({id})) return null;
  const canonical = await api("GET","issues/" + original);
  if (canonical.pull_request || canonical.state !== "closed" || canonical.state_reason !== "completed" ||
      canonical.user?.id !== owner || !issueCodes(canonical).includes(code)) return null;
  let rawAdded = readCommittedFile ? readCommittedFile(mergeSha, files[0].filename) : null;
  if (rawAdded === null) {
    const file = await api("GET","contents/" + files[0].filename + "?ref=" + mergeSha);
    if (file.encoding !== "base64") return null;
    rawAdded = Buffer.from(file.content,"base64").toString("utf8");
  }
  let added;
  try { added = JSON.parse(rawAdded); }
  catch { return null; }
  return added?.id === id && added.code === code && added.submittedById === owner &&
    added.feedbackIssueNumber === issueNumber ? original : null;
}

export async function closeAcceptedIssues({
  token, deployedSha, repository=REPO, request=fetch, catalog, mapping, containsMerge, openIssueNumbers, candidates, readPullFiles=null, readCommittedFile=null, verifyClosedPR=null, onPending, onFailure, onClosedTelegramVerified
} = {}) {
  if (repository !== REPO || !token || !SHA.test(deployedSha || "")) {
    throw Error("Expected trusted repo, GitHub token and exact deployed main SHA.");
  }
  const records = catalog ?? readCatalog();
  if (!Array.isArray(records)) throw Error("Trusted production catalog is not an array.");
  const published = new Set(records.map(item => item.code));
  const api = githubApi(request, token);
  const summary = { notified:0, closed:0, pending:0, skipped:0 };
  const seen = new Set();
  // Reconcile missed notifications on future successful deployments. Never rely
  // on an Issue auto-close keyword or unmerged review-only PR contents.
  const pending = new Set();
  const failures = [];
  const queue = candidates ? [...candidates] : await reviewQueue(api, acceptedCandidate);
  let openProposals;
  // Finish canonical submissions before checking duplicates in this deployment.
  const priority = ({candidate:c}) =>
    c.kind === "invite" && mapping?.[c.code] && mapping[c.code] !== c.issueNumber &&
    (!openIssueNumbers || openIssueNumbers.has(mapping[c.code])) ? 1 : 0;
  queue.sort((a,b) => priority(a) - priority(b));
  for (const {candidate,pr} of queue) {
    if (seen.has(candidate.issueNumber)) continue;
    try {
      const {issueNumber,kind,code,prNumber,mergeSha} = candidate;
      const codes=candidate.codes || [code];
      const defer = reason => {
        onPending?.(candidate.issueNumber, reason);
        pending.add(issueNumber);
        console.log("Deferred Issue #" + issueNumber + " (PR #" + prNumber + "): " + reason);
      };
      // Skip closed historical GitHub issues without an individual API call.
      // Retain the closed Telegram acceptance-comment backfill.
      if (openIssueNumbers && !openIssueNumbers.has(issueNumber) && !candidate.telegram) {
        summary.skipped++; continue;
      }
      if (containsMerge && !await containsMerge(mergeSha,deployedSha)) {defer("merge outside deployed ancestry");continue;}
      let issue;
      try {
        issue = await api("GET","issues/" + issueNumber);
      } catch (error) {
        // Contributors may delete a source Issue after its PR was merged.
        // It can no longer be notified or closed, but must not block acceptance
        // of unrelated contributions on future successful deployments.
        // Never mask permission errors, rate limits, or temporary API failures.
        if (error.message === "GitHub API GET issues/" + issueNumber + ": HTTP 404") {
          summary.skipped++;
          console.warn("Skipping missing original Issue #" + issueNumber +
            "; no acceptance or closure was claimed.");
          continue;
        }
        throw error;
      }
      // A previously completed Telegram Issue may have been closed manually
      // before the broken acceptance matcher was fixed. Backfill its missing
      // detail-link comment without reopening or re-closing the discussion.
      const closedTelegram=candidate.telegram && issue.state==="closed" &&
        issue.state_reason==="completed";
      if ((issue.state!=="open"&&!closedTelegram) || issue.pull_request) {
        summary.skipped++; continue;
      }
      const expectedTitle = {
        invite:"[Invite]",count:"[Count update]",feedback:"[Code feedback]"
      }[kind];
      if (!(issue.title?.startsWith(expectedTitle) ||
            (kind === "invite" && isShareCodeIssue(issue))) ||
          !codes.every(value=>issueCodes(issue).includes(value)) ||
          !codes.every(value=>published.has(value))) { defer("issue or published catalog mismatch"); continue; }
      if (candidate.telegram) {
        // Telegram identity is not GitHub ownership. Re-check the trusted
        // Issue's bot marker, author, consent and public profile before
        // accepting even a merged bot PR. Do not use PR text as proof.
        const checked=planTelegramIssue(issue,[]);
        const verified=checked.outcome==="proposal" &&
          checked.action==="add Telegram source" && checked.code===code &&
          checked.data.find(row=>row.code===code);
        const record=records.find(row=>row.code===code);
        if (!verified || !record ||
            verified.sourceUrl!==record.sourceUrl ||
            !pr.body?.includes("GitHub Issue author @"+issue.user.login+
              " is the bot credential, not the code owner.")) {
          defer("Telegram provenance mismatch"); continue;
        }
        if (verified.id!==record.id ||
            verified.feedbackIssueNumber!==issueNumber) {
          // Duplicate Telegram submission (e.g. Issue #641 for a code first
          // accepted from Issue #640): planning this Issue generates a
          // record keyed to this Issue, while the published record stays
          // keyed to the original. Accept-close the duplicate only when
          // the canonical Issue is already closed and carries this code;
          // the merged PR's exact files are still verified below.
          const canonicalNumber=originalIssueNumber(record);
          let canonicalClosed=false;
          if (Number.isSafeInteger(canonicalNumber) && canonicalNumber>0 &&
              canonicalNumber!==issueNumber) {
            try {
              const canonicalIssue=await api("GET","issues/"+canonicalNumber);
              canonicalClosed=canonicalIssue.state==="closed" &&
                !canonicalIssue.pull_request &&
                issueCodes(canonicalIssue).includes(code);
            } catch { canonicalClosed=false; }
          }
          if (!canonicalClosed) { defer("canonical issue not completed"); continue; }
        }
      }
      const files = (containsMerge && readPullFiles ? readPullFiles(mergeSha, prNumber) : null) ??
        await api("GET","pulls/" + prNumber + "/files?per_page=100");
      const selected=codes.map(value=>records.find(item=>item.code===value));
      const recordFiles=selected.map(item=>item?.id?recordPath(item):null);
      // Each batch changes precisely one independent JSON record per code.
      // Preserve legacy single-record and one-time migration PR support.
      const ordinary = codes.length===1 && files.length===1 &&
        ["data/invites.json",recordFiles[0]].includes(files[0].filename);
      const batch = codes.length>1 && files.length===codes.length &&
        recordFiles.every(path=>path && files.some(file=>file.filename===path));
      const migration = codes.length===1 && prNumber===95 && recordFiles[0] &&
        files.some(file=>file.filename===recordFiles[0]);
      const duplicate = ordinary || batch || migration || !selected[0] ? null :
        await duplicateSource(api,candidate,issue,files,selected[0],mapping,containsMerge ? readCommittedFile : null);
      if (selected.some(item=>!item) || !(ordinary || batch || migration || duplicate)) {
        defer("reviewed files or canonical ownership mismatch"); continue;
      }
      // The deployed main commit must contain the PR merge, even for quota or
      // feedback updates where the code's detail page existed before this PR.
      if (!containsMerge) {
        const comparison = await api("GET","compare/" + mergeSha + "..." + deployedSha);
        if (!["identical","ahead"].includes(comparison.status)) { defer("merge not deployed"); continue; }
      }
      // Order matters: post the accepted detail link, THEN close the Issue.
      // For already-closed Telegram backfill checks, check comments first so
      // completed records skip live HTTP polling; still confirm live before posting.
      let flags = closedTelegram ? await issueCommentFlags(api,issueNumber) : null;
      if (closedTelegram && flags.feedbackReopened) { summary.skipped++; continue; }
      if (closedTelegram && flags.accepted) {
        onClosedTelegramVerified?.(prNumber);
        seen.add(issueNumber);
        summary.skipped++;
        continue;
      }
      if (closedTelegram && verifyClosedPR) {
        const livePr = await verifyClosedPR(prNumber);
        const verifiedCandidate = acceptedCandidate(livePr);
        if (!verifiedCandidate || JSON.stringify(verifiedCandidate) !== JSON.stringify(candidate)) {
          defer("reviewed PR state mismatch"); continue;
        }
      }
      let allLive=true;
      for (const value of codes) {
        if (!await liveDetailReady(request, value)) { allLive=false; break; }
      }
      if (!allLive) { defer("detail page not live"); continue; }

      flags ??= await issueCommentFlags(api,issueNumber);
      // Once a user has reported on a closed canonical Issue, do not let the
      // historical acceptance PR close it again on every production deploy.
      if (flags.feedbackReopened || (!closedTelegram && flags.followup)) { summary.skipped++; continue; }
      if(!closedTelegram){
        openProposals ??= await openProposalIssues(api);
        if(openProposals.has(issueNumber)){summary.skipped++;continue;}
      }
      const stillMatches=async()=>{
        const latest=await api("GET","issues/"+issueNumber);
        return latest.state===issue.state && latest.title===issue.title &&
          latest.body===issue.body && latest.user?.id===issue.user?.id;
      };
      if(!closedTelegram && !await stillMatches()){defer("Issue changed during publication");continue;}
      if (!flags.accepted) {
        await api("POST","issues/" + issueNumber + "/comments",
          {body:duplicate ? [MARKER,
            "This invite is already published under #" + duplicate + ".",
            "[View " + code + "](" + ORIGIN + "/codes/" + code + "/)",
            "Closing this duplicate submission. The original listing is unchanged.",
            "",
            CHANNEL_PROMO_LINE
          ].join("\n") : acceptanceComment({code,codes,prNumber})});
        summary.notified++;
        if(!closedTelegram && !await stillMatches()){defer("Issue changed after notification");continue;}
      }
      if (closedTelegram) {
        onClosedTelegramVerified?.(prNumber);
        seen.add(issueNumber);
        // Keep the original completed state intact; do not reopen or
        // generate another comment on the next successful deployment.
        summary.skipped++;
        continue;
      }
      // A report can arrive during live verification or notification. Never
      // close it from the older invite PR; the owner-count/feedback job will
      // acknowledge the actual reviewed update after its own publication.
      const freshFlags=await issueCommentFlags(api,issueNumber);
      if(freshFlags.followup || freshFlags.feedbackReopened || !await stillMatches()){
        summary.skipped++;continue;
      }
      await api("PATCH","issues/" + issueNumber,{state:"closed",state_reason:"completed"});
      seen.add(issueNumber);
      summary.closed++;
      console.log("Accepted Issue #" + issueNumber + " published codes: " + codes.join(", "));
    } catch (error) {
      // Never replay an uncertain write in the same pass. The next verified
      // deployment reads the marker again before deciding whether to post.
      if (/HTTP (401|403|429)$/.test(error.message)) throw error;
      seen.add(candidate.issueNumber);
      if (onFailure) onFailure(candidate.issueNumber, error);
      else failures.push(error);
      console.error("Issue #" + candidate.issueNumber + " PR #" + pr.number + " failed: " + error.message);
    }
  }
  summary.pending = [...pending].filter(number => !seen.has(number)).length;
  console.log("Accepted contribution Issues: " + JSON.stringify(summary));
  if (failures.length) throw failures[0];
  return summary;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const deployedMap=JSON.parse(readFileSync("_site/data/code-issues.json","utf8"));
    const hasAncestryFile = Boolean(process.env.DEPLOYED_ANCESTRY_FILE);
    await closeAcceptedIssues({
      token:process.env.GH_TOKEN,
      deployedSha:process.env.DEPLOYED_SHA,
      repository:process.env.GITHUB_REPOSITORY,
      mapping:deployedMap,
      catalog:readCatalog().filter(item => Object.hasOwn(deployedMap,item.code)),
      containsMerge:loadDeployedAncestry(process.env.DEPLOYED_ANCESTRY_FILE,process.env.DEPLOYED_SHA),
      readPullFiles:hasAncestryFile?gitPullFiles:null,
      readCommittedFile:hasAncestryFile?gitCommittedFile:null,
      openIssueNumbers:await listOpenIssueNumbers(githubApi(fetch,process.env.GH_TOKEN))
    });
  } catch (error) {
    console.error("::error::Could not notify/close accepted contributions: " + error.message);
    process.exitCode = 1;
  }
}
