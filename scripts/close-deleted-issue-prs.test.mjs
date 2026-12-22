import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  automatedSourceIssueNumber, deletedSourceConfirmed, confirmMissingSource, reconcileOrphanPR, deletionNotice
} from "./close-deleted-issue-prs.mjs";

const generated = (overrides = {}) => ({
  number:236,state:"open",merged:false,merged_at:null,
  user:{login:"eplus-bot"},
  head:{ref:"auto/issue-235-invite",sha:"a".repeat(40),repo:{full_name:"ePlus-DEV/muse-invite-hub"}},
  base:{ref:"main"},
  title:"data: review ABC123 invite (issue #235)",
  body:"Code: ABC123.\nTracks Issue #235. The Issue is closed only after publication.",
  ...overrides
});

test("PR #236: only the exact bot-authored data PR is linked to deleted Issue #235", () => {
  assert.equal(automatedSourceIssueNumber(generated()),235);
  assert.equal(automatedSourceIssueNumber(generated({draft:false})),235);
  assert.equal(automatedSourceIssueNumber(generated({
    head:{ref:"auto/issue-235-count",repo:{full_name:"ePlus-DEV/muse-invite-hub"}},
    title:"data: review ABC123 count (issue #235)"
  })),235);
  assert.equal(automatedSourceIssueNumber(generated({
    head:{ref:"auto/issue-235-feedback",repo:{full_name:"ePlus-DEV/muse-invite-hub"}},
    title:"data: review ABC123 feedback (issue #235)"
  })),235);
});

test("do not touch unrelated, user-authored, cross-repo or merged PRs", () => {
  for(const pr of [
    generated({user:{login:"hoangsvit"}}),
    generated({user:{login:"unknown-bot"}}),
    generated({base:{ref:"staging"}}),
    generated({head:{ref:"fix/235",repo:{full_name:"ePlus-DEV/muse-invite-hub"}}}),
    generated({head:{ref:"auto/issue-235-invite",repo:{full_name:"someone-else/repo"}}}),
    generated({head:{ref:"auto/issue-236-invite",repo:{full_name:"ePlus-DEV/muse-invite-hub"}}}),
    generated({title:"data: review ABC123 invite (issue #236)"}),
    generated({body:"See Issue #235, but this PR does not track it."}),
    generated({state:"closed"}),
    generated({merged_at:"2026-11-17T00:00:00Z"}),
    generated({head:{ref:"auto/issue-235-invite-extra",repo:{full_name:"ePlus-DEV/muse-invite-hub"}}})
  ])assert.equal(automatedSourceIssueNumber(pr),null);
});

