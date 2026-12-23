import test from "node:test";
import assert from "node:assert/strict";
import { aggregate, wall } from "./contributors.mjs";
import { projectActivity, portraits, commitStats } from "./sync-contributors.mjs";
import { indexedHistory } from "./d1-github-index.mjs";

const user = {type:"User",id:42,login:"alex"};
const now = Date.now();
const issue = {number:1,user,body:"private text",updated_at:new Date(now).toISOString()};
const pr = {...issue,number:2,pull_request:{merged_at:"2026-12-15T12:34:00Z"}};

test("activity reuses one scan, groups by stable ID and separates automated PRs from issue authors",async()=>{
  const history = await indexedHistory({kind:"issues",project:projectActivity,list:async()=>[
    issue,pr,{...pr,number:3,user:{...user,id:3,login:"eplus-bot"}},
    {...issue,number:4,user:{...user,id:4,type:"Bot"}},
    {...issue,number:5,user:null},{...issue,number:6,user:{...user,id:6,login:"<svg>"}}
  ]});
  assert.equal(JSON.stringify(history).includes("private text"),false);
  const people = aggregate([...history,history[0]],[{submittedById:42,submittedBy:"old"}],
    ()=>({users:{42:{}}}),[{...user,contributions:9}]);
  assert.deepEqual(people,[{id:42,login:"alex",issues:1,prs:1,merged:1,feedback:1,codes:1,commits:9}]);
  assert.equal(aggregate([], [{submittedBy:"alex"}],()=>null,[]).length,0);
});

test("commit refresh respects reserve, daily cache and incomplete pagination",async()=>{
  const saved = age=>async()=>Response.json({people:[{...user,commits:7}],commitsAt:new Date(now-age)});
  let calls = 0;
  const api = async()=>{calls++; return Array(100).fill({...user,contributions:100});};
  await commitStats(api,()=>300,saved(1000),now);
  await commitStats(api,()=>150,saved(90000000),now);
  assert.equal(calls,0);
  const result = await commitStats(api,()=>151-calls,saved(90000000),now);
  assert.equal(calls,1);
  assert.equal(result.entries[0].contributions,7);
});

test("15 portraits per row, embedded raster cache, initials for missing or unsafe image",async()=>{
  const users = Array.from({length:16},(_,i)=>({...user,id:i+1}));
  const request = async url=>url.includes("/u/1?") ? new Response("bytes",{headers:{"Content-Type":"image/png"}}) : new Response("<svg/>",{headers:{"Content-Type":"image/svg+xml"}});
  const svg = wall(users,await portraits(users,request,now));
  assert.match(svg,/translate\(4 56\)/);
  assert.match(svg,/data:image\/png;base64,/);
  assert.doesNotMatch(svg,/image\/svg|https:\/\//);
  let hits = 0;
  const cached = await portraits([users[0]],async()=>{hits++; return new Response(svg);},now+1000);
  assert.equal(hits,1);
  assert.equal(cached.size,1);
});

test("catalog-first history keeps timestamps and withdrawal signals without re-parsing links",()=>{
  const raw={...issue,title:"[Invite] ABC123",body:"### Invite code\n\nABC123"};
  const row=projectActivity(raw,{resolveLinks:false});
  assert.equal(row.withdrawn,false);
  assert.equal(row.body,undefined);
  assert.equal(row.updated_at,raw.updated_at);
  assert.equal(projectActivity({...raw,title:"[Withdrawn] no longer shared"},{resolveLinks:false}).withdrawn,true);
  assert.equal(projectActivity({...raw,body:"### Invite code\n\n[removed]"},{resolveLinks:false}).withdrawn,true);
  assert.match(projectActivity(raw).body,/ABC123/);
});
