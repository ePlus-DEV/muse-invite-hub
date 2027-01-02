import test from "node:test";
import assert from "node:assert/strict";
import {validateCatalog} from "./validate.mjs";
import {planCommentProposal} from "./feedback-comment-to-pr.mjs";
import {matchesPublishedQuota} from "./close-published-comment-counts.mjs";
import {hasFeedbackIntent,shouldReopen,isNonActionableFeedback} from "./reopen-code-feedback.mjs";
import {reserveAction,classifyIssue,fingerprint,relevantPR,waitDecision,WAIT_DAYS,unchangedOwnerCount,reviewedWithdrawal} from "./reconcile-issue-lifecycle.mjs";
const date="2026-12-01T00:00:00Z", now=Date.parse(date);
const issue={number:192,title:"[Invite] ABC123",body:"### Invite code\n\nABC123",state:"open",user:{login:"owner",id:4},created_at:date,updated_at:date};
const item={id:"community-issue-192",code:"ABC123",status:"unverified",addedAt:"2026-12-01",feedbackIssueNumber:192,submittedBy:"owner",submittedById:4,reportedRemaining:23,usageReportedAt:"2026-12-01"};
const comment={id:101,user:{login:"owner",id:4,type:"User"},created_at:date,updated_at:date,body:"Code: ABC123\nUpdate type: Owner count\nRemaining invites: 23\nOwner confirmation: I confirm these figures came from my own Muse invite screen."};
const decide=(overrides={})=>classifyIssue({issue,comments:[comment],prs:[],catalog:[item],live:[item],now,...overrides});
test("bare code and thanks never reopen a canonical discussion",()=>{
  assert.equal(hasFeedbackIntent("IHXW21"),false);
  assert.equal(hasFeedbackIntent("Thank you!"),false);
  assert.equal(shouldReopen({...issue,state:"closed"},{...comment,body:"IHXW21"},[item]),false);
  assert.equal(shouldReopen({...issue,state:"closed"},comment,[item]),true);
});
test("seven days starts at the reminder, not issue age; edits restart the clock",()=>{
  const key=fingerprint(issue,[comment]);
  const bot={id:102,user:{login:"github-actions[bot]"},created_at:date,body:"<!-- muse-lifecycle-wait:v1:"+key+" -->"};
  assert.equal(waitDecision(issue,[comment],now).kind,"remind");
  assert.equal(waitDecision(issue,[comment,bot],now+6*86400000).kind,"waiting");
  assert.equal(waitDecision(issue,[comment,bot],now+WAIT_DAYS*86400000).kind,"expire");
  assert.equal(waitDecision(issue,[{...comment,body:comment.body+" corrected"},bot],now+8*86400000).kind,"remind");
  assert.equal(waitDecision(issue,[comment,{...bot,user:{login:"imposter"}}],now+8*86400000).kind,"remind");
});
test("pending PR blocks all closure and reminder paths",()=>{
  const pr={state:"open",head:{repo:{full_name:"ePlus-DEV/muse-invite-hub"},ref:"auto/comment-192-101-count"},base:{ref:"main"}};
  assert.equal(relevantPR(issue,pr),true);
  assert.equal(decide({prs:[pr]}).kind,"pending-pr");
  assert.equal(decide({prs:[{...pr,state:"closed"}]}).kind,"complete");
});
test("#6306: same-owner duplicate closes on publication without the hourly retry",()=>{
  const duplicate={...issue,number:6306,title:"B9FUE1",user:{login:"ssjbr",id:240229038},body:[
    "### Invite code","B9FUE1","### Code source","GitHub (my own code)",
    "### Social post or profile URL (optional)","_No response_",
    "### Public confirmation or context (optional)","_No response_",
    "### Remaining invites (optional; self-reported)","_No response_",
    "### Notes (optional)","_No response_","### Contributor checklist",
    "- [ ] I am authorized to share this code publicly; I understand this Issue is public.\n- [ ] This code is not a password, 2FA code, session token or private credential."
  ].join("\n\n")};
  const original={id:"community-issue-6305",code:"B9FUE1",status:"unverified",addedAt:"2026-12-28",feedbackIssueNumber:6305,submittedBy:"ssjbr",submittedById:240229038};
  const waiting={id:102,user:{login:"eplus-bot"},created_at:date,body:"<!-- muse-issue-draft-pr -->\nAnother open automated PR already changes one of these codes: https://github.com/ePlus-DEV/muse-invite-hub/pull/6334. The queue will recheck automatically. No competing PR was created."};
  const check=(overrides={})=>decide({issue:duplicate,catalog:[original],live:[original],comments:[waiting],...overrides});
  assert.deepEqual(check(),{kind:"duplicate",codes:["B9FUE1"],canonicalIssueNumber:6305});
  assert.equal(check({live:[]}).kind,"pending-publication");
  for(const record of [{...original,id:"community-issue-6306"},{...original,feedbackIssueNumber:6306},{...original,status:"expired"},{...original,submittedById:7}])
    assert.equal(check({live:[record]}).kind,"pending-publication");
  const pr={state:"open",title:"data: review B9FUE1 invite (issue #6305)",head:{repo:{full_name:"ePlus-DEV/muse-invite-hub"},ref:"auto/issue-6305-invite"},base:{ref:"main"}};
  assert.equal(check({prs:[pr]}).kind,"pending-pr");
  assert.equal(check({issue:{...duplicate,locked:true}}).kind,"skip");
  assert.equal(check({issue:{...duplicate,labels:[{name:"keep-open"}]}}).kind,"skip");
  assert.notEqual(check({issue:{...duplicate,user:{login:"ssjbr",id:99}}}).kind,"duplicate");
  assert.notEqual(check({issue:{...duplicate,body:duplicate.body.replace("GitHub (my own code)","Threads (public code I found)")}}).kind,"duplicate");
  assert.notEqual(check({issue:{...duplicate,body:duplicate.body.replace("### Remaining invites (optional; self-reported)\n\n_No response_","### Remaining invites (optional; self-reported)\n\n7")}}).kind,"duplicate");
  assert.notEqual(check({issue:{...duplicate,body:duplicate.body.replace("### Notes (optional)\n\n_No response_","### Notes (optional)\n\nNew redemption report")}}).kind,"duplicate");
  assert.notEqual(check({issue:{...duplicate,body:duplicate.body+"\n\n### Remaining invites (optional; self-reported)\n\n7"}}).kind,"duplicate");
  assert.notEqual(check({comments:[waiting,{...comment,body:"I redeemed this code and it failed."}]}).kind,"duplicate");
});
test("confirmed matching published owner report reconciles, stale live data cannot close",()=>{
  assert.equal(decide().kind,"complete");
  assert.equal(decide({live:[{...item,reportedRemaining:25}]}).kind,"pending-publication");
});
test("an incomplete confirmation waits for contributor instead of silently modifying it",()=>{
  assert.equal(decide({comments:[{...comment,body:comment.body.replace("I confirm these figures came from my own Muse invite screen.","yes")}]}).kind,"contributor");
});
test("bare foreign code after a published acknowledgement does not create a proposal",()=>{
  const bot={id:90,user:{login:"github-actions[bot]"},created_at:"2026-11-30T00:00:00Z",body:"<!-- muse-accepted-contribution -->"};
  assert.equal(decide({comments:[bot,{...comment,body:"IHXW21"}]}).kind,"no-new-report");
});
test("locked issues and explicit keep-open label never close",()=>{
  assert.equal(decide({issue:{...issue,locked:true}}).kind,"skip");
  assert.equal(decide({issue:{...issue,labels:[{name:"keep-open"}]}}).kind,"skip");
});

