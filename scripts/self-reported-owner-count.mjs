// Owner identity and the actual report are separate from optional Muse-screen
// confirmation. Never manufacture confirmation, a total, or a used count.
import {MAX_INVITES_PER_CODE} from "./invite-quota-policy.mjs";
import {parseScreenExhaustionProse} from "./confirmed-owner-prose.mjs";
import {issueCodes,originalIssueNumber} from "./code-issue-map.mjs";
import {readIssueFields} from "./issue-to-pr.mjs";

export function hasBoundGitHubOwner(record, comment) {
  return Boolean(record && !record.reporterOnly && !record.sourceUrl &&
    !/GitHub reporter is not a verified code owner/.test(record.note||"") &&
    Number.isSafeInteger(record.submittedById) && record.submittedById>0 &&
    record.submittedById===comment?.user?.id && typeof comment.user?.login==="string" &&
    record.submittedBy===comment.user.login &&
    comment.user.type!=="Bot" && !comment.user.login.endsWith("[bot]") &&
    comment.user.login!=="eplus-bot");
}

export function eligibleSelfReportedOwnerIssue(issue, record, comment) {
  if(!hasBoundGitHubOwner(record,comment) || issue?.user?.id!==record.submittedById ||
    issue.pull_request || originalIssueNumber(record)!==issue.number ||
    issueCodes(issue).length!==1 || issueCodes(issue)[0]!==record.code) return false;
  const f=readIssueFields(issue.body);
  // Only a canonical GitHub own-code submission without social provenance.
  return f["Code source"]==="GitHub (my own code)" &&
    !Object.entries(f).some(([key,value])=>/^(?:Social post or profile URL|Threads public post)/.test(key)&&value) &&
    !/https?:\/\/(?:[a-z0-9-]+\.)*(?:x\.com|twitter\.com|threads\.(?:com|net)|facebook\.com|fb\.com|fb\.watch|t\.me|telegram\.me)\//i.test(issue.body||"");
}

const count = /^(0|[1-9]\d?)$/;
const whole=n=>count.test(String(n))&&Number(n)<=MAX_INVITES_PER_CODE;
function reportDate(createdAt, day, offset=0) {
  const stamp=Date.parse(createdAt||"");
  if(!Number.isFinite(stamp)||!/^\d{4}-\d{2}-\d{2}T/.test(createdAt||""))return null;
  const date=new Date(stamp+offset*3600000).toISOString().slice(0,10);
  return day===undefined||day===date?date:null;
}
function englishDate(value) {
  const hit=/^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2}), (\d{4})$/.exec(value);
  if(!hit)return null;
  const month=["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"].indexOf(hit[1])+1;
  return hit[3]+"-"+String(month).padStart(2,"0")+"-"+hit[2].padStart(2,"0");
}

