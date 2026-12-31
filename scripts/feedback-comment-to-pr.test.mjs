import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { planCommentProposal } from "./feedback-comment-to-pr.mjs";
import { withCanonicalIssueRefs } from "./code-issue-map.mjs";

const item={id:"eplus-owner-dpnihh",code:"DPNIHH",status:"unverified",
  addedAt:"2026-11-11",submittedBy:"hoangsvit",featured:true,ownerConfirmed:true,
  feedbackIssueNumber:14};
const community={id:"community-issue-55",code:"IY56PP",status:"unverified",
  addedAt:"2026-11-11",submittedBy:"ruochen-li",submittedById:341934512,
  feedbackIssueNumber:55};
const issue={number:14,title:"[Count update]",state:"closed",
  body:"### Invite code\n\nDPNIHH\n\n### Remaining invites shown by Muse\n\n3"};
const member=(body,options={})=>({
  id:1025,body,created_at:"2026-11-12T11:00:00Z",
  user:{login:"member",id:98765,type:"User"},...options
});
const worked="Code: DPNIHH\nResult: Muse accepted my code\nWhen I tried: 2026-11-12\nDetails: It worked.";
const ownerCount="Code: DPNIHH\nUpdate type: Owner count\nRemaining invites: 3\nTotal invites: 30\nUsed invites: 27\nOwner confirmation: I confirm these figures came from my own Muse invite screen.";

test("structured community comment creates a review-only feedback proposal using existing Issue",()=>{
  const p=planCommentProposal(issue,member(worked),[item]);
  assert.equal(p.outcome,"proposal");
  assert.equal(p.kind,"feedback");
  assert.equal(p.code,"DPNIHH");
  assert.equal(p.issueNumber,14);
  assert.equal(p.commentId,1025);
  assert.equal(p.branch,"auto/comment-14-1025-feedback");
  assert.equal(p.data[0].status,"reported-working");
  assert.equal(p.data[0].checkedAt,"2026-11-12");
  assert.equal(p.data[0].feedbackIssueNumber,14);
});

test("informal comments, mismatched codes, bots, issue hijacks and unrelated Issues are ignored",()=>{
  for(const comment of [
    member("Looks nice"),member(worked.replace("DPNIHH","OTHER1")),
    member(worked+"\nCódigo: **5XBFWB**\nhttps://muse.ai/join"),
    member(worked,{user:{login:"github-actions[bot]",type:"Bot"}}),
    member(worked,{user:{login:"eplus-bot",type:"User",id:100}}),
    member(worked,{id:0}),member(""),
  ]) assert.equal(planCommentProposal(issue,comment,[item]).outcome,"ignored");
  assert.equal(planCommentProposal({...issue,number:16},member(worked),[item]).outcome,"ignored");
  assert.equal(planCommentProposal({...issue,pull_request:{}},member(worked),[item]).outcome,"ignored");
});

test("negative report on featured owner code is held for maintainer review",()=>{
  const comment=member("Code: DPNIHH\nResult: Muse rejected or could not redeem my code");
  const p=planCommentProposal(issue,comment,[item]);
  assert.equal(p.outcome,"needs-review");
  assert.match(p.reason,/featured owner code/);
});

test("old comments cannot overwrite a newer dated catalog check",()=>{
  const newer={...item,checkedAt:"2026-11-13"};
  const p=planCommentProposal(issue,member(worked),[newer]);
  assert.equal(p.outcome,"needs-review");
  assert.match(p.reason,/older than/);
});

test("only actual listed GitHub owner can propose quota update via original Issue",()=>{
  const author={login:"hoangsvit",type:"User",id:124};
  const p=planCommentProposal(issue,member(ownerCount,{user:author}),[item]);
  assert.equal(p.outcome,"proposal");
  assert.equal(p.kind,"count");
  assert.equal(p.branch,"auto/comment-14-1025-count");
  assert.equal(p.data[0].reportedCapacity,30);
  assert.equal(p.data[0].reportedUses,27);
  assert.equal(p.data[0].feedbackIssueNumber,14);
  const stranger=planCommentProposal(issue,member(ownerCount),[item]);
  assert.equal(stranger.outcome,"needs-review");
  assert.match(stranger.reason,/cataloged code owner/);
});