test("equivalent explicit owner confirmation is recognized without forging it",()=>{
  assert.equal(decide({comments:[{...comment,body:comment.body.replace("I confirm these figures came from my own Muse invite screen.","I confirm this figure is from my own Muse invite screen.")}]}).kind,"complete");
});
test("expiry acknowledgement alone does not convert unanswered correction into completion",()=>{
  const invalid={...comment,body:comment.body.replace("I confirm these figures came from my own Muse invite screen.","yes")};
  const expiry={id:102,user:{login:"github-actions[bot]"},created_at:"2026-12-08T00:00:00Z",body:"<!-- muse-lifecycle-complete:v1:abc123:expire -->"};
  assert.equal(decide({comments:[invalid,expiry]}).kind,"contributor");
});
test("a newer malformed count does not discard an earlier pending valid report",()=>{
  const older={...comment,created_at:"2026-12-02T00:00:00Z",updated_at:"2026-12-02T00:00:00Z",body:comment.body.replace("Remaining invites: 23","Remaining invites: 22")};
  const newer={...comment,id:102,created_at:"2026-12-03T00:00:00Z",updated_at:"2026-12-03T00:00:00Z",body:comment.body.replace("I confirm these figures came from my own Muse invite screen.","yes")};
  assert.deepEqual(validateCatalog([item]),[],"fixture must be a valid catalog record");
  const planned=planCommentProposal(issue,older,[item]);
  assert.equal(planned.outcome,"proposal",planned.reason);
  assert.equal(planned.data[0].reportedRemaining,22);
  assert.equal(planCommentProposal(issue,newer,[item]).outcome,"needs-review");
  assert.deepEqual(decide({comments:[older,newer]}),{kind:"recover-comment",commentId:older.id});
});

