import test from "node:test";
import assert from "node:assert/strict";
import {cleanup, eligible} from "./cleanup-merged-branches.mjs";

const repo = {owner:"example", repo:"hub"};
const repository = "example/hub";
const origin = {full_name:repository};
const sha = "a".repeat(40);
const name = "auto/issue-1575-invite";
const branch = {name, protected:false, commit:{sha}};
const pr = {number:1576, state:"closed", merged_at:"2026-12-10",
  base:{ref:"main",repo:origin}, head:{ref:name,sha,repo:origin}};

test("only merged local automation heads at the reviewed SHA qualify",()=>{
  assert.ok(eligible(pr,branch,repository));
  for (const ref of ["main","fix/example","auto/issue-123-invite/other","auto/comment-922-7413238099-count"]) {
    assert.equal(eligible({...pr,head:{...pr.head,ref}},{...branch,name:ref},repository),ref.includes("comment"));
  }
  for (const change of [{state:"open"},{merged_at:null},{base:{ref:"dev",repo:origin}},
    {head:{...pr.head,repo:null}},{head:{...pr.head,sha:"b".repeat(40)}}]) {
    assert.equal(eligible({...pr,...change},branch,repository),false);
  }
  assert.equal(eligible(pr,{...branch,protected:true},repository),false);
});

async function run({number="1576",open=[],latest=pr,missing=false,branches=[branch],turn=1}={}) {
  const removed=[];
  const pulls={get:async()=>({data:pr}), list:async({head})=>({data:[{...latest,
    head:{...latest.head,ref:head.split(":")[1]}}]})};
  const repos={listBranches:()=>{},getBranch:async()=>{
    if(missing) throw Object.assign(new Error(),{status:404});
    return {data:branch};
  }};
  await cleanup({rest:{pulls,repos},paginate:async fn=>fn===pulls.list?open:branches},
    repo,{info(){},warning(){assert.fail();}},number,turn,b=>removed.push(b.name));
  return removed;
}

test("immediate cleanup skips deleted, reused and busy branches",async()=>{
  assert.deepEqual(await run(),[name]);
  assert.deepEqual(await run({missing:true}),[]);
  assert.deepEqual(await run({latest:{...pr,number:9999}}),[]);
  assert.deepEqual(await run({open:[pr]}),[]);
  assert.deepEqual(await run({open:[{base:{ref:name},head:{ref:"other"}}]}),[]);
});

test("scheduled recovery rotates bounded batches and skips unmerged heads",async()=>{
  const branches=Array.from({length:45},(_,i)=>({...branch,name:"auto/issue-"+(i+1)+"-invite"}));
  const first=await run({number:"",branches});
  const second=await run({number:"",branches,turn:2});
  assert.equal(first.length,40);
  assert.equal(new Set([...first,...second]).size,45);
  assert.deepEqual(await run({number:"",latest:{...pr,merged_at:null}}),[]);
});