test("Issue #14 owner remaining-only reports keep known published capacity without guessing",()=>{
  const previous={...item,submittedById:11882322,
    reportedCapacity:30,reportedUses:7,usageReportedAt:"2026-11-15"};
  const body="## Muse invite report\n\nCode: DPNIHH\nUpdate type: Owner count\n"+
    "Remaining invites: 19\nTotal invites: \nUsed invites: \n"+
    "Owner confirmation: I confirm these figures came from my own Muse invite screen.";
  const comment=member(body,{id:6968988185,created_at:"2026-11-18T04:23:33Z",
    user:{login:"hoangsvit",id:11882322,type:"User"}});
  const proposal=planCommentProposal(issue,comment,[previous]);
  assert.equal(proposal.outcome,"proposal");
  assert.equal(proposal.kind,"count");
  assert.equal(proposal.branch,"auto/comment-14-6968988185-count");
  assert.equal(proposal.data[0].reportedCapacity,30);
  assert.equal(proposal.data[0].reportedUses,11);
  assert.equal(proposal.data[0].usageReportedAt,"2026-11-18");
  assert.equal(proposal.data[0].reportedRemaining,undefined);
  assert.equal(proposal.data[0].quotaUpdateCount,1);
  assert.match(proposal.notice,/retained from the previous published snapshot/);
  assert.equal(previous.reportedUses,7,"historical snapshot must not mutate");
  const withTotal=planCommentProposal(issue,{...comment,
    body:body.replace("Total invites: ","Total invites: 30")},[previous]);
  assert.equal(withTotal.outcome,"proposal");
  assert.equal(withTotal.data[0].reportedUses,11);
  const beyondTotal=planCommentProposal(issue,{...comment,
    body:body.replace("Remaining invites: 19","Remaining invites: 31")},[previous]);
  assert.equal(beyondTotal.outcome,"needs-review");
  assert.match(beyondTotal.reason,/0 and 30|exceed.*total/);
  const wrongOwner=planCommentProposal(issue,{...comment,
    user:{login:"not-owner",id:987654,type:"User"}},[previous]);
  assert.equal(wrongOwner.outcome,"needs-review");
  const noKnownTotal=planCommentProposal(issue,comment,[{
    ...previous,reportedCapacity:undefined,reportedUses:undefined
  }]);
  assert.equal(noKnownTotal.outcome,"proposal");
  assert.equal(noKnownTotal.data[0].reportedRemaining,19);
  assert.equal(noKnownTotal.data[0].reportedCapacity,undefined);
});

test("ambiguous repeated quota labels require manual review",()=>{
  const owner={login:"hoangsvit",type:"User",id:124};
  for(const repeated of [
    "\nRemaining invites: 29",
    "\nUsed invites: 0",
    "\nTotal invites: 60",
    "\nOwner confirmation: I confirm these figures came from my own Muse invite screen."
  ]) {
    const proposal=planCommentProposal(issue,member(ownerCount+repeated,{user:owner}),[item]);
    assert.equal(proposal.outcome,"needs-review");
    assert.match(proposal.reason,/Duplicate owner-count field/);
  }
  const clean=planCommentProposal(issue,member(ownerCount,{user:owner}),[item]);
  assert.equal(clean.outcome,"proposal");
});

test("simplified owner count derives actual total from remaining plus used, never defaulting to 30",()=>{
  const owner={login:"hoangsvit",type:"User",id:124};
  const comment=ownerCount.replace("Total invites: 30\n","");
  const full=planCommentProposal(issue,member(comment,{user:owner}),[item]);
  assert.equal(full.outcome,"proposal");
  assert.equal(full.data[0].reportedCapacity,30);
  assert.equal(full.data[0].reportedUses,27);
  const smaller=planCommentProposal(issue,member(comment
    .replace("Remaining invites: 3","Remaining invites: 2")
    .replace("Used invites: 27","Used invites: 18"),{user:owner}),[item]);
  assert.equal(smaller.outcome,"proposal");
  assert.equal(smaller.data[0].reportedCapacity,20);
  assert.equal(smaller.data[0].reportedUses,18);
  const usedOnly=planCommentProposal(issue,member(comment.replace("Remaining invites: 3","Remaining invites: "),{user:owner}),[item]);
  assert.equal(usedOnly.outcome,"needs-review");
  const tooMany=planCommentProposal(issue,member(comment.replace("Remaining invites: 3","Remaining invites: 4"),{user:owner}),[item]);
  assert.equal(tooMany.outcome,"needs-review");
  assert.match(tooMany.reason,/Remaining plus used/);
});

