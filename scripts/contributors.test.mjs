import test from "node:test";
import assert from "node:assert/strict";
import { aggregate, wall } from "./contributors.mjs";
import { currentActivity, canonicalHistory, projectActivity, portraits, commitStats } from "./sync-contributors.mjs";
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

test("reviewed format requires exact content, author and existing canonical link",()=>{
  const item={code:"3RE4IQ",feedbackIssueNumber:2875};
  const source={number:2875,pr:false,author:{id:66232295},body:"",
    sourceDigest:"7e8881d01dc5efe8337c7da60b6e6fd362b8950ca2a7267e4c3d3e4a035cb5e5"};
  assert.equal(currentActivity({number:2875,pr:false,author:source.author}),false);
  assert.ok(currentActivity(source));
  assert.equal(canonicalHistory([source],[item])[0].body,"### Invite code\n\n3RE4IQ");
  assert.equal(source.body,"");
  for(const change of [{pr:true},{author:null},{author:{id:123}},{number:99},{sourceDigest:"edited"}]){
    const row={...source,...change};
    assert.equal(canonicalHistory([row],[item])[0],row);
  }
  assert.equal(canonicalHistory([source],[{...item,feedbackIssueNumber:1}])[0],source);
  const withdrawn=projectActivity({number:2875,title:"[Invite] 3RE4IQ",body:"removed",
    user:{...user,id:66232295}});
  assert.ok(currentActivity(withdrawn));
  assert.equal(canonicalHistory([withdrawn],[item])[0],withdrawn);
});
