import { canonicalHistory, currentActivity, projectActivity, syncContributors } from "./sync-contributors.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, copyFileSync, lstatSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { buildPreview, isSafeSiteFile } from "./preview-core.mjs";
import { generateSite } from "./site-pages.mjs";
import { stampSiteAssets } from "./asset-version.mjs";
import { fetchGitHubJson, GitHubRateLimitError } from "./github-api.mjs";
import { syncCodeIssueMap, validIssueMap } from "./code-issue-map.mjs";
import { indexedHistory, makeIndexClient } from "./d1-github-index.mjs";
import { readCatalog, recordPath } from "./catalog.mjs";
import { collectLifecycle } from "./invite-lifecycle.mjs";
import { validateCatalog } from "./validate.mjs";
import { withDisplayQuota } from "./invite-quota-policy.mjs";
import { summarizeApprovedFeedback, readReviewedFeedback, validateFeedbackDirectory } from "./feedback-ledger.mjs";

const REPO = process.env.GITHUB_REPOSITORY;
const ORIGIN = "https://muse.eplus.dev";
const TOKEN = process.env.GH_TOKEN;
const MAX_PREVIEWS = 40;
const readonly = process.env.MUSE_READONLY_BUILD === "1";
const offline = process.env.MUSE_OFFLINE_BUILD === "1";
if (offline && !readonly) throw Error("Offline build is only allowed for read-only validation");
if (REPO !== "ePlus-DEV/muse-invite-hub" || (!offline && !TOKEN)) {
  throw Error("Build must run in the trusted Muse Invite Hub workflow with a read-only API token");
}
const output = resolve("_site");
rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });

function copyTrusted(path) {
  const full = resolve(path);
  const st = lstatSync(full);
  if (st.isSymbolicLink()) throw Error("Production symlink not allowed: " + path);
  if (st.isDirectory()) {
    for (const name of readdirSync(full)) copyTrusted(join(path, name));
  } else if (st.isFile()) {
    const to = join(output, path);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(full, to);
  }
}
for (const file of ["index.html", "404.html", ".nojekyll", "CNAME", "robots.txt", "sitemap.xml", "llms.txt", "assets", "data", "countries"]) {
  if (existsSync(file)) copyTrusted(file);
}
for (const required of ["index.html", "404.html", "llms.txt", "assets/app.js", "assets/site-ui.js", "assets/styles.css", "assets/countries.js", "assets/countries.css", "data/world-countries.json", "countries/index.html", "data/invites.json"]) {
  if (!existsSync(join(output, required))) throw Error("Production output missing " + required);
}
const code = readCatalog();
const catalogErrors = validateCatalog(code);
if (catalogErrors.length) throw Error("Production catalog invalid: " + catalogErrors.join("; "));
// Published data always contains an explicit, provenance-labelled 30-slot
// policy default, without mutating submitted source records or report dates.
let publicCatalog=withDisplayQuota(code);
const publicErrors=validateCatalog(publicCatalog);
if (publicErrors.length) throw Error("Public quota projection invalid: "+publicErrors.join("; "));
let remaining = 0;
const api = path => fetchGitHubJson(path, TOKEN, {
  maxAttempts:path.includes("/contributors?") ? 1 : 4,
  fetchImpl:async (...args)=>{
    const response = await fetch(...args);
    remaining = Number(response.headers.get("x-ratelimit-remaining"));
    return response;
  }
});
let history = [], client = null;
let listedIssues = [];
async function listAllRepositoryIssues() {
  client=readonly?null:makeIndexClient({
    endpoint:process.env.TELEGRAM_NOTIFY_URL,secret:process.env.TELEGRAM_NOTIFY_SECRET
  });
  // Validate coverage before creating feedback threads or updating D1.
  // A few deleted sources can be quarantined, a truncated history cannot.
  const expected=new Set(code.map(item=>item.feedbackIssueNumber).filter(Number.isSafeInteger));
  history=await indexedHistory({kind:"issues",client,project:projectActivity,untilEmpty:true,
    complete:rows=>rows.filter(row=>!row.pr && expected.has(row.number)).length>=expected.size*0.9,
    accept:currentActivity,
    list:(page,delta)=>api("repos/"+REPO+"/issues?state=all&sort="+
      (delta?"updated&direction=desc":"created&direction=asc")+"&per_page=100&page="+page)});
  listedIssues=history.filter(row=>!row.pr);
  return canonicalHistory(listedIssues,code);
}
async function createCanonicalIssue(fields) {
  const res = await fetch("https://api.github.com/repos/" + REPO + "/issues", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + TOKEN,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json"
    },
    body: JSON.stringify(fields),
    signal: AbortSignal.timeout(25000)
  });
  if (!res.ok) throw Error("Could not create canonical issue: HTTP " + res.status);
  return res.json();
}
// Preserve stable, reviewed Issue IDs in source data without changing
// invites.json: existing trusted preview renderers must accept the catalog.
const seededMap = JSON.parse(readFileSync(join(output, "data", "code-issues.json"), "utf8"));
const codeWithIssueRefs = code.map(item => ({
  ...item,
  ...(Number.isSafeInteger(seededMap[item.code]) && seededMap[item.code] > 0
    ? {feedbackIssueNumber:seededMap[item.code]} : {})
}));
// PR CI checks local artifacts, not live canonical mappings. Only the trusted
// online production build verifies and creates canonical GitHub Issues.
const quarantined = [];
const issueMap = offline
  ? Object.fromEntries(codeWithIssueRefs.filter(item => Number.isSafeInteger(item.feedbackIssueNumber) && item.feedbackIssueNumber > 0)
      .map(item => [item.code, item.feedbackIssueNumber]))
  : await syncCodeIssueMap(codeWithIssueRefs, listAllRepositoryIssues, createCanonicalIssue,
      {allowMissing:readonly, onQuarantine:readonly ? null : item => quarantined.push(item)});