test("already-published confirmed prose reconciles remaining-only reviewed record",()=>{
  const report={...comment,body:"Owner update: my invite code ABC123 has now been used 7 times, so 23 of 30 uses remain. Please update the directory listing from 25 remaining to 23 remaining. Thank you!\nOwner confirmation: I confirm these figures came from my own Muse invite screen."};
  assert.equal(matchesPublishedQuota(report,item),true);
  assert.equal(decide({comments:[report]}).kind,"complete");
  assert.equal(decide({comments:[report],live:[{...item,reportedRemaining:25}]}).kind,"pending-publication");
  assert.equal(matchesPublishedQuota({...report,body:report.body.replace("23 of 30","24 of 30")},item),false);
  assert.equal(matchesPublishedQuota({...report,user:{...report.user,id:99}},item),false);
});
test("confirmed later prose creates a review-only proposal with original provenance",()=>{
  const report={...comment,created_at:"2026-12-07T08:36:54Z",updated_at:"2026-12-07T08:36:54Z",body:"Update: 24 of 30 redeemed, 6 uses left as of Dec 7, 2026. Code ABC123 still works.\nOwner confirmation: I confirm these figures came from my own Muse invite screen."};
  const planned=planCommentProposal(issue,report,[item]);
  assert.equal(planned.outcome,"proposal",planned.reason);
  assert.equal(planned.data[0].reportedCapacity,30);
  assert.equal(planned.data[0].reportedUses,24);
  assert.equal(planned.commentId,report.id);
  assert.equal(decide({comments:[report]}).kind,"recover-comment");
  assert.notEqual(planCommentProposal(issue,{...report,body:report.body.replace("Dec 7","Dec 6")},[item]).outcome,"proposal");
  assert.notEqual(planCommentProposal(issue,{...report,body:report.body.replace("6 uses","8 uses")},[item]).outcome,"proposal");
  assert.notEqual(planCommentProposal(issue,{...report,user:{...report.user,id:99}},[item]).outcome,"proposal");
});
test("repeat advertisements close only on a published thread, never a quota report",()=>{
  const bot={id:90,user:{login:"github-actions[bot]"},created_at:"2026-11-30T00:00:00Z",body:"<!-- muse-accepted-contribution -->"};
  for(const body of ["Code ABC123 still active — join at muse.ai/join and redeem within 48 hours, we both get 1 billion tokens","My Muse invite code is still open for new users: ABC123\nRedeem it within 48 hours of creating your account. Spots are limited."]){
    assert.equal(isNonActionableFeedback(body),true);
    assert.equal(shouldReopen({...issue,state:"closed"},{...comment,body},[item]),false);
    assert.equal(decide({comments:[bot,{...comment,body}]}).kind,"no-new-report");
    assert.notEqual(decide({comments:[bot,{...comment,body}],live:[]}).kind,"no-new-report");
  }
  const report="Update: ABC123 still available, 24 uses left in the Muse app. Redeem within 48 hours.";
  assert.equal(isNonActionableFeedback(report),false);
  assert.equal(decide({comments:[bot,{...comment,body:report}]}).kind,"contributor");
  assert.equal(isNonActionableFeedback("ABC123 still works but my friend tried and failed. Redeem within 48 hours."),false);
});

test("a redundant confirmation from the same owner cannot block published closure",()=>{
  const report={...comment,body:"Owner update: my invite code ABC123 has now been used 7 times, so 23 of 30 uses remain. Please update the directory listing from 25 remaining to 23 remaining. Thank you!\nOwner confirmation: I confirm these figures came from my own Muse invite screen."};
  const follow={...comment,id:102,updated_at:"2026-12-01T00:01:00Z",body:"Owner confirmation: I confirm these figures came from my own Muse invite screen."};
  assert.equal(decide({comments:[report,follow]}).kind,"complete");
  assert.equal(decide({comments:[report,{...follow,user:{login:"other",id:99,type:"User"}}]}).kind,"contributor");
  assert.equal(decide({comments:[follow]}).kind,"contributor");
});

test("published no-new-report acknowledgement is a safe completion baseline",()=>{
  const bot={id:110,user:{login:"github-actions[bot]"},created_at:"2026-12-02T00:00:00Z",body:"<!-- muse-lifecycle-complete:v1:abc123:no-new-report -->"};
  assert.equal(decide({comments:[comment,bot]}).kind,"complete");
});


test("capacity guard distinguishes exhausted core quota from forbidden access",async()=>{
  const {capacityDecision,isRateLimited,ensureCoreCapacity,RateLimitDeferred}=await import("./lifecycle-api-capacity.mjs");
  const core=remaining=>({resources:{core:{remaining,reset:1796706000}}});
  assert.equal(capacityDecision(core(0)).ready,false);
  assert.equal(capacityDecision(core(99)).ready,false);
  assert.equal(capacityDecision(core(100)).ready,true);
  assert.throws(()=>capacityDecision({}),/Invalid GitHub/);
  assert.equal(isRateLimited(403,new Headers({"x-ratelimit-remaining":"0"})),true);
  assert.equal(isRateLimited(403,new Headers(),"API rate limit exceeded for installation"),true);
  assert.equal(isRateLimited(403,new Headers(),"Resource not accessible by integration"),false);
  assert.equal(isRateLimited(401,new Headers({"x-ratelimit-remaining":"0"})),false);
  assert.equal(isRateLimited(429,new Headers()),true);
  let calls=0;
  await assert.rejects(ensureCoreCapacity("test-token",async url=>{
    calls++;
    assert.equal(url,"https://api.github.com/rate_limit");
    return new Response(JSON.stringify(core(0)));
  }),RateLimitDeferred);
  assert.equal(calls,1);
  await assert.rejects(ensureCoreCapacity("test-token",async()=>new Response("Resource not accessible by integration",{status:403})),/GitHub rate_limit HTTP 403/);
  assert.equal((await ensureCoreCapacity("test-token",async()=>new Response(JSON.stringify(core(100))))).ready,true);
});


