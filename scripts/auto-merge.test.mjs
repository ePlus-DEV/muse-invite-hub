import { pendingCorrectionAllowed, planIssueChange, isAutoPublishableNewGithubInvite, isAutoPublishableNewSocialInvite, isAutoPublishableNewTelegramInvite, AUTO_PUBLISH_NEW_INVITE_MARKER, AUTO_PUBLISH_NEW_SOCIAL_INVITE_MARKER, AUTO_PUBLISH_NEW_TELEGRAM_INVITE_MARKER } from "./issue-to-pr.mjs";
import { changedRecord, changedRecords } from "./catalog.mjs";
import test from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import {
  AUTO_MERGE_MAINTAINER, AUTO_MERGE_BLOCK_LABEL,
  getMaintainerAuthorization, ciHasPassed, autoMergeDecision,
  qualifiesForDefaultAutoMerge, AUTO_MERGE_DEFAULT_AUTHOR, AUTO_MERGE_MAX_DOC_FILES, verifyNewGithubInvitePR, verifyNewSocialInvitePR, verifyNewTelegramInvitePR, needsEplusBotReview,
  isTransientMergeError, confirmedMergeAfterError, shouldDispatchPagesRecovery, dispatchBotValidation, updateBranchWithBotToken, awaitMergeability, orderMergeQueue, hasPendingMergeValidation, hasMergeApiReserve, MERGE_CORE_RESERVE, mergeCoreRemaining, mergeThrottleReason, canReuseInviteValidation, staleSyncDecision, sourceIssueAllowsMerge, readMergeSourceIssue
} from "./auto-merge.mjs";

const HEAD="a".repeat(40);
const NEXT="b".repeat(40);
const at="2026-11-14T00:00:00Z";
const after="2026-11-14T00:01:00Z";
const later="2026-11-14T00:02:00Z";

const cmd=(body,user=AUTO_MERGE_MAINTAINER,when=at,id=1)=>({
  id,body,user:{login:user},created_at:when
});
const review=(state="APPROVED",who=AUTO_MERGE_MAINTAINER,sha=HEAD,when=at,id=5)=>({
  id,user:{login:who},state,commit_id:sha,submitted_at:when
});
const run=(sha=HEAD,conclusion="success",event="pull_request",time=at)=>({
  head_sha:sha,status:"completed",conclusion,event,created_at:time,
  name:"Validate website and invite catalog"
});
const pr=(overrides={})=>({
  state:"open",draft:false,mergeable:true,mergeable_state:"clean",
  base:{ref:"main"},head:{sha:HEAD,repo:{full_name:"ePlus-DEV/muse-invite-hub"}},
  labels:[],...overrides
});

test("maintainer approval of exact HEAD authorizes auto-merge, outsiders never can",()=>{
  assert.equal(getMaintainerAuthorization({headSha:HEAD,reviews:[review()]}).authorized,true);
  assert.equal(getMaintainerAuthorization({headSha:HEAD,comments:[cmd("/automerge "+HEAD)]}).authorized,true);
  assert.equal(getMaintainerAuthorization({headSha:HEAD,comments:[cmd("/automerge "+HEAD,"outsider")]}).authorized,false);
  assert.equal(getMaintainerAuthorization({headSha:HEAD,reviews:[review("APPROVED","outsider")]}).authorized,false);
  assert.equal(getMaintainerAuthorization({headSha:HEAD,comments:[cmd("/automerge")]}).authorized,false);
  assert.equal(getMaintainerAuthorization({headSha:HEAD,comments:[cmd("/automerge "+HEAD.slice(0,7))]}).authorized,false);
});

test("new PR head invalidates approval; a prior change request blocks merge",()=>{
  assert.equal(getMaintainerAuthorization({headSha:NEXT,reviews:[review()]}).authorized,false);
  assert.equal(getMaintainerAuthorization({headSha:NEXT,comments:[cmd("/automerge "+HEAD)]}).authorized,false);
  assert.equal(getMaintainerAuthorization({headSha:HEAD,reviews:[
    review(),review("CHANGES_REQUESTED","other-reviewer",HEAD,after,6)
  ]}).authorized,false);
  assert.equal(getMaintainerAuthorization({headSha:HEAD,reviews:[
    review("CHANGES_REQUESTED","other-reviewer",HEAD,at,6),
    review("APPROVED","other-reviewer",HEAD,after,7),
    review("APPROVED",AUTO_MERGE_MAINTAINER,HEAD,after,8)
  ]}).authorized,true);
});

test("maintainer cancellation revokes previous approval, newer authorization restores it",()=>{
  const initial=cmd("/automerge "+HEAD,AUTO_MERGE_MAINTAINER,at,1);
  const stop=cmd("/automerge off",AUTO_MERGE_MAINTAINER,after,2);
  const again=cmd("/automerge "+HEAD,AUTO_MERGE_MAINTAINER,later,3);
  assert.equal(getMaintainerAuthorization({headSha:HEAD,comments:[initial,stop]}).authorized,false);
  assert.equal(getMaintainerAuthorization({headSha:HEAD,comments:[stop,initial]}).authorized,false);
  assert.equal(getMaintainerAuthorization({headSha:HEAD,comments:[initial,stop,again]}).authorized,true);
  assert.equal(getMaintainerAuthorization({headSha:HEAD,reviews:[review()],comments:[stop]}).authorized,false);
  assert.equal(getMaintainerAuthorization({headSha:HEAD,reviews:[review("APPROVED",AUTO_MERGE_MAINTAINER,HEAD,later)],comments:[stop]}).authorized,true);
});

test("current-head full validation must succeed, fail and action_required never pass",()=>{
  assert.equal(ciHasPassed({headSha:HEAD,runs:[run()]}),true);
  assert.equal(ciHasPassed({headSha:HEAD,runs:[run(NEXT)]}),false);
  assert.equal(ciHasPassed({headSha:HEAD,runs:[run(HEAD,"failure")]}),false);
  assert.equal(ciHasPassed({headSha:HEAD,runs:[run(HEAD,"action_required")]}),false);
  assert.equal(ciHasPassed({headSha:HEAD,runs:[run(HEAD,"success","workflow_dispatch")]}),true);
  assert.equal(ciHasPassed({headSha:HEAD,runs:[run(HEAD,"success","push")]}),false);
  assert.equal(ciHasPassed({headSha:HEAD,runs:[
    run(HEAD,"success","workflow_dispatch",at),
    run(HEAD,"failure","pull_request",after)
  ]}),false);
  assert.equal(ciHasPassed({headSha:HEAD,runs:[
    run(HEAD,"action_required","pull_request",later),
    run(HEAD,"success","workflow_dispatch",after)
  ]}),true);
  assert.equal(ciHasPassed({headSha:HEAD,runs:[
    run(HEAD,"success","workflow_dispatch",at),
    {...run(HEAD,"success","pull_request",after),status:"in_progress",conclusion:null}
  ]}),false);
});

test("never merge drafts, forks, stale branches or blocked PRs",()=>{
  const reviews=[review()],runs=[run()];
  const eligible=autoMergeDecision({pr:pr(),reviews,runs});
  assert.deepEqual(eligible,{eligible:true,sha:HEAD,method:"review"});
  for(const variant of [
    {draft:true},
    {state:"closed"},
    {mergeable:false},
    {mergeable_state:"dirty"},
    {mergeable_state:"behind"},
    {base:{ref:"staging"}},
    {head:{sha:HEAD,repo:{full_name:"someone-else/fork"}}},
    {labels:[{name:AUTO_MERGE_BLOCK_LABEL}]}
  ]){
    const result=autoMergeDecision({pr:pr(variant),reviews,runs});
    assert.equal(result.eligible,false,JSON.stringify(variant));
  }
});

test("new, unreviewed invite Draft PRs stay unmerged even with passing CI",()=>{
  assert.equal(autoMergeDecision({pr:pr({draft:true}),runs:[run()]}).eligible,false);
  assert.equal(autoMergeDecision({pr:pr(),runs:[run()]}).eligible,false);
  assert.equal(autoMergeDecision({pr:pr(),reviews:[review()],runs:[]}).eligible,false);
  assert.equal(autoMergeDecision({pr:pr(),comments:[cmd("/automerge "+HEAD)],runs:[run()]}).eligible,true);
});


