// Keep the canonical source Issue attached to every automatically generated data PR.
// These helpers are deliberately narrow: never close arbitrary human PRs on a mention.
export const SOURCE_REPOSITORY = "ePlus-DEV/muse-invite-hub";
const BOT_AUTHORS = new Set(["eplus-bot", "github-actions[bot]"]);

export function automatedSourceIssueNumber(pr, repository = SOURCE_REPOSITORY) {
  if (pr?.state !== "open" || pr.merged_at ||
      pr.base?.ref !== "main" ||
      pr.head?.repo?.full_name !== repository ||
      !BOT_AUTHORS.has(pr.user?.login)) return null;

  const found = /^auto\/issue-([1-9][0-9]*)-(invite|count|feedback)$/.exec(
    String(pr.head?.ref || ""));
  if (found) {
    const number = Number(found[1]);
    if (!Number.isSafeInteger(number) ||
        !new RegExp("\\(issue #" + number + "\\)$").test(String(pr.title || "")) ||
        !String(pr.body || "").includes("Tracks Issue #" + number + ".")) return null;
    return number;
  }
  // Canonical comment PRs are also invalid when their parent Issue vanishes.
  // Require exact branch, title and both source references, not a mention.
  const comment = /^auto\/comment-([1-9][0-9]*)-([1-9][0-9]*)-(count|feedback)$/.exec(String(pr.head?.ref || ""));
  if (!comment) return null;
  const number = Number(comment[1]), id = Number(comment[2]), kind = comment[3];
  if (!Number.isSafeInteger(number) || !Number.isSafeInteger(id) ||
      !new RegExp("^data: review [A-Z0-9]{6} "+kind+" from comment #"+id+"$").test(String(pr.title || ""))) return null;
  const lines = String(pr.body || "").split(/\r?\n/);
  return lines.includes("Original Issue: #"+number) &&
    lines.includes("Source comment: https://github.com/"+repository+"/issues/"+number+"#issuecomment-"+id) ? number : null;
}

// 410 is GitHub's explicit "This issue was deleted" response.
// A single 404 is conclusive only for a matching deletion event.
export function deletedSourceConfirmed(status, issueNumber, deletedEventIssueNumber = null) {
  return Number.isSafeInteger(issueNumber) && issueNumber > 0 &&
    (status === 410 ||
     (status === 404 && deletedEventIssueNumber === issueNumber));
}

// For scheduled cleanup, verify Issues API access on the same repository
// via the live PR, then read the source again. Propagate non-404 failures.
export async function confirmMissingSource(read, issueNumber, prNumber) {
  let control;
  try { control = await read(prNumber); }
  catch (error) {
    if (error?.status === 404 || error?.status === 410) return false;
    throw error;
  }
  if (!control?.pull_request || control.number !== prNumber || control.state !== "open") return false;
  try {
    await read(issueNumber);
    return false;
  } catch (error) {
    if (error?.status === 404 || error?.status === 410) return true;
    throw error;
  }
}

async function sourceStatus(read, number) {
  try { await read(number); return 200; }
  catch (error) {
    if (error?.status === 404 || error?.status === 410) return error.status;
    throw error;
  }
}

// Both scheduled cleanup and the merge gate use this exact policy. A missing
// source never authorizes a merge. Close only bot PRs with an unchanged head,
// a verified deletion event/410 or repeated 404 plus a working Issues API
// control, then check the source once more immediately before mutation.
export async function reconcileOrphanPR({
  candidate, repository=SOURCE_REPOSITORY, deletedEventIssueNumber=null,
  observedStatus=null, readPull, readIssue, notify, closePull
}) {
  const issueNumber=automatedSourceIssueNumber(candidate,repository);
  const number=candidate?.number, sha=candidate?.head?.sha;
  const same=pr=>pr?.number===number && pr.head?.sha===sha &&
    pr.head?.ref===candidate.head.ref && pr.title===candidate.title &&
    pr.body===candidate.body && automatedSourceIssueNumber(pr,repository)===issueNumber;
  if (!issueNumber || !Number.isSafeInteger(number) || number<=0 || !/^[a-f0-9]{40}$/.test(sha||"") ||
      (deletedEventIssueNumber!==null && deletedEventIssueNumber!==issueNumber)) return null;
  const current=await readPull(number);
  if (!same(current)) return null;
  const status=observedStatus===404 || observedStatus===410
    ? observedStatus : await sourceStatus(readIssue,issueNumber);
  const unavailable=status===404 && deletedEventIssueNumber===null;
  if (unavailable) {
    if (!await confirmMissingSource(readIssue,issueNumber,number)) return null;
  } else if (!deletedSourceConfirmed(status,issueNumber,deletedEventIssueNumber)) return null;
  const fresh=await readPull(number);
  if (!same(fresh)) return null;
  const latestStatus=await sourceStatus(readIssue,issueNumber);
  if (latestStatus!==404 && latestStatus!==410) return null;
  await notify(number,deletionNotice(issueNumber,unavailable && latestStatus!==410));
  await closePull(number);
  const closed=await readPull(number);
  if (closed?.number!==number || closed.state!=="closed" || closed.merged!==false ||
      closed.merged_at || closed.head?.sha!==sha) return null;
  return {pr:closed,issueNumber,status:latestStatus};
}

export function deletionNotice(number, unavailable = false) {
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw Error("Source Issue number must be a positive integer.");
  }
  return "Automatically closing this generated data PR because its canonical "+
    "source Issue #" + number + (unavailable ? " repeatedly returned HTTP 404." : " was deleted.")+
    " Without that Issue the original "+
    "submission, contributor consent and feedback reference cannot be verified. "+
    "No code from this PR is published. If the contribution is legitimate, "+
    "submit a new Issue and let automation prepare a separate PR.";
}