test("owner count requires an explicit confirmation and numeric input",()=>{
  const author={login:"hoangsvit",type:"User",id:124};
  const missing=planCommentProposal(issue,member(
    ownerCount.replace("Owner confirmation: I confirm these figures came from my own Muse invite screen.",
      "Owner confirmation: [confirm this report below]"),{user:author}),[item]);
  assert.equal(missing.outcome,"needs-review");
  assert.match(missing.reason,/confirmation/);
  const invalid=planCommentProposal(issue,member(
    ownerCount.replace("Remaining invites: 3","Remaining invites: many"),{user:author}),[item]);
  assert.equal(invalid.outcome,"needs-review");
  assert.match(invalid.reason,/integer/);
});

test("equivalent present-tense screen confirmation is accepted only for the original GitHub owner",()=>{
  const author={login:"hoangsvit",type:"User",id:124};
  const body=ownerCount.replace("I confirm these figures came from my own Muse invite screen.",
    "I confirm these figures come from my own Muse invite screen.");
  const proposal=planCommentProposal(issue,member(body,{user:author}),[item]);
  assert.equal(proposal.outcome,"proposal");
  assert.equal(proposal.kind,"count");
  const stranger=planCommentProposal(issue,member(body),[item]);
  assert.equal(stranger.outcome,"needs-review");
  const vague=planCommentProposal(issue,member(body.replace("Owner confirmation: I confirm these figures come from my own Muse invite screen.",
    "Owner confirmation: sure"),{user:author}),[item]);
  assert.equal(vague.outcome,"needs-review");
});

test("social-source owner update cannot be automatically proposed by GitHub commenter",()=>{
  const social={id:"social",code:"SOCIA1",status:"unverified",addedAt:"2026-11-11",
    sourceUrl:"https://www.threads.com/@person/post/abcde",feedbackIssueNumber:70};
  const root={number:70,state:"closed",title:"[Code discussion] SOCIA1",
    body:"<!-- muse-code-feedback-root:SOCIA1 -->"};
  const p=planCommentProposal(root,member(ownerCount.replaceAll("DPNIHH","SOCIA1"),
    {user:{login:"person",type:"User",id:123}}),[social]);
  assert.equal(p.outcome,"needs-review");
  assert.match(p.reason,/Social attribution/);
});

test("contributor with stable GitHub ID may report usage of original code",()=>{
  const root={number:55,state:"closed",title:"[Invite] IY56PP",
    body:"### Invite code\n\nIY56PP"};
  const body=ownerCount.replaceAll("DPNIHH","IY56PP").replace(
    "Remaining invites: 3","Remaining invites: 21").replace(
    "Used invites: 27","Used invites: 9");
  const p=planCommentProposal(root,member(body,{user:{login:"ruochen-li",id:341934512,type:"User"}}),[community]);
  assert.equal(p.outcome,"proposal");
  assert.equal(p.data[0].reportedUses,9);
});

