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
  await reportProgress({api, event, eventName:process.env.GITHUB_EVENT_NAME,
    runId:Number(process.env.GITHUB_RUN_ID), reportStatus:async({head,stage,runId})=>{
      await api("statuses/" + head, {method:"POST",body:{
        context:"Preview deployment", state:stage === "validation_failed" ? "failure" : "pending",
        description:stage === "validation_failed" ? "PR validation failed" :
          stage === "queued" ? "CI passed; awaiting Pages deployment" : "Waiting for PR preview build",
        target_url:"https://github.com/" + REPO + "/actions/runs/" + runId
      }});
    }});
}
