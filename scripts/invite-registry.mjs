import { hmacSignature } from "../telegram/notifications.mjs";
import { DOMAIN, REGISTRY_PATH } from "../telegram/invite-registry.mjs";

export function registryClient(env=process.env,request=fetch) {
  const secret=env.TELEGRAM_NOTIFY_SECRET;
  if(!env.TELEGRAM_NOTIFY_URL||!secret||secret.length<24)throw Error("Invite registry not configured");
  const url=new URL(env.TELEGRAM_NOTIFY_URL);
  if(url.protocol!=="https:"||url.username||url.password||url.search||url.hash||url.pathname!=="/telegram/notify")
    throw Error("Invalid invite registry endpoint");
  url.pathname=REGISTRY_PATH;
  return async payload=>{
    const body=JSON.stringify(payload),ts=String(Date.now());
    const sig=await hmacSignature(secret,ts,DOMAIN+body);
    const res=await request(url,{method:"POST",redirect:"error",signal:AbortSignal.timeout(20000),
      headers:{"Content-Type":"application/json","X-Registry-Timestamp":ts,"X-Registry-Signature":sig},body});
    if(!res.ok)throw Error("Invite registry HTTP "+res.status);
    return res.json();
  };
}
const row=(code,state,issue,pr,version=null)=>({code,state,issue,pr,version});
const inactive=r=>["rejected","withdrawn","reserved"].includes(r.state);
async function commit(client,rows){
  const result=await client({action:"write",rows});
  if(result.ok!==true||!result.version)throw Error("Invite registry changed concurrently. Retry from current GitHub state.");
  return result.version;
}

// Called only after the trusted planner or independent merge gate has
// established all codes are new. D1 can veto a write, never authorize one.
export async function claimProposal(codes,issue,pr=null,client=registryClient()){
  const check=await inspectProposal(codes,issue,client);
  return check.claim(pr);
}

// Read before scanning GitHub, but acquire the lock only after checking
// open PRs and existing branches. A stale snapshot loses the version check.
export async function inspectProposal(codes,issue,client=registryClient()){
  if(!codes.length||codes.length>10)throw Error("Invalid proposal size");
  const {rows,time}=await client({action:"read",codes});
  if(!Number.isSafeInteger(time)||!Array.isArray(rows))throw Error("Invalid registry response");
  const original=rows[0]?.issue;
  const earlierIssue=Number.isSafeInteger(original)&&original>0&&original<issue&&
    codes.every(code=>rows.some(r=>r.code===code&&r.issue===original&&
      ["issue_open","pr_open"].includes(r.state))) ? original : null;
  return {earlierIssue,claim:(pr=null)=>claimSnapshot(codes,issue,pr,client,rows,time)};
}

async function claimSnapshot(codes,issue,pr,client,rows,time){
  const changes=[];
  for(const code of codes){
    const old=rows.find(r=>r.code===code);
    if(old?.expires>time)throw Error("Invite reservation busy. Retry after two minutes.");
    if(old&&!inactive(old)&&(old.issue!==issue||["merged","published"].includes(old.state)||
      (old.pr!==null&&old.pr!==pr))){
      const ref=old.pr?"PR #"+old.pr:"Issue #"+old.issue;
      return {conflict:"Invite "+code+" is already tracked by "+ref+". Check the original submission."};
    }
    changes.push({...row(code,pr?"pr_open":"issue_open",issue,pr,old?.version),lock:!pr});
  }
  let version=await commit(client,changes);
  return {
    async renew(){
      version=await commit(client,changes.map(r=>({...r,version})));
    },
    async opened(number,superseded=null){
      const next=codes.map(code=>row(code,"pr_open",issue,number,version));
      if(superseded&&!codes.includes(superseded)){
        const previous=await client({action:"read",codes:[superseded]});
        const prior=previous.rows.find(r=>r.code===superseded && r.issue===issue &&
          r.pr===number && r.state==="pr_open");
        if(prior)next.push(row(prior.code,"withdrawn",issue,number,prior.version));
      }
      return commit(client,next);
    },
    merged:()=>commit(client,codes.map(code=>row(code,"merged",issue,pr,version)))
  };
}

