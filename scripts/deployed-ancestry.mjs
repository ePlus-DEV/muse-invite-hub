import { readFileSync } from "node:fs";

const SHA = /^[a-f0-9]{40}$/;

// The trusted Pages job records full ancestry before fetching shallow preview
// refs. Bind the snapshot to the exact verified production checkout.
export function parseDeployedAncestry(text, deployedSha) {
  if (!SHA.test(deployedSha || "")) throw Error("Invalid deployed SHA");
  const commits=String(text).trim().split(/\r?\n/);
  if (commits[0]!==deployedSha || !commits.every(sha=>SHA.test(sha))) {
    throw Error("Invalid deployed ancestry snapshot");
  }
  const ancestors=new Set(commits);
  return (mergeSha, targetSha) => {
    if (targetSha!==deployedSha || !SHA.test(mergeSha || "")) {
      throw Error("Ancestry check does not match deployed SHA");
    }
    return ancestors.has(mergeSha);
  };
}

export function loadDeployedAncestry(path, deployedSha) {
  if (!path) throw Error("Missing trusted deployed ancestry snapshot");
  return parseDeployedAncestry(readFileSync(path,"utf8"),deployedSha);
}
