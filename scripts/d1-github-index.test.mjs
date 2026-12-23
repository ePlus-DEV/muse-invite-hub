import test from "node:test";
import assert from "node:assert/strict";
import { indexedHistory, projectIssue, projectPR, makeIndexClient, FULL_AUDIT_MS, scanHistory } from "./d1-github-index.mjs";
import { handleIndexRequest } from "../telegram/github-index-worker.mjs";
import { issueCodes, isShareCodeIssue } from "./code-issue-map.mjs";
const secret="test-secret-012345678901234567890";
const base=Date.parse("2026-12-14T00:00:00Z");
const row=(number,body="")=>({number,title:"[Invite]",body,created_at:new Date(base).toISOString(),updated_at:new Date(base).toISOString()});
function harness(){
  let time=base;const data=new Map();
  const store={get:async key=>data.get(key)??null,put:async(key,val)=>data.set(key,val),
    publishContributors:async(root,head,old)=>{
      const keys=v=>{const{generation,count}=JSON.parse(v);
        return Array.from({length:count},(_,i)=>root+generation+":"+i);};
      if(old)for(const k of keys(old))if(!keys(head).includes(k))data.delete(k);
      data.set(root+"head",head);}};
  const request=(url,options)=>handleIndexRequest(new Request(url,options),{secret,store,equal:async(a,b)=>a===b,now:()=>time});
  const client=makeIndexClient({endpoint:"https://worker.example/telegram/notify",secret,request,now:()=>time});
  return {client,data,now:()=>time,advance:ms=>{time+=ms;}};
}
test("read at most four history chunks concurrently and recover on missing data",async()=>{
  let active=0,peak=0,missing=false;
  const client=async(kind,p)=>{
    if(p.action==="head")return {head:{generation:"a".repeat(36),count:9,since:base,fullAt:base}};
    if(p.action!=="chunk")return {};
    active++;
    peak=Math.max(peak,active);
    await new Promise(resolve=>setImmediate(resolve));
    active--;
    if(missing && p.index===8)throw Error("missing");
    return {rows:[{number:p.index+1}]};
  };
  const opts={client,kind:"issues",now:()=>base,report:()=>{},project:x=>x,
    list:async(page,delta)=>delta?[]:[{number:99}]};
  assert.deepEqual((await indexedHistory(opts)).map(x=>x.number),[1,2,3,4,5,6,7,8,9]);
  assert.equal(peak,4);
  missing=true;
  assert.deepEqual(await indexedHistory(opts),[{number:99}]);
});