const maintainerDocs=(overrides={}) => pr({
  user:{login:AUTO_MERGE_DEFAULT_AUTHOR},
  changed_files:1,
  ...overrides
});
const mdFile=(filename="README.md",status="modified")=>({filename,status});

test("trusted maintainer docs-only PRs are default-on after green CI",()=>{
  assert.equal(qualifiesForDefaultAutoMerge(maintainerDocs(),[mdFile()]),true);
  assert.deepEqual(autoMergeDecision({
    pr:maintainerDocs(),
    files:[mdFile()],runs:[run()]
  }),{eligible:true,sha:HEAD,method:"default-safe-docs"});
  assert.equal(autoMergeDecision({
    pr:maintainerDocs({changed_files:3}),
    files:[mdFile("README.md"),mdFile("CONTRIBUTING.md"),mdFile("docs/operations/notes.md")],
    runs:[run()]
  }).method,"default-safe-docs");
});

test("default docs policy never covers community submissions or executable changes",()=>{
  const safe=[mdFile("README.md")];
  assert.equal(qualifiesForDefaultAutoMerge(
    maintainerDocs({user:{login:"github-actions[bot]"}}),safe),false);
  assert.equal(qualifiesForDefaultAutoMerge(
    maintainerDocs({user:{login:"another-collaborator"}}),safe),false);
  for (const unsafe of [
    "data/invite-records/community-issue-113.json","assets/app.js",
    ".github/workflows/validate.yml","AGENTS.md","package.json",
    "scripts/issue-to-pr.mjs","docs/start.html","docs/../README.md",
    "docs/hidden.yaml","README.md/evil","CODEOWNERS",
    ".github/ISSUE_TEMPLATE/share-code.yml"
  ]) {
    const mixed=maintainerDocs({changed_files:2});
    assert.equal(qualifiesForDefaultAutoMerge(
      mixed,[mdFile("README.md"),mdFile(unsafe)]),false,unsafe);
  }
  assert.equal(qualifiesForDefaultAutoMerge(
    maintainerDocs({changed_files:2}),[mdFile("README.md")]),false);
  assert.equal(qualifiesForDefaultAutoMerge(
    maintainerDocs({changed_files:0}),[]),false);
  assert.equal(qualifiesForDefaultAutoMerge(
    maintainerDocs({changed_files:AUTO_MERGE_MAX_DOC_FILES+1}),
    Array.from({length:AUTO_MERGE_MAX_DOC_FILES+1},()=>mdFile())),false);
  assert.equal(qualifiesForDefaultAutoMerge(
    maintainerDocs(),[mdFile("README.md","removed")]),false);
  assert.equal(qualifiesForDefaultAutoMerge(
    maintainerDocs(),[{...mdFile(),previous_filename:"old.md"}]),false);
  assert.equal(autoMergeDecision({
    pr:pr({user:{login:"someone-else"},changed_files:1}),
    files:safe,runs:[run()]
  }).eligible,false);
});

test("draft, do-not-merge, CI failure, and reviewer objections block safe docs",()=>{
  const files=[mdFile()];
  for (const props of [{draft:true},{labels:[{name:"do-not-merge"}]},
                      {mergeable:false},{mergeable_state:"behind"}]) {
    assert.equal(autoMergeDecision({
      pr:maintainerDocs(props),files,runs:[run()]
    }).eligible,false);
  }
  assert.equal(autoMergeDecision({
    pr:maintainerDocs(),files,runs:[run(HEAD,"failure")]
  }).eligible,false);
  assert.equal(autoMergeDecision({
    pr:maintainerDocs(),files,reviews:[review("CHANGES_REQUESTED","reviewer")],runs:[run()]
  }).eligible,false);
  assert.equal(autoMergeDecision({
    pr:maintainerDocs(),files,
    comments:[cmd("/automerge off")],runs:[run()]
  }).eligible,false);
  assert.equal(autoMergeDecision({
    pr:maintainerDocs(),files,
    comments:[cmd("/automerge off",AUTO_MERGE_MAINTAINER,at,1),
              cmd("/automerge "+HEAD,AUTO_MERGE_MAINTAINER,after,2)],
    runs:[run()]
  }).eligible,true);
});


const existingCatalog=[{
  id:"eplus-owner-dpnihh",code:"DPNIHH",status:"unverified",
  addedAt:"2026-11-10",submittedBy:"hoangsvit",
  featured:true,ownerConfirmed:true
}];

const newCodeIssue=(codes="PNSMZZ",source="GitHub (my own code)")=>({
  number:230,title:"[Invite] sample",state:"open",
  user:{login:"real-contributor",id:12345,type:"User"},
  created_at:"2026-11-14T09:00:00Z",
  updated_at:"2026-11-15T10:00:00Z", // bot comments do not change addedAt
  body:[
    "### Invite code","",codes,"",
    "### Code source","",source,"",
    "### Public confirmation or context (optional)","","_No response_","",
    "### Contributor checklist","",
    "- [x] I own this public code or am reporting a code explicitly shared publicly at the source URL above; this issue is public.",
    "- [x] This code is not a password, 2FA code, session token or private credential."
  ].join("\n")
});

function botProposal(issue=newCodeIssue(),catalog=existingCatalog){
  const plan=planIssueChange(issue,catalog);
  if(plan.outcome !== "proposal") throw Error("Expected proposal");
  const codes=plan.codes || [plan.code];
  const records=codes.length===1
    ? [changedRecord(catalog,plan.data,codes[0])]
    : changedRecords(catalog,plan.data,codes);
  const files=records.map(r=>({filename:r.path,status:"added"}));
  const fileContents=Object.fromEntries(records.map(r=>[r.path,r.content]));
  const botPr=pr({
    user:{login:"github-actions[bot]"},
    head:{sha:HEAD,ref:"auto/issue-"+issue.number+"-invite",
      repo:{full_name:"ePlus-DEV/muse-invite-hub"}},
    title:"data: review "+codes.join(", ")+" invite (issue #"+issue.number+")",
    body:AUTO_PUBLISH_NEW_INVITE_MARKER,
    changed_files:records.length
  });
  return {issue,files,fileContents,pr:botPr,catalog};
}

test("new GitHub-owned Issue can auto-publish only as unverified",()=>{
  const data=botProposal();
  const p=planIssueChange(data.issue,data.catalog);
  assert.equal(isAutoPublishableNewGithubInvite(data.issue,p),true);
  assert.equal(p.data.find(i=>i.code==="PNSMZZ").status,"unverified");
  assert.equal(p.data.find(i=>i.code==="PNSMZZ").addedAt,"2026-11-14");
  assert.equal(verifyNewGithubInvitePR(data),true);
  const d=autoMergeDecision({
    pr:data.pr,files:data.files,newInviteEligible:verifyNewGithubInvitePR(data),
    runs:[run()]
  });
  assert.deepEqual(d,{eligible:true,sha:HEAD,method:"verified-new-github-invite"});
  assert.equal(autoMergeDecision({pr:data.pr,files:data.files,runs:[run()]}).eligible,false);
});

test("one Issue may auto-publish independently validated multiple new codes",()=>{
  const data=botProposal(newCodeIssue("ABC123, DEF456, 11ZKLM"));
  assert.equal(data.files.length,3);
  assert.equal(verifyNewGithubInvitePR(data),true);
  assert.equal(autoMergeDecision({
    pr:data.pr,files:data.files,newInviteEligible:true,runs:[run()]
  }).method,"verified-new-github-invite");
});

test("existing, social or edited Issues cannot trigger auto-publish",()=>{
  const sample=botProposal();
  assert.equal(verifyNewGithubInvitePR({...sample,issue:{...sample.issue,body:sample.issue.body.replaceAll("[x]","[ ]")}}),true);
  const d=botProposal();
  const cases=[
    {...d.issue,body:d.issue.body.replace("GitHub (my own code)","Threads (public code I found)")},
    {...d.issue,body:d.issue.body.replace("PNSMZZ","NEW777")},
    {...d.issue,state:"closed"},
    {...d.issue,number:234}
  ];
  for(const issue of cases){
    assert.equal(verifyNewGithubInvitePR({...d,issue}),false);
  }
  const duplicate=[...existingCatalog,{
    id:"already-there",code:"PNSMZZ",status:"unverified",
    addedAt:"2026-11-10",submittedBy:"someone"
  }];
  assert.equal(verifyNewGithubInvitePR({...d,catalog:duplicate}),false);
});