test("Issue #204 narrative owner update becomes a review-only proposal, not an ignored comment",()=>{
  const root={number:204,state:"open",title:"[Invite] YKDCA9",
    body:"### Invite code\n\nYKDCA9\n\n### Code source\n\nGitHub (my own code)\n\n### Contributor checklist\n\n- [x] agreed"};
  const published={id:"community-issue-204",code:"YKDCA9",status:"unverified",
    addedAt:"2026-11-16",submittedBy:"JackChong1",submittedById:123796417,
    feedbackIssueNumber:204};
  const body="Owner count update — YKDCA9\n\n- Total invites: 30\n- Remaining invites: 29\n- Used invites: 1\n\n"+
    "I am the owner of this invite code. One friend redeemed the code on 2026-11-16, so 29 uses remain.";
  const report=member(body,{id:6934787451,
    created_at:"2026-11-17T01:20:21Z",
    user:{login:"JackChong1",type:"User",id:123796417}});
  const p=planCommentProposal(root,report,[published]);
  assert.equal(p.outcome,"proposal");
  assert.equal(p.kind,"count");
  assert.equal(p.branch,"auto/comment-204-6934787451-count");
  assert.equal(p.data[0].reportedCapacity,30);
  assert.equal(p.data[0].reportedUses,1);
  assert.equal(p.data[0].usageReportedAt,"2026-11-17");
  assert.equal(p.data[0].status,"unverified");
  assert.equal(p.data[0].feedbackIssueNumber,204);
  assert.equal(published.reportedUses,undefined);
  assert.equal(p.data[0].quotaUpdateCount,undefined,
    "A first owner snapshot is not a revision");
  const withPrevious={...published,reportedCapacity:30,reportedUses:2,
    usageReportedAt:"2026-11-16",quotaUpdateCount:2};
  const next=planCommentProposal(root,report,[withPrevious]);
  assert.equal(next.outcome,"proposal");
  assert.equal(next.data[0].quotaUpdateCount,3);
  assert.equal(withPrevious.quotaUpdateCount,2,"Do not mutate existing data");
  assert.equal(planCommentProposal(root,report,next.data).outcome,"duplicate");
  assert.match(p.notice,/does NOT explicitly say/);
  assert.doesNotMatch(report.body,/Owner confirmation:/);
  assert.equal(planCommentProposal(root,report,p.data).outcome,"duplicate");
});

test("narrative owner count rejects mistaken, forged, ambiguous and inconsistent reports",()=>{
  const root={number:204,state:"open",title:"[Invite] YKDCA9",
    body:"### Invite code\n\nYKDCA9\n\n### Code source\n\nGitHub (my own code)\n\n### Contributor checklist\n\n- [x] agreed"};
  const published={id:"community-issue-204",code:"YKDCA9",status:"unverified",
    addedAt:"2026-11-16",submittedBy:"JackChong1",
    submittedById:123796417,feedbackIssueNumber:204};
  const owner={login:"JackChong1",type:"User",id:123796417};
  const body="Owner count update — YKDCA9\n- Total invites: 30\n- Remaining invites: 29\n- Used invites: 1\nI am the owner of this invite code.";
  const proposed=(commentBody,user=owner,entry=published)=>
    planCommentProposal(root,member(commentBody,{id:6934787451,created_at:"2026-11-17T01:20:21Z",user}),[entry]);
  assert.equal(proposed(body,{...owner,id:222}).outcome,"needs-review");
  assert.equal(proposed(body.replace("YKDCA9","OTHER1")).outcome,"needs-review");
  assert.equal(proposed(body.replace("29","28")).outcome,"needs-review");
  const legacyWithoutUsed=proposed(body.replace("- Used invites: 1",""));
  assert.equal(legacyWithoutUsed.outcome,"proposal");
  assert.deepEqual([legacyWithoutUsed.data[0].reportedCapacity,
    legacyWithoutUsed.data[0].reportedUses],[30,1]);
  const remainingOnly=body.replace("- Total invites: 30\n","")
    .replace("- Used invites: 1","");
  const withoutTotal=proposed(remainingOnly);
  assert.equal(withoutTotal.outcome,"proposal",
    "A first owner narrative can store a dated remaining-only snapshot.");
  assert.equal(withoutTotal.data[0].reportedRemaining,29);
  assert.equal(withoutTotal.data[0].reportedCapacity,undefined);
  assert.equal(withoutTotal.data[0].reportedUses,undefined);
  assert.match(withoutTotal.notice,/display-policy estimate/);
  assert.equal(proposed(remainingOnly,owner,withoutTotal.data[0]).outcome,"duplicate");
  const previous={...published,reportedCapacity:30,reportedUses:2,
    usageReportedAt:"2026-11-16"};
  const accepted=proposed(remainingOnly,owner,previous);
  assert.equal(accepted.outcome,"proposal");
  assert.deepEqual([accepted.data[0].reportedCapacity,accepted.data[0].reportedUses],[30,1]);
  assert.equal(proposed(body.replace("- Used invites: 1","- Used invites: 1\n- Used invites: 1")).outcome,"needs-review");
  assert.equal(proposed(body.replace("- Used invites: 1","- Used invites: many")).outcome,"needs-review");
  assert.equal(proposed(body.replace("I am the owner of this invite code.","")).outcome,"needs-review");
  assert.equal(proposed(body,owner,{...published,sourceUrl:"https://www.threads.com/@source/post/123"}).outcome,"needs-review");
  assert.equal(proposed("Great work, thank you!").outcome,"ignored");
});