test("one 404 requires a signed matching deletion event", () => {
  assert.equal(deletedSourceConfirmed(410,235),true);
  assert.equal(deletedSourceConfirmed(410,235,235),true);
  assert.equal(deletedSourceConfirmed(404,235),false);
  assert.equal(deletedSourceConfirmed(404,235,236),false);
  assert.equal(deletedSourceConfirmed(404,235,235),true);
  assert.equal(deletedSourceConfirmed(403,235,235),false);
  assert.equal(deletedSourceConfirmed(200,235,235),false);
  assert.equal(deletedSourceConfirmed(410,0,0),false);
  assert.match(deletionNotice(235),/source Issue #235 was deleted/);
  assert.throws(()=>deletionNotice(-1),/positive integer/);
});

test("trusted workflow responds to deletion immediately and reconciles missed events", () => {
  const workflow=readFileSync(new URL("../.github/workflows/close-deleted-issue-prs.yml",import.meta.url),"utf8");
  assert.match(workflow,/issues:\s*\n\s*types: \[deleted\]/);
  assert.match(workflow,/schedule:/);
  assert.match(workflow,/workflow_dispatch:/);
  assert.match(workflow,/ref: main/);
  assert.match(workflow,/github\.rest\.issues\.get/);
  assert.match(workflow,/github\.rest\.pulls\.update/);
  assert.match(workflow,/automatedSourceIssueNumber/);
  assert.doesNotMatch(workflow,/deleteRef|git\.deleteRef|git push|pull_request_target:/);
});

test("scheduled cleanup requires working access and a second 404",async()=>{
  const control={number:236,state:"open",pull_request:{}};
  const check=status=>confirmMissingSource(async n=>{
    if(n===236)return control;
    assert.equal(n,235);
    if(status!==200)throw Object.assign(Error("read failed"),{status});
    return {number:n};
  },235,236);
  assert.equal(await check(404),true);
  assert.equal(await check(200),false);
  for(const status of [403,429,500])await assert.rejects(check(status),/read failed/);
  assert.equal(await confirmMissingSource(async()=>null,235,236),false);
  await assert.rejects(confirmMissingSource(async()=>{throw Error("no access");},235,236));
  assert.match(deletionNotice(235,true),/repeatedly returned HTTP 404/);
});

test("canonical count and feedback PRs require exact parent and comment provenance",()=>{
  for(const kind of ["count","feedback"]){
    const pr=generated({
      head:{...generated().head,ref:"auto/comment-235-5678-"+kind},
      title:"data: review ABC123 "+kind+" from comment #5678",
      body:"Original Issue: #235\nSource comment: https://github.com/ePlus-DEV/muse-invite-hub/issues/235#issuecomment-5678\n"
    });
    assert.equal(automatedSourceIssueNumber(pr),235);
    assert.equal(automatedSourceIssueNumber({...pr,body:pr.body.replace("/235#","/999#")}),null);
    assert.equal(automatedSourceIssueNumber({...pr,title:pr.title.replace("#5678","#5679")}),null);
    assert.equal(automatedSourceIssueNumber({...pr,user:{login:"human"}}),null);
  }
});

function setupOrphan({
  candidate=generated(),statuses=[404,404,404],observedStatus=null,
  deletedEventIssueNumber=null,controlStatus=200,changeHead=false,
  mergeDuringClose=false,notifyError=false
}={}){
  const calls=[], mutations=[];
  let reads=0,closed=false;
  const fail=status=>{throw Object.assign(Error("HTTP "+status),{status});};
  const run=()=>reconcileOrphanPR({
    candidate,observedStatus,deletedEventIssueNumber,
    readPull:async n=>{
      calls.push(["pull",n]);reads++;
      const pr={...candidate,head:{...candidate.head}};
      if(changeHead && reads===2)pr.head.sha="b".repeat(40);
      if(closed)Object.assign(pr,{state:"closed",merged:mergeDuringClose,merged_at:mergeDuringClose?"2026-12-22":null});
      return pr;
    },
    readIssue:async n=>{
      calls.push(["issue",n]);
      if(n===candidate.number){
        if(controlStatus!==200)fail(controlStatus);
        return {number:n,state:"open",pull_request:{}};
      }
      const status=statuses.shift()??404;
      if(status!==200)fail(status);
      return {number:n,state:"open"};
    },
    notify:async(n,body)=>{
      if(notifyError)throw Error("notice failed");
      mutations.push(["notice",n,body]);
    },
    closePull:async n=>{mutations.push(["close",n]);closed=true;}
  });
  return {run,calls,mutations};
}

test("PR #4942: merge gate closes a confirmed 404 in the same pass, without waiting for cron",async()=>{
  const candidate=generated({
    number:4942,head:{...generated().head,ref:"auto/issue-4941-invite"},
    title:"data: review 69UNGD invite (issue #4941)",
    body:"Tracks Issue #4941."
  });
  const mock=setupOrphan({candidate,observedStatus:404,statuses:[404,404]});
  const result=await mock.run();
  assert.equal(result.issueNumber,4941);
  assert.equal(result.pr.state,"closed");
  assert.equal(result.pr.merged,false);
  assert.deepEqual(mock.calls,[["pull",4942],["issue",4942],["issue",4941],["pull",4942],["issue",4941],["pull",4942]]);
  assert.deepEqual(mock.mutations.map(x=>x.slice(0,2)),[["notice",4942],["close",4942]]);
  assert.match(mock.mutations[0][2],/repeatedly returned HTTP 404/);
});

test("transient 404, inaccessible control, changed PR or unrelated deletion never closes",async()=>{
  for(const options of [
    {observedStatus:404,statuses:[200]},
    {observedStatus:404,statuses:[404,200]},
    {observedStatus:404,controlStatus:404},
    {observedStatus:404,changeHead:true},
    {observedStatus:404,deletedEventIssueNumber:999},
    {observedStatus:404,candidate:generated({user:{login:"hoangsvit"}})},
    {statuses:[200]}
  ]){
    const mock=setupOrphan(options);
    assert.equal(await mock.run(),null,JSON.stringify(options));
    assert.deepEqual(mock.mutations,[]);
  }
  for(const options of [{observedStatus:404,controlStatus:403},{observedStatus:404,statuses:[429]},{statuses:[500]}]){
    const mock=setupOrphan(options);
    await assert.rejects(mock.run(),/HTTP/);
    assert.deepEqual(mock.mutations,[]);
  }
});

test("confirmed deletion, scheduled recovery and notice failure use the same closure guard",async()=>{
  for(const options of [
    {statuses:[410,410]},
    {statuses:[404,404],deletedEventIssueNumber:235},
    {statuses:[404,404,404]}
  ]){
    const mock=setupOrphan(options);
    assert.equal((await mock.run()).pr.merged,false);
    assert.equal(mock.mutations.filter(x=>x[0]==="close").length,1);
  }
  const fail=setupOrphan({observedStatus:404,notifyError:true});
  await assert.rejects(fail.run(),/notice failed/);
  assert.deepEqual(fail.mutations,[]);
  const raced=setupOrphan({observedStatus:404,mergeDuringClose:true});
  assert.equal(await raced.run(),null,"a merged PR must never release its D1 reservation as an orphan");
});

test("merge gate and independent recovery share the same trusted reconciler",()=>{
  const merge=readFileSync(new URL("../.github/workflows/auto-merge.yml",import.meta.url),"utf8");
  const recovery=readFileSync(new URL("../.github/workflows/close-deleted-issue-prs.yml",import.meta.url),"utf8");
  for(const workflow of [merge,recovery]){
    assert.match(workflow,/await reconcileOrphanPR\(\{/);
    assert.match(workflow,/await releaseOrphan\(result\.pr,issueNumber\)/);
  }
  assert.match(merge,/await readSourceIssue\(originalIssue, pr\)/);
  assert.match(merge,/await readSourceIssue\(originalIssue, latest\)/);
  assert.ok(merge.indexOf("await reconcileOrphanPR")<merge.indexOf("await github.rest.pulls.merge"));
});
