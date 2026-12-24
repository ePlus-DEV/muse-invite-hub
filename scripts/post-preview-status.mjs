import { readFileSync } from "node:fs";

const TOKEN = process.env.GH_TOKEN;
const REPO = process.env.GITHUB_REPOSITORY;
const ORIGIN = "https://muse.eplus.dev";
const MARKER = "<!-- muse-invite-hub-pr-preview -->";
if (REPO !== "ePlus-DEV/muse-invite-hub" || !TOKEN) throw Error("Trusted GitHub Pages environment required");
const failedDeploy = process.argv.includes("--deploy-failed");
const manifest = failedDeploy ? {previews:[]} : JSON.parse(readFileSync("_site/pr-preview/manifest.json", "utf8"));
const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function api(path, { method = "GET", body } = {}) {
  const response = await fetch("https://api.github.com/" + path, {
    method,
    headers: {
      Authorization: "Bearer " + TOKEN,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(body ? { "Content-Type": "application/json" } : {})
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) throw Error(method + " " + path + " HTTP " + response.status);
  return response.status === 204 ? null : response.json();
}
async function botComment(number, body, allowNew = true, expectedHead = null) {
  let previous = null;
  for (let page = 1; page <= 4; page++) {
    const comments = await api("repos/" + REPO + "/issues/" + number + "/comments?per_page=100&page=" + page);
    previous = comments.find(c => c.user?.login === "github-actions[bot]" && c.body?.includes(MARKER));
    if (previous || comments.length < 100) break;
  }
  if (expectedHead) {
    // Verify after comment lookup, immediately before any write.
    const latest = await api("repos/" + REPO + "/pulls/" + number);
    if (latest.state !== "open" || latest.head.sha !== expectedHead || latest.base.ref !== "main") return;
  }
  if (previous) {
    if (previous.body !== body) {
      await api("repos/" + REPO + "/issues/comments/" + previous.id, { method: "PATCH", body: { body } });
    }
  } else if (allowNew) {
    await api("repos/" + REPO + "/issues/" + number + "/comments", { method: "POST", body: { body } });
  }
}
const runUrl = "https://github.com/" + REPO + "/actions/runs/" + process.env.GITHUB_RUN_ID;
function statusEligible(pr, head) {
  return pr?.state === "open" && pr.base?.ref === "main" && pr.head?.repo?.full_name === REPO &&
    pr.head?.sha === head && /^[0-9a-f]{40}$/.test(head) && pr.user?.login === "hoangsvit" &&
    typeof pr.head.ref === "string" && !pr.head.ref.startsWith("auto/");
}
async function setPreviewStatus(number, head, state, description, url = runUrl) {
  const current = await api("repos/" + REPO + "/pulls/" + number);
  if (!statusEligible(current, head)) return;
  await api("repos/" + REPO + "/statuses/" + head, {method:"POST",body:{
    context:"Preview deployment",state,description,target_url:url
  }});
}
if (failedDeploy) {
  const run = event.workflow_run;
  if (run?.event === "pull_request" && run.head_repository?.full_name === REPO &&
      run.actor?.login === "hoangsvit" && /^[0-9a-f]{40}$/.test(run.head_sha ?? "") &&
      typeof run.head_branch === "string" && !run.head_branch.startsWith("auto/")) {
    const prs = await api("repos/" + REPO + "/pulls?state=open&base=main&head=" +
      encodeURIComponent("ePlus-DEV:" + run.head_branch) + "&per_page=100");
    const matches = prs.filter(pr=>statusEligible(pr,run.head_sha) && pr.head.ref === run.head_branch);
    if (matches.length === 1) {
      const pr=matches[0];
      await setPreviewStatus(pr.number,run.head_sha,"failure","Preview Pages workflow failed");
      await botComment(pr.number,[MARKER,"### Muse Invite Hub — PR #"+pr.number+" preview","",
        "❌ **Preview deployment failed.** [View Pages workflow]("+runUrl+").",""].join("\n"),true,run.head_sha);
    }
  }
}
async function verifyLive(record) {
  const root = ORIGIN + "/pr-preview/pr-" + record.number + "/";
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      const suffix = "?verify=" + record.head_sha.slice(0, 12) + "-" + attempt;
      const names = ["preview-meta.json", "index.html", "assets/styles.css", "assets/app.js", "data/invites.json"];
      const results = await Promise.all(names.map(async path => {
        const response = await fetch(root + path + suffix, {
          cache: "no-store", signal: AbortSignal.timeout(12000)
        });
        if (!response.ok) throw Error(path + " responded HTTP " + response.status);
        return response;
      }));
      const meta = await results[0].json();
      const html = await results[1].text();
      if (meta.head_sha !== record.head_sha || meta.pr_number !== record.number || meta.merge_sha !== record.merge_sha) throw Error("Stale preview metadata");
      if (!html.includes('name="robots" content="noindex,nofollow,noarchive"') ||
          !html.includes('muse-preview-head" content="' + record.head_sha + '"')) throw Error("Missing noindex or correct commit");
      const list = await results[4].json();
      if (!Array.isArray(list)) throw Error("Invalid published data file");
      if (meta.detail_pages !== (record.detail_pages ?? 0)) {
        throw Error("Preview detail count did not match published manifest");
      }
      if (meta.detail_pages > 0) {
        if (meta.detail_pages !== list.length) throw Error("Missing rendered detail pages");
        const featured = list.find(item => item.featured === true) || list[0];
        if (!featured || !/^[A-Z0-9]{6}$/.test(featured.code)) {
          throw Error("No valid detail sample for live checks");
        }
        const prefix = "codes/" + featured.code + "/";
        const extraPaths = [
          "assets/detail.js", "assets/social-preview.png",
          prefix, prefix + "index.html"
        ];
        const extras = await Promise.all(extraPaths.map(async path => {
          const response = await fetch(root + path + suffix, {
            cache: "no-store", signal: AbortSignal.timeout(12000)
          });
          if (!response.ok) throw Error("Nested preview " + path + " HTTP " + response.status);
          return response;
        }));
        for (const result of extras.slice(2)) {
          const page = await result.text();
          if (!page.includes('noindex,nofollow,noarchive') ||
              !page.includes(featured.code) ||
              !page.includes('../../assets/styles.css') ||
              !page.includes('../../assets/detail.js')) {
            throw Error("Nested preview document does not contain expected content");
          }
        }
      }
      return true;
    } catch (error) {
      console.log("Preview #" + record.number + " verification " + attempt + "/6: " + error.message);
      if (attempt < 6) await sleep(4000);
    }
  }
  return false;
}
for (const record of manifest.previews) {
  const current = await api("repos/" + REPO + "/pulls/" + record.number);
  if (current.state !== "open" || current.head.sha !== record.head_sha || current.base.ref !== "main") continue;
  let status;
  let verification = false;
  if (record.status === "ready") {
    const verified = await verifyLive(record);
    verification = verified;
    status = verified
      ? "**[Open live preview](" + ORIGIN + "/pr-preview/pr-" + record.number + "/)**\n\n" +
        "Published PR head: " + record.head_sha.slice(0, 12) + ". Preview pages are noindex and isolated from production."
      : "⚠️ **Preview build succeeded, but the public URL was not verified yet.** No live link is posted until homepage, data and nested detail routes (where present) respond correctly.";
  } else {
    status = (record.status === "checks-not-passing" ? "⏳ **Waiting for exact-head PR validation.**" : "⚠️ **Exact-head preview unavailable.**") +
      (record.reason ? "\n\nBuild reason: " + record.reason.replace(/[\r\n]/g, " ") : "");
  }
  const message = [MARKER, "### Muse Invite Hub — PR #" + record.number + " preview", "", status, "",
    "Preview URL follows the format /pr-preview/pr-N/. Production remains sourced from main.",
    "A new PR commit invalidates the old preview; closing the PR removes its preview.", ""].join("\n");
  // Live verification may take several attempts. Never republish an older
  // preview comment if a newer head arrived or the PR was closed meanwhile.
  await botComment(record.number, message, true, record.head_sha);
  if (record.status === "ready" || record.status === "unavailable") {
    await setPreviewStatus(record.number,record.head_sha,verification ? "success" : "failure",
      verification ? "Exact PR preview deployed and verified" : "Preview build or URL verification failed",
      verification ? ORIGIN + "/pr-preview/pr-" + record.number + "/" : runUrl);
  }
}
if (process.env.GITHUB_EVENT_NAME === "pull_request_target" &&
    event.action === "closed" && Number.isSafeInteger(event.pull_request?.number)) {
  const number = event.pull_request.number;
  const body = [MARKER, "### Muse Invite Hub — PR #" + number + " preview", "",
    "🗃️ **Preview expired.** The pull request is closed, and its directory is excluded from the current Pages deployment.",
    ""].join("\n");
  await botComment(number, body, false);
}
