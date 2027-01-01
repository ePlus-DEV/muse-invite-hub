import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const REPO = "ePlus-DEV/muse-invite-hub";
const MAINTAINER = "hoangsvit";
const MARKER = "<!-- muse-invite-hub-pr-preview -->";
const SHA = /^[a-f0-9]{40}$/;
const STAGES = {
  waiting: { rank: 1, message: "⏳ **Waiting for CI validation.**" },
  validating: { rank: 2, message: "🛠️ **CI validation in progress — preparing the preview artifact.**" },
  validation_failed: { rank: 3, message: "❌ **Validation did not pass.** Preview will not be published until the current head passes CI." },
  queued: { rank: 4, message: "⏳ **CI passed — preview queued for Pages build and deployment.**" }
};

export function eligible(pr) {
  return pr?.state === "open" && Number.isSafeInteger(pr.number) &&
    pr.number > 0 && pr.user?.login === MAINTAINER &&
    pr.base?.ref === "main" && pr.base?.repo?.full_name === REPO &&
    pr.head?.repo?.full_name === REPO && SHA.test(pr.head?.sha ?? "") &&
    typeof pr.head.ref === "string" && pr.head.ref !== "main" && !pr.head.ref.startsWith("auto/");
}
export function validatedRun(run) {
  return run?.event === "pull_request" && run.name === "Validate website and invite catalog" &&
    run.head_repository?.full_name === REPO && run.actor?.login === MAINTAINER &&
    SHA.test(run.head_sha ?? "") && typeof run.head_branch === "string" &&
    run.head_branch !== "main" && !run.head_branch.startsWith("auto/");
}
export function progressBody(number, head, stage, runId) {
  if (!Number.isSafeInteger(number) || number <= 0 || !SHA.test(head) || !Object.hasOwn(STAGES, stage)) {
    throw Error("Invalid preview progress");
  }
  const runLink = Number.isSafeInteger(runId) && runId > 0
    ? "\n\n[View workflow run](https://github.com/" + REPO + "/actions/runs/" + runId + ")" : "";
  return [MARKER, "<!-- muse-preview-progress: " + head + " " + stage + " -->",
    "### Muse Invite Hub — PR #" + number + " preview", "",
    STAGES[stage].message, "", "Current PR head: " + head.slice(0, 12) + ".",
    "The previous preview is outdated. A live link will appear only after this exact commit is published and verified." + runLink, "",
    "Production remains sourced from main.", ""].join("\n");
}
export function shouldUpdate(previous, head, stage) {
  // A verified link for this exact head is terminal; delayed progress events
  // must not replace it. Older ready comments predate the machine marker.
  if (previous?.includes("Published PR head: " + head.slice(0, 12) + ".") &&
      previous.includes("**[Open live preview](")) return false;
  if (previous?.includes("<!-- muse-preview-failed: " + head + " -->") && stage !== "validating") return false;
  const match = previous?.match(/<!-- muse-preview-progress: ([a-f0-9]{40}) ([a-z_]+) -->/);
  if (!match || match[1] !== head || !Object.hasOwn(STAGES, match[2])) return true;
  // A new validation attempt may retry a previously interrupted CI run.
  if (match[2] === "validation_failed" && stage === "validating") return true;
  return STAGES[stage].rank >= STAGES[match[2]].rank;
}
async function currentPR(api, event, eventName) {
  if (eventName === "pull_request_target") {
    if (!["opened", "reopened", "synchronize"].includes(event.action) || !eligible(event.pull_request)) return null;
    const pr = await api("pulls/" + event.pull_request.number);
    return eligible(pr) && pr.head.sha === event.pull_request.head.sha ? pr : null;
  }
  if (eventName !== "workflow_run" || !validatedRun(event.workflow_run)) return null;
  const run = event.workflow_run;
  const branch = encodeURIComponent("ePlus-DEV:" + run.head_branch);
  const prs = await api("pulls?state=open&base=main&head=" + branch + "&per_page=100");
  const matches = prs.filter(pr => eligible(pr) && pr.head.sha === run.head_sha && pr.head.ref === run.head_branch);
  return matches.length === 1 ? matches[0] : null;
}
export async function reportProgress({api, event, eventName, runId, reportStatus = async()=>{}}) {
  const pr = await currentPR(api, event, eventName);
  if (!pr) return false;
  const head = pr.head.sha;
  let stage = "waiting";
  if (eventName === "workflow_run") {
    const run = event.workflow_run;
    if (event.action === "in_progress" && run.status === "in_progress") stage = "validating";
    else if (event.action === "completed" && run.status === "completed") {
      stage = run.conclusion === "success" ? "queued" : "validation_failed";
    } else return false;
  }
  let previous = null;
  for (let page = 1; page <= 4; page++) {
    const comments = await api("issues/" + pr.number + "/comments?per_page=100&page=" + page);
    previous = comments.find(c => c.user?.login === "github-actions[bot]" && c.body?.includes(MARKER));
    if (previous || comments.length < 100) break;
  }
  if (!shouldUpdate(previous?.body, head, stage)) return false;
  // Recheck the exact open PR head immediately before mutating the status.
  const current = await api("pulls/" + pr.number);
  if (!eligible(current) || current.head.sha !== head) return false;
  const workflowRunId = eventName === "workflow_run" && Number.isSafeInteger(event.workflow_run.id)
    ? event.workflow_run.id : runId;
  const body = progressBody(pr.number, head, stage, workflowRunId);
  if (previous) {
    // The deploy may have finished between comment lookup and the head check.
    const latest = await api("issues/comments/" + previous.id);
    if (latest.user?.login !== "github-actions[bot]" || !latest.body?.includes(MARKER) ||
        !shouldUpdate(latest.body, head, stage) || latest.body === body) return false;
    await api("issues/comments/" + previous.id, {method:"PATCH", body:{body}});
  }
  else await api("issues/" + pr.number + "/comments", {method:"POST", body:{body}});
  await reportStatus({head, stage, runId:workflowRunId, number:pr.number});
  return true;
}

