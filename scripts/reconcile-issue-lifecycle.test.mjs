import test from "node:test";
import assert from "node:assert/strict";
import {validateCatalog} from "./validate.mjs";
import {planCommentProposal} from "./feedback-comment-to-pr.mjs";
import {hasFeedbackIntent,shouldReopen} from "./reopen-code-feedback.mjs";
import {classifyIssue,fingerprint,relevantPR,waitDecision,WAIT_DAYS} from "./reconcile-issue-lifecycle.mjs";
const date="2026-12-01T00:00:00Z", now=Date.parse(date);
const issue={number:192,title:"[Invite] ABC123",body:"### Invite code\n\nABC123",state:"open",user:{login:"owner",id:4},updated_at:date};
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
test("confirmed matching published owner report reconciles, stale live data cannot close",()=>{
  assert.equal(decide().kind,"complete");
  assert.equal(decide({live:[{...item,reportedRemaining:25}]}).kind,"pending-publication");
});
test("an incomplete confirmation waits for contributor instead of silently modifying it",()=>{
  assert.equal(decide({comments:[{...comment,body:comment.body.replace("I confirm these figures came from my own Muse invite screen.","yes")}]}).kind,"contributor");
});
test("bare foreign code after a published acknowledgement does not create a proposal",()=>{
  const bot={id:90,user:{login:"github-actions[bot]"},created_at:"2026-11-30T00:00:00Z",body:"<!-- muse-accepted-contribution -->"};
  assert.equal(decide({comments:[bot,{...comment,body:"IHXW21"}]}).kind,"contributor");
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
