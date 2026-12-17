import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {timestamp,parseRecordHistory,buildLifecycle,collectLifecycle,LIFECYCLE_SOURCE} from "./invite-lifecycle.mjs";
import {renderDetailPage} from "./site-pages.mjs";
const require=createRequire(import.meta.url);
const features=require("../assets/directory-features.js");
const sha="a".repeat(40),update="b".repeat(40),head="c".repeat(40);
const repo="ePlus-DEV/muse-invite-hub";
const item={id:"community-issue-101",code:"ABC123",feedbackIssueNumber:101,addedAt:"2026-12-14",submittedBy:"owner",status:"unverified"};
const origin={number:101,created_at:"2026-12-14T01:10:20Z"};
const added="2026-12-14T01:30:00.000Z",updated="2026-12-14T02:30:00.000Z";
const path="data/invite-records/"+item.id+".json";
const log="\x1e"+sha+"\t2026-12-14T08:30:00+07:00\n\nA\t"+path+"\n\x1e"+update+"\t2026-12-14T02:30:00Z\n\nM\t"+path+"\n";
const history=parseRecordHistory(log);
const pr={number:202,base:{ref:"main",repo:{full_name:repo}},head:{sha:head},merge_commit_sha:sha,merged_at:added};
const approval={state:"APPROVED",commit_id:head,user:{login:"hoangsvit"},submitted_at:"2026-12-14T01:25:00Z"};
const make=(extra={})=>buildLifecycle({items:[item],issues:[origin],history,productionHead:head,...extra});

