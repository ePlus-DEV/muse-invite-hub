import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {eligible, validatedRun, progressBody, shouldUpdate, reportProgress, reportPublished} from "./preview-progress.mjs";

const repo = "ePlus-DEV/muse-invite-hub", head = "a".repeat(40), next = "b".repeat(40);
const pr = {number:5429,state:"open",user:{login:"hoangsvit"},
  base:{ref:"main",repo:{full_name:repo}},head:{ref:"fix/appearance",sha:head,repo:{full_name:repo}}};
const run = {event:"pull_request",name:"Validate website and invite catalog",conclusion:"success",
  status:"completed",head_sha:head,head_branch:pr.head.ref,actor:{login:"hoangsvit"},head_repository:{full_name:repo}};
const read = path => readFileSync(new URL("../"+path,import.meta.url),"utf8");

test("progress is limited to open same-repository maintainer PRs and exact validation runs", () => {
  assert.ok(eligible(pr)); assert.ok(validatedRun(run));
  for (const other of [
    {...pr,state:"closed"},{...pr,user:{login:"another"}},{...pr,base:{...pr.base,ref:"other"}},
    {...pr,head:{...pr.head,ref:"auto/issue-123"}},{...pr,head:{...pr.head,repo:{full_name:"fork/repo"}}},
    {...pr,head:{...pr.head,sha:"bad"}}
  ]) assert.equal(eligible(other),false);
  assert.equal(validatedRun({...run,event:"push"}),false);
  assert.equal(validatedRun({...run,head_repository:{full_name:"fork/repo"}}),false);
  assert.equal(validatedRun({...run,actor:{login:"another"}}),false);
});
test("published exact head cannot be downgraded; older heads and retries update correctly", () => {
  const ready="**[Open live preview](https://muse.eplus.dev/pr-preview/pr-5429/)**\nPublished PR head: "+head.slice(0,12)+".";
  assert.equal(shouldUpdate(ready,head,"waiting"),false);
  assert.equal(shouldUpdate(ready,next,"waiting"),true);
  assert.equal(shouldUpdate(progressBody(5429,head,"queued"),head,"validating"),false);
  assert.equal(shouldUpdate(progressBody(5429,head,"validation_failed"),head,"validating"),true);
  assert.equal(shouldUpdate(progressBody(5429,head,"validation_failed"),head,"queued"),true);
});
function harness({previous=null, current=pr, listed=pr}={}) {
  const writes=[];
  const api=async(path,{method="GET",body}={})=>{
    if(method!=="GET"){writes.push({path,method,body:body.body});return {};}
    if(path.startsWith("pulls?")) return [listed];
    if(path==="pulls/5429") return current;
    if(path.startsWith("issues/5429/comments?")) return previous ? [previous] : [];
    if(path==="issues/comments/42") return previous;
    throw Error("Unexpected API path "+path);
  };
  return {api,writes};
}
test("new commits invalidate stale links without posting an unverified URL", async () => {
  const old={id:42,user:{login:"github-actions[bot]"},body:"<!-- muse-invite-hub-pr-preview -->\n**[Open live preview](old)**\nPublished PR head: "+next.slice(0,12)+"."};
  const h=harness({previous:old});
  assert.ok(await reportProgress({...h,event:{action:"synchronize",pull_request:pr},eventName:"pull_request_target",runId:99}));
  assert.equal(h.writes[0].method,"PATCH");
  assert.match(h.writes[0].body,/Waiting for CI validation/);
  assert.match(h.writes[0].body,new RegExp(head.slice(0,12)));
  assert.doesNotMatch(h.writes[0].body,/Open live preview/);
  assert.match(h.writes[0].body,/actions\/runs\/99/);
});
test("validation and Pages queue statuses are distinct; superseded heads and foreign events do not write", async () => {
  for (const [action,conclusion,expected] of [
    ["in_progress",null,"CI validation in progress"],["completed","success","CI passed — preview queued"],["completed","failure","Validation did not pass"]
  ]) {
    const h=harness();
    assert.ok(await reportProgress({...h,event:{action,workflow_run:{...run,status:action,conclusion}},eventName:"workflow_run"}));
    assert.ok(h.writes[0].body.includes(expected));
    assert.doesNotMatch(h.writes[0].body,/Open live preview/);
  }
  const h=harness({current:{...pr,head:{...pr.head,sha:next}}});
  assert.equal(await reportProgress({...h,event:{action:"completed",workflow_run:run},eventName:"workflow_run"}),false);
  assert.equal(h.writes.length,0);
  const foreign=harness();
  assert.equal(await reportProgress({...foreign,event:{action:"completed",workflow_run:{...run,actor:{login:"another"}}},eventName:"workflow_run"}),false);
  assert.equal(foreign.writes.length,0);
});
test("status-only workflow runs trusted main with least privileges; publish keeps independent lock and live verification", () => {
  const status=read(".github/workflows/preview-progress.yml"), pages=read(".github/workflows/pages.yml");
  assert.match(status,/pull_request_target:\s*types: \[opened, reopened, synchronize\]/);
  assert.match(status,/workflow_run:/);
  assert.match(status,/ref: main/);
  assert.match(status,/^  pull-requests: write$/m);
  assert.match(status,/^  issues: write$/m);
  assert.match(status,/^  contents: read$/m);
  assert.doesNotMatch(status,/actions\/deploy-pages|pages: write|id-token: write|head\.sha.*ref:/);
  assert.match(pages,/group: muse-invite-hub-pages-publish/);
  assert.match(status,/types: \[in_progress, completed\]/);
  assert.doesNotMatch(pages,/preview-progress\.mjs/);
  assert.match(pages,/Post preview links only after live asset checks/);
  assert.match(read("scripts/post-preview-status.mjs"),/latest\.head\.sha !== expectedHead/);
});