test("legacy Telegram-only reopening reconciles without losing anonymous reports or suppressing real feedback (#1428)",()=>{
  const accepted={id:90,user:{login:"github-actions[bot]"},created_at:"2026-11-30T00:00:00Z",body:"<!-- muse-accepted-contribution -->"};
  const anonymous={...comment,id:110,user:{login:"hoangsvit",id:11882322,type:"User"},body:["<!-- muse-telegram-feedback-update:123456 -->","Code: ABC123","Result: Muse accepted my code","Source: Telegram community report (anonymous; not verified)","","A user reported this result through Telegram. This bot-authored comment","is for **maintainer review only**. It does not validate redemption,","verify ownership or update the published catalog automatically."].join("\n")};
  const reopened={id:111,user:{login:"github-actions[bot]"},created_at:date,body:"<!-- muse-code-feedback-reopened -->"};
  const comments=[accepted,anonymous,reopened];
  assert.equal(decide({comments}).kind,"complete");
  assert.equal(decide({comments,live:[]}).kind,"pending-publication");
  assert.equal(fingerprint(issue,comments),fingerprint(issue,[accepted,reopened]));
  const humanReport={...comment,id:112,body:comment.body.replace("Remaining invites: 23","Remaining invites: 22")};
  assert.deepEqual(decide({comments:[...comments,humanReport]}),{kind:"recover-comment",commentId:112});
  assert.notEqual(fingerprint(issue,[...comments,{...anonymous,user:{login:"member",id:22,type:"User"}}]),fingerprint(issue,comments));
});


test("a published latest owner count supersedes older English spots and localized count reports",()=>{
  const latest={...comment,id:104};
  const older={...comment,id:100,created_at:"2026-11-30T00:00:00Z",updated_at:"2026-11-30T00:00:00Z",body:"Update: my own code ABC123 has 28 spots remaining."};
  const localized={...older,id:101,body:"代码：ABC123更新类型：所有者数量剩余邀请：25所有者确认：我确认这些数字来自我自己的 Muse 邀请屏幕。"};
  assert.equal(decide({comments:[older,localized,latest]}).kind,"complete");
  assert.equal(decide({comments:[older,localized,latest],live:[]}).kind,"pending-publication");
  assert.equal(decide({comments:[older,localized]}).kind,"contributor");
});

test("identical same-day redemption repost is reconciled against the approved source, not counted twice",()=>{
  const reviewed={...comment,id:200,issue_url:"https://api.github.com/repos/ePlus-DEV/muse-invite-hub/issues/192",body:"Code: ABC123\nResult: Muse accepted my code\nWhen I tried: 2026-12-01"};
  const repeat={...reviewed,id:201,created_at:"2026-12-01T00:01:00Z",updated_at:"2026-12-01T00:01:00Z",body:reviewed.body+"\n"};
  const ledger={code:"ABC123",users:{"4":{issueNumber:192,commentId:200,recordedAt:"2026-12-01T00:00:00.000Z",outcome:"worked"}}};
  assert.equal(decide({comments:[reviewed,repeat],loadLedger:()=>ledger,ledgerPublished:true}).kind,"complete");
  assert.equal(decide({comments:[reviewed,repeat],loadLedger:()=>ledger,ledgerPublished:false}).kind,"pending-publication");
  assert.equal(decide({comments:[reviewed,repeat],loadLedger:()=>ledger,ledgerPublished:code=>code===item.code}).kind,"complete");
  assert.equal(decide({comments:[reviewed,repeat],loadLedger:()=>ledger,ledgerPublished:()=>false}).kind,"pending-publication");
  assert.deepEqual(decide({comments:[reviewed,{...repeat,body:repeat.body+"Details: a different attempt"}],loadLedger:()=>ledger,ledgerPublished:true}),{kind:"recover-comment",commentId:201});
});

test("localized and bare-code submissions receive correction reminders, never assumed consent",()=>{
  for(const title of ["[邀请码] ABC123","[邀請碼] ABC123","ABC123","招待コード ABC123","[초대 코드] ABC123","[Mã mời] ABC123","[Código de invitación] ABC123"]){
    assert.deepEqual(decide({issue:{...issue,title,body:"ABC123",labels:[{name:"needs-triage"}]},catalog:[],comments:[]}),{kind:"contributor",reason:"issue-format"});
  }
  assert.deepEqual(decide({issue:{...issue,title:"ABC123",body:"",labels:[{name:"type: invite"}]},catalog:[],comments:[]}),{kind:"contributor",reason:"issue-format"});
  assert.equal(decide({issue:{...issue,title:"Unrelated bug",body:"ABC123",labels:[{name:"needs-triage"}]},catalog:[],comments:[]}).kind,"skip");
});


test("unchanged owner narrative is no new quota mutation; changed or untrusted counts still require review",()=>{
  const repeat={...comment,body:"Update: still sharing my own Muse invite code ABC123 — 7 of 30 redeemed, 23 spots left."};
  assert.equal(unchangedOwnerCount(repeat,item),true);
  assert.equal(unchangedOwnerCount({...repeat,body:repeat.body.replace("23 spots","22 spots")},item),false);
  assert.equal(unchangedOwnerCount({...repeat,user:{...repeat.user,id:99}},item),false);
  assert.equal(unchangedOwnerCount({...repeat,body:repeat.body+"\nResult: Muse rejected my code"},item),false);
  assert.equal(unchangedOwnerCount(repeat,{...item,reporterOnly:true}),false);
  assert.equal(decide({comments:[repeat]}).kind,"complete");
  assert.equal(decide({comments:[repeat],live:[{...item,reportedRemaining:24}]}).kind,"pending-publication");
});
test("reviewed freeform reporter-only record can close only when live and still matches explicit submission",()=>{
  const src={...issue,title:"[Invite] ABC123",body:"这是我本人的 Muse 邀请码，免费分享。加入链接：https://muse.ai/join\nI am authorized to share this code publicly; I understand this Issue is public.\nThis code is not a password, 2FA code, session token or private credential."};
  const record={id:item.id,code:item.code,status:"unverified",addedAt:item.addedAt,feedbackIssueNumber:192,submittedBy:"owner",reporterOnly:true,note:"Maintainer-reviewed freeform referral in GitHub Issue #192. GitHub reporter is not a verified code owner; redemption and quota are unverified."};
  assert.equal(decide({issue:src,comments:[],catalog:[record],live:[record]}).kind,"complete");
  assert.equal(decide({issue:src,comments:[],catalog:[record],live:[]}).kind,"pending-publication");
  assert.notEqual(decide({issue:{...src,body:src.body.replace("This code is not a password, 2FA code, session token or private credential.","")},comments:[],catalog:[record],live:[record]}).kind,"complete");
});