// Called only after GitHub confirms the tracked bot PR closed unmerged.
export async function releaseOrphan(pr,issue,client=registryClient()){
  if(pr.state!=="closed"||pr.merged!==false||pr.merged_at||
     pr.head?.ref!=="auto/issue-"+issue+"-invite")return 0;
  const match=/^data: review ([A-Z0-9]{6}(?:, [A-Z0-9]{6}){0,9}) invite \(issue #(\d+)\)$/.exec(pr.title);
  if(!match||Number(match[2])!==issue)return 0;
  const codes=match[1].split(", ");
  const {rows}=await client({action:"read",codes});
  const changes=rows.filter(r=>codes.includes(r.code)&&r.state==="pr_open"&&
    r.issue===issue&&r.pr===pr.number).map(r=>row(r.code,"withdrawn",issue,pr.number,r.version));
  return syncChanges(client,changes);
}

export async function registrySnapshot(client){
  const existing=new Map();
  let after="",time;
  for(;;){
    const page=await client({action:"list",after});
    time??=page.time;
    for(const item of page.rows){
      if(item.code<=after)throw Error("Invalid invite registry cursor");
      existing.set(item.code,item);
      after=item.code;
    }
    if(page.rows.length<500)return {existing,time};
  }
}
async function syncChanges(client,changes){
  for(let i=0;i<changes.length;i+=200)await commit(client,changes.slice(i,i+200));
  return changes.length;
}

// Only a verified production deploy may promote a code to published.
export async function syncPublished(catalog,client=registryClient()){
  if(!Array.isArray(catalog)||!catalog.length)throw Error("Empty production catalog");
  const live=new Map();
  for(const {code,feedbackIssueNumber:issue} of catalog){
    if(typeof code!=="string"||!/^[A-Z0-9]{6}$/.test(code)||live.has(code)||
       !Number.isSafeInteger(issue)||issue<=0)throw Error("Invalid production mapping");
    live.set(code,issue);
  }
  const {existing}=await registrySnapshot(client),changes=[];
  for(const [code,issue] of live){
    const old=existing.get(code);
    if(old?.state==="published"&&old.issue===issue)continue;
    changes.push(row(code,"published",issue,old?.issue===issue?old.pr:null,old?.version));
  }
  for(const old of existing.values())if(old.state==="published"&&!live.has(old.code))
    changes.push(row(old.code,"withdrawn",old.issue,old.pr,old.version));
  return syncChanges(client,changes);
}

// Reuse the lifecycle job's complete open lists. Prefer the first eligible
// Issue, but never displace an existing PR with a competing submission.
export async function reconcileRegistry({issues,prs,catalog,plan,client=registryClient(),snapshot}){
  const {existing,time}=snapshot??await registrySnapshot(client);
  const main=new Map(catalog.map(r=>[r.code,r]));
  const active=new Map(),changes=[],unreadable=new Set();
  const proposals=new Map();
  for(const pr of prs){
    const match=/^auto\/issue-([1-9]\d*)-invite$/.exec(pr.head?.ref);
    if(match&&pr.head.repo?.full_name==="ePlus-DEV/muse-invite-hub"&&pr.base?.ref==="main"&&
      ["eplus-bot","github-actions[bot]"].includes(pr.user?.login))proposals.set(Number(match[1]),pr.number);
  }
  // Consider already-open PRs before pending Issues, keeping groups intact.
  const ordered=[...issues].sort((a,b)=>Number(proposals.has(b.number))-Number(proposals.has(a.number))||a.number-b.number);
  for(const issue of ordered){
    if(issue.state!=="open"||issue.pull_request||/^\s*\[withdrawn\]/i.test(issue.title))continue;
    let result;
    try { result=plan(issue,catalog); }
    catch { unreadable.add(issue.number); continue; }
    if(result.outcome!=="proposal"||result.kind!=="invite")continue;
    const codes=result.codes||[result.code];
    const pr=proposals.get(issue.number)??null;
    if(codes.some(code=>main.has(code)||active.has(code)))continue;
    for(const code of codes)active.set(code,row(code,pr?"pr_open":"issue_open",issue.number,pr));
  }
  for(const code of new Set([...existing.keys(),...active.keys()])){
    const old=existing.get(code);
    if(old?.expires>time||old?.state==="published")continue;
    let next=active.get(code);
    if(main.has(code)){
      if(!old?.pr||main.get(code).feedbackIssueNumber!==old.issue)continue;
      next=row(code,"merged",old.issue,old.pr);
    }else if(!next){
      if(!old?.issue||inactive(old)||unreadable.has(old.issue))continue;
      const withdrawn=issues.some(i=>i.number===old.issue&&/^\s*\[withdrawn\]/i.test(i.title));
      next=row(code,withdrawn?"withdrawn":"rejected",old.issue,old.pr);
    }
    if(old?.state===next.state&&old.issue===next.issue&&old.pr===next.pr)continue;
    changes.push({...next,version:old?.version??null});
  }
  return syncChanges(client,changes);
}