test("first narrative report 0/30 is valid, 31 is rejected, and old owner data is preserved",()=>{
  const root={number:204,state:"open",title:"[Invite] YKDCA9",
    body:"### Invite code\n\nYKDCA9\n\n### Code source\n\nGitHub (my own code)\n\n### Contributor checklist\n\n- [x] agreed"};
  const owner={login:"JackChong1",type:"User",id:123796417};
  const initial={id:"community-issue-204",code:"YKDCA9",status:"unverified",
    addedAt:"2026-11-16",submittedBy:"JackChong1",
    submittedById:123796417,feedbackIssueNumber:204};
  const make=(remaining,entry=initial)=>planCommentProposal(root,member(
    "Owner count update — YKDCA9\n- Remaining invites: "+remaining+
    "\nI am the owner of this invite code.",
    {id:6934787451,created_at:"2026-11-17T01:20:21Z",user:owner}),[entry]);
  for(const remaining of [0,30]){
    const plan=make(remaining);
    assert.equal(plan.outcome,"proposal");
    assert.equal(plan.data[0].reportedRemaining,remaining);
    assert.equal(plan.data[0].reportedCapacity,undefined);
    assert.equal(plan.data[0].reportedUses,undefined);
    assert.equal(initial.usageReportedAt,undefined);
  }
  assert.equal(make(31).outcome,"needs-review");
  assert.equal(make(-1).outcome,"needs-review");
  const previous={...initial,reportedRemaining:10,usageReportedAt:"2026-11-16"};
  const updated=make(3,previous);
  assert.equal(updated.outcome,"proposal");
  assert.equal(updated.data[0].reportedRemaining,3);
  assert.equal(updated.data[0].quotaUpdateCount,1);
  assert.equal(previous.reportedRemaining,10);
});

test("narrative owner updates reject totals, remaining and usage above the 30-slot rule",()=>{
  const root={number:204,state:"open",title:"[Invite] YKDCA9",
    body:"### Invite code\n\nYKDCA9"};
  const published={id:"community-issue-204",code:"YKDCA9",status:"unverified",
    addedAt:"2026-11-16",submittedBy:"JackChong1",
    submittedById:123796417,feedbackIssueNumber:204};
  const owner={login:"JackChong1",type:"User",id:123796417};
  const base="Owner count update — YKDCA9\n- Total invites: 30\n"+
    "- Remaining invites: 29\n- Used invites: 1\nI am the owner of this invite code.";
  const make=body=>planCommentProposal(root,member(body,{
    id:6934787451,created_at:"2026-11-17T01:20:21Z",user:owner
  }),[published]);
  assert.equal(make(base).outcome,"proposal");
  for(const changed of [
    base.replace("Total invites: 30","Total invites: 31"),
    base.replace("Remaining invites: 29","Remaining invites: 31"),
    base.replace("Used invites: 1","Used invites: 31")
  ]){
    const result=make(changed);
    assert.equal(result.outcome,"needs-review");
    assert.match(result.reason,/30/);
  }
});

test("trusted Issue action never posts an unverified result directly to the catalog",()=>{
  const code=readFileSync(new URL("./feedback-comment-to-pr.mjs",import.meta.url),"utf8");
  const flow=readFileSync(new URL("../.github/workflows/reopen-code-feedback.yml",import.meta.url),"utf8");
  assert.match(code,/draft:false/);
  assert.match(code,/mainSha/);
  assert.match(code,/planIssueChange\(synthetic,catalog,\{commentReport:true\}\)/);
  assert.match(code,/auto\/comment-/);
  assert.match(code,/A maintainer must approve it before any website status changes/);
  assert.match(flow,/issue_comment:/);
  assert.match(flow,/types: \[created, edited\]/);
  assert.match(flow,/run: node scripts\/reopen-code-feedback\.mjs/);
  assert.match(flow,/run: node scripts\/feedback-comment-to-pr\.mjs/);
});