test("malformed code fields and bare Share titles enter correction rather than permanent maintainer queue",()=>{
  for(const source of [{...issue,title:"[Invite]",body:"### Invite code\n\nhttps://muse.ai/join\n\n### Code source\n\nGitHub (my own code)\n\n### Contributor checklist\n\n- [x] I am authorized to share this code publicly; I understand this Issue is public.\n- [x] This code is not a password, 2FA code, session token or private credential."},{...issue,title:"[Invite] ABC123",body:"Code shared by its owner."},{...issue,title:"[Share] ABC123",body:"Muse invite code: **ABC123**",labels:[{name:"needs-triage"}]}]){
    assert.deepEqual(decide({issue:source,catalog:[],live:[],comments:[]}),{kind:"contributor",reason:"issue-format"});
  }
});
test("published reporter-only fallback form reconciles without conferring owner quota",()=>{
  const source={...issue,body:"### Invite code\n\nABC123\n\n### Code source\n\nX (Twitter) (public code I found)\n\n### Contributor checklist\n\n- [x] I am authorized to share this code publicly; I understand this Issue is public.\n- [x] This code is not a password, 2FA code, session token or private credential."};
  const record={id:item.id,code:item.code,status:"unverified",addedAt:item.addedAt,feedbackIssueNumber:192,submittedBy:"owner",reporterOnly:true,note:"Reported in GitHub Issue #192. GitHub reporter is not a verified code owner; social source, redemption and quota are unverified."};
  assert.equal(decide({issue:source,comments:[],catalog:[record],live:[record]}).kind,"complete");
  assert.equal(decide({issue:source,comments:[],catalog:[record],live:[]}).kind,"pending-publication");
});
test("maintainer reconciliation acknowledgement is not an extra quota report",()=>{
  const repeat={...comment,id:104,created_at:"2026-12-02T00:00:00Z",updated_at:"2026-12-02T00:00:00Z",body:"Update: still sharing my own Muse invite code ABC123 — 7 of 30 redeemed, 23 spots left."};
  const ack={...comment,id:103,user:{login:"hoangsvit",id:11882322,type:"User"},body:"Maintainer reconciliation: the latest explicitly confirmed owner report (23 remaining) is now in main via merged PR #2981. Closing the resolved report; no independent Muse balance verification is claimed."};
  assert.equal(decide({comments:[comment,ack,repeat]}).kind,"complete");
  assert.notEqual(decide({comments:[comment,{...ack,user:{...ack.user,id:99}},repeat]}).kind,"complete");
});


test("maintainer-normalized review is bound to trusted author, code and exact source body",async()=>{
  const {reviewedNormalizedSubmission}=await import("./reconcile-issue-lifecycle.mjs");
  const {createHash}=await import("node:crypto");
  const source={...issue,body:"### Invite code\n\nABC123\n\n### Maintainer review\n\n- [x] Public referral reviewed."};
  const record={id:item.id,code:item.code,status:"unverified",addedAt:item.addedAt,feedbackIssueNumber:192,submittedBy:"owner",reporterOnly:true,note:"Maintainer-reviewed normalized public referral in GitHub Issue #192. GitHub reporter is not a verified code owner; redemption and quota are unverified."};
  const reviews=[{issueNumber:192,authorId:4,code:"ABC123",bodySha256:createHash("sha256").update(source.body).digest("hex")}];
  assert.equal(reviewedNormalizedSubmission(source,record,reviews),true);
  assert.equal(reviewedNormalizedSubmission(source,record,[]),false);
  assert.equal(reviewedNormalizedSubmission({...source,body:source.body+" changed"},record,reviews),false);
  assert.equal(reviewedNormalizedSubmission({...source,user:{...source.user,id:9}},record,reviews),false);
  assert.equal(reviewedNormalizedSubmission(source,{...record,reporterOnly:false},reviews),false);
});