// A deployment completion is only evidence for the PRs in its exact live
// manifest. Never infer PR identity from the main workflow's head SHA.
export async function readPublishedManifest(runId, read, sleep = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  for (const delay of [0, 2000, 5000, 10000]) {
    if (delay) await sleep(delay);
    try {
      const manifest = await read("manifest.json", runId);
      if (String(manifest?.run_id) === String(runId)) return manifest;
    } catch { /* Retry transient failures only within this deployment window. */ }
  }
  throw Error("Could not verify live Pages manifest for run " + runId);
}

export async function reportPublished({api, event, eventName, readManifest, readMeta}) {
  const run = event.workflow_run;
  if (eventName !== "workflow_run" || event.action !== "completed" ||
      run?.name !== "Deploy website to GitHub Pages" || run.status !== "completed" ||
      run.head_repository?.full_name !== REPO || run.head_branch !== "main" ||
      !Number.isSafeInteger(run.id) || run.id <= 0) return false;
  let manifest;
  try { manifest = await readManifest(run.id); } catch { return false; }
  if (String(manifest?.run_id) !== String(run.id) || !Array.isArray(manifest.previews)) return false;
  let reported = false;
  for (const record of manifest.previews.slice(0, 40)) {
    if (!Number.isSafeInteger(record?.number) || record.number <= 0 ||
        !SHA.test(record.head_sha ?? "") || !["ready", "unavailable"].includes(record.status)) continue;
    const pr = await api("pulls/" + record.number);
    if (!eligible(pr) || pr.head.sha !== record.head_sha) continue;
    const head = record.head_sha;
    const url = "https://muse.eplus.dev/pr-preview/pr-" + record.number + "/";
    let verified = false;
    if (record.status === "ready" && record.source === "validated-artifact" &&
        SHA.test(record.merge_sha ?? "")) {
      const marker = "<!-- muse-preview-published: " + head + " " + record.merge_sha + " -->";
      let comment;
      for (let page=1;page<=4;page++) {
        const comments = await api("issues/" + record.number + "/comments?per_page=100&page=" + page);
        comment = comments.find(c => c.user?.login === "github-actions[bot]" &&
          c.body?.includes(MARKER) && c.body.includes(marker) &&
          c.body.includes("**[Open live preview](" + url + ")**"));
        if (comment || comments.length < 100) break;
      }
      if (comment) {
        try {
          const meta = await readMeta(record.number, run.id);
          verified = meta?.head_sha === head && meta.merge_sha === record.merge_sha &&
            meta.pr_number === record.number && meta.noindex === true;
        } catch { /* No proof of live publication. */ }
      }
    }
    const latest = await api("pulls/" + record.number);
    if (!eligible(latest) || latest.head.sha !== head) continue;
    await api("statuses/" + head, {method:"POST",body:{
      context:"Preview deployment", state:verified ? "success" : "failure",
      description:verified ? "Exact validated PR preview is live" :
        record.status === "unavailable" ? "Preview artifact unavailable" : "Live preview verification did not pass",
      target_url:verified ? url : "https://github.com/" + REPO + "/actions/runs/" + run.id
    }});
    reported = true;
  }
  return reported;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const token = process.env.GH_TOKEN;
  if (process.env.GITHUB_REPOSITORY !== REPO || !token) throw Error("Trusted workflow environment required");
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  async function api(path, {method = "GET", body} = {}) {
    const response = await fetch("https://api.github.com/repos/" + REPO + "/" + path, {
      method, headers: {Authorization:"Bearer " + token, Accept:"application/vnd.github+json",
        "X-GitHub-Api-Version":"2022-11-28", ...(body ? {"Content-Type":"application/json"} : {})},
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw Error(method + " " + path + " HTTP " + response.status);
    return response.json();
  }
  async function liveJSON(path, runId) {
    const response = await fetch("https://muse.eplus.dev/pr-preview/" + path + "?run=" + runId, {
      redirect:"error", cache:"no-store", signal:AbortSignal.timeout(15000)
    });
    if (!response.ok) throw Error("Live preview metadata HTTP " + response.status);
    return response.json();
  }
  if (event.workflow_run?.name === "Deploy website to GitHub Pages") {
    // Pages CDN propagation can lag workflow completion. Never report a
    // different run's manifest against the current PR.
    await reportPublished({api,event,eventName:process.env.GITHUB_EVENT_NAME,
      readManifest:runId=>readPublishedManifest(runId, liveJSON),
      readMeta:(number,runId)=>liveJSON("pr-"+number+"/preview-meta.json",runId)});
  } else await reportProgress({api, event, eventName:process.env.GITHUB_EVENT_NAME,
    runId:Number(process.env.GITHUB_RUN_ID), reportStatus:async({head,stage,runId})=>{
      await api("statuses/" + head, {method:"POST",body:{
        context:"Preview deployment", state:stage === "validation_failed" ? "failure" : "pending",
        description:stage === "validation_failed" ? "PR validation failed" :
          stage === "queued" ? "CI passed; awaiting Pages deployment" : "Waiting for PR preview build",
        target_url:"https://github.com/" + REPO + "/actions/runs/" + runId
      }});
    }});
}