test("D1 snapshot survives workflow runs; only fresh delta queried before full audit",async()=>{
  const h=harness(),calls=[];
  let rows=[row(1),row(2)];
  const opts={kind:"issues",client:h.client,now:h.now,report:()=>{},project:projectIssue,list:async(page,delta)=>{calls.push(delta);return rows;}};
  assert.equal((await indexedHistory(opts)).length,2);
  h.advance(60_000);rows=[row(3)];
  assert.deepEqual((await indexedHistory(opts)).map(x=>x.number),[1,2,3]);
  assert.deepEqual(calls,[false,true]);
  h.advance(FULL_AUDIT_MS);rows=[row(3)];
  assert.deepEqual((await indexedHistory(opts)).map(x=>x.number),[3]);
  assert.deepEqual(calls,[false,true,false]);
});
test("throttled delta fails closed; no stale snapshot is returned",async()=>{
  const h=harness();
  const opts={kind:"issues",client:h.client,now:h.now,project:projectIssue,report:()=>{},list:async()=>[row(1)]};
  await indexedHistory(opts);h.advance(1000);
  await assert.rejects(indexedHistory({...opts,list:async()=>{throw Error("GitHub API 403");}}),/GitHub API 403/);
});
test("unavailable D1 is a full live scan, not invented history",async()=>{
  const result=await indexedHistory({kind:"issues",client:async()=>{throw Error("offline");},project:projectIssue,report:()=>{},list:async(page,delta)=>{assert.equal(delta,false);return [row(1)];}});
  assert.equal(result.length,1);
});
test("minimal issue projection preserves canonical mapping semantics and excludes other body text",()=>{
  const issue=row(1,"### Invite code\n\nABC123\n\n### Code source\n\nprivate note\n\n### Contributor checklist\n\nextra");
  const projected=projectIssue(issue);
  assert.deepEqual(issueCodes(projected),issueCodes(issue));
  assert.equal(isShareCodeIssue(projected),true);
  assert.ok(!projected.body.includes("private note"));
  const root=row(2,"<!-- muse-code-feedback-thread: ABC123 -->\nOther text");
  assert.deepEqual(issueCodes(projectIssue(root)),["ABC123"]);
  assert.equal(projectIssue({...issue,pull_request:{}}),null);
});
test("unauthenticated D1 route cannot read history",async()=>{
  const res=await handleIndexRequest(new Request("https://worker.example/internal/github-index/v1",{method:"POST",body:"{}"}),{secret,store:{},equal:async()=>true});
  assert.equal(res.status,403);
});
test("PR delta can remove no-longer-eligible historical records",async()=>{
  const h=harness();let rows=[{...row(1),merged_at:new Date(base).toISOString()}];
  const opts={kind:"closed-prs",client:h.client,now:h.now,report:()=>{},list:async()=>rows,project:pr=>projectPR(pr,p=>p.merged_at)};
  assert.equal((await indexedHistory(opts)).length,1);
  h.advance(1000);rows=[{...row(1),merged_at:null}];
  assert.equal((await indexedHistory(opts)).length,0);
});
test("pagination stops after reaching overlap cutoff",async()=>{
  const old={...row(100),updated_at:new Date(base-5000).toISOString()};
  let calls=0;
  const result=await scanHistory({cutoff:base,list:async()=>{calls++;return [...Array.from({length:99},(_,i)=>row(i+1)),old];}});
  assert.equal(result.length,100);assert.equal(calls,1);
});
test("preserve retains advisory cache fields across full audits while still dropping deleted rows",async()=>{
  const h=harness();
  let rows=[row(1),row(2)];
  const opts={
    kind:"closed-prs",client:h.client,now:h.now,report:()=>{},
    project:x=>({...projectIssue(x),telegramVerified:x.number===1}),
    preserve:(next,prev)=>prev?.telegramVerified?{...next,telegramVerified:true}:next,
    list:async()=>rows
  };
  await indexedHistory(opts);
  // After FULL_AUDIT_MS expires, only #1 remains upstream; #1 retains telegramVerified while #2 is pruned.
  h.advance(FULL_AUDIT_MS);
  rows=[row(1)];
  const audited=await indexedHistory({
    ...opts,
    project:projectIssue
  });
  assert.deepEqual(audited.map(x=>[x.number,x.telegramVerified]),[[1,true]]);
});

test("a filtered 99-row issue page does not hide the rest of the directory",async()=>{
  const pages=[Array.from({length:99},(_,i)=>row(i+1)),[row(101)],[]];
  const all=await scanHistory({untilEmpty:true,list:async page=>pages[page-1]});
  assert.equal(all.length,100);
  assert.equal(all.at(-1).number,101);
});

test("an incomplete cached issue index forces a full scan and an incomplete result never replaces it",async()=>{
  const h=harness();
  const opts={kind:"issues",client:h.client,now:h.now,report:()=>{},project:projectIssue,
    list:async()=>[row(1)]};
  await indexedHistory(opts);
  const complete=rows=>rows.some(r=>r.number===2);
  await assert.rejects(indexedHistory({...opts,complete}),/Incomplete GitHub history/);
  const result=await indexedHistory({...opts,complete,list:async(page,delta)=>{
    assert.equal(delta,false);
    return [row(1),row(2)];
  }});
  assert.equal(result.length,2);
});

test("unchanged deltas reuse a generation only until the refresh or full audit", async()=>{
  const h=harness(), calls=[];
  const opts={kind:"issues",client:h.client,now:h.now,report:()=>{},project:projectIssue,
    list:async(page,delta)=>{ calls.push(delta); return [row(1)]; }};
  const head=()=>h.data.get("github-index:v1:issues:head");
  await indexedHistory(opts);
  const first=head();
  h.advance(20*60_000);
  await indexedHistory(opts);
  assert.equal(head(),first);
  h.advance(40*60_000);
  await indexedHistory(opts);
  assert.equal(JSON.parse(head()).since,h.now());
  assert.equal(JSON.parse(head()).fullAt,base);
  h.advance(FULL_AUDIT_MS-60*60_000);
  await indexedHistory(opts);
  assert.equal(JSON.parse(head()).fullAt,h.now());
  assert.deepEqual(calls,[false,true,true,false]);
});
