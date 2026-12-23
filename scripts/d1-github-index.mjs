// Advisory history cache, using the existing private Worker and BOT_DB.
// A fresh GitHub delta is mandatory. Cache failure never grants trust or turns
// a GitHub 403 into successful verification. Full audits bound deleted-row drift.
import { randomUUID } from "node:crypto";
import { hmacSignature } from "../telegram/notifications.mjs";
import { INDEX_PATH } from "../telegram/github-index-worker.mjs";
import { issueCodes, isShareCodeIssue } from "./code-issue-map.mjs";
// Refresh deltas within TTL; full audits run periodically to prune deleted rows.
export const FULL_AUDIT_MS=6*60*60_000;
export const OVERLAP_MS=2*60_000;
const MAX_CHUNKS=32; // must match worker hard bound
const MAX_PAGE=200;
const bytes=v=>Buffer.byteLength(JSON.stringify(v));
const validNumber=n=>Number.isSafeInteger(n)&&n>0;
const reportDefault=msg=>console.log(msg);
export function projectIssue(issue) {
  if(issue.pull_request)return null;
  const codes=issueCodes(issue);
  const original=String(issue.body||"");
  // Keep only mapping-relevant public fields, never arbitrary comment/body text.
  const markers=[...original.matchAll(/<!-- (?:muse-code-feedback-thread: [A-Z0-9]{6}|muse-code-feedback-root:[A-Z0-9]{6}) -->/g)].map(x=>x[0]);
  const form=isShareCodeIssue(issue);
  const body=[...markers,...(codes.length?["### Invite code",codes.join(", ")]:[]),
    ...(form?["### Code source","### Contributor checklist"]:[])].join("\n\n");
  return {number:issue.number,title:String(issue.title||""),body,created_at:issue.created_at,updated_at:issue.updated_at};
}
export function projectPR(pr,classify) {
  if(!classify(pr))return null;
  return {number:pr.number,title:pr.title,body:pr.body,merged_at:pr.merged_at,
    merge_commit_sha:pr.merge_commit_sha,updated_at:pr.updated_at,
    head:{ref:pr.head?.ref,sha:pr.head?.sha,repo:{full_name:pr.head?.repo?.full_name}},
    base:{ref:pr.base?.ref},user:{login:pr.user?.login}};
}
export function makeIndexClient({endpoint,secret,request=fetch,now=Date.now}={}) {
  if(!endpoint||typeof secret!=="string"||secret.length<24)return null;
  const url=new URL(endpoint);
  if(url.protocol!=="https:"||url.username||url.password||url.search||url.hash||url.pathname!=="/telegram/notify")
    throw Error("Expected private HTTPS notification endpoint for D1 index");
  url.pathname=INDEX_PATH;
  return async (kind,payload)=>{
    const body=JSON.stringify({kind,...payload});
    const ts=String(now());
    const sig=await hmacSignature(secret,ts,"github-index-v1."+body);
    const res=await request(url,{method:"POST",redirect:"error",signal:AbortSignal.timeout(20_000),
      headers:{"Content-Type":"application/json","X-Muse-Index-Timestamp":ts,"X-Muse-Index-Signature":"sha256="+sig},body});
    if(!res.ok)throw Error("D1 history index HTTP "+res.status);
    return res.json();
  };
}
export function chunksFor(rows) {
  const chunks=[];let current=[];
  for(const row of rows){
    if(bytes(row)>210_000)throw Error("D1 history row too large");
    if(current.length>=200||bytes([...current,row])>210_000){chunks.push(current);current=[];}
    current.push(row);
  }
  if(current.length)chunks.push(current);
  if(chunks.length>MAX_CHUNKS)throw Error("D1 history index exceeds snapshot bound");
  return chunks;
}
async function readSnapshot(client,kind,now,{allowExpiredAudit=false}={}) {
  const {head}=await client(kind,{action:"head"});
  if(!head)return null;
  if(!/^[a-f0-9-]{36}$/.test(head.generation||"")||!Number.isSafeInteger(head.count)||head.count<0||head.count>MAX_CHUNKS||
     !Number.isSafeInteger(head.since)||!Number.isSafeInteger(head.fullAt)||head.fullAt>head.since||
     head.fullAt<=0||head.since>now||(!allowExpiredAudit&&now-head.fullAt>=FULL_AUDIT_MS))return null;
  const rows=[];
  // Bound concurrent reads and preserve chunk order. Writes stay serialized.
  for(let offset=0;offset<head.count;offset+=4){
    const batch=await Promise.all(Array.from({length:Math.min(4,head.count-offset)},(_,i)=>
      client(kind,{action:"chunk",generation:head.generation,index:offset+i})));
    for(const result of batch){
      if(!Array.isArray(result.rows))throw Error("Invalid D1 history chunk");
      rows.push(...result.rows);
    }
  }
  if(rows.some(x=>!validNumber(x?.number))||new Set(rows.map(x=>x.number)).size!==rows.length)
    throw Error("Invalid D1 history snapshot");
  return {head,rows,auditExpired:now-head.fullAt>=FULL_AUDIT_MS};
}
export async function writeSnapshot(client,kind,rows,since,fullAt) {
  // Contributors have no upstream delta cursor. Check the complete durable
  // snapshot, including its chunks, before reusing it. Repair missing chunks.
  if(kind==="contributors"){
    const prior=await readSnapshot(client,kind,since).catch(()=>null);
    if(prior && JSON.stringify(prior.rows)===JSON.stringify(rows))return;
  }
  const generation=randomUUID(),chunks=chunksFor(rows);
  for(let i=0;i<chunks.length;i++)
    await client(kind,{action:"put",generation,index:i,rows:chunks[i]});
  await client(kind,{action:"commit",generation,count:chunks.length,since,fullAt});
}
export async function scanHistory({list,cutoff=null,untilEmpty=false}) {
  const seen=new Map();
  for(let page=1;page<=MAX_PAGE;page++){
    const batch=await list(page,cutoff!==null);
    if(!Array.isArray(batch)||batch.some(x=>!validNumber(x?.number)))throw Error("Invalid GitHub history page");
    if(cutoff!==null&&batch.some(x=>!Number.isFinite(Date.parse(x.updated_at))))throw Error("Invalid GitHub update timestamp");
    for(const row of batch){
      if(seen.has(row.number))throw Error("Repeated GitHub history row; retry fresh scan");
      seen.set(row.number,row);
    }
    // GitHub can filter deleted or unavailable issues inside a non-final page.
    if((untilEmpty ? batch.length===0 : batch.length<100) || (cutoff!==null&&batch.some(x=>Date.parse(x.updated_at)<cutoff)))return [...seen.values()];
  }
  throw Error("GitHub history pagination bound exceeded");
}
export async function indexedHistory({kind,list,project,untilEmpty=false,complete=()=>true,accept=()=>true,preserve=null,onSnapshot=null,client=null,now=Date.now,report=reportDefault}) {
  const started=now();let snapshot=null;
  if(client)try{snapshot=await readSnapshot(client,kind,started,{allowExpiredAudit:Boolean(preserve)});}catch(error){report("D1 "+kind+" cache miss: "+error.message);}
  if(snapshot && (!snapshot.rows.every(accept)||!complete(snapshot.rows)))snapshot=null;
  const auditExpired=Boolean(snapshot?.auditExpired);
  const full=!snapshot||auditExpired;
  // Always consult GitHub. Never fall back to stale history on upstream errors.
  const raw=await scanHistory({list,untilEmpty,cutoff:full?null:Math.max(0,snapshot.head.since-OVERLAP_MS)});
  const previousRows=new Map((snapshot?.rows||[]).map(row=>[row.number,row]));
  const rows=auditExpired?new Map():new Map(previousRows);
  for(const value of raw){
    const row=project(value);
    if(row)rows.set(value.number,preserve?preserve(row,previousRows.get(value.number)):row);
    else rows.delete(value.number);
  }
  const result=[...rows.values()].sort((a,b)=>a.number-b.number);
  if(!complete(result))throw Error("Incomplete GitHub history; refusing to cache or publish a partial catalog");
  const fullAt=full?started:snapshot.head.fullAt;
  // Keep the older watermark for unchanged deltas. The next scan safely
  // overlaps it. Bound the extra GitHub work and always publish full audits.
  const unchanged=!full && started-snapshot.head.since<60*60_000 &&
    JSON.stringify(result)===JSON.stringify(snapshot.rows);
  if(client && !unchanged)try{await writeSnapshot(client,kind,result,started,fullAt);}
    catch(error){report("D1 "+kind+" index write deferred: "+error.message);}
  onSnapshot?.({rows:result,since:started,fullAt,full});
  report("GitHub "+kind+" "+(full?"full audit":"incremental refresh")+": "+raw.length+" fetched; "+result.length+" indexed.");
  return result;
}