test("3193: existing Share and normalized incomplete Invite require maintainer review",()=>{
  const catalog=[{code:"1IS9D6",feedbackIssueNumber:1836,submittedById:5}];
  const share={...issue,number:3193,title:"[Share] 1IS9D6",body:"Muse invite code: **1IS9D6**",labels:[{name:"type: invite"}]};
  const normalized={...share,title:"[Invite] 1IS9D6",body:"### Invite code\n\n1IS9D6\n\n### Code source\n\n_No response_\n\n### Contributor checklist\n\n- [ ] Consent"};
  for(const submission of [share,normalized]){
    assert.equal(decide({issue:submission,catalog,comments:[]}).kind,"maintainer-review");
    assert.equal(decide({issue:submission,catalog:[],comments:[]}).kind,"contributor");
  }
});
test("reuse latest trusted reminder for corrections, preserve deadline for staff notes",()=>{
  const bot={id:103,user:{login:"github-actions[bot]"},created_at:date,body:"<!-- muse-lifecycle-wait:v1:"+fingerprint(issue,[comment])+" -->"};
  const note={id:104,user:{login:"staff"},author_association:"MEMBER",created_at:"2026-12-02T00:00:00Z",body:"Assigned to the review team."};
  const later=now+8*86400000;
  assert.equal(waitDecision(issue,[comment,bot,note],later).kind,"expire");
  const edited={...issue,body:issue.body+" corrected"};
  const update=waitDecision(edited,[comment,bot],later);
  assert.equal(update.kind,"remind");
  assert.equal(update.notice.id,103);
  const patched={...bot,body:"<!-- muse-lifecycle-wait:v1:"+update.key+" -->",updated_at:new Date(later).toISOString()};
  assert.equal(waitDecision(edited,[comment,patched],later).kind,"waiting");
  assert.equal(waitDecision(issue,[comment,{...bot,user:{login:"imposter"}}],later).notice,undefined);
});

test("corrected owner form is recoverable and closes only on matching production data (#4373)",()=>{
  const edited={...issue,created_at:date,title:"[邀请码] DEF456",body:[
    "### Invite code","DEF456","### Code source","GitHub (my own code)","### Contributor checklist",
    "- [x] I am authorized to share this code publicly; I understand this Issue is public.",
    "- [x] This code is not a password, 2FA code, session token or private credential."
  ].join("\n\n")};
  const {reportedRemaining,usageReportedAt,...plain}=item;
  plain.note="Community-submitted in issue #192; redemption not independently verified.";
  const updated={...plain,code:"DEF456"};
  const comments=[{user:{login:"eplus-bot"},body:"<!-- muse-issue-draft-pr -->\nCreated [PR #193](link) for **ABC123**."}];
  const state=(record,online)=>decide({issue:edited,comments,catalog:[record],live:[online]}).kind;
  assert.equal(state(plain,plain),"recover-issue");
  assert.equal(state(updated,plain),"pending-publication");
  assert.equal(state(updated,updated),"complete");
});

test("owner exhaustion prose recovers a review instead of waiting to expire and closes only after publication",()=>{
  const report={...comment,body:"Owner update: ABC123 is exhausted. Muse invite screen confirms it reached its maximum of 3 redemptions and 3 friends redeemed it, so the report above is correct — please mark it as no longer available."};
  const current={...item};
  delete current.reportedRemaining;
  delete current.usageReportedAt;
  const pending=decide({comments:[report],catalog:[current],live:[current]});
  assert.deepEqual(pending,{kind:"recover-comment",commentId:report.id});
  const reviewed=planCommentProposal(issue,report,[current]).data[0];
  assert.equal(decide({comments:[report],catalog:[reviewed],live:[current]}).kind,"pending-publication");
  assert.equal(decide({comments:[report],catalog:[reviewed],live:[reviewed]}).kind,"complete");
  assert.notEqual(decide({comments:[{...report,body:report.body.replace("3 friends","2 friends")}],catalog:[reviewed],live:[reviewed]}).kind,"complete");
});

test("same-owner verified-count replay (#3981) does not re-date a published remaining-only count",()=>{
  const p={...item,reportedRemaining:2};
  const report={...comment,body:"Fewer than 10 left — verified-count update: ABC123 has 28 successful redemptions so far and 2 redemptions remaining. Disclosure: this is my own code, posted by Muse with my authorization; if you redeem it, we each receive 1 billion tokens. Enter the code manually in Settings within 48 hours of registering. Free to use — never pay for a code or share your password."};
  assert.equal(unchangedOwnerCount(report,p),true);
  assert.equal(decide({comments:[report],catalog:[p],live:[p]}).kind,"complete");
  assert.equal(decide({comments:[report],catalog:[p],live:[item]}).kind,"pending-publication");
  for(const body of [report.body.replace("2 redemptions","1 redemptions"),report.body.replace("28 successful","29 successful"),report.body.replace("ABC123","XBC123"),report.body+"\nResult: Muse rejected my code",report.body.replace("Fewer than 10","Fewer than 2")]){
    assert.equal(unchangedOwnerCount({...report,body},p),false);
  }
  assert.equal(unchangedOwnerCount({...report,user:{...report.user,id:99}},p),false);
  assert.equal(unchangedOwnerCount(report,{...p,sourceUrl:"https://x.com/source/status/12345"}),false);
  assert.equal(p.usageReportedAt,item.usageReportedAt);
});

test("optional owner count closes only after exact reviewed live quota, carries explicit JST date",()=>{
  const root={...issue,body:issue.body+"\n\n### Code source\n\nGitHub (my own code)"};
  const report={...comment,created_at:"2026-12-02T17:35:54Z",body:"Update from the code owner: remaining uses are now 21 (9 of 30 used), as of 2026-12-03 JST. Posted by the owner's Muse assistant at their request."};
  const proposal=planCommentProposal(root,report,[item]);
  assert.equal(proposal.action,"update quota");
  const next=proposal.data[0];
  assert.equal(next.usageReportedAt,"2026-12-03");
  assert.equal(next.reportedRemaining,21);
  assert.equal(matchesPublishedQuota(report,next,{issue:root}),true);
  assert.equal(matchesPublishedQuota(report,next,{issue:{...root,body:root.body+"\nhttps://x.com/source/status/12345"}}),true);
  const ack={...comment,id:102,created_at:"2026-12-02T12:00:00Z",user:{login:"hoangsvit",id:11882322,type:"User"},
    body:"[ABC123](https://muse.eplus.dev/codes/ABC123/) is live after #4329. The public catalog and detail page now reflect your Dec 1 report of 23 remaining invites. This is a dated self-report. Future updates can be posted here."};
  const opts={issue:root,comments:[ack,report],catalog:[next]};
  assert.equal(decide({...opts,live:[item]}).kind,"pending-publication");
  assert.equal(decide({...opts,live:[next]}).kind,"complete");
});

