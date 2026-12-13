import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { readCatalog } from "./catalog.mjs";
import { loadDeployedAncestry } from "./deployed-ancestry.mjs";
import {
  acceptedCandidate, closeAcceptedIssues, githubApi, listOpenIssueNumbers, reviewQueue
} from "./close-accepted-issues.mjs";
import { commentCountCandidate, closePublishedCommentCounts } from "./close-published-comment-counts.mjs";

const repo = "ePlus-DEV/muse-invite-hub";

export async function liveMapping(hash, request = fetch) {
  if (!/^[a-f0-9]{64}$/.test(hash || "")) throw Error("Missing verified Pages map hash");
  const url = "https://muse.eplus.dev/data/code-issues.json?recheck=" + Date.now();
  const res = await request(url, {cache:"no-store", redirect:"error", signal:AbortSignal.timeout(15000)});
  if (!res.ok) throw Error("Cannot verify live Issue map: HTTP " + res.status);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== hash) return null;
  return JSON.parse(new TextDecoder().decode(bytes));
}

// The deployed ancestry is immutable. Read the PR history once, then refresh
// open Issues, source comments, delivery markers and live pages on each pass.
export async function reconcilePublished({
  api, snapshot, containsMerge, token, deployedSha, catalog, request = fetch,
  sleep = wait, report = console.log
}) {
  let open = await listOpenIssueNumbers(api);
  if (!open.size) return report("No open Issues to reconcile.");
  const queue = await reviewQueue(api, pr => acceptedCandidate(pr) ?? commentCountCandidate(pr));
  const groups = [
    ["Contributions", closeAcceptedIssues, queue.filter(row => !row.candidate.commentId)],
    ["Owner counts", closePublishedCommentCounts, queue.filter(row => row.candidate.commentId)]
  ];
  let targets = null;
  for (let pass = 1; pass <= 2; pass++) {
    if (pass === 2) {
      await sleep(60000);
      open = await listOpenIssueNumbers(api);
    }
    const pending = new Set();
    const selected = groups.map(([label,run,rows]) => [label,run,rows.filter(({candidate:c}) =>
      containsMerge(c.mergeSha,deployedSha) &&
      (targets ? targets.has(c.issueNumber) && open.has(c.issueNumber) :
        open.has(c.issueNumber) || c.telegram))]);
    if (!selected.some(([, , rows]) => rows.length)) return report("No remaining eligible Issues.");
    let mapping;
    try { mapping = await snapshot(); }
    catch (error) {
      if (pass === 2) throw error;
      report("Could not retrieve the live map. Retrying in 60 seconds.");
      targets = new Set(selected.flatMap(([, , rows])=>rows.map(row=>row.candidate.issueNumber)));
      continue;
    }
    if (!mapping) {
      report("Live map differs from this deployment. Skipping writes for this pass.");
      if (pass === 2) throw Error("Live Issue map still differs from the verified snapshot");
      targets = new Set(selected.flatMap(([, , rows])=>rows.map(row=>row.candidate.issueNumber)));
      continue;
    }
    const failures = [];
    for (const [label,run,candidates] of selected) {
      if (!candidates.length) continue;
      try {
        const result = await run({
          repository:repo, token, deployedSha, request, mapping, containsMerge, candidates,
          catalog:catalog.filter(record=>Object.hasOwn(mapping,record.code)),
          openIssueNumbers:open, onPending:number=>pending.add(number),
          onFailure:(number,error)=>{
            if (pass === 1 && open.has(number)) pending.add(number);
            else failures.push(error);
          }
        });
        report(label + " pass " + pass + ": " + result.closed + " closed, " +
          result.notified + " notified, " + result.pending + " deferred.");
      } catch (error) {
        if (/HTTP (401|403|429)$/.test(error.message)) throw error;
        failures.push(error);
      }
    }
    if (failures.length) throw failures[0];
    if (!pending.size || pass === 2) return;
    const remaining = await listOpenIssueNumbers(api);
    targets = new Set([...pending].filter(n=>remaining.has(n)));
    if (!targets.size) return;
    report("Rechecking " + targets.size + " still-open Issues after 60 seconds.");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { GH_TOKEN:token, DEPLOYED_SHA:deployedSha, DEPLOYED_MAP_HASH:hash,
    DEPLOYED_ANCESTRY_FILE:path, GITHUB_REPOSITORY, GITHUB_STEP_SUMMARY } = process.env;
  if (!token || GITHUB_REPOSITORY !== repo) throw Error("Expected trusted repository and job token");
  await reconcilePublished({
    api:githubApi(fetch,token), token, deployedSha, catalog:readCatalog(),
    containsMerge:loadDeployedAncestry(path,deployedSha), snapshot:()=>liveMapping(hash),
    report:line=>{
      console.log(line);
      if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY,"- " + line + "\n");
    }
  });
}
