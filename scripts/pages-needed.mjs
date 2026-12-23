// A missing or ambiguous signal always falls back to the normal trusted build.
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const auditMs = 6 * 60 * 60_000;
const sha = /^[0-9a-f]{40}$/;

export async function needsPages({live, api, repo, now = Date.now()}) {
  const manifest = await live();
  const id = manifest?.run_id;
  if (!/^[1-9][0-9]{0,18}$/.test(id) || !sha.test(manifest.production_head) ||
      !Array.isArray(manifest.previews)) return true;
  const main = await api("git/ref/heads/main");
  if (main.object?.sha !== manifest.production_head) return true;

  // Use the start of the run (before the history scan), not publication time.
  const run = await api("actions/runs/" + id);
  const start = Date.parse(run.run_started_at);
  if (run.conclusion !== "success" || !Number.isFinite(start) ||
      start > now || now - start >= auditMs) return true;
  const {jobs} = await api("actions/runs/" + id + "/jobs?per_page=100");
  // A successful workflow may still have skipped work or a tolerated failure.
  if (!jobs.some(job => job.conclusion === "success" &&
      job.steps?.some(step => step.name === "Confirm Pages follow-up completed" &&
        step.conclusion === "success"))) return true;

  const latest = await api("issues?state=all&sort=updated&direction=desc&per_page=1");
  if (!Array.isArray(latest) || latest.length !== 1 ||
      !(Date.parse(latest[0].updated_at) < start)) return true;

  // A new push or completed check need not change an Issue timestamp.
  const pulls = await api("pulls?state=open&per_page=100");
  if (!Array.isArray(pulls) || pulls.length >= 100) return true;
  const eligible = pulls.filter(pr => pr.base.ref === "main" &&
    pr.head.repo?.full_name === repo && pr.head.ref !== "main" &&
    !(pr.draft && pr.head.ref.startsWith("auto/issue-"))).slice(0,40);
  if (eligible.length !== manifest.previews.length) return true;
  for (const pr of eligible) {
    const record = manifest.previews.find(p => p.number === pr.number);
    if (!sha.test(pr.head.sha) || record?.head_sha !== pr.head.sha) return true;
    if (record.status === "ready") continue;
    if (record.status !== "checks-not-passing") return true;
    const checks = await api("commits/" + pr.head.sha + "/check-runs?per_page=100");
    if (checks.check_runs.some(c => c.name === "validate" && c.head_sha === pr.head.sha &&
        c.status === "completed" && c.conclusion === "success")) return true;
  }
  return false;
}

async function json(url, headers = {}) {
  const response = await fetch(url, {headers, redirect:"error", signal:AbortSignal.timeout(5000)});
  if (!response.ok) throw Error("Probe failed");
  return response.json();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const repo = process.env.GITHUB_REPOSITORY;
  let needed = true;
  try {
    needed = await needsPages({
      repo,
      live: () => json("https://muse.eplus.dev/pr-preview/manifest.json?run=" + process.env.GITHUB_RUN_ID),
      api: path => json("https://api.github.com/repos/" + repo + "/" + path,
        {Authorization:"Bearer " + process.env.GH_TOKEN, "User-Agent":"muse-pages"})
    });
  } catch {
    console.log("::warning::Could not confirm Pages freshness. Continuing with normal deployment.");
  }
  appendFileSync(process.env.GITHUB_OUTPUT, "needed=" + needed + "\n");
  if (!needed) {
    const message = "Pages already current. Skipped build, publish, Telegram and Issue reconciliation.";
    console.log(message);
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + "\n");
  }
}