test("a preview published between progress lookup and write is not downgraded", async () => {
  const stale={id:42,user:{login:"github-actions[bot]"},body:progressBody(5429,head,"queued")};
  const h=harness({previous:stale});
  const api=async(path,options)=>{
    if(path==="issues/comments/42" && !options) return {...stale,body:"<!-- muse-invite-hub-pr-preview -->\n**[Open live preview](url)**\nPublished PR head: "+head.slice(0,12)+"."};
    return h.api(path,options);
  };
  assert.equal(await reportProgress({api,event:{action:"completed",workflow_run:run},eventName:"workflow_run"}),false);
  assert.equal(h.writes.length,0);
});

test("progress status is reported only for the exact current PR head",async()=>{
  const h=harness();
  const statuses=[];
  assert.ok(await reportProgress({...h,event:{action:"completed",workflow_run:run},eventName:"workflow_run",runId:99,reportStatus:async record=>statuses.push(record)}));
  assert.deepEqual(statuses,[{head,stage:"queued",runId:99,number:5429}]);
  const stale=harness({current:{...pr,head:{...pr.head,sha:next}}});
  assert.equal(await reportProgress({...stale,event:{action:"completed",workflow_run:run},eventName:"workflow_run",runId:99,reportStatus:async record=>statuses.push(record)}),false);
  assert.equal(statuses.length,1);
});

test("deploy completion requires exact live run, head, verified bot marker and metadata",async()=>{
  const runId=77, number=pr.number, merge=next;
  const record={number,head_sha:head,merge_sha:merge,status:"ready",source:"validated-artifact"};
  const event={action:"completed",workflow_run:{name:"Deploy website to GitHub Pages",status:"completed",id:runId,head_repository:{full_name:repo},head_branch:"main"}};
  const comment={user:{login:"github-actions[bot]"},body:"<!-- muse-invite-hub-pr-preview -->\n<!-- muse-preview-published: "+head+" "+merge+" -->\n**[Open live preview](https://muse.eplus.dev/pr-preview/pr-"+number+"/)**"};
  for(const [variant,expected] of [["verified","success"],["stale manifest",null],["stale head",null],["no comment","failure"],["stale meta","failure"],["unavailable","failure"],["foreign",null]]) {
    const writes=[];
    const current=variant==="stale head"?{...pr,head:{...pr.head,sha:next}}:pr;
    const api=async(path,options)=>{
      if(options?.method==="POST") {writes.push(options.body);return {};}
      if(path.startsWith("pulls/")) return current;
      if(path.startsWith("issues/")) return variant==="no comment"?[]:[comment];
      throw Error("Unexpected "+path);
    };
    await reportPublished({api,event:variant==="foreign"?{...event,workflow_run:{...event.workflow_run,head_branch:"feature"}}:event,eventName:"workflow_run",
      readManifest:async()=>({run_id:variant==="stale manifest"?runId-1:runId,previews:[variant==="unavailable"?{...record,status:"unavailable"}:record]}),
      readMeta:async()=>({head_sha:head,merge_sha:variant==="stale meta"?head:merge,pr_number:number,noindex:true})});
    assert.equal(writes[0]?.state??null,expected,variant);
    if(expected==="success") assert.match(writes[0].target_url,/pr-preview\/pr-5429\/$/);
  }
});

test("retry stale CDN reads and protect a failed deployment from late queued events", async () => {
  const {readPublishedManifest} = await import("./preview-progress.mjs");
  let calls = 0;
  const result = await readPublishedManifest(42, async () => {
    if (++calls === 1) throw Error("transient");
    return {run_id:calls === 2 ? "41" : "42"};
  }, async()=>{});
  assert.equal(result.run_id,"42");
  const sha = "a".repeat(40);
  const failed = "<!-- muse-preview-failed: " + sha + " -->";
  assert.equal(shouldUpdate(failed,sha,"queued"),false);
  assert.equal(shouldUpdate(failed,sha,"validating"),true);
});
