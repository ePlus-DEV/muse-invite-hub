import test from "node:test";
import assert from "node:assert/strict";
import { parseDeployedAncestry } from "./deployed-ancestry.mjs";
import {
  acceptedCandidate, acceptanceComment, closeAcceptedIssues
} from "./close-accepted-issues.mjs";

import { reconcilePublished, liveMapping, publicationBatches } from "./recheck-published-issues.mjs";
import { createHash } from "node:crypto";

const repo="ePlus-DEV/muse-invite-hub", code="ALFA12";
const merged="a".repeat(40), deployed="b".repeat(40);
const pr=(overrides={})=>({
  number:91, title:"data: review ALFA12 invite (issue #90)",
  body:"## Automated draft proposal\nPrepared from public Issue #90 by @contributor.\nCode: **ALFA12**. Change: **add**.",
  merged_at:"2026-11-12T00:00:00Z",merge_commit_sha:merged,
  head:{ref:"auto/issue-90-invite",repo:{full_name:repo}},
  base:{ref:"main"},user:{login:"github-actions[bot]"},...overrides
});
const issue=(overrides={})=>({
  number:90,state:"open",title:"[Invite] ALFA12",
  body:"### Invite code\n\nALFA12\n\n### Code source\n\nGitHub (my own code)",
  ...overrides
});
const html=(target=code)=>'<!doctype html><html><head><title>'+target+
  ' Muse Invite Code | Muse Invite Hub</title><link rel="canonical" href="https://muse.eplus.dev/codes/'+target+
  '/"></head><body>Community-shared, unverified.</body></html>';

