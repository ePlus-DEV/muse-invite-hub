import { planIssueChange, meetsInviteChecklistPolicy, readIssueFields } from "./issue-to-pr.mjs";
import { planCommentProposal } from "./feedback-comment-to-pr.mjs";
import { changedRecord, changedRecords } from "./catalog.mjs";
import {parseSelfReportedOwnerCount,eligibleSelfReportedOwnerIssue} from "./self-reported-owner-count.mjs";
import { parsePublicSource } from "./source-platform.mjs";

export function proposalSource(pr) {
  if (!["github-actions[bot]", "eplus-bot"].includes(pr.user?.login)) return null;
  const match = /^auto\/(?:issue-([1-9]\d*)-(?:invite|count)|comment-([1-9]\d*)-([1-9]\d*)-count)$/.exec(pr.head?.ref);
  if (!match) return null;
  const issue = Number(match[1] || match[2]), comment = Number(match[3] || 0);
  return Number.isSafeInteger(issue) && Number.isSafeInteger(comment) ? {issue,comment} : null;
}

// The caller supplies only the checked-out main catalog and authenticated GitHub metadata.
export function verifyDataProposal({pr,issue,comment,catalog,files,fileContents,repo}) {
  const source = proposalSource(pr);
  if (!source || source.issue !== issue.number || issue.state !== "open" || issue.pull_request ||
      /^\s*\[withdrawn\]/i.test(issue.title) || pr.base.ref !== "main" ||
      pr.head.repo.full_name !== repo || pr.state !== "open") return false;
  if (source.comment && (comment?.id !== source.comment ||
      comment.html_url !== "https://github.com/"+repo+"/issues/"+issue.number+"#issuecomment-"+source.comment ||
      typeof comment.body !== "string")) return false;
  const plan = source.comment ? planCommentProposal(issue,comment,catalog) : planIssueChange(issue,catalog);
  if (plan.outcome !== "proposal" || plan.branch !== pr.head.ref ||
      (source.comment && plan.action!=="update quota")) return false;
  if(source.comment && !/^Update type: Owner count\s*$/m.test(comment.body)){
    const original=catalog.find(row=>row.code===plan.code);
    if(!parseSelfReportedOwnerCount(comment,plan.code) || !eligibleSelfReportedOwnerIssue(issue,original,comment))return false;
  }
  const codes = plan.codes || [plan.code];
  const title = source.comment ? plan.code+" count from comment #"+source.comment :
    codes.join(", ")+" "+plan.kind+" (issue #"+issue.number+")";
  if (pr.title !== "data: review "+title || pr.changed_files !== codes.length ||
      files.length !== codes.length || codes.length > 10) return false;
  const update = ["update quota","update owner report"].includes(plan.action);
  if (plan.kind === "invite" && !meetsInviteChecklistPolicy(issue.body)) return false;
  const correction=plan.action==="correct invite";
  if(correction){
    if(source.comment || codes.length!==1 || !plan.previousCode ||
       !pr.body?.includes("Change: **correct invite**."))return false;
  }else if (update) {
    const original = catalog.find(row=>row.code===plan.code);
    const author = source.comment ? comment.user : issue.user;
    if (source.comment) {
      if (original?.feedbackIssueNumber !== issue.number ||
          !eligibleSelfReportedOwnerIssue(issue,original,comment)) return false;
    } else if (!original || original.reporterOnly || original.sourceUrl ||
        (original.submittedById ? original.submittedById !== author.id :
          original.submittedBy?.toLowerCase() !== author.login.toLowerCase())) return false;
  } else {
    if (source.comment || plan.kind !== "invite" || !codes.length) return false;
    const own = readIssueFields(issue.body)["Code source"] === "GitHub (my own code)";
    for (const code of codes) {
      const row = plan.data.find(item=>item.code===code);
      if (row.status !== "unverified" || row.feedbackIssueNumber !== issue.number ||
          catalog.some(item=>item.code===code)) return false;
      // A fallback credits the Issue reporter only. Existing Drafts have
      // no publication marker, so verify the regenerated record byte for byte below.
      if (row.reporterOnly === true) {
        if (issue.user?.type !== "User" || row.submittedBy !== issue.user.login ||
            Object.keys(row).some(key=>!["id","code","status","addedAt","feedbackIssueNumber",
              "submittedBy","reporterOnly","note"].includes(key))) return false;
        continue;
      }
      if (codes.length < 2) return false;
      if (own) {
        if (row.submittedBy !== issue.user.login || row.sourceUrl) return false;
      } else {
        const social = parsePublicSource(row.sourceUrl);
        if (!social?.post || social.group || social.reviewOnly || row.submittedBy) return false;
      }
    }
  }
  const records = codes.length === 1 ? [changedRecord(catalog,plan.data,plan.code)] :
    changedRecords(catalog,plan.data,codes);
  return records.every(({path,content})=>files.some(file=>file.filename===path &&
    !file.previous_filename && file.status === (update || correction ? "modified" : "added") &&
    fileContents[path] === content));
}