test("feedback on second code of a shared original Issue produces the correct Draft proposal",()=>{
  const root={number:120,title:"[Invite] ALFA12 and BRAVO2",state:"closed",
    body:"### Invite code\n\nALFA12,\nBRAVO2\n\n### Code source\n\nGitHub (my own code)\n\n### Contributor checklist\n\n- [x] agreed"};
  const base={status:"unverified",addedAt:"2026-11-11",submittedBy:"contributor",feedbackIssueNumber:120};
  const first={...base,id:"community-issue-120-alfa12",code:"ALFA12"};
  const second={...base,id:"community-issue-120-bravo2",code:"BRAVO2"};
  const report=member("Code: BRAVO2\nResult: Muse accepted my code");
  const result=planCommentProposal(root,report,[first,second]);
  assert.equal(result.outcome,"proposal");
  assert.equal(result.code,"BRAVO2");
  assert.equal(result.data.find(entry=>entry.code==="BRAVO2").status,"reported-working");
  assert.equal(result.data.find(entry=>entry.code==="ALFA12").status,"unverified");
  assert.equal(result.branch,"auto/comment-120-1025-feedback");
  assert.equal(planCommentProposal(root,member("Code: UNKNOWN\nResult: Muse accepted my code"),[first,second]).outcome,"ignored");
});

test("Issue #14 owner comment is mapped and reviewed, never silently ignored",()=>{
  const seed={...item,submittedById:11882322};
  delete seed.feedbackIssueNumber;
  const owner={login:"hoangsvit",id:11882322,type:"User"};
  const comment=member("Code: DPNIHH\nUpdate type: Owner count\n"+
    "Remaining invites: 23\nTotal invites: 30\nUsed invites: 7\n"+
    "Owner confirmation: ok",{id:6889445306,user:owner,created_at:"2026-11-15T04:56:55Z"});
  const liveIssue={...issue,state:"open"};
  assert.equal(planCommentProposal(liveIssue,comment,[seed]).outcome,"ignored");
  const mapped=withCanonicalIssueRefs([seed],{DPNIHH:14});
  const invalid=planCommentProposal(liveIssue,comment,mapped);
  assert.equal(invalid.outcome,"needs-review");
  assert.match(invalid.reason,/Owner confirmation is required/);
  const confirmed={...comment,body:comment.body.replace(
    "Owner confirmation: ok",
    "Owner confirmation: I confirm these figures came from my own Muse invite screen.")};
  const proposal=planCommentProposal(liveIssue,confirmed,mapped);
  assert.equal(proposal.outcome,"proposal");
  assert.equal(proposal.branch,"auto/comment-14-6889445306-count");
  assert.equal(proposal.data[0].reportedUses,7);
  assert.equal(proposal.data[0].reportedCapacity,30);
  assert.equal(proposal.data[0].feedbackIssueNumber,14);
});


test("anonymous Telegram envelope cannot create a catalog proposal under the service account",()=>{
  const body=["<!-- muse-telegram-feedback-update:123456 -->","Code: DPNIHH","Result: Muse accepted my code","Source: Telegram community report (anonymous; not verified)","","A user reported this result through Telegram. This bot-authored comment","is for **maintainer review only**. It does not validate redemption,","verify ownership or update the published catalog automatically."].join("\n");
  assert.equal(planCommentProposal(issue,member(body,{user:{login:"hoangsvit",id:11882322,type:"User"}}),[item]).outcome,"ignored");
  assert.equal(planCommentProposal(issue,member(body.replace("Muse accepted my code","Muse rejected or could not redeem my code"),{user:{login:"hoangsvit",id:11882322,type:"User"}}),[item]).outcome,"ignored");
  assert.equal(planCommentProposal(issue,member(worked,{user:{login:"hoangsvit",id:11882322,type:"User"}}),[item]).outcome,"proposal");
});

