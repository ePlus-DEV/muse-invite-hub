import { execFileSync } from "node:child_process";

const automatic = /^auto\/(?:issue-[1-9]\d*-invite|comment-[1-9]\d*-[1-9]\d*-count)$/;
const batchSize = 40;

export function eligible(pr, branch, repository) {
  return branch?.protected === false && automatic.test(branch.name) &&
    pr?.state === "closed" && Boolean(pr.merged_at) &&
    pr.base?.ref === "main" && pr.base.repo?.full_name === repository &&
    pr.head?.repo?.full_name === repository && pr.head.ref === branch.name &&
    /^[0-9a-f]{40}$/.test(pr.head.sha) && pr.head.sha === branch.commit?.sha;
}

export function removeBranch({name, commit}) {
  const ref = "refs/heads/" + name;
  // The server must reject a concurrent push, even after our last API read.
  execFileSync("git", ["push", "--force-with-lease=" + ref + ":" + commit.sha,
    "origin", ":" + ref], {timeout: 30000, stdio: "pipe"});
}

export async function cleanup(github, repo, core, number, run, remove = removeBranch) {
  const { pulls, repos } = github.rest;
  const repository = repo.owner + "/" + repo.repo;
  let candidates;
  if (number) {
    const {data: pr} = await pulls.get({...repo, pull_number: Number(number)});
    if (!pr.merged_at || !automatic.test(pr.head.ref) ||
        pr.head.repo?.full_name !== repository) return;
    try {
      const {data} = await repos.getBranch({...repo, branch: pr.head.ref});
      candidates = [data];
    } catch (error) {
      if (error.status === 404) return;
      throw error;
    }
    if (!eligible(pr, candidates[0], repository)) return;
  } else {
    const branches = (await github.paginate(repos.listBranches, {...repo, per_page: 100}))
      .filter(b => automatic.test(b.name) && b.protected === false);
    if (!branches.length) return;
    // Rotate past retained branches so they cannot starve later batches.
    const start = ((run - 1) * batchSize) % branches.length;
    candidates = branches.slice(start).concat(branches.slice(0, start)).slice(0, batchSize);
  }

  const open = await github.paginate(pulls.list, {...repo, state: "open", per_page: 100});
  const busy = new Set(open.flatMap(p => [p.base.ref, p.head.ref]));
  let deleted = 0;
  for (const branch of candidates) {
    if (busy.has(branch.name)) continue;
    const response = await pulls.list({...repo, head: repo.owner + ":" + branch.name,
      state: "all", sort: "created", direction: "desc", per_page: 1});
    const latest = response.data[0];
    if (number && latest?.number !== Number(number)) continue;
    if (!eligible(latest, branch, repository)) continue;
    try {
      remove(branch);
      core.info("Deleted " + branch.name + " for merged PR #" + latest.number);
      deleted++;
    } catch {
      core.warning("Could not delete " + branch.name + ". Check branch rules or changed SHA.");
    }
  }
  core.info("Checked " + candidates.length + " branches, deleted " + deleted + ".");
}
