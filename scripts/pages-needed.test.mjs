import {readFileSync} from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import {needsPages} from "./pages-needed.mjs";

function fixture(){
  const repo="owner/repo", head="a".repeat(40), now=Date.now();
  const record={number:1,head_sha:head,status:"ready"};
  const manifest={production_head:head,run_id:"123",previews:[record]};
  const run={conclusion:"success",run_started_at:new Date(now-60000).toISOString()};
  const step={name:"Confirm Pages follow-up completed",conclusion:"success"};
  const issue={updated_at:new Date(now-120000).toISOString()};
  const pulls=[{number:1,base:{ref:"main"},head:{ref:"feature",sha:head,repo:{full_name:repo}}}];
  const checks=[];
  const responses={
    "git/ref/heads/main":{object:{sha:head}},
    "actions/runs/123":run,
    "actions/runs/123/jobs?per_page=100":{jobs:[{conclusion:"success",steps:[step]}]},
    "issues?state=all&sort=updated&direction=desc&per_page=1":[issue],
    "pulls?state=open&per_page=100":pulls,
    ["commits/"+head+"/check-runs?per_page=100"]:{check_runs:checks}
  };
  const check=()=>needsPages({repo,now,live:async()=>manifest,api:async path=>responses[path]});
  return {manifest,run,issue,pulls,step,check,record,checks,head,now};
}
test("idle publication can skip only after all follow-up succeeded",async()=>{
  assert.equal(await fixture().check(),false);
  for(const change of [
    f=>delete f.manifest.run_id,
    f=>f.manifest.production_head="b".repeat(40),
    f=>f.run.conclusion="failure",
    f=>f.step.conclusion="skipped",
    f=>f.run.run_started_at=new Date(f.now-6*3600000).toISOString(),
    f=>f.issue.updated_at=f.run.run_started_at,
    f=>f.pulls.pop(),
    f=>f.pulls[0].head.sha="b".repeat(40),
    f=>f.record.status="unavailable"
  ]){
    const f=fixture();
    change(f);
    assert.equal(await f.check(),true,String(change));
  }
});
test("new validation of a pending preview requires publication even without issue activity",async()=>{
  const f=fixture();
  f.record.status="checks-not-passing";
  assert.equal(await f.check(),false);
  f.checks.push({name:"validate",head_sha:f.head,status:"completed",conclusion:"success"});
  assert.equal(await f.check(),true);
});

test("manual rebuilds are independent of the bounded stale retry",()=>{
  const workflow=readFileSync(new URL("../.github/workflows/pages.yml",import.meta.url),"utf8");
  const inputs=workflow.split("  workflow_dispatch:")[1].split("  workflow_run:")[0];
  assert.match(inputs,/skip_if_current:[^]*?default: false/);
  const condition=workflow.split("id: locked")[1].trim().split("\n")[0];
  assert.equal(condition,"if: github.event_name != 'workflow_dispatch' || inputs.skip_if_current == true || inputs.confirmed_merge");
  assert.match(workflow,/gh workflow run pages\.yml .* -f stale_retry=false -f skip_if_current=true/);
});
