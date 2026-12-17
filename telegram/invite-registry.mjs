// Private coordination for publication. Only public GitHub numbers, never
// sender data, Issue bodies or credentials, belong in this table.
import { hmacSignature } from "./notifications.mjs";
export const REGISTRY_PATH="/internal/invite-registry/v1";
export const DOMAIN="invite-registry-v1.";
const states=new Set(["reserved","issue_open","pr_open","merged","published","rejected","withdrawn"]);
const codeOK=v=>typeof v==="string"&&/^[A-Z0-9]{6}$/.test(v);
const id=v=>Number.isSafeInteger(v)&&v>0;
const uuid=v=>typeof v==="string"&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v);
const batch=values=>Array.isArray(values)&&values.length>0&&values.length<=200&&
  values.every(codeOK)&&new Set(values).size===values.length;
function validRow(r) {
  return r&&states.has(r.state)&&(r.version===null||uuid(r.version))&&
    (r.state==="reserved"?r.issue===null:id(r.issue))&&
    (r.pr===null||id(r.pr))&&(!["pr_open","merged"].includes(r.state)||id(r.pr))&&
    (!["issue_open","reserved"].includes(r.state)||r.pr===null)&&
    (r.lock===undefined||r.lock===false||(r.lock===true&&r.state==="issue_open"));
}

export function inviteRegistry(db,now=Date.now) {
  let initialized;
  return async function registry(p) {
    initialized??=db.prepare(`CREATE TABLE IF NOT EXISTS invite_registry(
      code TEXT PRIMARY KEY, state TEXT NOT NULL, issue INTEGER, pr INTEGER,
      version TEXT NOT NULL, expires INTEGER NOT NULL)`).run();
    await initialized;
    const time=now();
    if(p.action==="list"&&(p.after===""||codeOK(p.after))) {
      const {results}=await db.prepare("SELECT * FROM invite_registry WHERE code>? ORDER BY code LIMIT 500")
        .bind(p.after).all();
      return {rows:results,time};
    }
    if(p.action==="read"&&batch(p.codes)) {
      const {results}=await db.prepare("SELECT * FROM invite_registry WHERE code IN (SELECT value FROM json_each(?))")
        .bind(JSON.stringify(p.codes)).all();
      return {rows:results,time};
    }
    if(p.action!=="write"||!Array.isArray(p.rows)||!batch(p.rows.map(r=>r?.code))||!p.rows.every(validRow))
      throw new TypeError("Invalid registry request");
    const version=crypto.randomUUID();
    const rows=p.rows.map(r=>[r.code,r.state,r.issue,r.pr,r.version,r.state==="reserved"||r.lock?time+120000:0]);
    // Compare every expected version before changing any code in a group.
    // Materialize conflicts once, outside the per-row upsert loop.
    const result=await db.prepare(`WITH incoming AS MATERIALIZED (
      SELECT value->>0 AS code,value->>1 AS state,value->>2 AS issue,value->>3 AS pr,
             value->>4 AS expected,value->>5 AS expires FROM json_each(?)
    ), conflicts AS MATERIALIZED (
      SELECT 1 FROM incoming i LEFT JOIN invite_registry r ON r.code=i.code
      WHERE r.version IS NOT i.expected LIMIT 1
    )
    INSERT INTO invite_registry(code,state,issue,pr,version,expires)
      SELECT code,state,issue,pr,?,expires FROM incoming WHERE NOT EXISTS(SELECT 1 FROM conflicts)
      ON CONFLICT(code) DO UPDATE SET state=excluded.state,issue=excluded.issue,
        pr=excluded.pr,version=excluded.version,expires=excluded.expires`)
      .bind(JSON.stringify(rows),version).run();
    return {ok:result.meta.changes===rows.length,version};
  };
}

export async function handleRegistry(request,env,equal) {
  const secret=env.TELEGRAM_NOTIFY_SECRET;
  const reply=(body,status)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
  if(request.method!=="POST")return reply({},405);
  if(!env.BOT_DB?.prepare||typeof secret!=="string"||secret.length<24)return reply({},503);
  const ts=request.headers.get("x-registry-timestamp");
  const sig=request.headers.get("x-registry-signature");
  if(!/^\d{13}$/.test(ts||"")||Math.abs(Date.now()-Number(ts))>300000||
    !/^[a-f0-9]{64}$/.test(sig||""))return reply({},403);
  if(Number(request.headers.get("content-length"))>64000)return reply({},413);
  const raw=await request.text();
  if(new TextEncoder().encode(raw).length>64000)return reply({},413);
  if(!await equal(sig,await hmacSignature(secret,ts,DOMAIN+raw)))return reply({},403);
  try {
    const payload=JSON.parse(raw);
    return reply(await inviteRegistry(env.BOT_DB)(payload),200);
  }catch(error){
    return reply({},error instanceof SyntaxError||error instanceof TypeError?400:503);
  }
}