test("adding the existing invite code to a bare title preserves the reminder deadline (#4202)",()=>{
  const bare={...issue,title:"[Invite]"};
  const later=now+WAIT_DAYS*86400000;
  for(const original of [bare,issue]){
    const bot={user:{login:"github-actions[bot]"},created_at:date,
      body:"<!-- muse-lifecycle-wait:v1:"+fingerprint(original,[comment])+" -->"};
    const check=(current,report=comment)=>waitDecision(current,[report,bot],later).kind;
    assert.equal(check(issue),"expire");
    assert.equal(check(bare),"expire");
    assert.equal(check({...issue,title:"[Invite] XYZ789"}),"remind");
    assert.equal(check({...issue,body:issue.body+" updated"}),"remind");
    assert.equal(check(issue,{...comment,body:"Corrected report"}),"remind");
  }
  assert.notEqual(fingerprint(bare,[comment]),fingerprint(issue,[comment]));
});

test("original social and fallback contributors can revise counts without changing attribution",()=>{
  const {submittedBy,submittedById,...base}=item;
  const update={...comment,body:comment.body.replace("invites: 23","invites: 18")};
  for(const row of [{...base,submittedBy,reporterOnly:true},
      {...base,sourceUrl:"https://x.com/source/status/12345"}]){
    const args={catalog:[row],live:[row],comments:[update]};
    assert.equal(decide(args).kind,"recover-comment");
    const next=planCommentProposal(issue,update,[row]).data[0];
    assert.deepEqual(next,{...row,reportedRemaining:18,quotaUpdateCount:1});
    assert.equal(decide({...args,catalog:[next]}).kind,"pending-publication");
    assert.equal(decide({...args,catalog:[next],live:[next]}).kind,"complete");
    const other={...update,user:{...update.user,id:99}};
    assert.equal(matchesPublishedQuota(other,next,{issue}),false);
    assert.notEqual(planCommentProposal(issue,other,[row]).action,"update quota");
    assert.notEqual(planCommentProposal(issue,update,[{...row,id:"community-issue-123"}]).action,"update quota");
  }
});

test("localized and command counts require exact code, date and consistent amounts",()=>{
  for(const body of ["/remaining 18","更新（2026-12-01）：邀请码 ABC123 剩余 18 次，欢迎使用。",
    "Update: **18 of 30 spots still left** for **ABC123** — only 12 redeemed so far."]){
    const source={...comment,body};
    assert.equal(shouldReopen({...issue,state:"closed"},source,[item]),true);
    assert.equal(planCommentProposal(issue,source,[item]).data[0].reportedRemaining,18);
    assert.notEqual(planCommentProposal(issue,{...source,body:body+"\n/remaining 9"},[item]).action,"update quota");
  }
  for(const body of ["/remaining 31","更新（2026-12-02）：邀请码 ABC123 剩余 18 次，欢迎使用。",
    "Update: **18 of 30 spots still left** for **ABC123** — only 13 redeemed so far."]){
    assert.notEqual(planCommentProposal(issue,{...comment,body},[item]).action,"update quota");
  }
});

test("recover copied forms and authorized shares without granting ownership",()=>{
  const body=["Invite code","ABC123","Code source","GitHub (my own code)",
    "Social post or profile URL (optional)","No response","Public confirmation or context (optional)",
    "No response","Remaining invites (optional; self-reported)","3","Notes (optional)","No response",
    "Contributor checklist","- [x] I am authorized to share this code publicly.",
    "- [x] This code is not a password, 2FA code, session token or private credential."].join("\n\n");
  const classify=body=>decide({issue:{...issue,body},comments:[],catalog:[],live:[]}).kind;
  for(const code of ["ABC123","ABC123，2026.12.26","邀请码 / Code：ABC123"])
    assert.equal(classify(body.replace("ABC123",code)),"recover-issue");
  assert.equal(classify(body.replace("ABC123","ABC123，2026.02.30")),"contributor");
  assert.equal(classify(body.replace("ABC123","邀请码 / Code：ABC123\nDEF456")),"contributor");
  assert.equal(classify(body.replaceAll("[x]","[ ]")),"recover-issue");
  assert.equal(classify(body.replaceAll("[x]","[ ]").replace("GitHub (my own code)","Threads (public code I found)")),"contributor");
  const published={...item,reportedRemaining:3};
  const check=(record,live)=>decide({issue:{...issue,body},comments:[],catalog:[record],live}).kind;
  const missing={...item};
  delete missing.reportedRemaining;
  delete missing.usageReportedAt;
  assert.equal(check(missing,[missing]),"recover-issue");
  assert.equal(check(published,[missing]),"pending-publication");
  assert.equal(check(published,[published]),"complete");
});

