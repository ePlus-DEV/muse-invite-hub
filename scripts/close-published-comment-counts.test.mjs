import test from "node:test";
import assert from "node:assert/strict";
import {
  commentCountCandidate, matchesPublishedQuota, sameQuota,
  canonicalOwnerCountIssue, closePublishedCommentCounts
} from "./close-published-comment-counts.mjs";

const repo="ePlus-DEV/muse-invite-hub", code="DPNIHH", commentId=6889445306;
const merged="a".repeat(40), deployed="b".repeat(40);
const record={
  id:"eplus-owner-dpnihh",code,submittedBy:"hoangsvit",submittedById:11882322,
  feedbackIssueNumber:14,reportedCapacity:30,reportedUses:7,usageReportedAt:"2026-11-15"
};
const comment={
  id:commentId,user:{login:"hoangsvit",id:11882322},created_at:"2026-11-15T05:00:00Z",
  issue_url:"https://api.github.com/repos/"+repo+"/issues/14",
  body:"Code: DPNIHH\nUpdate type: Owner count\nRemaining invites: 23\nTotal invites: 30\n"+
    "Used invites: 7\nOwner confirmation: I confirm these figures came from my own Muse invite screen."
};
const pr={
  number:157,title:"data: review DPNIHH count from comment #"+commentId,
  body:"## Community feedback — requires human review\n\nOriginal Issue: #14\n"+
    "Source comment: https://github.com/"+repo+"/issues/14#issuecomment-"+commentId+"\n"+
    "Reporter: @hoangsvit\nCode: **DPNIHH**\nAction: update quota\n",
  head:{ref:"auto/comment-14-"+commentId+"-count",repo:{full_name:repo}},
  base:{ref:"main"},user:{login:"github-actions[bot]"},
  merged_at:"2026-11-15T06:00:19Z",merge_commit_sha:merged
};
const html='<title>DPNIHH Muse Invite Code | Muse Invite Hub</title>'+
  '<link rel="canonical" href="https://muse.eplus.dev/codes/DPNIHH/">';