test("explicit exhausted screen report in Issue #4572 is recovered for review without inventing consent",()=>{
  const root={number:4572,state:"open",title:"[Invite] 6XWVDO",body:"### Invite code\n\n6XWVDO"};
  const published={id:"community-issue-4572",code:"6XWVDO",status:"reported-not-working",
    addedAt:"2026-12-20",submittedBy:"RonNirKutten",submittedById:259917164,feedbackIssueNumber:4572};
  const source=member("Owner update: 6XWVDO is exhausted. Muse invite screen confirms it reached its maximum of 3 redemptions and 3 friends redeemed it, so the report above is correct — please mark it as no longer available. (Posted by my AI assistant at my request.)",{
    id:7889240030,created_at:"2026-12-20T15:20:07Z",user:{login:"RonNirKutten",id:259917164,type:"User"}
  });
  const plan=planCommentProposal(root,source,[published]);
  assert.equal(plan.outcome,"proposal");
  assert.equal(plan.action,"review owner-reported count");
  assert.equal(plan.commentId,source.id);
  assert.deepEqual([plan.data[0].reportedCapacity,plan.data[0].reportedUses,plan.data[0].usageReportedAt],[3,3,"2026-12-20"]);
  assert.equal(plan.data[0].status,published.status);
  assert.equal(planCommentProposal(root,source,plan.data).outcome,"duplicate");
  assert.equal(published.reportedCapacity,undefined);
  for(const record of [{...published,submittedById:5},{...published,submittedById:undefined},
    {...published,reporterOnly:true},{...published,sourceUrl:"https://x.com/source/status/123"},{...published,usageReportedAt:"2026-12-21"}]){
    assert.notEqual(planCommentProposal(root,source,[record]).outcome,"proposal");
  }
  for(const body of [source.body.replace("3 friends","2 friends"),
    source.body.replaceAll("3 ","31 "),source.body.replace("6XWVDO","ABC123"),
    source.body.replace("Muse invite screen confirms","I guess"),source.body+"\nTotal invites: 30"]){
    assert.notEqual(planCommentProposal(root,{...source,body},[published]).outcome,"proposal");
  }
});