function mock({pull=pr(),posted=false,reopened=false,live=true,comparison="ahead",initialIssue=issue(),
  failComment=false,files=[{filename:"data/invites.json"}],missingHistoricalSource=false,extraIssues=null,
  openPRs=[],followupComments=[]}={}) {
  const events=[], savedIssue=structuredClone(initialIssue);
  const issueNo=savedIssue.number, prNo=pull.number;
  let accepted=posted;
  async function request(rawUrl,options={}) {
    const url=new URL(rawUrl), method=options.method || "GET";
    if (url.host==="muse.eplus.dev") {
      events.push("live");
      const ready=typeof live==="function"?live(url.pathname):live;
      const target=url.pathname.split("/")[2];
      return {ok:ready,status:ready?200:404,text:async()=>ready?html(target):"404"};
    }
    assert.equal(url.host,"api.github.com");
    assert.match(options.headers.Authorization,/^Bearer /);
    const path=url.pathname.replace("/repos/"+repo+"/","");
    const op=method+" "+path;
    events.push(op);
    let data;
    if(method==="GET" && path==="pulls" && url.searchParams.get("state")==="open") data=openPRs;
    else if(method==="GET" && path==="pulls") data=url.searchParams.get("page")==="1"
      ? [
          ...(missingHistoricalSource ? [pr({
            number:385,title:"data: review JI0B4N invite (issue #384)",
            body:"Prepared from public Issue #384 by @contributor.\nCode: **JI0B4N**. Change: **add**.",
            head:{ref:"auto/issue-384-invite",repo:{full_name:repo}}
          })] : []),
          pull
        ] : [];
    else if(op==="GET issues/384" && missingHistoricalSource) {
      return {ok:false,status:404};
    }
    else if(op==="GET issues/"+issueNo) data=structuredClone(savedIssue);
    else if(extraIssues && op.startsWith("GET issues/") &&
      extraIssues[op.slice("GET issues/".length)]) {
      data=extraIssues[op.slice("GET issues/".length)];
    }
    else if(op==="GET pulls/"+prNo+"/files") data=files;
    else if(op==="GET compare/"+merged+"..."+deployed) data={status:comparison};
    else if(op==="GET issues/"+issueNo+"/comments") data=[
      ...(accepted?[{user:{login:"eplus-bot"},
        body:"<!-- muse-accepted-contribution -->"}]:[]),
      ...(reopened?[{user:{login:"github-actions[bot]"},
        body:"<!-- muse-code-feedback-reopened -->"}]:[]),
      ...(typeof followupComments==="function"?followupComments(accepted):followupComments)
    ];
    else if(op==="POST issues/"+issueNo+"/comments") {
      if(failComment) return {ok:false,status:500,text:async()=>"failure"};
      const body=JSON.parse(options.body).body;
      assert.match(body,/https:\/\/muse.eplus.dev\/codes\/ALFA12\//);
      assert.match(body,/does \*\*not\*\* mean Muse has verified/);
      accepted=true;
      data={id:7};
    } else if(op==="PATCH issues/"+issueNo) {
      assert.equal(accepted,true,"never close Issue before commenting");
      assert.deepEqual(JSON.parse(options.body),{state:"closed",state_reason:"completed"});
      savedIssue.state="closed";data=savedIssue;
    } else throw Error("Unexpected mock request "+op+"?"+url.search);
    return {ok:true,status:200,json:async()=>data};
  }
  return {request,events,issue:savedIssue};
}

test("only merged bot PRs with trusted Issue provenance qualify",()=>{
  assert.deepEqual(acceptedCandidate(pr()),{
    issueNumber:90,kind:"invite",code,prNumber:91,mergeSha:merged
  });
  assert.deepEqual(acceptedCandidate(pr({user:{login:"eplus-bot"}})),{
    issueNumber:90,kind:"invite",code,prNumber:91,mergeSha:merged
  });
  assert.equal(acceptedCandidate(pr({merged_at:null})),null);
  assert.equal(acceptedCandidate(pr({head:{ref:"auto/issue-90-invite",repo:{full_name:"someone/other"}}})),null);
  assert.equal(acceptedCandidate(pr({user:{login:"malicious-user"}})),null);
  assert.equal(acceptedCandidate(pr({base:{ref:"staging"}})),null);
  assert.equal(acceptedCandidate(pr({body:"Closes #90"})),null);
  assert.equal(acceptedCandidate(pr({head:{ref:"feature/issue-90-invite",repo:{full_name:repo}}})),null);
  assert.match(acceptanceComment({code,prNumber:91}),/View ALFA12/);
  assert.match(acceptanceComment({code,prNumber:91}),/does \*\*not\*\* mean Muse has verified/);
  assert.ok(acceptanceComment({code,prNumber:91}).startsWith("<!-- muse-accepted-contribution -->"),"idempotency marker stays first");
  assert.ok(acceptanceComment({code,prNumber:91}).endsWith("[@muse_invite_hub](https://t.me/muse_invite_hub)"),"acceptance comment promotes the alerts channel");
});

test("after deployed merge and live detail verification, comment comes before close",async()=>{
  const m=mock();
  const result=await closeAcceptedIssues({
    request:m.request,token:"test-token",repository:repo,deployedSha:deployed,catalog:[{code}]
  });
  assert.deepEqual(result,{notified:1,closed:1,pending:0,skipped:0});
  const commentIndex=m.events.indexOf("POST issues/90/comments");
  const closeIndex=m.events.indexOf("PATCH issues/90");
  assert.ok(commentIndex>0 && closeIndex>commentIndex);
  assert.ok(m.events.indexOf("live")<commentIndex);
  assert.equal(m.issue.state,"closed");
});

test("#6153: initial invite publication never closes a discussion with an outstanding owner update",async()=>{
  const report={id:8115861901,user:{login:"jimmyQxQ",type:"User",id:85978813},body:"Code: ALFA12\nUpdate type: Owner count\nRemaining invites: 2"};
  const proposal={id:8115868069,user:{login:"github-actions[bot]"},body:"<!-- muse-comment-draft-pr:8115861901 -->\nPrepared [Draft PR #6153](https://github.com/ePlus-DEV/muse-invite-hub/pull/6153)"};
  const pending=pr({number:6153,state:"open",merged_at:null,head:{ref:"auto/comment-90-8115861901-count",repo:{full_name:repo}}});
  for(const extra of [{followupComments:[report,proposal],openPRs:[pending]},
    {followupComments:[report]}, {followupComments:[proposal]}, {openPRs:[pending]},
    {openPRs:[{...pending,user:{login:"hoangsvit"},head:{ref:"fix-owner-count",repo:{full_name:repo}},body:"Original Issue: #90"}]},
    {posted:true,followupComments:[report,proposal],openPRs:[pending]}]){
    const m=mock(extra);
    const result=await closeAcceptedIssues({request:m.request,token:"test-token",deployedSha:deployed,catalog:[{code}]});
    assert.equal(result.closed,0);assert.equal(result.notified,0);assert.equal(m.issue.state,"open");
    assert.ok(!m.events.some(event=>event.startsWith("PATCH issues/90")));
  }
  const racing=mock({followupComments:accepted=>accepted?[report]:[]});
  const result=await closeAcceptedIssues({request:racing.request,token:"test-token",deployedSha:deployed,catalog:[{code}]});
  assert.equal(result.notified,1);assert.equal(result.closed,0);assert.equal(racing.issue.state,"open");
  const unrelated=mock({openPRs:[{...pending,head:{ref:"auto/comment-190-8115861901-count",repo:{full_name:repo}}}]});
  assert.equal((await closeAcceptedIssues({request:unrelated.request,token:"test-token",deployedSha:deployed,catalog:[{code}]})).closed,1);
});

test("deleted original Issue does not prevent closing other published contributions",async()=>{
  const m=mock({missingHistoricalSource:true});
  const result=await closeAcceptedIssues({
    request:m.request,token:"test-token",deployedSha:deployed,catalog:[{code}]
  });
  assert.deepEqual(result,{notified:1,closed:1,pending:0,skipped:1});
  assert.ok(m.events.indexOf("GET issues/384")>=0);
  assert.ok(m.events.indexOf("POST issues/90/comments")>m.events.indexOf("GET issues/384"));
  assert.ok(!m.events.some(event=>event.startsWith("PATCH issues/384")));
});

test("bot-authored new invite PR is accepted after live deployment",async()=>{
  const m=mock({pull:pr({user:{login:"eplus-bot"}})});
  const result=await closeAcceptedIssues({
    request:m.request,token:"test-token",deployedSha:deployed,catalog:[{code}]
  });
  assert.deepEqual(result,{notified:1,closed:1,pending:0,skipped:0});
});

const telegramBody=[
  "### Invite code","","ALFA12","",
  "### Code source","","Telegram (community code shared through bot)","",
  "### Public confirmation or context (optional)","","https://t.me/Metalker","",
  "### Notes (optional)","",
  "Submitted via Telegram by @Metalker. Human review required; public profile is not proof of code ownership, redemption or quota.","",
  "### Contributor checklist","",
  "- [x] I am authorized to share this code publicly; I understand this Issue is public.",
  "- [x] This code is not a password, 2FA code, session token or private credential.",
  "",
  "<!-- muse-telegram-submission:ALFA12 -->"
].join("\n");
const telegramPR=()=>pr({
  user:{login:"eplus-bot"},
  body:"## Automated draft proposal\n"+
    "Prepared from consented Telegram contributor undefined in public Issue #90. "+
    "GitHub Issue author @hoangsvit is the bot credential, not the code owner.\n"+
    "Code: **ALFA12**. Change: **add Telegram source**."
});
const telegramIssue=()=>issue({user:{login:"hoangsvit"},
  created_at:"2026-11-12T00:00:00Z",body:telegramBody});
const telegramRecord=()=>({id:"community-issue-90",code,
  feedbackIssueNumber:90,sourceUrl:"https://t.me/Metalker",status:"unverified",
  addedAt:"2026-11-12"});
const telegramFile=[{filename:"data/invite-records/community-issue-90.json"}];

test("reviewed Telegram PR is accepted with published detail comment and no ownership claim",async()=>{
  assert.deepEqual(acceptedCandidate(telegramPR()),{
    issueNumber:90,kind:"invite",code,telegram:true,prNumber:91,mergeSha:merged
  });
  const m=mock({pull:telegramPR(),initialIssue:telegramIssue(),files:telegramFile});
  const result=await closeAcceptedIssues({
    request:m.request,token:"test-token",deployedSha:deployed,
    catalog:[telegramRecord()]
  });
  assert.deepEqual(result,{notified:1,closed:1,pending:0,skipped:0});
  assert.ok(m.events.indexOf("live")<m.events.indexOf("POST issues/90/comments"));
  assert.ok(m.events.indexOf("POST issues/90/comments")<
    m.events.indexOf("PATCH issues/90"));
});

test("closed reviewed Telegram Issue receives missing detail comment without reopening",async()=>{
  const closed=telegramIssue();
  closed.state="closed";closed.state_reason="completed";
  const m=mock({pull:telegramPR(),initialIssue:closed,files:telegramFile});
  const result=await closeAcceptedIssues({
    request:m.request,token:"test-token",deployedSha:deployed,
    catalog:[telegramRecord()]
  });
  assert.deepEqual(result,{notified:1,closed:0,pending:0,skipped:1});
  assert.ok(m.events.includes("POST issues/90/comments"));
  assert.ok(!m.events.includes("PATCH issues/90"));
  assert.equal(m.issue.state,"closed");
  const duplicate=mock({pull:telegramPR(),initialIssue:closed,files:telegramFile,posted:true});
  const again=await closeAcceptedIssues({
    request:duplicate.request,token:"test-token",deployedSha:deployed,
    catalog:[telegramRecord()]
  });
  assert.equal(again.notified,0);
  assert.equal(duplicate.events.includes("POST issues/90/comments"),false);
});

test("duplicate Telegram Issue is accept-closed once the canonical Issue is closed (#641 shape)",async()=>{
  const canonical=telegramIssue();
  canonical.state="closed";canonical.state_reason="completed";
  const duplicateIssue=issue({number:92,user:{login:"hoangsvit"},
    created_at:"2026-11-12T00:01:00Z",body:telegramBody});
  const duplicatePR=pr({
    number:93,user:{login:"eplus-bot"},
    title:"data: review ALFA12 invite (issue #92)",
    body:"## Automated draft proposal\n"+
      "Prepared from consented Telegram contributor undefined in public Issue #92. "+
      "GitHub Issue author @hoangsvit is the bot credential, not the code owner.\n"+
      "Code: **ALFA12**. Change: **add Telegram source**.",
    head:{ref:"auto/issue-92-invite",repo:{full_name:repo}}
  });
  const m=mock({pull:duplicatePR,initialIssue:duplicateIssue,files:telegramFile,
    extraIssues:{90:canonical}});
  const result=await closeAcceptedIssues({
    request:m.request,token:"test-token",deployedSha:deployed,
    catalog:[telegramRecord()]
  });
  assert.deepEqual(result,{notified:1,closed:1,pending:0,skipped:0});
  assert.ok(m.events.includes("GET issues/90"));
  assert.ok(m.events.indexOf("POST issues/92/comments")<
    m.events.indexOf("PATCH issues/92"));
  assert.equal(m.issue.state,"closed");
  // While the canonical Issue is still open, the duplicate stays pending.
  const openCanonical=telegramIssue();
  const m2=mock({pull:duplicatePR,initialIssue:duplicateIssue,files:telegramFile,
    extraIssues:{90:openCanonical}});
  const pending=await closeAcceptedIssues({
    request:m2.request,token:"test-token",deployedSha:deployed,
    catalog:[telegramRecord()]
  });
  assert.equal(pending.closed,0);
  assert.equal(pending.pending,1);
});

test("Telegram acceptance never bypasses source, consent, merge, deployment or file checks",async()=>{
  const conditions=[
    {config:{initialIssue:telegramIssue(),comparison:"behind"}},
    {config:{initialIssue:telegramIssue(),live:false}},
    {config:{initialIssue:telegramIssue(),files:[{filename:"README.md"}]}},
    {config:{initialIssue:issue({user:{login:"hoangsvit"},body:telegramBody.replace(
      "<!-- muse-telegram-submission:ALFA12 -->","")})}},
    {config:{initialIssue:telegramIssue()},catalog:[{
      ...telegramRecord(),sourceUrl:"https://t.me/SomebodyElse"
    }]}
  ];
  for (const {config,catalog=[telegramRecord()]} of conditions){
    const m=mock({pull:telegramPR(),files:telegramFile,...config});
    const result=await closeAcceptedIssues({request:m.request,token:"test-token",
      deployedSha:deployed,catalog});
    assert.equal(result.notified,0);
    assert.equal(result.closed,0);
    assert.ok(!m.events.includes("POST issues/90/comments"));
    assert.ok(!m.events.includes("PATCH issues/90"));
  }
  assert.equal(acceptedCandidate(pr({
    ...telegramPR(),body:"Prepared from consented Telegram contributor undefined in public Issue #89. "+
    "GitHub Issue author @hoangsvit is the bot credential, not the code owner.\n"+
    "Code: **ALFA12**. Change: **add Telegram source**."
  })),null);
});

test("an already posted acceptance comment is not duplicated on retry",async()=>{
  const m=mock({posted:true});
  const result=await closeAcceptedIssues({
    request:m.request,token:"test-token",deployedSha:deployed,catalog:[{code}]
  });
  assert.deepEqual(result,{notified:0,closed:1,pending:0,skipped:0});
  assert.ok(!m.events.includes("POST issues/90/comments"));
  assert.ok(m.events.includes("PATCH issues/90"));
});

test("new feedback on a previously accepted Issue survives future deployments",async()=>{
  const m=mock({posted:true,reopened:true});
  const result=await closeAcceptedIssues({
    request:m.request,token:"test-token",deployedSha:deployed,catalog:[{code}]
  });
  assert.equal(result.closed,0);
  assert.equal(result.skipped,1);
  assert.ok(!m.events.includes("PATCH issues/90"));
});

test("unpublished, wrong-code, unverified merge, stale site and unrelated file changes never close",async()=>{
  for(const settings of [
    {catalog:[],config:{}},
    {catalog:[{code}],config:{comparison:"behind"}},
    {catalog:[{code}],config:{live:false}},
    {catalog:[{code}],config:{files:[{filename:"README.md"}]}},
    {catalog:[{code}],config:{initialIssue:issue({body:"### Invite code\n\nOTHER1"})}}
  ]) {
    const m=mock(settings.config);
    const result=await closeAcceptedIssues({
      request:m.request,token:"test-token",deployedSha:deployed,catalog:settings.catalog
    });
    assert.equal(result.closed,0);
    assert.equal(result.notified,0);
    assert.equal(result.pending,1);
    assert.ok(!m.events.includes("PATCH issues/90"));
  }
});

test("closed Issues and unmerged PRs are ignored without publishing a comment",async()=>{
  const m=mock({initialIssue:issue({state:"closed"})});
  const result=await closeAcceptedIssues({
    request:m.request,token:"test-token",deployedSha:deployed,catalog:[{code}]
  });
  assert.equal(result.skipped,1);
  assert.equal(result.closed,0);
  const n=mock({pull:pr({merged_at:null})});
  const out=await closeAcceptedIssues({
    request:n.request,token:"test-token",deployedSha:deployed,catalog:[{code}]
  });
  assert.equal(out.closed,0);
  assert.ok(!n.events.some(x=>x.startsWith("GET issues/90")));
});

test("comment API failure does not close accepted Issue",async()=>{
  const m=mock({failComment:true});
  await assert.rejects(closeAcceptedIssues({
    request:m.request,token:"test-token",deployedSha:deployed,catalog:[{code}]
  }),/GitHub API POST issues\/90\/comments/);
  assert.ok(!m.events.includes("PATCH issues/90"));
});

test("refuses write access without the expected repository and deployed SHA",async()=>{
  await assert.rejects(closeAcceptedIssues({token:"test",deployedSha:deployed,repository:"untrusted/repo"}),/Expected trusted/);
  await assert.rejects(closeAcceptedIssues({token:"test",deployedSha:"main"}),/Expected trusted/);
});

test("Share Code form with custom title is accepted after reviewed bot PR and live deployment",async()=>{
  const original=issue({title:"Custom contributor title",
    body:"### Invite code\n\nALFA12\n\n### Code source\n\nGitHub (my own code)\n\n### Contributor checklist\n\n- [X] confirmed"});
  const m=mock({initialIssue:original});
  const result=await closeAcceptedIssues({
    request:m.request,token:"test-token",deployedSha:deployed,catalog:[{code}]
  });
  assert.equal(result.closed,1);
  assert.equal(result.notified,1);
});


test("batch PR reconciles both codes together and waits for every published detail",async()=>{
  const codes=["ALFA12","BRAVO2"];
  const batchPr=pr({
    title:"data: review ALFA12, BRAVO2 invite (issue #90)",
    body:"## Automated draft proposal\nPrepared from public Issue #90 by @contributor.\nCodes: **ALFA12, BRAVO2**. Change: **add 2 codes**."
  });
  const batchIssue=issue({
    body:"### Invite code\n\nALFA12\nBRAVO2\n\n### Code source\n\nGitHub (my own code)"
  });
  const entries=codes.map(value=>({
    id:"community-issue-90-"+value.toLowerCase(),code:value,feedbackIssueNumber:90
  }));
  const files=entries.map(entry=>({filename:"data/invite-records/"+entry.id+".json"}));
  assert.deepEqual(acceptedCandidate(batchPr).codes,codes);
  assert.match(acceptanceComment({code:codes[0],codes,prNumber:91}),/codes\/BRAVO2\//);
  const pending=mock({pull:batchPr,initialIssue:batchIssue,files,
    live:path=>path!=="/codes/BRAVO2/"});
  const notReady=await closeAcceptedIssues({
    request:pending.request,token:"test-token",deployedSha:deployed,catalog:entries
  });
  assert.equal(notReady.closed,0);
  assert.equal(notReady.pending,1);
  assert.ok(!pending.events.includes("POST issues/90/comments"));
  const success=mock({pull:batchPr,initialIssue:batchIssue,files});
  const result=await closeAcceptedIssues({
    request:success.request,token:"test-token",deployedSha:deployed,catalog:entries
  });
  assert.deepEqual(result,{notified:1,closed:1,pending:0,skipped:0});
  assert.ok(success.events.indexOf("PATCH issues/90")>success.events.indexOf("POST issues/90/comments"));
  const missingFile=mock({pull:batchPr,initialIssue:batchIssue,files:files.slice(0,1)});
  const incomplete=await closeAcceptedIssues({
    request:missingFile.request,token:"test-token",deployedSha:deployed,catalog:entries
  });
  assert.equal(incomplete.closed,0);
  assert.equal(incomplete.pending,1);
});


test("transient comment lookup HTTP 502 is retried before a single acceptance write",async()=>{
  const m=mock();
  let attempts=0;
  const request=async (url,options)=>{
    if(options.method==="GET" && new URL(url).pathname.endsWith("/issues/90/comments") && ++attempts===1) {
      return {ok:false,status:502};
    }
    return m.request(url,options);
  };
  const result=await closeAcceptedIssues({request,token:"test-token",deployedSha:deployed,catalog:[{code}]});
  assert.equal(attempts,3); // Failed read, successful retry, fresh pre-close check.
  assert.equal(result.closed,1);
  assert.equal(m.events.filter(e=>e==="POST issues/90/comments").length,1);
});


test("trusted deployed ancestry eliminates compare requests and fails closed",async()=>{
  const containsMerge=parseDeployedAncestry(deployed+"\n"+merged+"\n",deployed);
  assert.equal(containsMerge(merged,deployed),true);
  assert.equal(containsMerge("c".repeat(40),deployed),false);
  assert.throws(()=>parseDeployedAncestry(merged+"\n"+deployed,deployed),/Invalid deployed ancestry/);
  assert.throws(()=>containsMerge(merged,merged),/does not match/);
  const m=mock();
  const result=await closeAcceptedIssues({request:m.request,token:"test-token",deployedSha:deployed,
    catalog:[{code}],containsMerge,openIssueNumbers:new Set([90])});
  assert.equal(result.closed,1);
  assert.ok(!m.events.some(e=>e.startsWith("GET compare/")));
  const missing=mock();
  const pending=await closeAcceptedIssues({request:missing.request,token:"test-token",deployedSha:deployed,
    catalog:[{code}],containsMerge:parseDeployedAncestry(deployed,deployed)});
  assert.equal(pending.pending,1);
  assert.ok(!missing.events.some(e=>/^(POST|PATCH) /.test(e)));
});

test("open Issue inventory avoids reading historical closed GitHub contributions",async()=>{
  const m=mock();
  const result=await closeAcceptedIssues({request:m.request,token:"test-token",deployedSha:deployed,
    catalog:[{code}],openIssueNumbers:new Set()});
  assert.equal(result.skipped,1);
  assert.ok(!m.events.includes("GET issues/90"));
});

const response = data => ({ok:true,status:200,json:async()=>data});
const opts = {token:"test",deployedSha:deployed,catalog:[{code}],containsMerge:sha=>sha===merged};

test("a newer undeployed merge and repeated page boundary do not hide the deployed PR",async()=>{
  const m=mock();
  const newer=pr({number:92,merge_commit_sha:"c".repeat(40),merged_at:"2026-11-13T00:00:00Z"});
  const pages=[];
  const request=async(url,options)=>{
    const {pathname,searchParams}=new URL(url);
    if(!pathname.endsWith("/pulls")) return m.request(url,options);
    if(searchParams.get("state")==="open")return m.request(url,options);
    assert.equal(searchParams.get("sort"),"created");
    assert.equal(searchParams.get("direction"),"asc");
    const page=Number(searchParams.get("page"));
    pages.push(page);
    return response(page===1 ? [...Array(99).fill({}),newer] : [newer,pr()]);
  };
  assert.deepEqual(await closeAcceptedIssues({...opts,request}),{notified:1,closed:1,pending:0,skipped:0});
  assert.deepEqual(pages,[1,2]);
  assert.equal(m.events.filter(x=>x==="POST issues/90/comments").length,1);
});

test("one failed source does not block later Issues and still fails the job",async()=>{
  const m=mock();
  const broken=pr({number:82,title:pr().title.replace("#90","#81"),
    body:pr().body.replace("#90","#81"),head:{...pr().head,ref:"auto/issue-81-invite"}});
  const request=async(url,options)=>{
    const {pathname,searchParams}=new URL(url);
    if(pathname.endsWith("/pulls")&&searchParams.get("state")!=="open") return response([broken,pr()]);
    if(pathname.endsWith("/issues/81")) return {ok:false,status:410};
    return m.request(url,options);
  };
  await assert.rejects(closeAcceptedIssues({...opts,request}),/issues\/81: HTTP 410/);
  assert.equal(m.issue.state,"closed");
});

test("a cleaned-up duplicate requires deployed mapping, merged file, same owner and completed original",async()=>{
  const owner={id:77};
  const old={id:"community-issue-90",code,submittedById:77,feedbackIssueNumber:90};
  const catalog=[{...old,id:"community-issue-80",feedbackIssueNumber:80}];
  const path="data/invite-records/community-issue-90.json";
  for(const condition of ["ok","different owner","bad blob","open original","wrong mapping","reopened","offline","removed","retry"]){
    const canonical=issue({number:80,state:condition==="open original"?"open":"closed",
      state_reason:"completed",user:condition==="different owner"?{id:99}:owner});
    const m=mock({initialIssue:issue({user:owner}),extraIssues:{"80":canonical},
      files:[{filename:path,status:condition==="removed"?"removed":"added"}],
      live:condition!=="offline",reopened:condition==="reopened",posted:condition==="retry"});
    const request=async(url,options)=>{
      if(url.endsWith("/contents/"+path+"?ref="+merged)){
        const row=condition==="bad blob"?{...old,code:"OTHER1"}:old;
        return response({encoding:"base64",content:Buffer.from(JSON.stringify(row)).toString("base64")});
      }
      if(options.method==="POST") {
        const body=JSON.parse(options.body).body;
        assert.match(body,/already published under #80/);
        assert.match(body,/<!-- muse-accepted-contribution -->/);
        m.events.push("duplicate comment");
        return response({id:1});
      }
      if(options.method==="PATCH") {
        assert.ok(condition==="retry"||m.events.includes("duplicate comment"));
        m.events.push("close");
        return response({});
      }
      return m.request(url,options);
    };
    const result=await closeAcceptedIssues({...opts,request,catalog,mapping:{[code]:condition==="wrong mapping"?81:80}});
    assert.equal(result.closed,Number(["ok","retry"].includes(condition)),condition);
    assert.equal(m.events.includes("duplicate comment"),condition==="ok",condition);
    assert.equal(m.events.includes("close"),Boolean(result.closed),condition);
  }
});

function recheckFixture({live=false, inventory=[90], rows=[pr()], reopened=false}={}) {
  const m=mock({live,reopened});
  const log=[], waits=[];
  let scans=0;
  const args={
    ...opts, request:m.request,
    api:async(method,path)=>{
      assert.equal(method,"GET");
      if(path.startsWith("issues?")) return inventory.map(number=>({number}));
      assert.ok(path.startsWith("pulls?"));
      scans++;
      return rows;
    },
    snapshot:async()=>({[code]:90}),
    sleep:async ms=>{ waits.push(ms); },
    report:line=>log.push(line)
  };
  return {args,m,log,waits,scans:()=>scans};
}

test("post-deploy job skips empty inventories and merges outside deployed ancestry",async()=>{
  const empty=recheckFixture({inventory:[]});
  await reconcilePublished(empty.args);
  assert.equal(empty.scans(),0);
  const future=recheckFixture({rows:[pr({merge_commit_sha:"c".repeat(40)})]});
  await reconcilePublished(future.args);
  assert.deepEqual(future.m.events,[]);
  assert.deepEqual(future.waits,[]);
});

test("a stale live page is rechecked once without another full PR sweep",async()=>{
  let visible=false;
  const f=recheckFixture({live:()=>visible});
  const pause=f.args.sleep;
  f.args.sleep=async ms=>{await pause(ms);visible=true;};
  await reconcilePublished(f.args);
  assert.equal(f.scans(),1);
  assert.deepEqual(f.waits,[60000]);
  assert.equal(f.m.issue.state,"closed");
  assert.deepEqual(f.m.events.filter(x=>/^(POST|PATCH)/.test(x)),
    ["POST issues/90/comments","PATCH issues/90"]);
});

test("a closed Issue drops out during the wait and unresolved feedback stays open",async()=>{
  const inventory=[90];
  const f=recheckFixture({inventory});
  f.args.sleep=async()=>{inventory.pop();};
  await reconcilePublished(f.args);
  assert.equal(f.m.events.filter(x=>x==="GET issues/90").length,1);
  const feedback=recheckFixture({live:true,reopened:true});
  await reconcilePublished(feedback.args);
  assert.equal(feedback.m.issue.state,"open");
  assert.deepEqual(feedback.waits,[]);
});

test("a persistent live failure stops after two passes without commenting",async()=>{
  const f=recheckFixture();
  let deferred = false;
  await reconcilePublished({...f.args,onDeferred:()=>{deferred=true;}});
  assert.equal(deferred,true);
  assert.deepEqual(f.waits,[60000]);
  assert.equal(f.m.events.filter(x=>x==="GET issues/90").length,2);
  assert.ok(!f.m.events.some(x=>/^(POST|PATCH)/.test(x)));
});

test("a superseded production map never authorizes writes",async()=>{
  const json=JSON.stringify({[code]:90});
  const hash=createHash("sha256").update(json).digest("hex");
  assert.deepEqual(await liveMapping(hash,async()=>new Response(json)),{[code]:90});
  const f=recheckFixture({live:true});
  f.args.snapshot=()=>liveMapping(hash,async()=>new Response("{}"));
  await assert.rejects(reconcilePublished(f.args),/differs/);
  assert.deepEqual(f.m.events,[]);
  assert.deepEqual(f.waits,[60000]);
});

test("a failed close retries from the existing marker without a second comment",async()=>{
  const f=recheckFixture({live:true});
  const request=f.args.request;
  let attempts=0;
  f.args.request=async(url,options)=>{
    if(options.method==="PATCH" && ++attempts===1) return {ok:false,status:500};
    return request(url,options);
  };
  await reconcilePublished(f.args);
  assert.equal(attempts,2);
  assert.equal(f.m.events.filter(x=>x==="POST issues/90/comments").length,1);
  assert.equal(f.m.issue.state,"closed");
});
test("D1 closed-prs skips verified closed Telegram PRs on repeat runs and uses local file callbacks",async()=>{
  const closedTg=issue({number:88,state:"closed",state_reason:"completed",user:{login:"hoangsvit"},created_at:"2026-11-12T00:00:00Z",body:telegramBody});
  const closedTgPr={...telegramPR(),number:89,title:"data: review ALFA12 invite (issue #88)",
    body:"## Automated draft proposal\nPrepared from consented Telegram contributor undefined in public Issue #88. GitHub Issue author @hoangsvit is the bot credential, not the code owner.\nCode: **ALFA12**. Change: **add Telegram source**.",
    head:{ref:"auto/issue-88-invite",repo:{full_name:repo}}};
  const openOther=issue({number:90,state:"open",title:"[Invite] BRAVO2",body:"### Invite code\n\nBRAVO2\n\n### Code source\n\nGitHub (my own code)"});
  const bravoPr=pr({title:"data: review BRAVO2 invite (issue #90)",body:"## Automated draft proposal\nPrepared from public Issue #90 by @contributor.\nCode: **BRAVO2**. Change: **add**."});
  const d1=new Map();
  const indexClient=async(kind,p)=>{
    if(p.action==="head")return {head:d1.get(kind+":head")??null};
    if(p.action==="put"){d1.set(kind+":"+p.generation+":"+p.index,p.rows);return {ok:true};}
    if(p.action==="chunk")return {rows:d1.get(kind+":"+p.generation+":"+p.index)};
    if(p.action==="commit"){d1.set(kind+":head",{generation:p.generation,count:p.count,since:p.since,fullAt:p.fullAt});return {ok:true};}
    throw Error("unexpected");
  };
  const calls=[];
  const makeRequest=()=>async(raw,options={})=>{
    const u=new URL(raw);
    if(u.host==="muse.eplus.dev")return {ok:true,status:200,text:async()=>html(u.pathname.split("/")[2])};
    const path=u.pathname.replace("/repos/"+repo+"/","");
    calls.push((options.method||"GET")+" "+path);
    if(path==="pulls/89/files")throw Error("should use readPullFiles");
    if(path==="pulls"&&u.searchParams.get("state")==="open")return response([]);
    if(path==="issues/88")return {ok:true,status:200,json:async()=>closedTg};
    if(path==="issues/88/comments")return {ok:true,status:200,json:async()=>[{user:{login:"eplus-bot"},body:"<!-- muse-accepted-contribution -->"}]};
    if(path==="issues/90")return {ok:true,status:200,json:async()=>openOther};
    if(path==="issues/90/comments")return {ok:true,status:200,json:async()=>[]};
    if(path==="pulls/91")return {ok:true,status:200,json:async()=>bravoPr};
    if(options.method==="POST"||options.method==="PATCH"){
      if(path.startsWith("issues/90"))openOther.state="closed";
      return {ok:true,status:200,json:async()=>({id:1})};
    }
    throw Error("Unexpected "+path);
  };
  const shared={
    token:"test",deployedSha:deployed,containsMerge:sha=>sha===merged,
    catalog:[{...telegramRecord(),id:"community-issue-88",feedbackIssueNumber:88},{code:"BRAVO2",feedbackIssueNumber:90}],
    indexClient,snapshot:async()=>({[code]:88,BRAVO2:90}),sleep:async()=>{},report:()=>{},
    readPullFiles:(sha,num)=>num===89?[{filename:"data/invite-records/community-issue-88.json"}]:[{filename:"data/invites.json"}],
    readCommittedFile:()=>null
  };
  await reconcilePublished({
    ...shared,request:makeRequest(),
    api:async(m,p)=>{calls.push(m+" "+p);if(p.startsWith("issues?"))return [{number:90}];if(p.startsWith("pulls?"))return [closedTgPr,bravoPr];return {ok:true,status:200,...closedTgPr};}
  });
  assert.ok(calls.includes("GET issues/88"));
  assert.equal(calls.filter(c=>c==="GET pulls/89/files").length,0);
  assert.equal(calls.filter(c=>c==="GET pulls/89").length,0);
  calls.length=0;
  openOther.state="open";
  await reconcilePublished({
    ...shared,request:makeRequest(),
    api:async(m,p)=>{calls.push(m+" "+p);if(p.startsWith("issues?"))return [{number:90}];if(p.startsWith("pulls?"))return [];if(p==="pulls/91")return bravoPr;throw Error("Unexpected "+p);}
  });
  assert.equal(calls.includes("GET issues/88"),false);
});

test("an edit during live verification prevents both notification and closure",async()=>{
  const m=mock({live:()=>{m.issue.body=m.issue.body.replace("ALFA12","BETA34");return true;}});
  const result=await closeAcceptedIssues({
    request:m.request,token:"test-token",repository:repo,deployedSha:deployed,catalog:[{code}]
  });
  assert.equal(result.closed,0);
  assert.equal(result.notified,0);
  assert.equal(m.issue.state,"open");
});

test("GitHub outage retries GET with bounded backoff and never repeats writes",async()=>{
  const {githubApi}=await import("./close-accepted-issues.mjs");
  const waits=[];
  let calls=0;
  const api=githubApi(async()=>{ calls++; return new Response(null,{status:503}); },
    "test",async ms=>waits.push(ms));
  await assert.rejects(api("GET","issues/1"),/503/);
  assert.equal(calls,5);
  assert.deepEqual(waits.map(ms=>Math.floor(ms/1000)),[1,2,4,8]);
  await assert.rejects(api("POST","issues/1/comments",{}),/503/);
  assert.equal(calls,6);
});

test("creation order spans count and invite jobs, preserving PR freshness and dependencies",()=>{
  const invite=()=>{}, count=()=>{};
  const row=(issueNumber,number,code)=>({candidate:{issueNumber,code,kind:code?"invite":"count"},pr:{number}});
  const selected=[
    ["invite",invite,[row(99,200,"OLD123"),row(40,150,"CAN123"),row(20,130,"CAN123"),row(30,110,"ABC123")]],
    ["count",count,[row(50,190),row(10,185),row(10,101)]]
  ];
  const batches=publicationBatches(selected,new Set([10,20,30,40,50]),{CAN123:40});
  assert.deepEqual(batches.flatMap(([, ,rows])=>rows.map(r=>r.pr.number)),[185,101,110,150,190,130,200]);
  assert.deepEqual(batches.map(([,run])=>run),[count,invite,count,invite,invite]);
});
