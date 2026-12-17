// Display-only lifecycle projection from trusted main history and GitHub events.
// Never use these timestamps to authorize a merge, quota or redemption.
import {execFileSync} from "node:child_process";
import {recordPath} from "./catalog.mjs";

export const LIFECYCLE_SOURCE="github-lifecycle-v1";
const SHA=/^[a-f0-9]{40}$/;
const REPO="ePlus-DEV/muse-invite-hub";
const ORIGIN="https://muse.eplus.dev";
export function timestamp(value) {
  if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value))return null;
  const ms=Date.parse(value);
  if(!Number.isFinite(ms))return null;
  // Date.parse normalizes invalid calendar dates; reject them before conversion.
  const day=new Date(value.slice(0,10)+"T00:00:00Z");
  if(!Number.isFinite(day.getTime())||day.toISOString().slice(0,10)!==value.slice(0,10))return null;
  return new Date(ms).toISOString();
}
export function parseRecordHistory(log) {
  const history=new Map();
  for(const block of String(log).split("\x1e").slice(1)){
    const [header,...rows]=block.trimEnd().split("\n");
    const [sha,raw]=header.split("\t");
    const at=timestamp(raw);
    if(!SHA.test(sha)||!at)continue;
    for(const row of rows){
      const [kind,path]=row.split("\t");
      if(!/^data\/invite-records\/[a-z0-9-]+\.json$/.test(path||""))continue;
      if(kind==="D"){history.delete(path);continue;}
      if(kind!=="A"&&kind!=="M")continue;
      const entry={sha,at};
      const previous=history.get(path);
      history.set(path,kind==="A"||!previous?{first:kind==="A"?entry:null,last:entry}:{...previous,last:entry});
    }
  }
  return history;
}
export function readRecordHistory() {
  return parseRecordHistory(execFileSync("git",["log","--first-parent","--diff-merges=first-parent","--reverse","--no-renames","--format=%x1e%H%x09%cI","--name-status","HEAD","--","data/invite-records"],{encoding:"utf8",maxBuffer:32*1024*1024}));
}
export function buildLifecycle({items,issues=[],history=new Map(),legacyIds=new Set(),productionHead,mergedPRs=[],reviews=new Map(),previous=null,priorPublication=null}) {
  const rows={};
  const issueIndex=new Map(issues.map(i=>[i.number,i]));
  const mergeIndex=new Map(mergedPRs.filter(p=>p.base?.ref==="main"&&p.base?.repo?.full_name===REPO&&p.merged_at&&SHA.test(p.merge_commit_sha||"")).map(p=>[p.merge_commit_sha,p]));
  const previousRecords=previous?.source===LIFECYCLE_SOURCE?previous.codes||{}:{};
  for(const item of items){
    const row={id:item.id};
    // A generated feedback root for an imported listing is not its submission.
    const match=/^community-issue-([1-9]\d*)(?:-[a-z0-9]{6})?$/.exec(item.id);
    const origin=match&&Number(match[1])===item.feedbackIssueNumber?issueIndex.get(Number(match[1])):null;
    const submitted=timestamp(origin?.created_at);
    if(submitted&&!origin.pull_request)row.submittedAt=submitted;
    const h=history.get(recordPath(item));
    // An overlay of a legacy seed is not evidence of initial publication.
    if(h?.first&&!legacyIds.has(item.id)){
      row.addedCommit=h.first.sha;
      row.integratedAt=h.first.at;
      const prior=previousRecords[item.code];
      const same=prior?.id===item.id&&prior.addedCommit===row.addedCommit;
      const pr=mergeIndex.get(h.first.sha);
      const merged=timestamp(pr?.merged_at);
      if(merged&&(!row.submittedAt||merged>=row.submittedAt)){
        row.mergedAt=merged;
        row.prNumber=pr.number;
        const approved=(reviews.get(pr.number)||[]).filter(r=>r.state==="APPROVED"&&
          ["hoangsvit","eplus-bot","github-actions[bot]"].includes(r.user?.login)&&r.commit_id===pr.head?.sha&&
          timestamp(r.submitted_at)&&timestamp(r.submitted_at)<=merged&&(!row.submittedAt||timestamp(r.submitted_at)>=row.submittedAt))
          .map(r=>timestamp(r.submitted_at)).sort().at(-1);
        if(approved)row.reviewedAt=approved;
      }
      // Retain previously observed metadata only for the identical first main
      // commit, never reuse it for a different record or a re-added code.
      if(same){
        const oldMerge=timestamp(prior.mergedAt),oldReview=timestamp(prior.reviewedAt);
        if(!row.mergedAt&&oldMerge&&Number.isSafeInteger(prior.prNumber)&&prior.prNumber>0&&(!row.submittedAt||oldMerge>=row.submittedAt)){
          row.mergedAt=oldMerge;row.prNumber=prior.prNumber;
        }
        if(!row.reviewedAt&&oldReview&&row.mergedAt&&oldReview<=row.mergedAt&&(!row.submittedAt||oldReview>=row.submittedAt))row.reviewedAt=oldReview;
        const oldPublished=timestamp(prior.publishedAt);
        if(oldPublished&&oldPublished>=row.integratedAt)row.publishedAt=oldPublished;
      }
    }
    if(h?.first&&h.last.sha!==h.first.sha&&h.last.at>h.first.at)row.updatedAt=h.last.at;
    // The prior public catalog proves this record was present on that site.
    // A matching successful deployment provides an observed time, not proof
    // of the first ever publication. Never reset it on each build.
    const published=timestamp(priorPublication?.at);
    const present=priorPublication?.records?.get(item.code)===item.id;
    if(published&&present&&(!row.integratedAt||published>=row.integratedAt)&&(!row.submittedAt||published>=row.submittedAt)){
      if(!row.publishedAt||published<row.publishedAt)row.publishedAt=published;
    }
    // Legacy items do not have an initial commit identity; retain a prior
    // observed publication only for the same item and same listing date.
    const old=previousRecords[item.code];
    if(!row.addedCommit&&old?.id===item.id&&old.addedAt===item.addedAt&&!old.addedCommit){
      const known=timestamp(old.publishedAt);
      if(known&&(!row.submittedAt||known>=row.submittedAt)&&(!row.publishedAt||known<row.publishedAt))row.publishedAt=known;
    }
    row.addedAt=item.addedAt;
    rows[item.code]=row;
  }
  return {source:LIFECYCLE_SOURCE,production_head:productionHead,codes:rows};
}
async function publicJSON(path){
  const response=await fetch(ORIGIN+path+"?lifecycle="+Date.now(),{cache:"no-store",signal:AbortSignal.timeout(6000)});
  if(!response.ok)return null;
  const body=await response.text();
  if(body.length>4*1024*1024)return null;
  return JSON.parse(body);
}
export async function collectLifecycle({items,issues,legacyIds,api,productionHead,history=readRecordHistory(),getPublic=publicJSON,warn=console.warn}){
  let previous=null,priorPublication=null;
  const mergedPRs=[],reviews=new Map();
  // Metadata is optional. Bound API traffic and leave publication untouched
  // if GitHub or the previous site is unavailable.
  try{
    const before=await getPublic("/pr-preview/manifest.json");
    if(SHA.test(before?.production_head||"")){
      const [catalog,snapshot,after]=await Promise.all([
        getPublic("/data/invites.json"),getPublic("/data/invite-lifecycle.json"),getPublic("/pr-preview/manifest.json")
      ]);
      if(after?.production_head===before.production_head){
        if(snapshot?.production_head===before.production_head&&snapshot.source===LIFECYCLE_SOURCE)previous=snapshot;
        if(Array.isArray(catalog)){
          const missingPublished = !previous || catalog.some(i => i?.id && i?.code &&
            (previous.codes?.[i.code]?.id !== i.id || !timestamp(previous.codes?.[i.code]?.publishedAt)));
          if (missingPublished) {
            const deployments=await api("repos/"+REPO+"/deployments?environment=github-pages&per_page=20");
            const matching=(Array.isArray(deployments)?deployments:[]).filter(d=>d.sha===before.production_head&&d.environment==="github-pages"&&Number.isSafeInteger(d.id)).slice(0,4);
            const times=[];
            for(const d of matching){
              const statuses=await api("repos/"+REPO+"/deployments/"+d.id+"/statuses?per_page=30");
              for(const s of Array.isArray(statuses)?statuses:[]){
                if(s.state==="success"&&timestamp(s.created_at))times.push(timestamp(s.created_at));
              }
            }
            if(times.length)priorPublication={at:times.sort().at(-1),records:new Map(catalog.filter(i=>i?.id&&i?.code).map(i=>[i.code,i.id]))};
          }
        }
      }
    }
  }catch(error){warn("Optional prior publication timestamps unavailable: "+error.message);}
  try{
    const prevCodes=previous?.codes||{};
    const itemBySha=new Map();
    for(const item of items){
      if(legacyIds.has(item.id))continue;
      const sha=history.get(recordPath(item))?.first?.sha;
      if(!sha)continue;
      const prior=prevCodes[item.code];
      if(prior?.id===item.id&&prior.addedCommit===sha&&timestamp(prior.mergedAt)&&timestamp(prior.reviewedAt))continue;
      itemBySha.set(sha,item);
    }
    const wanted=new Set(itemBySha.keys());
    const remaining=new Set(wanted);
    for(let page=1;page<=3 && remaining.size;page++){
      const batch=await api("repos/"+REPO+"/pulls?state=closed&sort=created&direction=desc&per_page=100&page="+page);
      if(!Array.isArray(batch))break;
      for(const p of batch){
        if(wanted.has(p.merge_commit_sha)&&p.merged_at&&p.base?.ref==="main"){
          mergedPRs.push(p);
          remaining.delete(p.merge_commit_sha);
        }
      }
      if(batch.length<100)break;
    }
    const newest=[...mergedPRs].sort((a,b)=>String(b.merged_at).localeCompare(String(a.merged_at)));
    let lookups=0;
    for(const pr of newest){
      if(lookups>=8)break;
      if(!Number.isSafeInteger(pr.number)||pr.number<=0)continue;
      const already=Object.values(previous?.codes||{}).some(r=>r.addedCommit===pr.merge_commit_sha&&timestamp(r.reviewedAt));
      if(already)continue;
      lookups++;
      const result=await api("repos/"+REPO+"/pulls/"+pr.number+"/reviews?per_page=100");
      if(Array.isArray(result))reviews.set(pr.number,result);
    }
  }catch(error){warn("Optional GitHub review timestamps unavailable: "+error.message);}
  return buildLifecycle({items,issues,history,legacyIds,productionHead,mergedPRs,reviews,previous,priorPublication});
}
