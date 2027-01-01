/* Durable FIFO queue: open GitHub Issues are the source of truth. Every
 * automatic wake-up drains the oldest eligible submissions first, irrespective
 * of which Issue triggered it. Existing bot verdicts determine retry eligibility.
 * All writes still go through the trusted, idempotent runIssueAutomation.
 */
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { isShareCodeIssue, issueCodes } from "./code-issue-map.mjs";
import { meetsInviteChecklistPolicy, reporterDraftOnly, plainInviteCode, runIssueAutomation } from "./issue-to-pr.mjs";

const REPO = "ePlus-DEV/muse-invite-hub";
const MARKER = "<!-- muse-issue-draft-pr -->";
const BOT_LOGIN = "eplus-bot";
const TRANSIENT = /Invite record directory exceeds supported size|Invite record directory must be complete and below GitHub|returned HTTP 5\d\d|Server Error|rate limit|timed? ?out|fetch failed|main changed during proposal preparation/i;
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Pure decision: should this open Issue be reprocessed now, and why?
// `comments` is the Issue's comment list (any author); only the latest
// eplus-bot comment carrying the automation marker counts as "processed".
export function isQueueIssue(issue) {
  if (!issue || issue.pull_request || issue.state !== "open") return false;
  if (!Number.isSafeInteger(issue.number) || issue.number <= 0) return false;
  const title = String(issue.title || "");
  return /^\[(?:Invite|Count update|Code feedback)\]/.test(title) ||
    (title.startsWith("[Telegram submission]") &&
      String(issue.body || "").includes("muse-telegram-submission:")) ||
    isShareCodeIssue(issue) || Boolean(plainInviteCode(issue));
}