const excluded = new Set(quarantined.map(item => item.code));
const publishedRecords = code.filter(item => !excluded.has(item.code));
if (!readonly && (!publishedRecords.length || !validIssueMap(issueMap, publishedRecords))) {
  throw Error("Canonical Issue mapping does not cover every published code");
}
// Quarantine is a build projection only: never mutate trusted source records
// or reassign a canonical Issue. All public projections use the same subset.
publicCatalog = publicCatalog.filter(item => !excluded.has(item.code));
for (const item of code.filter(item => excluded.has(item.code))) {
  rmSync(join(output, recordPath(item)), {force:true});
}
if (quarantined.length) {
  const indexed = new Set(listedIssues.map(issue=>issue.number));
  const missing = new Set(quarantined.filter(item=>item.issueNumber && !indexed.has(item.issueNumber)));
  const summary = missing.size + " missing from Issue history, " +
    (quarantined.length-missing.size) + " requiring mapping review";
  // Keep actionable references without repeating removed codes in annotations.
  const report = quarantined.map(item => "#" + (item.issueNumber ?? "unmapped") + " — " +
    (missing.has(item) ? "absent from history" : item.reason.replaceAll(item.code,"[code]")));
  console.warn("::warning title=Canonical mapping quarantine::" + summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const {appendFileSync} = await import("node:fs");
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, "\n### Canonical mapping quarantine\n" + summary + "\n" + report.map(line => "- " + line).join("\n") + "\n");
  }
}
writeFileSync(join(output,"data/invites.json"),JSON.stringify(publicCatalog,null,2)+"\n");
writeFileSync(join(output, "data", "code-issues.json"), JSON.stringify(issueMap, null, 2) + "\n");
console.log("Mapped " + publishedRecords.length + " published invite codes to canonical GitHub Issues.");
// Only previously reviewed/merged JSON is eligible for published counts.
// No repository-wide GitHub comment scan, token, or repeated recount required.
validateFeedbackDirectory();
const summary = summarizeApprovedFeedback(
  publishedRecords.map(item=>({...item,feedbackIssueNumber:issueMap[item.code]})),
  entry=>readReviewedFeedback(entry),
  new Date().toISOString()
);
writeFileSync(join(output,"data","feedback-counts.json"),
  JSON.stringify(summary,null,2) + "\n");
console.log("Published reviewed feedback from local per-code JSON records.");
let lifecycle = null;
if (!offline && !readonly) {
  try {
    const legacyIds = new Set(JSON.parse(readFileSync("data/invites.json","utf8")).map(item=>item.id));
    lifecycle = await collectLifecycle({
      items:publishedRecords,issues:listedIssues,legacyIds,api,
      productionHead:execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim()
    });
    writeFileSync(join(output,"data/invite-lifecycle.json"),JSON.stringify(lifecycle,null,2)+"\n");
  } catch(error) {
    console.warn("::warning title=Optional lifecycle history unavailable::"+error.message);
  }
}
const contributors = readonly ? null : await syncContributors({
  history,catalog:publishedRecords,feedback:readReviewedFeedback,api,remaining:()=>remaining,client
});
const productionPages = generateSite(output,{lifecycle,contributors});
stampSiteAssets(output); // Hash trusted production asset bytes before deployment.
console.log("Generated " + productionPages.created + " static invite detail pages and " + productionPages.indexed + " indexable entries.");