test("optional same-owner canonical reports keep actual counts and dates, no synthesized screen claim",()=>{
  const owner={login:"owner",id:123456,type:"User"};
  const root={number:123,state:"open",title:"[Invite] ABC123",user:owner,
    body:"### Invite code\n\nABC123\n\n### Code source\n\nGitHub (my own code)\n\n### Social post or profile URL (optional)\n\n_No response_"};
  const initial={id:"community-issue-123",code:"ABC123",status:"unverified",
    addedAt:"2026-12-14",submittedBy:owner.login,submittedById:owner.id,feedbackIssueNumber:123,
    reportedRemaining:28,usageReportedAt:"2026-12-14"};
  const fixtures=[
    ["Code: ABC123\nUpdate type: Owner count\nRemaining invites: 12","2026-12-21T10:43:36Z",12,"2026-12-21"],
    ["Code: ABC123\nUpdate type: Owner count\nRemaining invites: 12\nOwner confirmation: I confirm this report. Muse邀请码ABC123还剩12次，需要的自取。","2026-12-21T10:43:36Z",12,"2026-12-21"],
    ["Update Dec 20, 2026: this code is now fully redeemed — all 30 spots used, pool reached 31B. Thank you to everyone who redeemed. Please do not try this code anymore. Disclosure: Daniel's own code, posted by Pandziczek, his Muse assistant, at his request.","2026-12-20T12:27:14Z",0,"2026-12-20"],
    ["Update from the code owner: remaining uses are now 23 (7 of 30 used), as of 2026-12-21 JST. Posted by the owner's Muse assistant at their request.","2026-12-20T17:35:54Z",23,"2026-12-21"],
    ["Owner update (2026-12-21): invite code ABC123 still has 3 remaining uses. 码主更新：邀请码 ABC123 还剩 3 次，欢迎新用户在加入后 48 小时内兑换。","2026-12-21T12:47:16Z",3,"2026-12-21"],
    ["Update: invite code ABC123 has been fully redeemed, 0 remaining. Thanks everyone, closing this issue.","2026-12-20T09:31:30Z",0,"2026-12-20"],
    ["更正（2026-12-22）：昨天剩余次数看错了，邀请码 ABC123 实际还剩 **26 次**，今天暂无变化。加入 https://muse.ai/join 后 48 小时内在设置里手动兑换（App 设置 > Redeem referral code；网页 Settings > General > Usage > Redeem invite code），双方各得 10 亿词元（以邀请页条款为准）。披露：这是我本人的码，你兑换我也得奖励。免费，别买码。\n\nCorrection (Dec 22, 2026): ABC123 actually has **26 uses left**. Redeem within 48 hours of joining; both sides get 1 billion tokens per invite terms. Disclosure: I also receive the bonus.","2026-12-22T06:13:15Z",26,"2026-12-22"]
  ];
  for(const [body,created_at,remaining,date] of fixtures){
    const source=member(body,{user:owner,created_at});
    const p=planCommentProposal(root,source,[initial]);
    assert.equal(p.outcome,"proposal",body);
    assert.equal(p.action,"update quota");
    assert.equal(p.data[0].reportedRemaining,remaining);
    assert.equal(p.data[0].usageReportedAt,date);
    assert.equal(p.data[0].reportedCapacity,undefined);
    assert.equal(p.data[0].reportedUses,undefined);
    assert.equal(p.data[0].quotaUpdateCount,1);
    assert.equal(planCommentProposal(root,source,p.data).outcome,"duplicate");
    for(const record of [{...initial,submittedById:undefined},{...initial,submittedById:999},
      {...initial,reporterOnly:true},{...initial,sourceUrl:"https://x.com/owner/status/12345"},
      {...initial,usageReportedAt:"2026-12-23"}]){
      assert.notEqual(planCommentProposal(root,source,[record]).action,"update quota");
    }
    assert.notEqual(planCommentProposal({...root,user:{...owner,id:994}},source,[initial]).action,"update quota");
    for(const issue of [{...root,body:root.body.replace("_No response_","https://x.com/owner/status/12345")},
      {...root,body:root.body.replace("GitHub (my own code)","Threads (public code I found)")}])
      assert.equal(planCommentProposal(issue,source,[initial]).action,"update quota");
  }
  const body=fixtures[0][0],source=member(body,{user:owner,created_at:fixtures[0][1]});
  for(const changed of [body.replace("Remaining invites: 12","Remaining invites: 31"),body+"\nRemaining invites: 13",body+"\nResult: Muse rejected my code",
    fixtures[1][0].replace("剩12","剩11"),fixtures[3][0].replace("7 of 30","8 of 30"),
    fixtures[4][0].replace("还剩 3","还剩 4")]){
    assert.notEqual(planCommentProposal(root,{...source,body:changed},[initial]).action,"update quota");
  }
  assert.equal(planCommentProposal(root,{...source,body:body.replace("Remaining invites: 12","Remaining invites: 28")},[initial]).outcome,"duplicate");
  const known={...initial,reportedRemaining:undefined,reportedCapacity:20,reportedUses:2};
  assert.equal(planCommentProposal(root,source,[known]).outcome,"needs-review");
  const complete=planCommentProposal(root,{...source,body:body+"\nTotal invites: 20\nUsed invites: 8"},[known]);
  assert.equal(complete.action,"update quota");
  assert.deepEqual([complete.data[0].reportedCapacity,complete.data[0].reportedUses],[20,8]);
  const full=member("Owner update: ABC123 is exhausted. Muse invite screen confirms it reached its maximum of 3 redemptions and 3 friends redeemed it, so the report above is correct — please mark it as no longer available.",{user:owner,created_at:fixtures[0][1]});
  const exhausted=planCommentProposal(root,full,[initial]);
  assert.equal(exhausted.action,"update quota");
  assert.deepEqual([exhausted.data[0].reportedCapacity,exhausted.data[0].reportedUses],[3,3]);
});

test("#6826 owner count permits a dated assistant disclosure only on a bound owner issue",()=>{
  const user={login:community.submittedBy,id:community.submittedById,type:"User"};
  const source={number:55,state:"open",title:"[Invite] IY56PP",user,
    body:"### Invite code\n\nIY56PP\n\n### Code source\n\nGitHub (my own code)"};
  const report=member("Code: IY56PP\nUpdate type: Owner count\nRemaining invites: 3\nOwner-reported on 30 Dec 2026; submitted by the owner’s AI assistant with permission.",
    {user,created_at:"2026-12-29T23:43:01Z"});
  const plan=planCommentProposal(source,report,[community]);
  assert.equal(plan.outcome,"proposal");
  assert.equal(plan.data[0].reportedRemaining,3);
  assert.equal(plan.data[0].usageReportedAt,"2026-12-29");
  for(const edit of [{user:{...user,id:123}}, {body:report.body.replace("30 Dec","31 Dec")}, {body:report.body+"\nRemaining invites: 5"}])
    assert.notEqual(planCommentProposal(source,{...report,...edit},[community]).outcome,"proposal");
  assert.notEqual(planCommentProposal({...source,body:source.body.replace("GitHub (my own code)","_No response_")},report,[community]).outcome,"proposal");
});