test("bot-authored new Issue PR uses full trusted gate without self-review",()=>{
  const data=botProposal();
  const authored={...data.pr,user:{login:"eplus-bot"}};
  const checked={...data,pr:authored};
  assert.equal(verifyNewGithubInvitePR(checked),true);
  const decision=autoMergeDecision({
    pr:authored,files:data.files,newInviteEligible:verifyNewGithubInvitePR(checked),
    runs:[run()]
  });
  assert.equal(decision.eligible,true);
  assert.equal(decision.method,"verified-new-github-invite");
  assert.equal(needsEplusBotReview({
    pr:authored,files:data.files,newInviteEligible:true,runs:[run()]
  }).required,false,"eplus-bot cannot approve a PR authored by eplus-bot");
  const fake={...authored,user:{login:"outsider"}};
  assert.equal(verifyNewGithubInvitePR({...checked,pr:fake}),false);
});

test("untrusted PR metadata and modified records cannot spoof automated bot source",()=>{
  const d=botProposal();
  const broken=[
    {pr:{...d.pr,user:{login:"attacker"}}},
    {pr:{...d.pr,body:"no trusted marker"}},
    {pr:{...d.pr,head:{...d.pr.head,ref:"not-the-bot-branch"}}},
    {pr:{...d.pr,title:"data: review another invite (issue #230)"}},
    {pr:{...d.pr,changed_files:2}},
    {files:[{...d.files[0],status:"modified"}]},
    {files:[...d.files,{filename:".github/workflows/hijack.yml",status:"added"}]},
    {fileContents:{[d.files[0].filename]:d.fileContents[d.files[0].filename].replace('"status": "unverified"','"status": "reported-working"')}},
    {fileContents:{[d.files[0].filename]:d.fileContents[d.files[0].filename].replace('"submittedBy": "real-contributor"','"submittedBy": "attacker"')}}
  ];
  for(const changes of broken) {
    assert.equal(verifyNewGithubInvitePR({...d,...changes}),false,JSON.stringify(changes).slice(0,100));
  }
});

test("unverified auto-publish still obeys all global stop conditions",()=>{
  const d=botProposal();
  for(const p of [
    {...d.pr,draft:true},
    {...d.pr,mergeable:false},
    {...d.pr,labels:[{name:"do-not-merge"}]},
    {...d.pr,mergeable_state:"behind"}
  ]){
    assert.equal(autoMergeDecision({pr:p,files:d.files,newInviteEligible:true,runs:[run()]}).eligible,false);
  }
  assert.equal(autoMergeDecision({
    pr:d.pr,files:d.files,newInviteEligible:true,runs:[run(HEAD,"failure")]
  }).eligible,false);
  assert.equal(autoMergeDecision({
    pr:d.pr,files:d.files,newInviteEligible:true,runs:[run()],
    reviews:[review("CHANGES_REQUESTED","another-reviewer")]
  }).eligible,false);
  assert.equal(autoMergeDecision({
    pr:d.pr,files:d.files,newInviteEligible:true,runs:[run()],
    comments:[cmd("/automerge off")]
  }).eligible,false);
});

test("ePlus Bot is a workflow name, not a separate App or a forged approval",()=>{
  const verified=botProposal();
  assert.deepEqual(autoMergeDecision({
    pr:{...verified.pr,mergeable_state:"unstable"},
    files:verified.files,newInviteEligible:verifyNewGithubInvitePR(verified),
    runs:[run()]
  }),{eligible:true,sha:HEAD,method:"verified-new-github-invite"});
  const unverified={...verified.pr,mergeable_state:"unstable"};
  assert.equal(autoMergeDecision({
    pr:unverified,files:verified.files,runs:[run()]
  }).eligible,false,"unstable status never bypasses independent Issue verification");
  const arbitrary=pr({mergeable_state:"unstable",user:{login:"hoangsvit"},changed_files:1});
  assert.equal(autoMergeDecision({
    pr:arbitrary,files:[mdFile("README.md")],runs:[run()]
  }).eligible,false,"docs must still be clean, even if otherwise default-safe");
  assert.equal(autoMergeDecision({
    pr:{...verified.pr,mergeable_state:"dirty"},
    files:verified.files,newInviteEligible:true,runs:[run()]
  }).eligible,false);
  assert.equal(autoMergeDecision({
    pr:{...verified.pr,mergeable_state:"unstable"},files:verified.files,
    newInviteEligible:true,runs:[run()],
    comments:[cmd("/automerge off")]
  }).eligible,false);
  assert.equal(autoMergeDecision({
    pr:{...verified.pr,mergeable_state:"unstable"},files:verified.files,
    newInviteEligible:true,runs:[run(HEAD,"failure")]
  }).eligible,false);
});


test("real eplus-bot only reviews verified new GitHub invite PR head",()=>{
  const data=botProposal();
  const eligible={pr:{...data.pr,mergeable_state:"unstable"},
    files:data.files,newInviteEligible:verifyNewGithubInvitePR(data),runs:[run()]};
  assert.deepEqual(needsEplusBotReview(eligible),{required:true,sha:HEAD});
  assert.equal(needsEplusBotReview({...eligible,
    reviews:[review("APPROVED","eplus-bot",HEAD)]}).required,false);
  assert.equal(needsEplusBotReview({...eligible,
    reviews:[review("APPROVED","eplus-bot",NEXT)]}).required,true);
  assert.equal(needsEplusBotReview({...eligible,
    reviews:[review("CHANGES_REQUESTED","reviewer")]}).required,false);
  for(const changes of [
    {newInviteEligible:false},
    {runs:[run(HEAD,"failure")]},
    {pr:{...data.pr,draft:true}},
    {pr:{...data.pr,user:{login:"eplus-bot"}}},
    {pr:{...data.pr,mergeable_state:"dirty"}},
    {pr:{...data.pr,labels:[{name:"do-not-merge"}]}}
  ]) assert.equal(needsEplusBotReview({...eligible,...changes}).required,false,
    JSON.stringify(changes));
  assert.equal(needsEplusBotReview({...eligible,
    comments:[cmd("/automerge off")]}).required,false);
  assert.equal(needsEplusBotReview({
    pr:pr({user:{login:"developer"},changed_files:1}),
    files:[mdFile("scripts/main.mjs")],
    newInviteEligible:false,runs:[run()]
  }).required,false,"passing CI never auto-approves arbitrary code PRs");
});


test("actual eplus-bot credential and exact-head review are wired safely",()=>{
  const workflow=readFileSync(new URL("../.github/workflows/auto-merge.yml",import.meta.url),"utf8");
  const manual=readFileSync(new URL("../.github/workflows/eplus-bot-review-command.yml",import.meta.url),"utf8");
  assert.match(workflow,/EPLUS_BOT_TOKEN: \$\{\{ secrets\.EPLUS_BOT_TOKEN \}\}/);
  const proposer=readFileSync(new URL("../.github/workflows/issue-to-pr.yml",import.meta.url),"utf8");
  assert.match(proposer,/GH_TOKEN: \$\{\{ secrets\.EPLUS_BOT_TOKEN \}\}/);
  assert.match(proposer,/gh api user --jq \.login/);
  assert.doesNotMatch(proposer,/GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.match(workflow,/identity\.json\(\)\)\.login!=="eplus-bot"/);
  assert.match(workflow,/event:"APPROVE",commit_id:decision\.sha/);
  assert.match(workflow,/reviewGate\.required/);
  assert.match(workflow,/sourceIssueUpdatedAt/);
  assert.doesNotMatch(workflow,/EPLUS_REVIEW_BOT_CLIENT_ID|EPLUS_REVIEW_BOT_PRIVATE_KEY/);
  assert.match(manual,/github\.event\.comment\.body == '@eplus-bot review'/);
  assert.match(manual,/test "\$AUTHOR" != "eplus-bot"/);
  assert.match(manual,/\.head\.sha == \$sha/);
  assert.match(manual,/\.status == "completed" and \.conclusion == "success"/);
  assert.match(manual,/secrets\.EPLUS_BOT_TOKEN/);
  assert.doesNotMatch(manual,/actions\/checkout/);
});


