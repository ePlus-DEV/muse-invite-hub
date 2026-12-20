// Private D1-backed advisory history index. Separate namespace from Telegram profiles.
import { hmacSignature } from "./notifications.mjs";
export const INDEX_PATH = "/internal/github-index/v1";
export const INDEX_TTL = 2 * 24 * 3600; // full audit is 6h; 48h is ample
const MAX_BYTES = 240_000;
const MAX_CHUNKS = 32; // hard bound: <=32*240KB per kind, single generation
const KINDS = new Set(["issues","closed-prs","contributors"]);
const PREFIX = "github-index:v1:";
const generationOK = s => typeof s === "string" && /^[a-f0-9-]{36}$/.test(s);
const chunkOK = n => Number.isSafeInteger(n) && n >= 0 && n < MAX_CHUNKS;
const json = (data,status=200) => new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
export async function handleIndexRequest(request,{secret,store,equal,now=Date.now}) {
  if (request.method !== "POST") return json({error:"method"},405);
  if (typeof secret !== "string" || secret.length < 24 || !store) return json({error:"not configured"},503);
  const ts=request.headers.get("x-muse-index-timestamp");
  const sig=request.headers.get("x-muse-index-signature");
  if (!/^\d{13}$/.test(ts||"") || Math.abs(now()-Number(ts))>300000 ||
      !/^sha256=[a-f0-9]{64}$/.test(sig||"")) return json({error:"forbidden"},403);
  if (Number(request.headers.get("content-length"))>MAX_BYTES) return json({error:"too large"},413);
  const raw=await request.text();
  if (new TextEncoder().encode(raw).length>MAX_BYTES) return json({error:"too large"},413);
  const expected="sha256="+await hmacSignature(secret,ts,"github-index-v1."+raw);
  if (!await equal(sig,expected)) return json({error:"forbidden"},403);
  let p;
  try { p=JSON.parse(raw); } catch { return json({error:"invalid JSON"},400); }
  if (!KINDS.has(p?.kind)) return json({error:"invalid kind"},400);
  const root=PREFIX+p.kind+":";
  const headKey=root+"head";
  const chunkKey=()=>root+p.generation+":"+p.index;
  const options={expirationTtl:INDEX_TTL};
  if(p.action==="head") {
    const value=await store.get(headKey);
    return json({head:value===null?null:JSON.parse(value)});
  }
  if(!generationOK(p.generation))return json({error:"invalid generation"},400);
  if(p.action==="chunk"&&chunkOK(p.index)){
    const value=await store.get(chunkKey());
    return value===null?json({error:"missing chunk"},404):json({rows:JSON.parse(value)});
  }
  if(p.kind==="contributors" && p.action==="put" && (!Array.isArray(p.rows) ||
      !p.rows.every(row=>row && Object.keys(row).length===8 &&
        (row.login===null || typeof row.login==="string" && /^[a-z0-9-]{1,39}$/i.test(row.login)) &&
        ["issues","prs","merged","codes","feedback","commits"].every(k=>Number.isSafeInteger(row[k]) && row[k]>=0))))
    return json({error:"invalid contributor"},400);
  if(p.action==="put"&&chunkOK(p.index)&&Array.isArray(p.rows)&&p.rows.length<=200&&
      p.rows.every(row=>Number.isSafeInteger(row?.number)&&row.number>0)){
    await store.put(chunkKey(),JSON.stringify(p.rows),options);
    return json({ok:true});
  }
  if(p.action==="commit"&&Number.isSafeInteger(p.count)&&p.count>=0&&p.count<=MAX_CHUNKS&&
      Number.isSafeInteger(p.since)&&Number.isSafeInteger(p.fullAt)&&p.fullAt<=p.since&&
      p.fullAt>0&&p.since<=now()+300000){
    // Each kind has a serialized Actions writer. Readers see only complete
    // generations; a missing/expired chunk is treated as a cache miss.
    const old=await store.get(headKey);
    if(old&&JSON.parse(old).since>p.since)return json({error:"older snapshot"},409);
    const head=JSON.stringify({generation:p.generation,count:p.count,since:p.since,fullAt:p.fullAt});
    // Single-generation publish for every kind: promoting a snapshot
    // atomically retires the previous generation's chunks, so history
    // cache can never accumulate generations (the 500MB incident).
    await store.publishContributors(root,head,old,p.kind==="contributors"?null:INDEX_TTL);
    return json({ok:true});
  }
  return json({error:"invalid operation"},400);
}