async function listOpenPRs() {
  const prs = [];
  for (let page = 1; page <= 3; page++) {
    const batch = await api("repos/" + REPO + "/pulls?state=open&per_page=100&page=" + page);
    prs.push(...batch);
    if (batch.length < 100) break;
  }
  return prs.filter(pr => pr.base?.ref === "main" &&
    pr.head?.repo?.full_name === REPO &&
    pr.head?.ref !== "main" &&
    !(pr.draft === true && pr.head.ref.startsWith("auto/issue-")) &&
    Number.isSafeInteger(pr.number));
}
function git(args, options = {}) {
  return execFileSync("git", args, {
    cwd: process.cwd(), ...(options.binary ? {} : { encoding: "utf8" }),
    maxBuffer: 8 * 1024 * 1024, timeout: 30000,
    stdio: ["ignore", "pipe", "pipe"]
  });
}
function mergeFiles(mergeSha) {
  const entries = git(["ls-tree", "-r", "-z", mergeSha]).split("\0").filter(Boolean);
  return entries.map(row => {
    const [head, path] = row.split("\t");
    return { mode: head?.split(" ")[0], path };
  }).filter(x => isSafeSiteFile(x.path)).map(x => {
    if (x.mode !== "100644" && x.mode !== "100755") {
      throw Error("Unsafe symlink or git mode for " + x.path);
    }
    return x.path;
  });
}
function readMergeFile(mergeSha, path) {
  // execFileSync uses an argv array: no shell or PR-supplied command execution.
  return git(["show", mergeSha + ":" + path], { binary: true });
}
const state = {
  run_id: process.env.GITHUB_RUN_ID,
  production_head: git(["rev-parse", "HEAD"]).trim(),
  built_at: new Date().toISOString(),
  origin: ORIGIN,
  previews: []
};
// Preview metadata is optional. Do not discard already validated production
// pages merely because the preview listing hits a documented rate limit.
let previewPRs = [];
if (!offline) {
  try { previewPRs = await listOpenPRs(); }
  catch (error) {
    if (!(error instanceof GitHubRateLimitError)) throw error;
    console.warn("::warning title=Optional PR previews deferred::" + error.message);
  }
}
for (const pr of previewPRs.slice(0, MAX_PREVIEWS)) {
  const head = pr.head.sha;
  const record = { number: pr.number, head_sha: head, status: "pending" };
  state.previews.push(record);
  try {
    const checks = await api("repos/" + REPO + "/commits/" + head + "/check-runs?per_page=100");
    const match = checks.check_runs?.some(check =>
      check.name === "validate" && check.head_sha === head &&
      check.status === "completed" && check.conclusion === "success");
    if (!match) {
      record.status = "checks-not-passing";
      console.log("PR #" + pr.number + ": skip until validate check passes on " + head.slice(0, 7));
      continue;
    }
    // Use the GitHub-generated merge result, so the preview includes latest main.
    git(["fetch", "--no-tags", "--depth=2", "origin", "refs/pull/" + pr.number + "/merge"]);
    const mergeSha = git(["rev-parse", "FETCH_HEAD"]).trim();
    const parents = git(["show", "-s", "--format=%P", mergeSha]).trim().split(/\s+/);
    if (parents.length < 2 || parents[1] !== head) throw Error("Merge ref does not match current PR head");
    const current = await api("repos/" + REPO + "/pulls/" + pr.number);
    if (current.state !== "open" || current.base.ref !== "main" ||
      current.head.sha !== head || current.head.repo.full_name !== REPO) {
      throw Error("PR changed while assembling preview");
    }
    const files = mergeFiles(mergeSha);
    const dest = join(output, "pr-preview", "pr-" + pr.number);
    const built = buildPreview({ files, readFile: file => readMergeFile(mergeSha, file), dest,
      number: pr.number, sha: head, mergeSha, origin: ORIGIN });
    // The public issue map is produced by trusted main code and covers published
    // codes only. Unmerged codes never create Issues or gain false mappings.
    copyFileSync(join(output, "data", "code-issues.json"),
      join(dest, "data", "code-issues.json"));
    const feedbackPath = join(output,"data","feedback-counts.json");
    if (existsSync(feedbackPath)) copyFileSync(feedbackPath,
      join(dest,"data","feedback-counts.json"));
    record.detail_pages = built.detail_pages;
    stampSiteAssets(dest); // Hash each preview against its own PR asset bytes.
    // Parse JavaScript but never execute scripts from the untrusted PR ref.
    const syntax = spawnSync(process.execPath, ["--check", join(dest, "assets/app.js")],
      { encoding: "utf8", timeout: 15000 });
    if (syntax.status !== 0) throw Error("PR browser script syntax failed: " + syntax.stderr);
    record.status = "ready";
    record.merge_sha = mergeSha;
    console.log("PR #" + pr.number + ": rendered " + head.slice(0, 7));
  } catch (error) {
    record.status = "unavailable";
    record.reason = String(error.message).slice(0, 180);
    rmSync(join(output, "pr-preview", "pr-" + pr.number), { recursive: true, force: true });
    console.warn("PR #" + pr.number + " preview unavailable: " + record.reason);
  }
}
mkdirSync(join(output, "pr-preview"), { recursive: true });
writeFileSync(join(output, "pr-preview", "manifest.json"), JSON.stringify(state, null, 2) + "\n");
console.log("Built production and " + state.previews.filter(x => x.status === "ready").length +
  " verified PR previews (" + state.previews.length + " eligible open PRs).");