export function stuckReason(issue, comments, now = Date.now(), wake = {}) {
  if (!isQueueIssue(issue)) return null;
  // Published listings with reopened feedback belong to the comment-review workflow.
  const markedByActions = marker => (comments || []).some(entry =>
    entry?.user?.login === "github-actions[bot]" && String(entry.body || "").startsWith(marker));
  if (markedByActions("<!-- muse-accepted-contribution -->") &&
      markedByActions("<!-- muse-code-feedback-reopened -->")) return null;
  const created = Date.parse(issue.created_at || "");
  if (!Number.isFinite(created)) return null;

  const botComments = (comments || []).filter(entry =>
    entry?.user?.login === BOT_LOGIN &&
    String(entry?.body || "").includes(MARKER));
  const bot = botComments[botComments.length - 1];
  if (!bot) {
    // The open Issue is the queue entry; there is no separate opening run.
    // Never drop an unprocessed submission because of its age.
    return "never-processed";
  }
  const botAt = Date.parse(bot.updated_at || bot.created_at || "");
  if (!Number.isFinite(botAt)) return null;
  const body = String(bot.body || "");
  // A bot comment can land after a user edit and hide it from timestamps.
  // Compare the explicit form field, including on scheduled recovery passes.
  const tracked=/Created \[(?:Draft )?PR #\d+\].*? for \*\*([A-Z0-9]{6}(?:, [A-Z0-9]{6})*)\*\*/.exec(body);
  const submitted=issueCodes(issue);
  if(tracked && isShareCodeIssue(issue) && submitted.length &&
      tracked[1]!==submitted.join(", ") && !markedByActions("<!-- muse-accepted-contribution -->"))
    return "edited-invite-code";
  // Any later Issue activity (an edit fixing the form, a maintainer touch)
  // makes the bot's last verdict stale; re-checking is idempotent.
  const issueUpdated = Date.parse(issue.updated_at || "");
  const wakeAt = Date.parse(wake.updatedAt || "");
  const explicitEdit = wake.number === issue.number &&
    ["edited", "reopened"].includes(wake.action) &&
    Number.isFinite(wakeAt) && wakeAt > botAt;
  if (explicitEdit || (Number.isFinite(issueUpdated) && issueUpdated > botAt + 2 * MINUTE)) {
    return "edited-after-bot-reply";
  }
  if (TRANSIENT.test(body)) {
    return now - botAt >= HOUR ? "transient-error" : null;
  }
  if (body.includes("The Contributor checklist was missing or incomplete") &&
      isShareCodeIssue(issue) && (meetsInviteChecklistPolicy(issue.body) || reporterDraftOnly(issue))) {
    return "obsolete-checklist-verdict";
  }
  if (body.includes("⚠️")) {
    // A hard automation error may have been fixed by a later deploy of
    // the parser/planner; retry on a slow cadence instead of never.
    return now - botAt >= 6 * HOUR ? "error-retry" : null;
  }
  // A competing PR may merge or close shortly; do not strand this Issue for
  // a week. Re-run the trusted planner, never bypass attribution or consent.
  if (body.includes("is already tracked by") ||
      body.includes("Another open automated PR already changes one of these codes:") ||
      body.includes("Keeping this Issue open until a published")) {
    return now - botAt >= HOUR ? "publication-retry" : null;
  }
  if (body.includes("No automatic Draft PR was created") &&
      /Choose the matching social code source when supplying a social URL|Provide an HTTPS public profile or post URL matching the selected social platform|A social profile alone cannot prove a code was posted/.test(body)) {
    return now - botAt >= HOUR ? "source-policy-retry" : null;
  }
  if (body.includes("No automatic Draft PR was created")) {
    // Deliberate planner verdicts (needs-review) are retried only on a
    // weekly cadence, in case planner rules changed since (for example
    // duplicate resolution ahead of source validation). Each re-run
    // refreshes the bot comment, which restarts this clock.
    return now - botAt >= 7 * DAY ? "stale-review-retry" : null;
  }
  return null;
}

const apiRoot = "https://api.github.com/repos/" + REPO + "/";
async function api(method, path, token) {
  const response = await fetch(apiRoot + path, {
    method,
    headers: {
      Authorization: "Bearer " + token,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "muse-invite-hub-reconcile"
    },
    signal: AbortSignal.timeout(25000)
  });
  const remaining = response.headers.get("x-ratelimit-remaining");
  const reset = response.headers.get("x-ratelimit-reset");
  if (response.status === 429 || (response.status === 403 && remaining === "0") ||
      (response.ok && remaining !== null && Number(remaining) <= 100)) {
    throw Error("GitHub queue rate limit reserve reached; reset=" + (reset || "unknown"));
  }
  if (!response.ok) {
    throw Error("GitHub " + method + " " + path + " returned HTTP " + response.status);
  }
  return response.status === 204 ? null : response.json();
}

const oldestFirst = (a,b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.number - b.number;
const apiBlocked = error => /rate limit|HTTP (?:401|403|429)\b/i.test(String(error?.message || error));

export async function reconcileStuckIssues({
  token = process.env.GH_TOKEN, repository = process.env.GITHUB_REPOSITORY,
  now = Date.now(), maxPerRun = 5, run = runIssueAutomation,
  listOpenIssues, listComments, wake = {
    number: Number(process.env.QUEUE_WAKE_ISSUE),
    action: process.env.QUEUE_WAKE_ACTION,
    updatedAt: process.env.QUEUE_WAKE_UPDATED_AT
  }
} = {}) {
  if (repository !== REPO) throw Error("Unexpected repository; refusing write actions.");
  if (!token) throw Error("Missing GitHub Actions token.");
  if (!Number.isSafeInteger(maxPerRun) || maxPerRun < 1 || maxPerRun > 10) {
    throw Error("Queue batch must contain 1–10 attempts.");
  }
  // Read the live oldest-first queue a page at a time. Stop once the batch
  // is full, instead of fetching every Issue's comments on every wake-up.
  const loadedIssues = [];
  let allOpenLoaded = false;
  async function* fetchIssues() {
    for (let page = 1; ; page++) {
      const batch = await api("GET",
        "issues?state=open&sort=created&direction=asc&per_page=100&page=" + page, token);
      loadedIssues.push(...batch.filter(x => !x.pull_request));
      if (batch.length < 100) allOpenLoaded = true;
      yield* batch.sort(oldestFirst);
      if (batch.length < 100) break;
    }
  }
  const fetchComments = listComments || (async number => {
    const comments = [];
    for (let page = 1; ; page++) {
      const batch = await api("GET",
        "issues/" + number + "/comments?per_page=100&page=" + page, token);
      comments.push(...batch);
      if (batch.length < 100) return comments;
    }
  });

  // Bound speculative reads by remaining slots. Await the whole window
  // before selecting candidates so no read overlaps a proposal write.
  async function* readWindows(source, candidates) {
    let window = [];
    async function read() {
      const results = await Promise.allSettled(window.map(async issue =>
        issue.comments === 0 ? [] : fetchComments(issue.number)));
      return window.map((issue, i) => ({ issue, result: results[i] }));
    }
    for await (const issue of source) {
      if (!isQueueIssue(issue)) continue;
      window.push(issue);
      if (window.length >= Math.min(4, maxPerRun - candidates.length)) {
        yield* await read();
        window = [];
      }
    }
    if (window.length) yield* await read();
  }

  const summary = { scanned: 0, reprocessed: 0, failed: 0, reasons: {} };
  // Select the complete bounded batch before any writes: closing Issues
  // while paging the live list would shift subsequent page offsets.
  const candidates = [];
  let listSnapshot = null;
  try {
    let source;
    if (listOpenIssues) {
      listSnapshot = (await listOpenIssues()).filter(isQueueIssue).sort(oldestFirst);
      source = listSnapshot;
      allOpenLoaded = true;
    } else {
      source = fetchIssues();
    }
    for await (const { issue, result } of readWindows(source, candidates)) {
      summary.scanned++;
      if (result.status === "rejected") {
        const error = result.reason;
        if (apiBlocked(error)) throw error;
        // Do not leapfrog an older Issue whose eligibility is unknown.
        summary.deferred = "Could not read Issue #" + issue.number + ": " + error.message;
        break;
      }
      const reason = stuckReason(issue, result.value, now, wake);
      if (reason) candidates.push({number:issue.number, issue, reason});
      if (candidates.length >= maxPerRun) break;
    }
  } catch (error) {
    if (!apiBlocked(error)) throw error;
    summary.deferred = String(error.message);
    console.warn("FIFO queue deferred: " + summary.deferred);
    return summary;
  }
  const sharedCache = {};
  const openIssues = listOpenIssues ? listSnapshot : (allOpenLoaded ? loadedIssues : null);
  for (const candidate of candidates) {
    summary.reasons[candidate.reason] = (summary.reasons[candidate.reason] || 0) + 1;
    console.log("Processing queued Issue #" + candidate.number +
      " (" + candidate.reason + ")");
    try {
      await run({
        number: candidate.number, token, repository,
        issue: candidate.issue, openIssues, cache: sharedCache
      });
      summary.reprocessed++;
    } catch (error) {
      summary.failed++;
      console.error("Issue #" + candidate.number + " processing failed: " + error.message);
      if (apiBlocked(error)) {
        summary.deferred = String(error.message);
        break;
      }
    }
  }
  console.log("FIFO Issue queue: " + JSON.stringify(summary));
  return summary;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await reconcileStuckIssues({});
  } catch (error) {
    console.error("::error::Could not reconcile stuck Issues: " + error.message);
    process.exitCode = 1;
  }
}