function mock({pull=pr,source=comment,sources={},issueState="open",newHuman=false,
  live=true,liveRecord=record,mergedRecord=record,comparison="ahead",filePath,
  posted=false,failNotify=false,manualCompletion=false,guidancePosted=false,failGuidance=false}={}) {
  const events=[];
  const publishedPrNumber=Math.max(...(Array.isArray(pull)?pull:[pull]).map(row=>row.number));
  const issue={number:14,state:issueState,body:"### Invite code\n\nDPNIHH"};
  const comments=[
    source,
    ...(manualCompletion?[{id:commentId+50,user:{login:"hoangsvit",type:"User"},
      body:"<!-- muse-manual-published-owner-count:"+publishedPrNumber+" -->\\n**Code:** DPNIHH\\n[PR #"+publishedPrNumber+"]"}]:[]),
    ...(newHuman?[{id:commentId+100,user:{login:"another-human",type:"User"},
      body:typeof newHuman==="string"?newHuman:"New report"}]:[]),
    ...(guidancePosted?[{id:commentId+200,user:{login:"github-actions[bot]",type:"Bot"},
      body:"<!-- muse-unrelated-referral:"+(commentId+100)+" -->"}]:[]),
    ...(posted?[{id:commentId+300,user:{login:"github-actions[bot]"},
      body:"<!-- muse-published-comment-pr:"+publishedPrNumber+" -->"}]:[])
  ];
  async function request(raw,options={}) {
    const url=new URL(raw),method=options.method||"GET";
    if(url.host==="muse.eplus.dev"){
      events.push("live:"+url.pathname);
      if(url.pathname==="/data/invites.json"){
        return {ok:live,json:async()=>[liveRecord]};
      }
      return {ok:live,text:async()=>live?html:""};
    }
    assert.equal(url.host,"api.github.com");
    assert.match(options.headers.Authorization,/^Bearer /);
    const path=url.pathname.replace("/repos/"+repo+"/","");
    events.push(method+" "+path);
    let data;
    if(method==="GET" && path==="pulls")data=url.searchParams.get("page")==="1"?(Array.isArray(pull)?pull:[pull]):[];
    else if(method==="GET" && path==="issues/14")data=issue;
    else if(method==="GET" && path.startsWith("issues/comments/"))
      data=sources[Number(path.split("/").at(-1))]||source;
    else if(method==="GET" && path==="issues/14/comments")data=comments;
    else if(method==="GET" && /^pulls\/[1-9]\d*\/files$/.test(path))data=[{
      filename:filePath||"data/invite-records/eplus-owner-dpnihh.json",status:"modified"
    }];
    else if(method==="GET" && path==="compare/"+merged+"..."+deployed)data={status:comparison};
    else if(method==="GET" && path==="contents/data/invite-records/eplus-owner-dpnihh.json")
      data={encoding:"base64",content:Buffer.from(JSON.stringify(mergedRecord)).toString("base64")};
    else if(method==="POST" && path==="issues/14/comments"){
      const body=JSON.parse(options.body).body;
      if(body.startsWith("<!-- muse-unrelated-referral:")){
        if(failGuidance)return {ok:false,status:500};
        assert.match(body,/Share Code Issue Form/);
        comments.push({id:commentId+500,user:{login:"github-actions[bot]",type:"Bot"},body});
        data={id:commentId+500};
        return {ok:true,status:200,json:async()=>data};
      }
      if(failNotify)return {ok:false,status:500};
      assert.ok(body.includes("<!-- muse-published-comment-pr:"+publishedPrNumber+" -->"));
      assert.match(body,/https:\/\/muse\.eplus\.dev\/codes\/DPNIHH\//);
      assert.match(body,/not live Muse availability/);
      comments.push({id:999,user:{login:"github-actions[bot]"},body});
      data={id:999};
    }else if(method==="PATCH" && path==="issues/14"){
      assert.ok(comments.some(x=>x.body?.includes("<!-- muse-published-comment-pr:"+publishedPrNumber+" -->")));
      assert.deepEqual(JSON.parse(options.body),{state:"closed",state_reason:"completed"});
      issue.state="closed";data=issue;
    }else throw Error("Unexpected "+method+" "+path+url.search);
    return {ok:true,status:200,json:async()=>data};
  }
  return {request,issue,events,comments};
}

async function run(m,chosenRecord=record) {
  return closePublishedCommentCounts({token:"test",repository:repo,deployedSha:deployed,
    request:m.request,catalog:[chosenRecord],mapping:{DPNIHH:14}});
}

test("accept only strictly attributable, merged, bot-authored count-comment PRs",()=>{
  assert.deepEqual(commentCountCandidate(pr),{
    issueNumber:14,commentId,code,prNumber:157,mergeSha:merged,
    provenance:"auto",allowNarrative:false
  });
  assert.ok(commentCountCandidate({...pr,user:{login:"eplus-bot"}}));
  for(const change of [
    {merged_at:null},{user:{login:"random-user"}},
    {base:{ref:"staging"}},{head:{ref:"auto/comment-14-6889445306-feedback",repo:{full_name:repo}}},
    {body:"Closes #14"},{merge_commit_sha:null}
  ])assert.equal(commentCountCandidate({...pr,...change}),null);
});

test("recognize PR #220's real manual owner-count review provenance",()=>{
  const pr220={
    number:220,
    title:"data: review YKDCA9 owner count from issue #204 (30 total, 29 remaining)",
    body:[
      "## Owner-reported quota update — Issue #204",
      "Source: [@JackChong1's comment](https://github.com/ePlus-DEV/muse-invite-hub/issues/204#issuecomment-6934787451) on 2026-11-17 (UTC).",
      "Existing invite code: **YKDCA9**. Previously published through merged PR #205.",
      "Tracks Issue #204 and comment #6934787451."
    ].join("\n"),
    user:{login:"hoangsvit"},
    head:{ref:"review/issue-204-owner-count-20261117",repo:{full_name:repo}},
    base:{ref:"main"},merged_at:"2026-11-17T01:37:08Z",
    merge_commit_sha:merged
  };
  assert.deepEqual(commentCountCandidate(pr220),{
    issueNumber:204,commentId:6934787451,code:"YKDCA9",prNumber:220,mergeSha:merged,
    provenance:"maintainer",allowNarrative:true
  });
  for(const change of [
    {user:{login:"untrusted-contributor"}},
    {merged_at:null},
    {body:pr220.body.replace("Tracks Issue #204","Tracks Issue #205")},
    {body:pr220.body.replace("Existing invite code: **YKDCA9**.","Existing invite code: **OTHER1**.")},
    {body:pr220.body.replace("#issuecomment-6934787451","#issuecomment-6934787451")+
      "\nhttps://github.com/ePlus-DEV/muse-invite-hub/issues/204#issuecomment-6934787451"},
    {body:pr220.body.replace("/issues/204#","/issues/205#")},
    {title:"data: review OTHER1 owner count from issue #204"},
    {base:{ref:"dev"}}
  ])assert.equal(commentCountCandidate({...pr220,...change}),null);
  const reported={
    id:"community-issue-204",code:"YKDCA9",submittedBy:"JackChong1",
    submittedById:123796417,feedbackIssueNumber:204,
    reportedCapacity:30,reportedUses:1,usageReportedAt:"2026-11-17"
  };
  const source={
    id:6934787451,created_at:"2026-11-17T01:20:21Z",
    user:{login:"JackChong1",id:123796417},
    body:"Owner count update — YKDCA9\n\n- Total invites: 30\n- Remaining invites: 29\n- Used invites: 1\n\n"+
      "I am the owner of this invite code. One friend redeemed the code on 2026-11-16, so 29 uses remain."
  };
  assert.equal(matchesPublishedQuota(source,reported),false);
  assert.equal(matchesPublishedQuota(source,reported,{allowNarrative:true}),true);
  for(const changed of [
    {user:{login:"JackChong1",id:999}},
    {body:source.body.replace("Remaining invites: 29","Remaining invites: 28")},
    {body:source.body.replace("Used invites: 1","Used invites: two")},
    {body:source.body.replace("- Used invites: 1","- Used invites: 1\n- Used invites: 1")},
    {body:source.body.replace("I am the owner of this invite code.","")},
    {created_at:"2026-11-16T01:20:21Z"}
  ])assert.equal(matchesPublishedQuota({...source,...changed},reported,{allowNarrative:true}),false);
});

test("remaining-only narrative with no reviewed total can close after a trusted merge",async()=>{
  const first={...record,reportedCapacity:undefined,reportedUses:undefined,
    reportedRemaining:19,usageReportedAt:"2026-11-15"};
  const source={...comment,
    body:"Owner count update — DPNIHH\n- Remaining invites: 19\n"+
      "I am the owner of this invite code."};
  assert.equal(matchesPublishedQuota(source,first),false,
    "Only trusted reviewed PRs can close narrative reports.");
  assert.equal(matchesPublishedQuota(source,first,{allowNarrative:true}),true);
  assert.equal(matchesPublishedQuota({...source,
    body:source.body.replace("19","31")},first,{allowNarrative:true}),false);
  assert.equal(matchesPublishedQuota({...source,
    body:source.body+"\n- Used invites: 11"},first,{allowNarrative:true}),false);
  const bot={...pr,body:pr.body.replace("Action: update quota","Action: review owner-reported count")};
  const published=mock({pull:bot,source,mergedRecord:first,liveRecord:first});
  const result=await run(published,first);
  assert.deepEqual(result,{notified:1,closed:1,pending:0,skipped:0});
  assert.equal(published.issue.state,"closed");
  for(const option of [{live:false},{liveRecord:{...first,reportedRemaining:18}},
    {newHuman:true}]){
    const pending=mock({pull:bot,source,mergedRecord:first,liveRecord:first,...option});
    assert.equal((await run(pending,first)).closed,0);
  }
});

test("new bot-created narrative count proposals can close after a trusted merge",()=>{
  const body=pr.body.replace("Action: update quota","Action: review owner-reported count");
  const narrativeBot={...pr,body};
  assert.equal(commentCountCandidate(narrativeBot)?.allowNarrative,true);
  assert.equal(commentCountCandidate({...narrativeBot,body:body.replace("review owner-reported count","unreviewed claim")}),null);
});

test("manual and automated reviewed narrative owner counts close only after live deployment",async()=>{
  const source={...comment,body:"Owner count update — DPNIHH\n\n- Total invites: 30\n"+
    "- Remaining invites: 23\n- Used invites: 7\n\n"+
    "I am the owner of this invite code. One friend redeemed this code."};
  const manual={
    ...pr,number:220,
    title:"data: review DPNIHH owner count from issue #14 (30 total, 23 remaining)",
    body:"## Owner-reported quota update — Issue #14\n"+
      "Source: [@hoangsvit's comment](https://github.com/ePlus-DEV/muse-invite-hub/issues/14#issuecomment-"+commentId+")\n"+
      "Existing invite code: **DPNIHH**.\nTracks Issue #14 and comment #"+commentId+".",
    head:{...pr.head,ref:"review/issue-14-owner-count"},
    user:{login:"hoangsvit"}
  };
  const m=mock({pull:manual,source});
  assert.deepEqual(await run(m),{notified:1,closed:1,pending:0,skipped:0});
  assert.equal(m.issue.state,"closed");
  assert.ok(m.events.indexOf("live:/data/invites.json")<m.events.indexOf("POST issues/14/comments"));
  assert.ok(m.events.indexOf("POST issues/14/comments")<m.events.indexOf("PATCH issues/14"));
  const rerun=mock({pull:manual,source,issueState:"closed"});
  assert.deepEqual(await run(rerun),{notified:0,closed:0,pending:0,skipped:1});
  for(const option of [{live:false},{newHuman:true},{comparison:"behind"},
    {mergedRecord:{...record,reportedUses:8}},{liveRecord:{...record,reportedUses:8}}]) {
    const bad=mock({pull:manual,source,...option});
    assert.equal((await run(bad)).closed,0);
    assert.ok(!bad.events.includes("PATCH issues/14"));
  }
  const bot={...pr,body:pr.body.replace("Action: update quota","Action: review owner-reported count")};
  const automated=mock({pull:bot,source});
  assert.equal((await run(automated)).closed,1);
});

test("auto-triage an unrelated new invite comment before closing a reviewed owner count",async()=>{
  const source={...comment,body:"Owner count update — DPNIHH\n\n- Total invites: 30\n"+
    "- Remaining invites: 23\n- Used invites: 7\n\nI am the owner of this invite code."};
  const manual={...pr,number:220,
    title:"data: review DPNIHH owner count from issue #14 (30 total, 23 remaining)",
    body:"Source: [@hoangsvit's comment](https://github.com/ePlus-DEV/muse-invite-hub/issues/14#issuecomment-"+commentId+")\n"+
      "Existing invite code: **DPNIHH**.\nTracks Issue #14 and comment #"+commentId+".",
    head:{...pr.head,ref:"review/issue-14-owner-count"},
    user:{login:"hoangsvit"}};
  const unrelated="快来看看你的个人 AI 智能体 Muse 。\n邀请码：MIN0OF\nhttps://muse.ai/join";
  const m=mock({pull:manual,source,newHuman:unrelated,manualCompletion:true});
  assert.deepEqual(await run(m),{notified:1,closed:1,pending:0,skipped:0});
  assert.ok(m.comments.some(c=>String(c.body).includes("<!-- muse-unrelated-referral:"+(commentId+100)+" -->")));
  const posts=m.events.map((v,i)=>({v,i})).filter(x=>x.v==="POST issues/14/comments");
  assert.equal(posts.length,2,"one guidance then one completion comment");
  assert.ok(posts[1].i>posts[0].i);
  assert.ok(m.events.indexOf("PATCH issues/14")>posts[1].i);

  const alreadyGuided=mock({pull:manual,source,newHuman:unrelated,manualCompletion:true,guidancePosted:true});
  assert.equal((await run(alreadyGuided)).closed,1);
  assert.equal(alreadyGuided.events.filter(v=>v==="POST issues/14/comments").length,1);
  const failedGuidance=mock({pull:manual,source,newHuman:unrelated,failGuidance:true});
  await assert.rejects(run(failedGuidance),/HTTP 500/);
  assert.ok(!failedGuidance.events.includes("PATCH issues/14"));

  for(const body of [
    "I tried DPNIHH and it failed.",
    "Code: MIN0OF\nResult: not working",
    "邀请码：MIN0OF\n邀请码：OTHER1\nhttps://muse.ai/join",
    "邀请码：DPNIHH\nhttps://muse.ai/join"
  ]) {
    const pending=mock({pull:manual,source,newHuman:body,manualCompletion:true});
    assert.equal((await run(pending)).closed,0);
    assert.ok(!pending.events.includes("PATCH issues/14"));
  }
});

test("Issue #188: per-record canonical Issue mapping works when legacy map is missing",async()=>{
  const real={
    id:"community-issue-188",code:"BN5LUW",
    submittedBy:"Brearu",submittedById:260433262,
    feedbackIssueNumber:188,reportedCapacity:30,reportedUses:0,
    usageReportedAt:"2026-11-18"
  };
  assert.equal(canonicalOwnerCountIssue(real,{},"BN5LUW",188),true);
  assert.equal(canonicalOwnerCountIssue(real,{BN5LUW:188},"BN5LUW",188),true);
  assert.equal(canonicalOwnerCountIssue(real,{BN5LUW:189},"BN5LUW",188),false);
  assert.equal(canonicalOwnerCountIssue({...real,feedbackIssueNumber:189},{},
    "BN5LUW",188),false);
  assert.equal(canonicalOwnerCountIssue({...real,feedbackIssueNumber:undefined,
    id:"another-record"},{}, "BN5LUW",188),false);
  assert.equal(canonicalOwnerCountIssue(real,{BN5LUW:"188"},"BN5LUW",188),false);
  assert.equal(canonicalOwnerCountIssue(real,{},"OTHER1",188),false);
  // The existing, reviewed comment and production checks still govern closure.
  // Only the previously stale legacy-map precondition is relaxed.
  const done=mock();
  const reconciled=await closePublishedCommentCounts({
    token:"test",repository:repo,deployedSha:deployed,
    request:done.request,catalog:[record],mapping:{}
  });
  assert.deepEqual(reconciled,{notified:1,closed:1,pending:0,skipped:0});
  const wrong=mock();
  const blocked=await closePublishedCommentCounts({
    token:"test",repository:repo,deployedSha:deployed,
    request:wrong.request,catalog:[record],mapping:{DPNIHH:19}
  });
  assert.equal(blocked.notified,0);
  assert.equal(blocked.closed,0);
  assert.equal(blocked.pending,1);
  assert.equal(wrong.issue.state,"open");
});

test("PR #304 owner-count source matches trusted comment provenance",()=>{
  const commentNo=6968401230;
  const sourcePr={
    ...pr,number:304,
    title:"data: review BN5LUW count from comment #"+commentNo,
    body:"## Community feedback — requires human review\n\nOriginal Issue: #188\n"+
      "Source comment: https://github.com/"+repo+
      "/issues/188#issuecomment-"+commentNo+"\n"+
      "Reporter: @Brearu\nCode: **BN5LUW**\nAction: update quota\n",
    head:{ref:"auto/comment-188-"+commentNo+"-count",repo:{full_name:repo}},
    merge_commit_sha:merged
  };
  assert.deepEqual(commentCountCandidate(sourcePr),{
    issueNumber:188,commentId:commentNo,code:"BN5LUW",prNumber:304,
    mergeSha:merged,provenance:"auto",allowNarrative:false
  });
});

test("Issue #14 remaining-only owner comment matches only the published derived snapshot",()=>{
  const current={...record,reportedCapacity:30,reportedUses:11,
    usageReportedAt:"2026-11-18"};
  const source={
    ...comment,
    id:6968988185,
    created_at:"2026-11-18T04:23:33Z",
    body:"Code: DPNIHH\nUpdate type: Owner count\nRemaining invites: 19\n"+
      "Total invites: \nUsed invites: \n"+
      "Owner confirmation: I confirm these figures came from my own Muse invite screen."
  };
  assert.equal(matchesPublishedQuota(source,current),true);
  assert.equal(matchesPublishedQuota({...source,
    body:source.body.replace("Remaining invites: 19","Remaining invites: 20")},current),false);
  assert.equal(matchesPublishedQuota({...source,
    user:{login:"someone-else",id:1}},current),false);
  assert.equal(matchesPublishedQuota({...source,
    body:source.body.replace("Owner confirmation: I confirm these figures came from my own Muse invite screen.","Owner confirmation: yes")},current),false);
  assert.equal(matchesPublishedQuota(source,{...current,reportedUses:10}),false);
  assert.equal(matchesPublishedQuota(source,{...current,usageReportedAt:"2026-11-17"}),false);
});

test("Issue #14 latest remaining-only manual review PR closes only after verified publication",async()=>{
  const latest={...record,reportedCapacity:30,reportedUses:11,
    usageReportedAt:"2026-11-18",quotaUpdateCount:1};
  const latestComment={
    ...comment,
    id:6968988185,
    created_at:"2026-11-18T04:23:33Z",
    body:"Code: DPNIHH\nUpdate type: Owner count\nRemaining invites: 19\n"+
      "Total invites: \nUsed invites: \n"+
      "Owner confirmation: I confirm these figures came from my own Muse invite screen."
  };
  const manualPr={
    ...pr,number:308,
    title:"data: review DPNIHH owner count from issue #14 (19 remaining)",
    body:"Source: [@hoangsvit's comment](https://github.com/"+repo+
      "/issues/14#issuecomment-6968988185) on 2026-11-18 (UTC).\n"+
      "Existing invite code: **DPNIHH**.\n"+
      "Tracks Issue #14 and comment #6968988185.",
    user:{login:"hoangsvit"},
    head:{ref:"data/issue-14-owner-remaining-19-20261118",
      repo:{full_name:repo}}
  };
  assert.equal(commentCountCandidate(manualPr)?.provenance,"maintainer");
  const m=mock({pull:manualPr,source:latestComment,
    mergedRecord:latest,liveRecord:latest});
  const result=await closePublishedCommentCounts({
    token:"test",repository:repo,deployedSha:deployed,request:m.request,
    catalog:[latest],mapping:{DPNIHH:14}
  });
  assert.deepEqual(result,{notified:1,closed:1,pending:0,skipped:0});
  assert.equal(m.issue.state,"closed");
  assert.ok(m.events.indexOf("POST issues/14/comments")<
    m.events.indexOf("PATCH issues/14"));
  const wrong=mock({pull:manualPr,source:latestComment,
    mergedRecord:latest,liveRecord:{...latest,reportedUses:10}});
  const blocked=await closePublishedCommentCounts({
    token:"test",repository:repo,deployedSha:deployed,request:wrong.request,
    catalog:[latest],mapping:{DPNIHH:14}
  });
  assert.equal(blocked.closed,0);
  assert.ok(!wrong.events.includes("PATCH issues/14"));
});

test("post-deploy closure accepts simplified remaining plus used without Total",async()=>{
  const simplified={...comment,
    body:"Code: DPNIHH\nUpdate type: Owner count\nRemaining invites: 23\n"+
      "Used invites: 7\nOwner confirmation: I confirm these figures came from my own Muse invite screen."};
  assert.equal(matchesPublishedQuota(simplified,record),true);
  assert.equal(matchesPublishedQuota({...simplified,
    body:simplified.body.replace("Used invites: 7","Used invites: 8")},record),false);
  assert.equal(matchesPublishedQuota({...simplified,
    body:simplified.body.replace("Remaining invites: 23","Remaining invites: 24")},record),false);
  const m=mock({source:simplified});
  const result=await closePublishedCommentCounts({
    token:"test",repository:repo,deployedSha:deployed,
    request:m.request,catalog:[record],mapping:{DPNIHH:14}
  });
  assert.deepEqual(result,{notified:1,closed:1,pending:0,skipped:0});
  assert.equal(m.issue.state,"closed");
});

test("published owner-count acceptance rejects 31-slot reports and forged 30-slot totals",()=>{
  const base={...record,reportedCapacity:30,reportedUses:7,usageReportedAt:"2026-11-15"};
  const candidates=[
    {reportedCapacity:31,reportedUses:7},
    {reportedCapacity:30,reportedUses:31},
    {reportedRemaining:31,reportedCapacity:undefined,reportedUses:undefined}
  ];
  for(const patch of candidates){
    assert.equal(matchesPublishedQuota(comment,{...base,...patch}),false);
  }
  const oversized={...comment,body:comment.body.replace("Total invites: 30","Total invites: 31")};
  assert.equal(matchesPublishedQuota(oversized,base),false);
  const overUsed={...comment,body:comment.body.replace("Used invites: 7","Used invites: 31")};
  assert.equal(matchesPublishedQuota(overUsed,base),false);
});

test("match only the owner-confirmed source comment and exact dated count",()=>{
  assert.equal(matchesPublishedQuota(comment,record),true);
  for(const change of [
    {user:{login:"another",id:11882322}},
    {user:{login:"hoangsvit",id:99}},
    {body:comment.body.replace("Remaining invites: 23","Remaining invites: 22")},
    {body:comment.body.replace("Owner confirmation: I confirm these figures came from my own Muse invite screen.","Owner confirmation: ok")},
    {created_at:"2026-11-14T05:00:00Z"}
  ])assert.equal(matchesPublishedQuota({...comment,...change},record),false);
  assert.equal(sameQuota(record,{...record,reportedUses:8}),false);
  assert.equal(matchesPublishedQuota({...comment,body:comment.body.replace("23","0").replace("Used invites: 7","Used invites: 30")},
    {...record,reportedUses:30}),true);
});

test("after live quota confirmation, comment with detail URL before closing Issue #14",async()=>{
  const m=mock();
  assert.deepEqual(await run(m),{notified:1,closed:1,pending:0,skipped:0});
  assert.equal(m.issue.state,"closed");
  assert.ok(m.events.indexOf("live:/data/invites.json")<
    m.events.indexOf("POST issues/14/comments"));
  assert.ok(m.events.indexOf("POST issues/14/comments")<
    m.events.indexOf("PATCH issues/14"));
});

test("reruns don't duplicate acceptance notification; already closed stays closed",async()=>{
  const m=mock({posted:true});
  assert.deepEqual(await run(m),{notified:0,closed:1,pending:0,skipped:0});
  assert.ok(!m.events.includes("POST issues/14/comments"));
  const closed=mock({issueState:"closed"});
  assert.deepEqual(await run(closed),{notified:0,closed:0,pending:0,skipped:1});
});

test("new human report keeps the canonical Issue open even when earlier count was published",async()=>{
  const m=mock({newHuman:true});
  assert.deepEqual(await run(m),{notified:0,closed:0,pending:1,skipped:0});
  assert.equal(m.issue.state,"open");
  assert.ok(!m.events.includes("PATCH issues/14"));
});

test("stale, missing, mismatched or unpublished data cannot close canonical Issue",async()=>{
  for(const options of [
    {live:false},{comparison:"behind"},{liveRecord:{...record,reportedUses:6}},
    {mergedRecord:{...record,reportedUses:6}},
    {source:{...comment,body:comment.body.replace("23","22")}},
    {filePath:"README.md"}
  ]){
    const m=mock(options);
    const result=await run(m);
    assert.equal(result.closed,0);
    assert.equal(result.pending,1);
    assert.ok(!m.events.includes("PATCH issues/14"));
  }
  const m=mock();
  assert.equal((await run(m,{...record,feedbackIssueNumber:19})).closed,0);
});

test("a stale older merged PR cannot hide the newest reviewed owner-count update",async()=>{
  const previousId=commentId-1;
  const oldSource={...comment,id:previousId,
    body:comment.body.replace("Remaining invites: 23","Remaining invites: 3")
      .replace("Used invites: 7","Used invites: 27")};
  const oldPr={...pr,number:100,
    title:"data: review DPNIHH count from comment #"+previousId,
    body:pr.body.replaceAll(String(commentId),String(previousId)),
    head:{...pr.head,ref:"auto/comment-14-"+previousId+"-count"}};
  // GitHub sorts by updated time; the older PR can be listed first.
  const m=mock({pull:[oldPr,pr],sources:{[previousId]:oldSource}});
  const result=await run(m);
  assert.deepEqual(result,{notified:1,closed:1,pending:1,skipped:0});
  assert.equal(m.issue.state,"closed");
});

test("failure to post acceptance comment prevents closure",async()=>{
  const m=mock({failNotify:true});
  await assert.rejects(run(m),/GitHub POST issues\/14\/comments: HTTP 500/);
  assert.ok(!m.events.includes("PATCH issues/14"));
});

test("trusted repository and deployed SHA are mandatory",async()=>{
  const m=mock();
  await assert.rejects(closePublishedCommentCounts({token:"test",repository:"other/repo",
    deployedSha:deployed,request:m.request,catalog:[record],mapping:{DPNIHH:14}}),/Trusted repository/);
  await assert.rejects(closePublishedCommentCounts({token:"test",repository:repo,
    deployedSha:"main",request:m.request,catalog:[record],mapping:{DPNIHH:14}}),/Trusted repository/);
});

test("reviewed exhausted screen narrative must match exact owner, capacity, used and date",()=>{
  const r={...record,reportedCapacity:3,reportedUses:3};
  const source={...comment, body:"Owner update: DPNIHH is exhausted. Muse invite screen confirms it reached its maximum of 3 redemptions and 3 friends redeemed it, so the report above is correct — please mark it as no longer available."};
  assert.equal(matchesPublishedQuota(source,r),false);
  assert.equal(matchesPublishedQuota(source,r,{allowNarrative:true}),true);
  for(const changed of [{...r,submittedById:undefined},{...r,submittedById:123},{...r,reporterOnly:true},
    {...r,sourceUrl:"https://x.com/source/status/123"},{...r,reportedCapacity:4},{...r,reportedUses:2},
    {...r,usageReportedAt:"2026-11-16"}]){
    assert.equal(matchesPublishedQuota(source,changed,{allowNarrative:true}),false);
  }
  assert.equal(matchesPublishedQuota({...source,body:source.body.replace("3 friends","2 friends")},r,{allowNarrative:true}),false);
});

test("fully redeemed owner update requires matching code, date, author and published zero",()=>{
  const issue={number:14,user:comment.user,title:"[Invite] DPNIHH",
    body:"### Invite code\n\nDPNIHH\n\n### Code source\n\nGitHub (my own code)"};
  const body="Owner update (2026-11-15): invite code DPNIHH has been fully redeemed — 0 invites remaining. Please update the listing to 0 remaining / remove it from the directory. Thank you!";
  const zero={...record,reportedCapacity:undefined,reportedUses:undefined,reportedRemaining:0};
  const matches=(changes={},item=zero)=>matchesPublishedQuota({...comment,body,...changes},item,{issue});
  assert.equal(matches(),true);
  assert.equal(matches({},record),false);
  assert.equal(matches({body:body.replace(code,"ABC123")}),false);
  assert.equal(matches({body:body.replace("11-15","11-14")}),false);
  assert.equal(matches({body:body+" Actually 2 left."}),false);
  assert.equal(matches({user:{...comment.user,id:123}}),false);
});
