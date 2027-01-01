import { test } from "node:test";
import assert from "node:assert/strict";
import { stuckReason, reconcileStuckIssues } from "./reconcile-stuck-issues.mjs";

const NOW = Date.parse("2026-11-26T00:00:00Z");
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const iso = ms => new Date(ms).toISOString();

function inviteIssue(overrides = {}) {
  return {
    number: 900,
    title: "[Invite] ABC123",
    state: "open",
    pull_request: undefined,
    created_at: iso(NOW - DAY),
    updated_at: iso(NOW - DAY),
    body: [
      "### Invite code", "", "ABC123", "",
      "### Code source", "", "GitHub (my own code)", "",
      "### Contributor checklist", "",
      "- [x] I am authorized to share this code publicly; I understand this Issue is public.",
      "- [x] This code is not a password, 2FA code, session token or private credential."
    ].join("\n"),
    ...overrides
  };
}

function botComment(body, at) {
  return {
    user: { login: "eplus-bot" },
    body: "<!-- muse-issue-draft-pr -->\n" + body,
    created_at: iso(at),
    updated_at: iso(at)
  };
}

test("never-processed Issue older than an hour is stuck (#674 shape)", () => {
  assert.equal(stuckReason(inviteIssue(), [], NOW), "never-processed");
});

test("fresh Issue without a bot comment is immediately eligible", () => {
  const issue = inviteIssue({ created_at: iso(NOW - 5 * 60000), updated_at: iso(NOW - 5 * 60000) });
  assert.equal(stuckReason(issue, [], NOW), "never-processed");
});

test("transient GitHub 502 bot error is retried (#584 shape)", () => {
  const issue = inviteIssue();
  const comments = [botComment(
    "⚠️ Draft PR automation could not prepare a safe change: GitHub GET git/blobs/abc returned HTTP 502: Server Error.",
    NOW - 2 * HOUR)];
  // updated_at matches the bot comment, so this is the transient rule, not an edit.
  issue.updated_at = iso(NOW - 2 * HOUR);
  assert.equal(stuckReason(issue, comments, NOW), "transient-error");
});

test("hard parse error is retried after six hours (#619/#626 shape)", () => {
  const issue = inviteIssue();
  const comments = [botComment(
    "⚠️ Draft PR automation could not prepare a safe change: Remaining invites must be a non-negative integer.",
    NOW - DAY)];
  issue.updated_at = iso(NOW - DAY);
  assert.equal(stuckReason(issue, comments, NOW), "error-retry");
});

test("recent hard error is not retried yet", () => {
  const issue = inviteIssue();
  const comments = [botComment("⚠️ Draft PR automation could not prepare a safe change: boom.", NOW - HOUR)];
  issue.updated_at = iso(NOW - HOUR);
  assert.equal(stuckReason(issue, comments, NOW), null);
});

test("Issue edited after the bot reply is reprocessed", () => {
  const issue = inviteIssue({ updated_at: iso(NOW - 60000) });
  const comments = [botComment("No automatic Draft PR was created for this Issue: bad URL.", NOW - DAY)];
  assert.equal(stuckReason(issue, comments, NOW), "edited-after-bot-reply");
});

test("deliberate needs-review verdict waits a week", () => {
  const issue = inviteIssue();
  const fresh = [botComment("No automatic Draft PR was created for this Issue: bad URL.", NOW - DAY)];
  issue.updated_at = iso(NOW - DAY);
  assert.equal(stuckReason(issue, fresh, NOW), null);
  const stale = [botComment("No automatic Draft PR was created for this Issue: bad URL.", NOW - 8 * DAY)];
  issue.updated_at = iso(NOW - 8 * DAY);
  assert.equal(stuckReason(issue, stale, NOW), "stale-review-retry");
});

test("successful proposal comment is never reprocessed", () => {
  const issue = inviteIssue();
  const comments = [botComment("Created PR #901 for **ABC123**.", NOW - 10 * DAY)];
  issue.updated_at = iso(NOW - 10 * DAY);
  assert.equal(stuckReason(issue, comments, NOW), null);
});