export function parseSelfReportedOwnerCount(comment, code) {
  if(!/^[A-Z0-9]{6}$/.test(code||"")||typeof comment?.body!=="string"||comment.body.length>3500)return null;
  const date=reportDate(comment.created_at);
  if(!date)return null;
  const text=comment.body.trim();
  const result=(remaining,reportedAt=date)=>whole(remaining)&&reportedAt?
    {remaining:Number(remaining),date:reportedAt}:null;
  const redeemed=/^Owner update \((\d{4}-\d{2}-\d{2})\): invite code ([A-Z0-9]{6}) has been fully redeemed — 0 invites remaining\.(?: Please update the listing to 0 remaining \/ remove it from the directory\.(?: Thank you!)?)?$/.exec(text);
  if(redeemed && redeemed[2]===code)return result(0,reportDate(comment.created_at,redeemed[1]));
  const exhausted=parseScreenExhaustionProse(comment,code);
  if(exhausted)return {...exhausted,date};

  // Preferred form: exact one-number report. Confirmation is optional, not
  // silently added. Ambiguous extra text or conflicting labels fail closed.
  const rows=text.split(/\r?\n/).map(row=>row.trim()).filter(Boolean);
  if(rows[0]==="Code: "+code&&rows[1]==="Update type: Owner count"){
    const hit=/^Remaining invites:\s*(0|[1-9]\d?)$/.exec(rows[2]||"");
    if(hit&&rows.length===3)return result(hit[1]);
    if(hit&&rows.length===4){
      if(rows[3]==="Owner confirmation: I confirm this report.")return result(hit[1]);
      const bilingual=/^Owner confirmation: I confirm this report\. Muse邀请码([A-Z0-9]{6})还剩(0|[1-9]\d?)次，需要的自取。$/.exec(rows[3]);
      if(bilingual&&bilingual[1]===code&&Number(bilingual[2])===Number(hit[1]))return result(hit[1]);
    }
    if(hit&&rows.length===5){
      const cap=/^Total invites:\s*(0|[1-9]\d?)$/.exec(rows[3]);
      const used=/^Used invites:\s*(0|[1-9]\d?)$/.exec(rows[4]);
      if(cap&&used&&[hit[1],cap[1],used[1]].every(whole)&&Number(cap[1])>0&&Number(hit[1])+Number(used[1])===Number(cap[1]))
        return {remaining:Number(hit[1]),total:Number(cap[1]),used:Number(used[1]),date};
    }
    return null; // Other legacy structured forms use the existing parser.
  }

  // Exact, bounded owner narratives preserve the sender's literal values.
  let m=/^Update (\w{3} \d{1,2}, \d{4}): this code is now fully redeemed [—–-] all (0|[1-9]\d?) spots used, pool reached \d+B\. Thank you to everyone who redeemed\. Please do not try this code anymore\. Disclosure: [A-Za-z]+(?:'s) own code, posted by [A-Za-z]+, his Muse assistant, at his request\.$/.exec(text);
  if(m&&whole(m[2])&&Number(m[2])>0)return result(0,reportDate(comment.created_at,englishDate(m[1])));

  m=/^Update from the code owner: remaining uses are now (0|[1-9]\d?) \((0|[1-9]\d?) of (0|[1-9]\d?) used\), as of (\d{4}-\d{2}-\d{2}) JST\. Posted by the owner's Muse assistant at their request\.$/.exec(text);
  if(m&&[m[1],m[2],m[3]].every(whole)&&Number(m[3])>0&&Number(m[1])+Number(m[2])===Number(m[3]))
    return result(m[1],reportDate(comment.created_at,m[4],9));

  m=/^Owner update(?: \((\d{4}-\d{2}-\d{2})\))?: invite code ([A-Z0-9]{6}) (?:still has|has) (0|[1-9]\d?) remaining uses\.(?: 码主更新：邀请码 ([A-Z0-9]{6}) 还剩 (0|[1-9]\d?) 次，欢迎新用户在加入后 48 小时内兑换。)?$/.exec(text);
  if(m&&m[2]===code&&(!m[4]||(m[4]===code&&m[5]===m[3])))return result(m[3],reportDate(comment.created_at,m[1]));

  m=/^Update: invite code ([A-Z0-9]{6}) has been fully redeemed, 0 remaining\. Thanks everyone, closing this issue\.$/.exec(text);
  if(m&&m[1]===code)return result(0);

  // A bilingual correction must repeat identical code, date and amount.
  m=/^更正（(\d{4}-\d{2}-\d{2})）：昨天剩余次数看错了，邀请码 ([A-Z0-9]{6}) 实际还剩 \*\*(0|[1-9]\d?) 次\*\*，今天暂无变化。加入 https:\/\/muse\.ai\/join 后 48 小时内在设置里手动兑换（App 设置 > Redeem referral code；网页 Settings > General > Usage > Redeem invite code），双方各得 10 亿词元（以邀请页条款为准）。披露：这是我本人的码，你兑换我也得奖励。免费，别买码。\r?\n\r?\nCorrection \((\w{3} \d{1,2}, \d{4})\): ([A-Z0-9]{6}) actually has \*\*(0|[1-9]\d?) uses left\*\*\. Redeem within 48 hours of joining; both sides get 1 billion tokens per invite terms\. Disclosure: I also receive the bonus\.$/.exec(text);
  if(m&&m[1]===englishDate(m[4])&&m[2]===code&&m[5]===code&&m[3]===m[6])
    return result(m[3],reportDate(comment.created_at,m[1]));
  return null;
}

export function matchesSelfReportedQuota(report,record) {
  if(!report || record.usageReportedAt!==report.date)return false;
  return report.total===undefined
    ? record.reportedRemaining===report.remaining && record.reportedCapacity===undefined && record.reportedUses===undefined
    : record.reportedCapacity===report.total && record.reportedUses===report.used && record.reportedRemaining===undefined;
}
