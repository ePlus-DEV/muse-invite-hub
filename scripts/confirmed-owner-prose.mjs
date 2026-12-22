// Accept only narrow, fully specified prose reports with explicit confirmation.
// Do not infer a count, date, ownership, or screen confirmation from casual text.
import {confirmsOwnerScreen} from "./owner-screen-confirmation.mjs";
import {MAX_INVITES_PER_CODE} from "./invite-quota-policy.mjs";
export function parseConfirmedOwnerProse(comment,code) {
  if(!/^[A-Z0-9]{6}$/.test(code||"")||!Number.isFinite(Date.parse(comment?.created_at||"")))return null;
  const rows=String(comment.body||"").trim().split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  if(rows.length!==2)return null;
  const confirmation=/^Owner confirmation:\s*(.+)$/.exec(rows[1]);
  if(!confirmation||!confirmsOwnerScreen(confirmation[1]))return null;
  let hit=/^Owner update: my invite code ([A-Z0-9]{6}) has now been used (\d{1,2}) times, so (\d{1,2}) of (\d{1,2}) uses remain\. Please update the directory listing from (\d{1,2}) remaining to (\d{1,2}) remaining\.(?: Thank you!)?$/.exec(rows[0]);
  let used,total,remaining,reportedCode;
  if(hit){
    reportedCode=hit[1];used=Number(hit[2]);remaining=Number(hit[3]);total=Number(hit[4]);
    if(Number(hit[5])>MAX_INVITES_PER_CODE||Number(hit[6])!==remaining)return null;
  }else{
    hit=/^Update: (\d{1,2}) of (\d{1,2}) redeemed, (\d{1,2}) uses left as of ([A-Za-z]{3} \d{1,2}, \d{4})\. Code ([A-Z0-9]{6}) still works\.$/.exec(rows[0]);
    if(!hit)return null;
    const d=Date.parse(hit[4]+" UTC");
    if(!Number.isFinite(d)||new Date(d).toISOString().slice(0,10)!==new Date(comment.created_at).toISOString().slice(0,10))return null;
    used=Number(hit[1]);total=Number(hit[2]);remaining=Number(hit[3]);reportedCode=hit[5];
  }
  if(reportedCode!==code||total<1||total>MAX_INVITES_PER_CODE||used>total||remaining!==total-used)return null;
  return {code,used,total,remaining,confirmation:confirmation[1]};
}

// An exhausted owner report can contain an explicit, complete screen snapshot
// in one sentence rather than the structured confirmation format. This only
// extracts the numbers; callers must independently verify stored GitHub owner
// identity and keep the proposal in the review-only narrative route.
export function parseScreenExhaustionProse(comment,code) {
  if(!/^[A-Z0-9]{6}$/.test(code||"")||!Number.isFinite(Date.parse(comment?.created_at||"")))return null;
  const hit=/^Owner update: ([A-Z0-9]{6}) is exhausted\. Muse invite screen confirms it reached its maximum of (0|[1-9]\d?) redemptions and (0|[1-9]\d?) friends redeemed it, so the report above is correct [—–-] please mark it as no longer available\.(?: \(Posted by my AI assistant at my request\.\))?$/.exec(String(comment.body||"").trim());
  if(!hit||hit[1]!==code)return null;
  const total=Number(hit[2]),used=Number(hit[3]);
  if(total<1||total>MAX_INVITES_PER_CODE||used!==total)return null;
  return {code,total,used,remaining:0};
}