test("eplus-bot CI dispatch prepares validation for the next hourly merge slot",async()=>{
  const workflow=readFileSync(new URL("../.github/workflows/auto-merge.yml",import.meta.url),"utf8");
  assert.match(workflow,/await dispatchBotValidation\(/);
  assert.match(workflow,/workflow_run:/);
  assert.match(workflow,/cron: "8,18,28,38,48,58 \* \* \* \*"/);
  assert.match(workflow,/workflow_id:"validate\.yml"/,
    "retain a safe GITHUB_TOKEN fallback for validation");

  const calls=[];
  const request=async(url,opts)=>{
    calls.push({url,opts});
    if(url==="https://api.github.com/user")return {
      ok:true,json:async()=>({login:"eplus-bot"})
    };
    return {status:204};
  };
  await dispatchBotValidation({
    branch:"auto/issue-265-invite",token:"FAKE_TOKEN",request
  });
  assert.equal(calls.length,2);
  assert.equal(calls[0].opts.headers.Authorization,"Bearer FAKE_TOKEN");
  assert.equal(calls[1].url,"https://api.github.com/repos/ePlus-DEV/muse-invite-hub/actions/workflows/validate.yml/dispatches");
  assert.equal(calls[1].opts.method,"POST");
  assert.deepEqual(JSON.parse(calls[1].opts.body),{ref:"auto/issue-265-invite"});

  for(const branch of ["main","fix/unrelated","auto/issue-265-feedback","auto/issue-0-invite"]){
    await assert.rejects(dispatchBotValidation({branch,token:"FAKE_TOKEN",request}),/trusted repo/);
  }
  await assert.rejects(dispatchBotValidation({
    repository:"someone/else",branch:"auto/issue-265-invite",token:"FAKE_TOKEN",request
  }),/trusted repo/);
  await assert.rejects(dispatchBotValidation({
    branch:"auto/issue-265-invite",token:"",request
  }),/trusted repo/);
  assert.equal(calls.length,2,"invalid inputs never contact GitHub");

  const wrongBot=async()=>({ok:true,json:async()=>({login:"not-the-bot"})});
  await assert.rejects(dispatchBotValidation({
    branch:"auto/issue-265-invite",token:"FAKE_TOKEN",request:wrongBot
  }),/authenticated eplus-bot/);
  let attempts=0;
  const failure=async(url)=>{
    attempts++;
    if(url.endsWith("/user"))return {ok:true,json:async()=>({login:"eplus-bot"})};
    return {status:503};
  };
  await assert.rejects(dispatchBotValidation({
    branch:"auto/issue-265-invite",token:"FAKE_TOKEN",request:failure
  }),/HTTP 503/);
  assert.equal(attempts,2);
});

test("eplus-bot branch update keeps validation out of Action required",async()=>{
  const workflow=readFileSync(new URL("../.github/workflows/auto-merge.yml",import.meta.url),"utf8");
  assert.match(workflow,/await updateBranchWithBotToken\(/);
  assert.match(workflow,/falling back to GITHUB_TOKEN/);

  const calls=[];
  const request=async(url,opts)=>{
    calls.push({url,opts});
    if(url==="https://api.github.com/user")return {
      ok:true,json:async()=>({login:"eplus-bot"})
    };
    return {status:202};
  };
  await updateBranchWithBotToken({
    pullNumber:942,expectedHeadSha:HEAD,token:"FAKE_TOKEN",request
  });
  assert.equal(calls.length,2);
  assert.equal(calls[0].opts.headers.Authorization,"Bearer FAKE_TOKEN");
  assert.equal(calls[1].url,"https://api.github.com/repos/ePlus-DEV/muse-invite-hub/pulls/942/update-branch");
  assert.equal(calls[1].opts.method,"PUT");
  assert.deepEqual(JSON.parse(calls[1].opts.body),{expected_head_sha:HEAD});

  for(const bad of [
    {pullNumber:0,expectedHeadSha:HEAD,token:"FAKE_TOKEN"},
    {pullNumber:942,expectedHeadSha:"abc",token:"FAKE_TOKEN"},
    {pullNumber:942,expectedHeadSha:HEAD,token:""},
    {repository:"someone/else",pullNumber:942,expectedHeadSha:HEAD,token:"FAKE_TOKEN"}
  ]){
    await assert.rejects(updateBranchWithBotToken({...bad,request}),/trusted repo/);
  }
  assert.equal(calls.length,2,"invalid inputs never contact GitHub");

  const wrongBot=async()=>({ok:true,json:async()=>({login:"not-the-bot"})});
  await assert.rejects(updateBranchWithBotToken({
    pullNumber:942,expectedHeadSha:HEAD,token:"FAKE_TOKEN",request:wrongBot
  }),/authenticated eplus-bot/);
  const failure=async(url)=>{
    if(url.endsWith("/user"))return {ok:true,json:async()=>({login:"eplus-bot"})};
    return {status:422};
  };
  await assert.rejects(updateBranchWithBotToken({
    pullNumber:942,expectedHeadSha:HEAD,token:"FAKE_TOKEN",request:failure
  }),/HTTP 422/);
});

test("strict social new-code PR verifier keeps attribution unverified but permits publication",()=>{
  const issue=newCodeIssue("BM69LI","X (Twitter) (public code I found)");
  issue.body=issue.body.replace("### Public confirmation or context (optional)",
    "### Social post or profile URL (required for Threads, X or Facebook)\n\n"+
    "https://x.com/xiyaodao/status/2121891507309314522\n\n"+
    "### Public confirmation or context (optional)");
  const data=botProposal(issue);
  data.pr.body=AUTO_PUBLISH_NEW_SOCIAL_INVITE_MARKER;
  data.pr.user={login:"eplus-bot"};
  assert.equal(isAutoPublishableNewSocialInvite(issue,planIssueChange(issue,existingCatalog)),true);
  assert.equal(verifyNewSocialInvitePR(data),true);
  assert.equal(verifyNewGithubInvitePR(data),false);
  assert.equal(needsEplusBotReview({...data,newInviteEligible:true,runs:[run()]}).required,false);
  assert.equal(autoMergeDecision({
    pr:data.pr,files:data.files,newInviteEligible:verifyNewSocialInvitePR(data),runs:[run()]
  }).eligible,true);
  const tampered={...data,fileContents:{...data.fileContents,
    [data.files[0].filename]:data.fileContents[data.files[0].filename].replace(
      '"status": "unverified"','"status": "reported-working"')}};
  assert.equal(verifyNewSocialInvitePR(tampered),false);
  const spoof={...data,pr:{...data.pr,body:AUTO_PUBLISH_NEW_INVITE_MARKER}};
  assert.equal(verifyNewSocialInvitePR(spoof),false);
  const foreign={...data,issue:{...issue,
    body:issue.body.replace("x.com/xiyaodao/status/2121891507309314522","x.com/other/status/2121891507309314522")}};
  assert.equal(verifyNewSocialInvitePR(foreign),false);
  assert.equal(autoMergeDecision({pr:data.pr,files:data.files,
    newInviteEligible:true,runs:[run(HEAD,"failure")]}).eligible,false);
});

test("Telegram new-code PR uses trusted independent auto-merge without claiming GitHub ownership",()=>{
  const telegramIssue={...newCodeIssue("TG1234","Telegram (community code shared through bot)"),
    title:"[Invite] TG1234",user:{login:"hoangsvit",id:11882322}};
  telegramIssue.body=[
    "### Invite code","","TG1234","",
    "### Code source","","Telegram (community code shared through bot)","",
    "### Social post or profile URL (required for Threads, X or Facebook)","","_No response_","",
    "### Public confirmation or context (optional)","","https://t.me/alice_dev","",
    "### Remaining invites (optional; self-reported)","","_No response_","",
    "### Notes (optional)","","Submitted via Telegram by @alice_dev. Community report; public profile is not proof of code ownership, redemption or quota.","",
    "### Contributor checklist","",
    "- [x] I am authorized to share this code publicly; I understand this Issue is public.",
    "- [x] This code is not a password, 2FA code, session token or private credential.","",
    "<!-- muse-telegram-submission:TG1234 -->"
  ].join("\n");
  const data=botProposal(telegramIssue);
  data.pr.user={login:"eplus-bot"};
  data.pr.body=AUTO_PUBLISH_NEW_TELEGRAM_INVITE_MARKER+"\n"+
    "Prepared from consented Telegram contributor @alice_dev in public Issue #230. "+
    "GitHub Issue author @hoangsvit is the bot credential, not the code owner.";
  const proposal=planIssueChange(telegramIssue,existingCatalog);
  assert.equal(isAutoPublishableNewTelegramInvite(telegramIssue,proposal),true);
  assert.equal(verifyNewTelegramInvitePR(data),true);
  assert.equal(verifyNewGithubInvitePR(data),false);
  assert.equal(verifyNewSocialInvitePR(data),false);
  const entry=proposal.data.find(x=>x.code==="TG1234");
  assert.equal(entry.status,"unverified");
  assert.equal(entry.sourceUrl,"https://t.me/alice_dev");
  assert.equal(entry.submittedBy,undefined);
  assert.equal(entry.ownerConfirmed,undefined);
  assert.equal(entry.reportedRemaining,undefined);
  const decision=autoMergeDecision({pr:data.pr,files:data.files,
    newInviteEligible:verifyNewTelegramInvitePR(data),runs:[run()]});
  assert.equal(decision.eligible,true);
  assert.equal(decision.method,"verified-new-telegram-invite");
  assert.equal(needsEplusBotReview({...data,newInviteEligible:true,runs:[run()]}).required,false);
  const alteredIssue=change=>({...telegramIssue,body:change(telegramIssue.body)});
  for(const change of [
    body=>body.replace("t.me/alice_dev","t.me/mallory"),
    body=>body.replace("@alice_dev","@mallory"),
    body=>body.replace("<!-- muse-telegram-submission:TG1234 -->",""),
    body=>body.replace("- [x] This code is not a password","- [ ] This code is not a password"),
    body=>body.replace("_No response_\n\n### Notes","10\n\n### Notes")
  ]){
    assert.equal(verifyNewTelegramInvitePR({...data,issue:alteredIssue(change)}),false);
  }
  for(const tampered of [
    {issue:{...telegramIssue,user:{login:"stranger"}}},
    {pr:{...data.pr,user:{login:"untrusted"}}},
    {pr:{...data.pr,body:AUTO_PUBLISH_NEW_SOCIAL_INVITE_MARKER}},
    {pr:{...data.pr,changed_files:2}},
    {files:[{...data.files[0],status:"modified"}]},
    {fileContents:{...data.fileContents,[data.files[0].filename]:
      data.fileContents[data.files[0].filename].replace('"status": "unverified"','"status": "reported-working"')}}
  ]){
    assert.equal(verifyNewTelegramInvitePR({...data,...tampered}),false);
  }
  const duplicate=[...existingCatalog,entry];
  assert.equal(verifyNewTelegramInvitePR({...data,catalog:duplicate}),false);
  assert.equal(autoMergeDecision({pr:data.pr,files:data.files,
    newInviteEligible:true,runs:[run(HEAD,"failure")]}).eligible,false);
  assert.equal(autoMergeDecision({pr:{...data.pr,draft:true},files:data.files,
    newInviteEligible:true,runs:[run()]}).eligible,false);
  assert.equal(autoMergeDecision({pr:{...data.pr,labels:[{name:"do-not-merge"}]},
    files:data.files,newInviteEligible:true,runs:[run()]}).eligible,false);
});

test("transient GitHub merge 502 requires confirmed server-side merge before dispatch",()=>{
  for (const status of [500,502,503,504]) assert.equal(isTransientMergeError(status),true);
  for (const status of [403,405,409,422,null]) assert.equal(isTransientMergeError(status),false);
  const merged={merged:true,head:{sha:HEAD},base:{ref:"main"},merge_commit_sha:NEXT};
  assert.equal(confirmedMergeAfterError(merged,HEAD),true);
  assert.equal(confirmedMergeAfterError({...merged,merged:false},HEAD),false);
  assert.equal(confirmedMergeAfterError({...merged,head:{sha:NEXT}},HEAD),false);
  assert.equal(confirmedMergeAfterError({...merged,base:{ref:"staging"}},HEAD),false);
  assert.equal(confirmedMergeAfterError({...merged,merge_commit_sha:null},HEAD),false);
});

test("scheduled Pages recovery dispatches only when main lacks a recent or successful deploy",()=>{
  const now=Date.parse("2026-11-16T18:00:00Z");
  const old="2026-11-16T17:45:00Z", recent="2026-11-16T17:59:00Z";
  const result=(conclusion,status="completed",created_at=old)=>({conclusion,status,created_at});
  assert.equal(shouldDispatchPagesRecovery([],now),true);
  assert.equal(shouldDispatchPagesRecovery([result("failure")],now),true);
  assert.equal(shouldDispatchPagesRecovery([result("skipped")],now),true);
  assert.equal(shouldDispatchPagesRecovery([result("failure","completed",recent)],now),false);
  assert.equal(shouldDispatchPagesRecovery([result(null,"queued")],now),false);
  assert.equal(shouldDispatchPagesRecovery([result(null,"in_progress")],now),false);
  assert.equal(shouldDispatchPagesRecovery([result("success"),result("failure")],now),false);
  assert.equal(shouldDispatchPagesRecovery(null,now),false);
});


test("unknown GitHub mergeability is polled, real conflicts remain blocked",async()=>{
  let reads=0;
  const result=await awaitMergeability(pr({mergeable:null}),async()=>{
    reads++; return pr({mergeable:reads===2?true:null,mergeable_state:"behind"});
  },async()=>{});
  assert.equal(result.mergeable,true);
  assert.equal(reads,2);
  const conflict=await awaitMergeability(pr({mergeable:false}),async()=>{throw Error("must not poll conflict");});
  assert.equal(conflict.mergeable,false);
  reads=0;
  const unknown=await awaitMergeability(pr({mergeable:null}),async()=>{reads++;return pr({mergeable:null});},async()=>{});
  assert.equal(unknown.mergeable,null);
  assert.equal(reads,4);
});


test("CI completion wakes ready-first queue and bot sync avoids duplicate dispatch",()=>{
  const workflow=readFileSync(new URL("../.github/workflows/auto-merge.yml",import.meta.url),"utf8");
  assert.match(workflow,/orderMergeQueue\(open,fullName,automatedSourceIssueNumber\)/);
  assert.doesNotMatch(workflow,/!validatedHead \|\| pr\.head\.sha === validatedHead/);
  assert.match(workflow,/workflow_run:/);
  assert.match(workflow,/workflow_id:"auto-merge\.yml"/);
  assert.match(workflow,/remaining < 1 \|\| remaining > 24/);
  assert.match(workflow,/\(needs\.merge\.outputs\.merged == 'true' \|\| needs\.merge\.outputs\.progress == 'true'\) && needs\.merge\.outputs\.more == 'true'/);
  assert.doesNotMatch(workflow,/needs\.publish\.result/);
  assert.match(workflow,/validationCache\.get\(pr\.head\.sha\)/);
  assert.doesNotMatch(workflow,/deferredSync/);
  assert.match(workflow,/staleSyncDecision\(\{/);
  assert.match(workflow,/if \(!syncFailed\) \{/);
  assert.match(workflow,/const MAX_SYNCS_PER_PASS = 5;/);
  assert.match(workflow,/syncs\+\+; progressed = true;/);
  assert.match(workflow,/if \(syncs >= MAX_SYNCS_PER_PASS\) break;/);
  assert.match(workflow,/continue candidates;/);
  assert.match(workflow,/if \(progressed && !mergedOne\) \{/);
  assert.match(workflow,/core\.setOutput\("progress", "true"\);/);
  assert.match(workflow,/CI pending; continuing with other candidates/);
  assert.doesNotMatch(workflow,/workflow_id:"pages\.yml"/);
  assert.match(workflow,/uses: \.\/\.github\/workflows\/pages\.yml/);
  assert.ok(workflow.includes("startsWith(github.event.workflow_run.head_branch, 'auto/issue-')"));
  assert.match(workflow, /startsWith\(github\.event\.workflow_run\.head_branch, 'auto\/issue-'\) \|\|\s*startsWith\(github\.event\.workflow_run\.head_branch, 'auto\/comment-'\)/,
    "successful CI on a verified comment-count PR must wake the auto-merge gate");
  assert.match(workflow,/confirmed_merge: true/);
  assert.match(workflow,/requests >= 300/);
  assert.match(workflow,/botSynced = true/);
  assert.match(workflow,/if \(botSynced\) \{/);
  assert.doesNotMatch(workflow,/if \(botSynced\) break;/);
  assert.doesNotMatch(workflow,/if \(!syncFailed\) break;/);
});


test("stale verified PRs sync in queue order instead of starving behind newer merges",()=>{
  // Up to date or CI reusable across append-only delta: no sync needed.
  assert.equal(staleSyncDecision({behindBy:0,newInviteEligible:true}),"skip");
  assert.equal(staleSyncDecision({behindBy:173,reuseAcrossBase:true,newInviteEligible:true}),"skip");
  // Behind main with no reusable CI: verified records sync immediately.
  assert.equal(staleSyncDecision({behindBy:173,newInviteEligible:true}),"sync");
  // Maintainer-authorized or unverified PRs are never synced silently:
  // a sync would invalidate the SHA-bound authorization.
  assert.equal(staleSyncDecision({behindBy:5,newInviteEligible:true,authorized:true}),"manual");
  assert.equal(staleSyncDecision({behindBy:5,newInviteEligible:false}),"manual");
  // Malformed compare data fails closed.
  assert.equal(staleSyncDecision({behindBy:undefined,newInviteEligible:true}),"skip");
  assert.equal(staleSyncDecision({behindBy:-1,newInviteEligible:true}),"skip");
  assert.equal(staleSyncDecision({}),"skip");
});

test("merge queue uses original Issue order rather than PR creation or CI event order",()=>{
  const repo="ePlus-DEV/muse-invite-hub";
  const entry=(number,source,extra={})=>({
    number,source,state:"open",draft:false,base:{ref:"main"},
    head:{repo:{full_name:repo}},...extra
  });
  const input=[entry(100,80),entry(101,20),entry(70,null),entry(99,10,{draft:true}),
    entry(98,5,{head:{repo:{full_name:"external/fork"}}}),entry(102,20)];
  assert.deepEqual(orderMergeQueue(input,repo,p=>p.source).map(p=>p.number),[101,102,70,100]);
  assert.deepEqual(input.map(p=>p.number),[100,101,70,99,98,102]);
});

test("only active CI for the exact head suppresses duplicate validation",()=>{
  const active={head_sha:HEAD,name:"Validate website and invite catalog",event:"pull_request",status:"in_progress"};
  assert.equal(hasPendingMergeValidation(HEAD,[active]),true);
  assert.equal(hasPendingMergeValidation(HEAD,[{...active,head_sha:"b".repeat(40)}]),false);
  assert.equal(hasPendingMergeValidation(HEAD,[{...active,status:"completed",conclusion:"failure"}]),false);
  assert.equal(hasPendingMergeValidation(HEAD,[{...active,status:"completed",conclusion:"action_required"}]),false);
});

test("API reserve and deployment coalescing retain a manual escape hatch",()=>{
  assert.equal(hasMergeApiReserve(251),true);
  for(const value of [250,0,null,undefined,"invalid"]) assert.equal(hasMergeApiReserve(value),false);
  const pages=readFileSync(new URL("../.github/workflows/pages.yml",import.meta.url),"utf8");
  assert.match(pages,/cron: "10,30,50 \* \* \* \*"/);
  assert.match(pages,/workflow_dispatch:/);
  assert.doesNotMatch(pages,/pull_request_target:|^  push:/m);
  assert.match(pages,/workflow_run:/);
  assert.match(pages,/github\.event\.workflow_run\.conclusion == 'success'/);
  assert.match(pages,/github\.event\.workflow_run\.event == 'pull_request'/);
  assert.match(pages,/github\.event\.workflow_run\.actor\.login == 'hoangsvit'/);
  assert.match(pages,/github\.event\.workflow_run\.head_repository\.full_name == github\.repository/);
  assert.match(pages,/auto\/\*\|main\|''/);
  assert.match(pages,/\.user\.login == "hoangsvit" and \.head\.sha == \$sha and \.head\.repo\.full_name == \$repo/);
  assert.match(pages,/-f state=open -f base=main/);
  assert.match(pages,/cancel-in-progress: false/);
  assert.ok(pages.indexOf("Check production API capacity")<pages.indexOf("Checkout trusted production source"));
  assert.ok(pages.indexOf("Recheck API reserve immediately before production build")>pages.indexOf("Checkout trusted production source"));
  assert.ok(pages.indexOf("Recheck API reserve immediately before production build")<pages.indexOf("Build main site and eligible PR previews"));
  assert.doesNotMatch(pages,/node scripts\/requeue-blocked-duplicates\.mjs/);
  const issues=readFileSync(new URL("../.github/workflows/issue-to-pr.yml",import.meta.url),"utf8");
  assert.match(issues,/cron: "5 \* \* \* \*"/);
  const issueTriggers=issues.split(/^permissions:/m)[0];
  assert.match(issueTriggers,/^  issues:\s*\n\s+types: \[opened, edited, reopened\]/m);
  assert.match(issues,/group: muse-issue-proposal-writer/);
  assert.match(issues,/QUEUE_WAKE_ISSUE: \$\{\{ github.event.issue.number \}\}/);
  assert.match(issues,/github.event_name == 'issues' \|\| github.event_name == 'schedule'/);
  assert.match(issues,/run: node scripts\/reconcile-stuck-issues\.mjs/);
  assert.match(issueTriggers,/^  push:\s*\n\s+branches: \[main\]\s*\n\s+paths:/m);
  assert.match(issueTriggers,/\.github\/workflows\/issue-to-pr\.yml/);
  assert.doesNotMatch(issueTriggers,/data\/invite-records/);
  assert.match(issues,/github.event_name == 'push'/);
  assert.match(issues,/^  issues: write$/m);
  assert.match(pages,/gh api rate_limit/);
  assert.match(pages,/github\.event\.workflow_run\.event == 'push' && github\.event\.workflow_run\.head_branch == 'main'/);
  assert.match(pages,/workflow_call:/);
});

test("cached exact-head CI can only cross independent append-only invite additions",()=>{
  const record=(n)=>({status:"added",filename:"data/invite-records/community-issue-"+n+".json"});
  const pr={mergeable:true,mergeable_state:"clean",head:{sha:HEAD}};
  const args={pr,runs:[run()],newInviteEligible:true,mainDelta:{ahead_by:1,files:[record(1)]},files:[record(2)]};
  assert.equal(canReuseInviteValidation(args),true);
  assert.equal(canReuseInviteValidation({...args,pr:{...pr,mergeable_state:"unstable"}}),true);
  for(const state of ["behind","blocked","dirty","unknown"]) {
    assert.equal(canReuseInviteValidation({...args,pr:{...pr,mergeable_state:state}}),false);
  }
  assert.equal(canReuseInviteValidation({...args,newInviteEligible:false}),false);
  assert.equal(canReuseInviteValidation({...args,runs:[run(NEXT)]}),false);
  assert.equal(canReuseInviteValidation({...args,runs:[run(HEAD,"failure")]}),false);
  for(const delta of [
    [record(2)], [{...record(1),status:"modified"}],
    [{status:"added",filename:"scripts/catalog.mjs"}],
    Array.from({length:300},(_,i)=>record(i+10)), []
  ]) assert.equal(canReuseInviteValidation({...args,mainDelta:{ahead_by:1,files:delta}}),false);
});

 test("withdrawn or closed source cannot authorize an automated merge",()=>{
  assert.equal(sourceIssueAllowsMerge(newCodeIssue()),true);
  for (const issue of [null,{...newCodeIssue(),state:"closed"},{...newCodeIssue(),title:"[Withdrawn] submission"},{...newCodeIssue(),pull_request:{}}]) {
    assert.equal(sourceIssueAllowsMerge(issue),false);
    assert.equal(verifyNewGithubInvitePR({...botProposal(),issue}),false);
  }
  const workflow=readFileSync(new URL("../.github/workflows/auto-merge.yml",import.meta.url),"utf8");
  assert.equal(workflow.split("if (!sourceIssueAllowsMerge(source))").length-1,2);
});

test("missing source issue skips only that candidate, including a 404 race before review or merge", async () => {
  const unavailable = [];
  const accepted = [];
  for (const [number, status] of [[1613,404],[1614,410],[1615,200]]) {
    const issue = await readMergeSourceIssue(async () => {
      if (status !== 200) throw Object.assign(new Error("Not Found"), {status});
      return {...newCodeIssue(),number};
    }, code => unavailable.push([number,code]));
    if (!sourceIssueAllowsMerge(issue)) continue;
    accepted.push(issue.number);
  }
  assert.deepEqual(unavailable, [[1613,404],[1614,410]]);
  assert.deepEqual(accepted, [1615]);
  for (const status of [401,403,429,500,502]) {
    await assert.rejects(readMergeSourceIssue(async () => {
      throw Object.assign(new Error("API failure"), {status});
    }), error => error.status === status);
  }
  await assert.rejects(readMergeSourceIssue(async () => {
    throw Error("Merge queue API budget exhausted");
  }), /Merge queue API budget exhausted/);
  const workflow=readFileSync(new URL("../.github/workflows/auto-merge.yml",import.meta.url),"utf8");
  assert.equal((workflow.match(/await readSourceIssue\(/g)||[]).length,5);
  // Initial source lookup plus the shared reconciler's uncached control
  // and source re-reads; neither path can authorize a missing source.
  assert.equal((workflow.match(/github\.rest\.issues\.get\(/g)||[]).length,2);
  assert.match(workflow,/observedStatus=status/);
  assert.match(workflow,/await reconcileOrphanPR\(\{/);
});

test("only merge decisions and ready Pages deployments hold their respective locks", () => {
  for (const [file, job, group] of [
    ["auto-merge", "merge", "muse-maintainer-auto-merge-main"],
    ["pages", "deploy", "muse-invite-hub-pages-publish"],
  ]) {
    const yaml = readFileSync(new URL(`../.github/workflows/${file}.yml`, import.meta.url), "utf8");
    assert.doesNotMatch(yaml, /^concurrency:/m);
    const section = yaml.split(`\n  ${job}:\n`)[1].split(/^  \w+:/m)[0];
    assert.ok(section.includes(`    concurrency:\n      group: ${group}\n      cancel-in-progress: false`));
    assert.match(section, /ref: main/);
    if (job === "deploy") assert.match(section, /if: needs.capacity.outputs.ready == 'true'/);
  }
});


test("merge core budget ignores unrelated API resources and distinguishes throttling",()=>{
  assert.equal(MERGE_CORE_RESERVE,250);
  assert.equal(hasMergeApiReserve(251,MERGE_CORE_RESERVE),true);
  assert.equal(hasMergeApiReserve(250,MERGE_CORE_RESERVE),false);
  assert.equal(mergeCoreRemaining(1200,{"x-ratelimit-resource":"search","x-ratelimit-remaining":"0"}),1200);
  assert.equal(mergeCoreRemaining(1200,{"x-ratelimit-resource":"core","x-ratelimit-remaining":"799"}),799);
  assert.equal(mergeCoreRemaining(1200,{"x-ratelimit-remaining":""}),1200);
  assert.equal(mergeCoreRemaining(1200,{"x-ratelimit-remaining":"5000"}),1200);
  assert.equal(mergeThrottleReason({status:403,response:{headers:{"retry-after":"60"}}}),"secondary-rate-limit");
  assert.equal(mergeThrottleReason({status:403,response:{headers:{"x-ratelimit-remaining":"0"}}}),"primary-rate-limit");
  assert.equal(mergeThrottleReason({status:429}),"http-429");
  assert.equal(mergeThrottleReason({status:403,message:"Resource not accessible by integration"}),null);
});

import { verifyDataProposal } from "./verify-data-proposal.mjs";
import { planCommentProposal } from "./feedback-comment-to-pr.mjs";
const repository = "ePlus-DEV/muse-invite-hub";
test("only trusted batch drafts enter the queue and require exact per-code counts",()=>{
  const issue=newCodeIssue("PNSMZZ, ABC123");
  issue.body+="\n\n### Remaining invites (optional; self-reported)\n\n0,30";
  const data={...botProposal(issue),repo:repository};
  Object.assign(data.pr,{draft:true,number:99,body:"Tracks Issue #230."});
  assert.deepEqual(orderMergeQueue([data.pr,{...data.pr,user:{login:"outsider"}}],
    repository,()=>null),[data.pr]);
  assert.equal(verifyDataProposal(data),true);
  assert.equal(verifyDataProposal({...data,issue:{...issue,body:issue.body.replace("0,30","1,30")}}),false);
  assert.equal(verifyDataProposal({...data,files:data.files.slice(1)}),false);
  assert.equal(verifyDataProposal({...data,issue:{...issue,state:"closed"}}),false);
});

test("trusted merge verifier rejects stale Issue-body quota replay (#3543)",()=>{
  const issue=newCodeIssue();
  issue.body+="\n\n### Remaining invites (optional; self-reported)\n\n29";
  const published=planIssueChange(issue,existingCatalog).data;
  const previous=published.find(row=>row.code==="PNSMZZ");
  Object.assign(previous,{reportedRemaining:25,usageReportedAt:"2026-11-15",quotaUpdateCount:2});
  issue.updated_at="2026-11-16T10:00:00Z";
  const replay=structuredClone(published);
  Object.assign(replay.find(row=>row.code==="PNSMZZ"),
    {reportedRemaining:29,usageReportedAt:"2026-11-16",quotaUpdateCount:3});
  const record=changedRecord(published,replay,"PNSMZZ");
  const bot=botProposal().pr;
  const data={pr:bot,issue,catalog:published,repo:repository,
    files:[{filename:record.path,status:"modified"}],fileContents:{[record.path]:record.content}};
  assert.equal(verifyDataProposal(data),false);
  issue.created_at="2026-11-15T09:00:00Z";
  assert.equal(verifyDataProposal(data),false);
});

test("verified owner count uses canonical comment, exact diff, and green head",()=>{
  const issue=newCodeIssue();
  const catalog=planIssueChange(issue,existingCatalog).data;
  const comment={id:987,user:issue.user,created_at:"2026-11-16T00:00:00Z",
    html_url:"https://github.com/"+repository+"/issues/230#issuecomment-987",
    body:"Code: PNSMZZ\nUpdate type: Owner count\nRemaining invites: 18\nOwner confirmation: I confirm these figures came from my own Muse invite screen."};
  const plan=planCommentProposal(issue,comment,catalog);
  const record=changedRecord(catalog,plan.data,"PNSMZZ");
  const bot=botProposal().pr;
  bot.head.ref=plan.branch;
  bot.title="data: review PNSMZZ count from comment #987";
  const data={pr:bot,issue,comment,catalog,repo:repository,
    files:[{filename:record.path,status:"modified"}],fileContents:{[record.path]:record.content}};
  assert.equal(verifyDataProposal(data),true);
  for(const patch of [{html_url:comment.html_url.replace("230","231")},{user:{...issue.user,id:999}},
    {body:comment.body.replace("18","31")},{body:comment.body.replace("18","19")}]){
    assert.equal(verifyDataProposal({...data,comment:{...comment,...patch}}),false);
  }
  assert.equal(verifyDataProposal({...data,fileContents:{[record.path]:record.content+" "}}),false);
  assert.equal(autoMergeDecision({...data,newInviteEligible:true,runs:[run(HEAD,"failure")]}).eligible,false);
  assert.equal(autoMergeDecision({...data,newInviteEligible:true,runs:[run()]}).method,"verified-owner-count");
  // A fresh, authenticated owner comment can still report another count on
  // the same day; its source is not a replayed Issue body.
  const next={...comment,id:988,created_at:"2026-11-16T12:00:00Z",
    html_url:comment.html_url.replace("987","988"),body:comment.body.replace("18","17")};
  const revised=planCommentProposal(issue,next,plan.data);
  assert.equal(revised.outcome,"proposal");
  assert.equal(revised.data.find(i=>i.code==="PNSMZZ").reportedRemaining,17);
  const revisedRecord=changedRecord(plan.data,revised.data,"PNSMZZ");
  assert.equal(verifyDataProposal({...data,catalog:plan.data,comment:next,
    pr:{...bot,head:{...bot.head,ref:revised.branch},title:"data: review PNSMZZ count from comment #988"},
    files:[{filename:revisedRecord.path,status:"modified"}],
    fileContents:{[revisedRecord.path]:revisedRecord.content}}),true);
});

test("a blocked continuation still publishes earlier merges (#3628)", () => {
  const workflow = readFileSync(new URL("../.github/workflows/auto-merge.yml", import.meta.url), "utf8");
  const publish = workflow.split("\n  publish:")[1].split("\n  continue_queue:")[0];
  const wake = workflow.split("\n  continue_queue:")[1].split("\n  cleanup:")[0];
  const pending = "needs.merge.outputs.merged == 'true' || inputs.pending_publish == true";
  assert.ok(workflow.includes("candidates.slice(candidates.indexOf(candidate) + 1)"));
  assert.match(workflow, /unscanned\.some\(p=>\s*!p\.draft && proposalSource\(p\)/);
  assert.ok(publish.includes("needs: [merge, continue_queue]"));
  assert.ok(publish.includes("!cancelled() && needs.continue_queue.outputs.dispatched != 'true' &&"));
  assert.ok(publish.includes("(" + pending + ")"));
  assert.ok(wake.includes("PENDING_PUBLISH: ${{ " + pending + " }}"));
  assert.ok(wake.includes("dispatched: ${{ steps.wake.outputs.dispatched }}"));
  assert.match(wake, /remaining < 1[\s\S]*return;[\s\S]*await github\.rest\.actions\.createWorkflowDispatch[\s\S]*pending_publish:process\.env\.PENDING_PUBLISH[\s\S]*core\.setOutput\("dispatched", "true"\)/);
});

test("reporter-only Drafts advance without owner attribution or maintainer approval",()=>{
  const issue=newCodeIssue();
  issue.body+="\n\n### Social post or profile URL (optional)\n\nhttps://www.threads.com/@example/post/ABC123";
  const data={...botProposal(issue),repo:repository};
  Object.assign(data.pr,{draft:true,body:"Tracks Issue #230."});
  const path=data.files[0].filename;
  const row=JSON.parse(data.fileContents[path]);
  assert.equal(row.reporterOnly,true);
  assert.equal(verifyDataProposal(data),true);
  for (const extra of [{sourceUrl:"https://example.org"},{remaining:20},{ownerConfirmed:true}]) {
    assert.equal(verifyDataProposal({...data,fileContents:{[path]:JSON.stringify({...row,...extra},null,2)+"\n"}}),false);
  }
  assert.throws(()=>verifyDataProposal({...data,issue:{...issue,body:issue.body.replace("[x]","[ ]")}}),/confirmations/);
  assert.equal(verifyDataProposal({...data,issue:{...issue,state:"closed"}}),false);
  assert.equal(verifyDataProposal({...data,pr:{...data.pr,user:{login:"other"}}}),false);
  assert.equal(verifyDataProposal({...botProposal(),repo:repository}),false);
});

test("edited form cannot reuse a prior approval, even if the PR head has not moved",()=>{
  const data=botProposal();
  const newer=newCodeIssue("XYZ789");
  assert.equal(verifyNewGithubInvitePR({...data,issue:newer}),false);
  assert.equal(autoMergeDecision({...data,runs:[run()],reviews:[review()],newInviteEligible:false}).eligible,false);
  const yaml=readFileSync(new URL("../.github/workflows/auto-merge.yml",import.meta.url),"utf8");
  assert.ok(yaml.indexOf("issueNow.body!==checkedIssue.body")>yaml.indexOf("await claimProposal("));
  assert.ok(yaml.indexOf("issueNow.body!==checkedIssue.body")<yaml.indexOf("await github.rest.pulls.merge("));
});

test("an owner correction modifies exactly one pristine record and never inherits reports",()=>{
  const before=planIssueChange(newCodeIssue(),existingCatalog).data;
  const issue=newCodeIssue("XYZ789");
  const corrected=planIssueChange(issue,before);
  assert.equal(corrected.previousCode,"PNSMZZ");
  const data={...botProposal(issue,before),repo:repository};
  data.files[0].status="modified";
  data.pr.body="Code: **XYZ789**. Change: **correct invite**.";
  assert.equal(verifyDataProposal(data),true);
  assert.equal(verifyDataProposal({...data,fileContents:{}}),false);
  assert.equal(verifyDataProposal({...data,issue:{...issue,user:{...issue.user,id:999}}}),false);
  for(const patch of [{reportedRemaining:2},{checkedAt:"2026-11-14"},{status:"reported-working"},{submittedById:undefined}]){
    const catalog=before.map(r=>r.code==="PNSMZZ"?{...r,...patch}:r);
    assert.equal(planIssueChange(issue,catalog).outcome,"needs-review");
  }
  assert.equal(planIssueChange(newCodeIssue("DPNIHH"),before).outcome,"needs-review");
  const tracked={user:{login:"eplus-bot"},body:"<!-- muse-issue-draft-pr -->\nCreated [Draft PR #231]"};
  assert.equal(pendingCorrectionAllowed([tracked]),true);
  assert.equal(pendingCorrectionAllowed([tracked,{body:"<!-- muse-accepted-contribution -->"}]),false);
  assert.equal(pendingCorrectionAllowed([{...tracked,user:{login:"someone"}}]),false);
});

test("optional owner count auto-review still requires exact canonical numeric owner, source and record",()=>{
  const issue=newCodeIssue();
  const catalog=planIssueChange(issue,existingCatalog).data;
  const comment={id:987,user:issue.user,created_at:"2026-11-16T00:00:00Z",
    html_url:"https://github.com/"+repository+"/issues/230#issuecomment-987",
    body:"Owner update (2026-11-16): invite code PNSMZZ still has 18 remaining uses."};
  const plan=planCommentProposal(issue,comment,catalog);
  assert.equal(plan.action,"update quota");
  const record=changedRecord(catalog,plan.data,"PNSMZZ");
  const bot=botProposal().pr;
  bot.head.ref=plan.branch;
  bot.title="data: review PNSMZZ count from comment #987";
  const input={pr:bot,issue,comment,catalog,repo:repository,
    files:[{filename:record.path,status:"modified"}],fileContents:{[record.path]:record.content}};
  assert.equal(verifyDataProposal(input),true);
  assert.equal(verifyDataProposal({...input,comment:{...comment,user:{...comment.user,id:999}}}),false);
  assert.equal(verifyDataProposal({...input,comment:{...comment,body:comment.body.replace("18","31")}}),false);
  assert.equal(verifyDataProposal({...input,comment:{...comment,body:comment.body.replace("18","19")}}),false);
  assert.equal(verifyDataProposal({...input,issue:{...issue,body:issue.body+"\n\nhttps://x.com/owner/status/12345"}}),true);
  assert.equal(verifyDataProposal({...input,pr:{...bot,user:{login:"not-a-bot"}}}),false);
  assert.equal(verifyDataProposal({...input,fileContents:{[record.path]:record.content+" "}}),false);
  assert.equal(autoMergeDecision({...input,newInviteEligible:true,runs:[run(HEAD,"failure")]}).eligible,false);
});

test("canonical contributor ID authorizes only the exact social or reporter quota diff",()=>{
  const issue=newCodeIssue();
  const comment={id:987,user:issue.user,created_at:"2026-11-16T00:00:00Z",
    html_url:"https://github.com/"+repository+"/issues/230#issuecomment-987",
    body:"Code: PNSMZZ\nUpdate type: Owner count\nRemaining invites: 18"};
  for(const attribution of [{submittedBy:issue.user.login,reporterOnly:true},
      {sourceUrl:"https://x.com/source/status/12345"}]){
    const catalog=[{id:"community-issue-230",code:"PNSMZZ",status:"unverified",
      feedbackIssueNumber:230,addedAt:"2026-11-15",...attribution}];
    const plan=planCommentProposal(issue,comment,catalog);
    assert.equal(plan.action,"update quota");
    const record=changedRecord(catalog,plan.data,"PNSMZZ");
    const pr=botProposal().pr;
    pr.head.ref=plan.branch;
    pr.title="data: review PNSMZZ count from comment #987";
    const data={pr,issue,comment,catalog,repo:repository,
      files:[{filename:record.path,status:"modified"}],fileContents:{[record.path]:record.content}};
    assert.equal(verifyDataProposal(data),true);
    assert.equal(verifyDataProposal({...data,issue:{...issue,user:{...issue.user,id:99}}}),false);
    assert.equal(verifyDataProposal({...data,comment:{...comment,user:{...issue.user,id:99}}}),false);
    assert.equal(verifyDataProposal({...data,fileContents:{[record.path]:record.content+" "}}),false);
  }
});