test("closed, PR and non-invite entries are ignored", () => {
  assert.equal(stuckReason(inviteIssue({ state: "closed" }), [], NOW), null);
  assert.equal(stuckReason(inviteIssue({ pull_request: { url: "x" } }), [], NOW), null);
  assert.equal(stuckReason(inviteIssue({ title: "Something else", body: "hello" }), [], NOW), null);
  assert.equal(stuckReason(inviteIssue({ created_at: iso(NOW - 40 * DAY) }), [], NOW), "never-processed");
});

test("comments from other users do not count as processing", () => {
  const comments = [{ user: { login: "someone" }, body: "<!-- muse-issue-draft-pr --> fake",
    created_at: iso(NOW - DAY), updated_at: iso(NOW - DAY) }];
  assert.equal(stuckReason(inviteIssue(), comments, NOW), "never-processed");
});

test("reconcile reprocesses only stuck Issues and reports a summary", async () => {
  const stuck = inviteIssue({ number: 584 });
  const fine = inviteIssue({ number: 901 });
  const ran = [];
  const summary = await reconcileStuckIssues({
    token: "test",
    repository: "ePlus-DEV/muse-invite-hub",
    now: NOW,
    listOpenIssues: async () => [stuck, fine],
    listComments: async number => number === 901
      ? [botComment("Created PR #902 for **ABC123**.", NOW - DAY)]
      : [],
    run: async ({ number }) => { ran.push(number); return { outcome: "created" }; }
  });
  assert.deepEqual(ran, [584]);
  assert.equal(summary.reprocessed, 1);
  assert.equal(summary.reasons["never-processed"], 1);
});

test("overlapping proposal and pending publication retry after an hour", () => {
  for (const message of [
    "No automatic Draft PR was created for this Issue: Another open automated PR already changes one of these codes: https://github.com/ePlus-DEV/muse-invite-hub/pull/769.",
    "The invite code is already in the main catalog. Keeping this Issue open until a published detail or original discussion can be verified; no new PR was created."
  ]) {
    const issue=inviteIssue({updated_at:iso(NOW-HOUR)});
    assert.equal(stuckReason(issue,[botComment(message,NOW-HOUR)],NOW),"publication-retry");
    issue.updated_at=iso(NOW-HOUR/2);
    assert.equal(stuckReason(issue,[botComment(message,NOW-HOUR/2)],NOW),null);
  }
});


test("FIFO orders by creation time regardless of wake event or API array order", async () => {
  const ran=[], reads=[];
  const issues=[
    inviteIssue({number:1000,created_at:iso(NOW-1000),comments:0}),
    inviteIssue({number:901,created_at:iso(NOW-DAY),comments:0}),
    inviteIssue({number:899,created_at:iso(NOW-40*DAY),comments:0}),
    inviteIssue({number:900,created_at:iso(NOW-DAY),comments:0})
  ];
  await reconcileStuckIssues({
    repository:"ePlus-DEV/muse-invite-hub", token:"test", now:NOW,maxPerRun:3,
    wake:{number:1000,action:"opened",updatedAt:iso(NOW)},
    listOpenIssues:async()=>issues,listComments:async n=>{reads.push(n);return [];},
    run:async ({number})=>{ran.push(number);}
  });
  assert.deepEqual(ran,[899,900,901]);
  assert.deepEqual(reads,[]);
});

test("queue skips completed proposals and includes supported non-invite forms",async()=>{
  const ran=[];
  await reconcileStuckIssues({
    repository:"ePlus-DEV/muse-invite-hub",token:"test",now:NOW,
    listOpenIssues:async()=>[
      inviteIssue({number:1,title:"[Code] canonical",body:"canonical"}),
      inviteIssue({number:2,comments:1}),
      inviteIssue({number:3,title:"[Count update] ABC123",comments:0}),
      inviteIssue({number:4,title:"[Code feedback] ABC123",comments:0}),
      inviteIssue({number:5,title:"[Telegram submission] ABC123",body:"<!-- muse-telegram-submission:ABC123 -->",comments:0})
    ],
    listComments:async()=>[botComment("Created PR #902 for **ABC123**.",NOW-DAY)],
    run:async({number})=>{ran.push(number);}
  });
  assert.deepEqual(ran,[3,4,5]);
});