test("first-parent history preserves actual instants, skips deleted/readded or malformed history",()=>{
  assert.equal(timestamp("2026-12-14T08:30:00+07:00"),added);
  assert.equal(timestamp("2026-12-14"),null);
  assert.equal(timestamp("2026-02-30T12:00:00Z"),null);
  assert.deepEqual(history.get(path),{first:{sha,at:added},last:{sha:update,at:updated}});
  assert.equal(parseRecordHistory(log+"\x1e"+head+"\t2026-12-14T03:30:00Z\nD\t"+path+"\n").size,0);
});
test("submission, main integration, exact PR merge and approval remain distinct",()=>{
  const entry=make({mergedPRs:[pr],reviews:new Map([[202,[approval,{...approval,user:{login:"stranger"},submitted_at:added}]]])}).codes.ABC123;
  assert.equal(entry.submittedAt,"2026-12-14T01:10:20.000Z");
  assert.equal(entry.integratedAt,added);
  assert.equal(entry.mergedAt,added);
  assert.equal(entry.reviewedAt,"2026-12-14T01:25:00.000Z");
  assert.equal(entry.updatedAt,updated);
  assert.equal(entry.publishedAt,undefined);
  assert.equal(make({mergedPRs:[pr],reviews:new Map([[202,[{...approval,commit_id:sha}]]])}).codes.ABC123.reviewedAt,undefined);
});
test("legacy listing dates and unknown approval are not converted to midnight or invented events",()=>{
  const legacy={...item,id:"legacy-record",addedAt:"2026-11-28"};
  const snapshot=buildLifecycle({items:[legacy],issues:[origin],history,productionHead:head});
  assert.deepEqual(snapshot.codes.ABC123,{id:legacy.id,addedAt:legacy.addedAt});
  assert.equal(features.listingTime({...legacy,lifecycle:snapshot.codes.ABC123}),null);
  const overlay=make({legacyIds:new Set([item.id])}).codes.ABC123;
  assert.equal(overlay.integratedAt,undefined);
  assert.equal(overlay.mergedAt,undefined);
});
test("publication is only observed on a matching prior deployed catalog and remains stable",()=>{
  const published="2026-12-14T01:40:00.000Z";
  const priorPublication={at:published,records:new Map([[item.code,item.id]])};
  const previous=make({priorPublication,mergedPRs:[pr],reviews:new Map([[202,[approval]]])});
  const next=make({previous,priorPublication:{...priorPublication,at:"2026-12-14T04:00:00Z"}});
  assert.equal(next.codes.ABC123.publishedAt,published);
  assert.equal(next.codes.ABC123.reviewedAt,"2026-12-14T01:25:00.000Z");
  assert.equal(make({priorPublication:{...priorPublication,records:new Map([[item.code,"different"]])}}).codes.ABC123.publishedAt,undefined);
  assert.equal(make({priorPublication:{...priorPublication,at:"2026-12-13T04:00:00Z"}}).codes.ABC123.publishedAt,undefined);
});
test("collector uses the latest observed successful deployment for the exact public manifest",async()=>{
  const priorSha="d".repeat(40);
  const getPublic=async p=>p.includes("manifest.json")?{production_head:priorSha}:p==="/data/invites.json"?[item]:null;
  const calls=[];
  const api=async p=>{
    calls.push(p);
    if(p.includes("/deployments?"))return [{id:1,sha:priorSha,environment:"github-pages"},{id:2,sha:sha,environment:"github-pages"}];
    if(p.includes("/deployments/1/statuses"))return [{state:"success",created_at:"2026-12-14T02:40:00Z"},{state:"failure",created_at:"2026-12-14T03:00:00Z"},{state:"success",created_at:"2026-12-14T01:40:00Z"}];
    if(p.includes("/pulls?"))return [pr];
    if(p.includes("/pulls/202/reviews"))return [approval];
    throw Error("unexpected API "+p);
  };
  const result=await collectLifecycle({items:[item],issues:[origin],history,productionHead:head,legacyIds:new Set(),getPublic,api});
  assert.equal(result.source,LIFECYCLE_SOURCE);
  assert.equal(result.codes.ABC123.publishedAt,"2026-12-14T02:40:00.000Z");
  assert.equal(result.codes.ABC123.reviewedAt,"2026-12-14T01:25:00.000Z");
  assert.equal(calls.some(p=>p.includes("/deployments/2/")),false);
});
test("collector skips deployments, closed pulls and review lookups when previous lifecycle already covers current records",async()=>{
  const getPublic=async p=>{
    if(p.includes("manifest.json"))return {production_head:head};
    if(p==="/data/invites.json")return [item];
    if(p==="/data/invite-lifecycle.json")return {
      source:LIFECYCLE_SOURCE,production_head:head,
      codes:{ABC123:{id:item.id,addedCommit:sha,mergedAt:added,prNumber:202,reviewedAt:"2026-12-14T01:25:00.000Z",publishedAt:"2026-12-14T02:40:00.000Z"}}
    };
    return null;
  };
  const calls=[];
  const result=await collectLifecycle({items:[item],issues:[origin],history,productionHead:head,legacyIds:new Set(),getPublic,api:async p=>{calls.push(p);return [];}});
  assert.deepEqual(calls,[]);
  assert.equal(result.codes.ABC123.publishedAt,"2026-12-14T02:40:00.000Z");
  assert.equal(result.codes.ABC123.reviewedAt,"2026-12-14T01:25:00.000Z");
});
test("relative times have honest fallbacks and use full local timestamp for hover",()=>{
  const now=Date.parse("2026-12-14T02:00:00Z");
  assert.equal(features.lifecycleTime("2026-12-14T01:59:50Z",now).text,"Just now");
  assert.equal(features.lifecycleTime("2026-12-14T01:45:00Z",now).text,"15 minutes ago");
  assert.equal(features.lifecycleTime("2026-12-14T01:45:00Z",now,true).text,"15m ago");
  assert.equal(features.lifecycleTime("2026-12-14T00:00:00Z",now).text,"2 hours ago");
  assert.equal(features.lifecycleTime("2026-12-12T02:00:00Z",now).text,"2 days ago");
  assert.equal(features.lifecycleTime("2026-11-30T02:00:00Z",now).text,"2 weeks ago");
  assert.equal(features.lifecycleTime("2026-11-28",now),null);
  assert.equal(features.lifecycleTime("2026-02-30T00:00:00Z",now),null);
  assert.match(features.lifecycleTime(added,now).title,/\(local time\)/);
  assert.equal(features.listingTime({...item,lifecycle:{publishedAt:updated}}),null);
  assert.equal(features.listingTime({...item,lifecycle:make({mergedPRs:[pr]}).codes.ABC123}).label,"Merged");
  const a={...item,lifecycle:{submittedAt:"2026-12-14T01:00:00Z"}};
  const b={...item,code:"XYZ123",lifecycle:{submittedAt:"2026-12-14T02:00:00Z"}};
  assert.ok(features.compareCodes(a,b,"newest")>0);
});
test("detail renders semantic time elements and preserves date-only fallback",()=>{
  const lifecycle=make({mergedPRs:[pr],reviews:new Map([[202,[approval]]])});
  const html=renderDetailPage(item,{lifecycle});
  assert.match(html,/<dt>Submitted<\/dt><dd><time datetime="2026-12-14T01:10:20.000Z"/);
  assert.match(html,/<dt>Approved<\/dt>/);
  assert.match(html,/<dt>Merged<\/dt>/);
  assert.match(html,/<dt>Updated<\/dt>/);
  assert.doesNotMatch(html,/<dt>Published by<\/dt>/);
  assert.match(renderDetailPage(item),/<dt>Listed<\/dt><dd><span tabindex="0" data-tooltip="Catalog listing date: Dec 14, 2026\. Exact time unavailable\.">Dec 14, 2026<\/span><\/dd>/);
  assert.doesNotMatch(renderDetailPage(item),/data-lifecycle-time/);
});
