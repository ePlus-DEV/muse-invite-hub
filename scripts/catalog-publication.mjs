import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { syncCodeIssueMap, withCanonicalIssueRefs } from "./code-issue-map.mjs";

// Existing publication holds are independent of Issue availability. Removing
// a hold requires a reviewed catalog change, never a text-format match.
const holds = JSON.parse(readFileSync(new URL("./publication-holds.json",import.meta.url),"utf8"));
const hashes = new Set(holds.map(row=>row.hash));
if (hashes.size!==holds.length || holds.some(row=>!Number.isSafeInteger(row.issue) ||
    row.issue<1 || !/^[a-f0-9]{64}$/.test(row.hash))) throw Error("Invalid publication holds");

export function held(code) {
  return hashes.has(createHash("sha256").update(code).digest("hex"));
}

export function withdrawalSignal(issue) {
  if (issue.pull_request) return false;
  return /^\s*\[(?:withdrawn|已撤回|已下架)\]/i.test(issue.title||"") ||
    /^\s*(?:withdrawn by the author\b|please remove this listing\b|i withdraw my consent to publish\b|此邀请码已撤回|请删除此邀请码)/im.test(issue.body||"") ||
    /^### Invite code\s*\n\s*(?:withdrawn|\[removed\])\s*$/im.test(issue.body||"");
}

export async function publicationMap(records, seed, issues, create, {offline=false,readonly=false}={}) {
  const excluded=new Set(), map={}, pending=[];
  const withdrawn=new Set(issues.filter(row=>row.withdrawn===true).map(row=>row.number));
  for(const item of withCanonicalIssueRefs(records,seed)){
    if(held(item.code) || withdrawn.has(item.feedbackIssueNumber)){
      excluded.add(item.code);
      continue;
    }
    if(item.feedbackIssueNumber===undefined || item.feedbackIssueNumber===null){
      pending.push(item);
      continue;
    }
    if(!Number.isSafeInteger(item.feedbackIssueNumber) || item.feedbackIssueNumber<1)
      throw Error("Invalid catalog Issue number");
    map[item.code]=item.feedbackIssueNumber;
  }
  // Resolve only unlinked imports. Never search Issue bodies for reviewed links.
  if(!offline && pending.length){
    const discovered=await syncCodeIssueMap(pending,async()=>issues,create,{
      allowMissing:readonly,onQuarantine:readonly?null:item=>excluded.add(item.code)
    });
    for(const [code,number] of Object.entries(discovered)){
      if(withdrawn.has(number))excluded.add(code);
      else map[code]=number;
    }
  }
  return {map,excluded};
}