test("queue stops at API rate limit rather than retrying younger Issues",async()=>{
  const ran=[];
  const summary=await reconcileStuckIssues({
    repository:"ePlus-DEV/muse-invite-hub",token:"test",now:NOW,
    listOpenIssues:async()=>[inviteIssue({number:1,comments:0}),inviteIssue({number:2,comments:0})],
    run:async({number})=>{ran.push(number);throw Error("GitHub GET issues returned HTTP 403: rate limit exceeded");}
  });
  assert.deepEqual(ran,[1]);
  assert.match(summary.deferred,/rate limit/);
});

test("edited Issue wake-up can retry a recent verdict without jumping the queue",()=>{
  const issue=inviteIssue({number:1,updated_at:iso(NOW)});
  const comments=[botComment("No automatic Draft PR was created",NOW-1000)];
  assert.equal(stuckReason(issue,comments,NOW,{number:1,action:"edited",updatedAt:iso(NOW)}),"edited-after-bot-reply");
});

test("published listing reopened for feedback does not consume a submission slot", () => {
  const notice = body => ({user: {login: "github-actions[bot]"}, body});
  const comments = [notice("<!-- muse-accepted-contribution -->"), notice("<!-- muse-code-feedback-reopened -->")];
  assert.equal(stuckReason(inviteIssue(), comments, NOW), null);
  comments[1].user.login = "contributor";
  assert.equal(stuckReason(inviteIssue(), comments, NOW), "never-processed");
});

test("old social-source verdicts retry after an hour rather than a week",()=> {
  const reason = "Choose the matching social code source when supplying a social URL";
  const issue=inviteIssue({updated_at:iso(NOW-HOUR)});
  assert.equal(stuckReason(issue,[botComment("No automatic Draft PR was created for this Issue: "+reason,NOW-HOUR)],NOW),"source-policy-retry");
});

test("catalog size failures re-enter the hourly retry queue", () => {
  const issue = inviteIssue({updated_at:iso(NOW - 2 * HOUR)});
  const comments = [botComment("⚠️ Invite record directory exceeds supported size", NOW - 2 * HOUR)];
  assert.equal(stuckReason(issue, comments, NOW), "transient-error");
});

test("D1 conflicts re-enter FIFO without waiting for an Issue edit",()=>{
  const body="Invite ABC123 is already tracked by PR #42. Check the original submission.";
  assert.equal(stuckReason(inviteIssue(),[botComment(body,NOW-HOUR)],NOW),"publication-retry");
  assert.equal(stuckReason(inviteIssue(),[botComment(body,NOW-1000)],NOW),null);
});
test("reconcile shares loaded openIssues and cache with run callback",async()=>{
  let received=null;
  const first=inviteIssue({number:10,comments:0});
  await reconcileStuckIssues({
    repository:"ePlus-DEV/muse-invite-hub",token:"test",now:NOW,
    listOpenIssues:async()=>[first],
    run:async args=>{received=args;}
  });
  assert.equal(received.issue.number,10);
  assert.equal(received.openIssues.length,1);
  assert.equal(typeof received.cache,"object");
});

test("an edit hidden by a newer bot comment still re-enters FIFO (#4373)",()=>{
  const bot=botComment("Created [PR #901](url) for **DEF456**.",NOW-1000);
  assert.equal(stuckReason(inviteIssue(),[bot],NOW),"edited-invite-code");
  assert.equal(stuckReason(inviteIssue(),[{...bot,body:bot.body.replace("DEF456","ABC123")}],NOW),null);
});

import {plainDuplicate, resolveListedInvite} from "./issue-to-pr.mjs";

const plain=inviteIssue({title:"VZ8TE8",body:"Muse invite code VZ8TE8, free to redeem within 48h of signup.",comments:0});
const row={code:"VZ8TE8",feedbackIssueNumber:123};