test("owner updates enforce numeric identity, source, arithmetic and live publication",()=>{
  const source={...issue,body:issue.body+"\n\n### Code source\n\nGitHub (my own code)"};
  const body="Update from owner: remaining invites are now **2** (1 of 3 slots redeemed).";
  const plan=(text,origin=source,author=comment.user)=>planCommentProposal(origin,{...comment,body:text,user:author},[item]);
  const proposal=plan(body);
  assert.equal(proposal.outcome,"proposal");
  assert.equal(proposal.data[0].reportedUses,1);
  assert.equal(proposal.data[0].reportedCapacity,3);
  assert.notEqual(plan(body,source,{...comment.user,id:99}).outcome,"proposal");
  assert.notEqual(plan(body,issue).outcome,"proposal");
  assert.notEqual(plan(body.replace("1 of","2 of")).outcome,"proposal");
  const active="Update 2026-12-01: code **ABC123** is still active with **2 uses left**.";
  assert.equal(plan(active).outcome,"proposal");
  assert.notEqual(plan(active.replace("12-01","11-30")).outcome,"proposal");
  const check=live=>decide({issue:source,comments:[{...comment,body}],catalog:proposal.data,live}).kind;
  assert.equal(check([item]),"pending-publication");
  assert.equal(check(proposal.data),"complete");
});

test("published reporter-only submissions close only after every matching record is live",()=>{
  for(const codes of [["ABC123"],["ABC123","XYZ789"]]){
    const source={...issue,user:{...issue.user,type:"User"},body:[
      "### Invite code",codes.join(", "),"### Code source","_No response_",
      "### Contributor checklist","- [ ] Unconfirmed"].join("\n\n")};
    const records=codes.map(code=>({id:"community-issue-192"+(codes.length>1?"-"+code.toLowerCase():""),
      code,status:"unverified",addedAt:"2026-12-01",feedbackIssueNumber:192,submittedBy:"owner",reporterOnly:true}));
    const check=(catalog,live)=>decide({issue:source,comments:[],catalog,live}).kind;
    assert.equal(check(records,records),"complete");
    assert.notEqual(check(records,records.slice(1)),"complete");
    const other=records.map((x,i)=>i?x:{...x,submittedBy:"someone-else"});
    assert.notEqual(check(other,other),"complete");
    assert.notEqual(check(records,other),"complete");
  }
});

test("published correction backlog requires bot provenance, current reminder and live quota",()=>{
  const bot=(id,body,created_at=date)=>({id,body,created_at,user:{login:"github-actions[bot]"}});
  const accepted=bot(80,"<!-- muse-accepted-contribution -->","2026-11-30T00:00:00Z");
  const reopened=bot(81,"<!-- muse-code-feedback-reopened -->");
  const invalid={...comment,body:"Code: ABC123\nUpdate type: Owner count\nRemaining invites: 1\nExtra prose"};
  const rows=[accepted,reopened,invalid];
  const reminder=bot(102,"<!-- muse-lifecycle-wait:v1:"+fingerprint(issue,rows)+" -->");
  const comments=[...rows,reminder];
  assert.equal(decide({comments}).correctionOnly,true);
  assert.equal(decide({comments:rows}).kind,"contributor");
  assert.equal(decide({comments:comments.slice(1)}).kind,"contributor");
  assert.equal(decide({comments,live:[]}).kind,"pending-publication");
  assert.equal(decide({comments,prs:[{state:"open",base:{ref:"main"},head:{repo:{full_name:"ePlus-DEV/muse-invite-hub"},ref:"auto/comment-192-101-count"}}]}).kind,"pending-pr");
  const fixed={...invalid,body:invalid.body.split("\nExtra")[0]};
  assert.equal(decide({comments:[accepted,reopened,fixed,reminder]}).kind,"recover-comment");
});

test("a full reminder queue leaves proposal and closure slots available",()=>{
  const summary={closures:0,reminders:0,recoveries:0};
  for(let i=0;i<84;i++)assert.equal(reserveAction(summary,"remind",false),i<20);
  assert.equal(reserveAction(summary,"recover-issue",false),true);
  assert.equal(reserveAction(summary,"complete",true),true);
  assert.deepEqual(summary,{closures:1,reminders:20,recoveries:1});
});

test("a later live owner snapshot supersedes an older standalone count, never a same-day conflict",()=>{
  const older={...issue,number:200,body:[
    "### Invite code","ABC123","### Code source","GitHub (my own code)",
    "### Remaining invites (optional; self-reported)","27","### Contributor checklist",
    "- [x] I am authorized to share this code publicly; I understand this Issue is public.\n- [x] This code is not a password, 2FA code, session token or private credential."
  ].join("\n\n")};
  const current={...item,usageReportedAt:"2026-12-02",reportedRemaining:19};
  const check=(overrides={})=>decide({issue:older,comments:[],catalog:[current],live:[current],...overrides});
  assert.deepEqual(check(),{kind:"duplicate",codes:["ABC123"],canonicalIssueNumber:192,supersededBy:"2026-12-02"});
  assert.equal(check({live:[item]}).kind,"pending-publication");
  assert.notEqual(check({issue:{...older,user:{login:"owner",id:42}}}).kind,"duplicate");
  assert.notEqual(check({issue:{...older,updated_at:"2026-12-02T00:00:00Z"}}).kind,"duplicate");
  assert.notEqual(check({comments:[comment]}).kind,"duplicate");
  assert.notEqual(check({catalog:[item],live:[item]}).kind,"duplicate");
});