test("plain promo enters FIFO only for review or duplicate lookup (#5136)",()=>{
  assert.equal(stuckReason(plain,[],NOW),"never-processed");
  assert.equal(plainDuplicate(plain,[],[]),null);
  const share={...plain,title:"[Share] Muse invite VZ8TE8 — 48h redeem, 1B tokens for both",
    body:"Muse invite code: **VZ8TE8**\n\nJoin: https://muse.ai/join"};
  assert.equal(plainDuplicate(share,[row],[]).code,"VZ8TE8");
  assert.equal(plainDuplicate({...share,body:share.body+"\nOnly 2 remaining"},[row],[]),null);
  assert.equal(plainDuplicate(plain,[row],[]).canonicalIssueNumber,123);
  assert.equal(plainDuplicate({...plain,title:"[Invite]",body:"### Invite code\n\nVZ8TE8"},[row],[]).outcome,"already-listed");
  for(const patch of [{title:"ABC123"},{locked:true},{labels:[{name:"keep-open"}]},
    {body:"VZ8TE8"},...[" ABC123"," 0 left"," remove it"," my own code"].map(t=>({body:plain.body+t}))]){
    assert.equal(plainDuplicate({...plain,...patch},[row],[]),null);
  }
  for(const n of [null,900,901])assert.equal(plainDuplicate(plain,[{...row,feedbackIssueNumber:n}],[]),null);
  assert.equal(plainDuplicate(plain,[row],[{head:{ref:"auto/issue-900-invite"}}]),null);
});

test("plain duplicate requires a confirmed root, no new discussion and unchanged issue",async t=>{
  const plan=plainDuplicate(plain,[row],[]);
  const writes=[];
  let reopened=false,latest=plain;
  const root={number:123,title:"[Invite] VZ8TE8",body:"### Invite code\n\nVZ8TE8"};
  t.mock.method(globalThis,"fetch",async (url,init)=>{
    const path=new URL(url).pathname;
    if(init.method!=="GET" && init.method)writes.push(JSON.parse(init.body));
    if(path.endsWith("/123"))return Response.json(root);
    if(path.endsWith("/events"))return Response.json(reopened?[{event:"reopened"}]:[]);
    if(path.endsWith("/comments"))return Response.json([{user:{login:"reader"},body:"0 left"}]);
    if(path.endsWith("/900"))return Response.json(latest);
    return new Response("",{status:404});
  });
  const run=(i=plain)=>resolveListedInvite(i,plan,"test");
  const body=root.body;
  root.body="### Invite code\n\nABC123";
  assert.equal((await run()).outcome,"skipped");
  root.body=body;
  reopened=true;
  assert.equal((await run()).outcome,"skipped");
  reopened=false;
  assert.equal((await run({...plain,comments:1})).outcome,"skipped");
  latest={...plain,body:"Please remove"};
  assert.equal((await run()).outcome,"skipped");
  assert.deepEqual(writes,[]);
  latest=plain;
  assert.equal((await run()).outcome,"closed-duplicate");
  assert.match(writes[0].body,/Issue #123/);
  assert.deepEqual(writes[1],{state:"closed",state_reason:"duplicate"});
});

test("retry obsolete checklist verdict immediately for eligible submissions",()=>{
  const warning={user:{login:"eplus-bot"},updated_at:iso(NOW),body:"<!-- muse-issue-draft-pr -->\n⚠️ The Contributor checklist was missing or incomplete"};
  const body=inviteIssue().body.replaceAll("[x]","[ ]");
  for(const source of ["GitHub (my own code)","_No response_","Threads (public code I found)"]){
    const issue=inviteIssue({user:{type:"User"},body:body.replace("GitHub (my own code)",source)});
    assert.equal(stuckReason(issue,[warning],NOW),source.startsWith("Threads")?null:"obsolete-checklist-verdict");
  }
});

test("bounded concurrent reads preserve FIFO and stop at an unreadable issue", async () => {
  let active = 0, peak = 0;
  const writes = [];
  const result = await reconcileStuckIssues({
    repository: "ePlus-DEV/muse-invite-hub", token: "test", now: NOW,
    listOpenIssues: async () => [5,4,3,2,1].map(number => inviteIssue({number, comments: 1})),
    listComments: async number => {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, 6 - number));
      active--;
      if (number === 3) throw Error("read failed");
      return [];
    },
    run: async ({number}) => { assert.equal(active, 0); writes.push(number); }
  });
  assert.equal(peak, 4);
  assert.deepEqual(writes, [1,2]);
  assert.match(result.deferred, /#3/);
});
