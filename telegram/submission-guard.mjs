/* Durable Object guards Cloudflare submissions across isolates. No secrets or chat
 * IDs enter public issues; the existing GitHub catalog/consent checks still apply. */
import { inviteRegistry } from "./invite-registry.mjs";
import { submitNewCode } from "./github.mjs";
import { TELEGRAM_USERNAME } from "./bot.mjs";
import { writeDecision, WRITE_DAY_MS } from "./write-limit.mjs";
const CODE=/^[A-Z0-9]{6}$/;
const USER=TELEGRAM_USERNAME;
const COOLDOWN=60_000;
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{"content-type":"application/json"}});
async function call(namespace,name,path,payload){
  if(!namespace)throw Error("Missing distributed submission guard");
  const stub=namespace.get(namespace.idFromName(name));
  const response=await stub.fetch("https://guard.internal/"+path,{method:"POST",body:JSON.stringify(payload)});
  if(!response.ok)throw Error("Submission guard HTTP "+response.status);
  return response.json();
}
export const guardedSubmission=(namespace,payload)=>call(namespace,"code:"+payload.code,"submit",payload);
export const atomicWriteAllowed=async(namespace,payload)=>(await call(namespace,"write-budget","allow",payload)).allowed===true;
export class SubmissionGuard {
  constructor(ctx,env,submit=submitNewCode){
    this.storage=ctx.storage; this.env=env; this.submit=submit; this.tail=Promise.resolve();
  }
  // Explicit serialization spans network awaits, unlike DO input gates alone.
  fetch(request){
    const work=this.tail.catch(()=>{}).then(()=>this.handle(request));
    this.tail=work.catch(()=>{});
    return work;
  }
  async handle(request){
    if(request.method!=="POST")return json({},405);
    let p;try{p=await request.json();}catch{return json({},400);}
    if(new URL(request.url).pathname==="/allow"){
      if(!Number.isSafeInteger(p.chatId)||!Number.isSafeInteger(p.updateId)||p.updateId<0||
         !["submit","report"].includes(p.kind)||!CODE.test(p.code||""))return json({},400);
      const now=Date.now(), key="chat:"+p.chatId;
      const personal=await this.storage.get(key);
      const global=await this.storage.get("global");
      const input={kind:p.kind,updateId:p.updateId,code:p.code,now};
      const decision=writeDecision(personal,input);
      if(!decision.allowed)return json({allowed:false});
      if(!decision.retry&&p.kind==="submit"&&(personal||[]).some(row=>row.kind==="submit"&&
        (now-row.at<COOLDOWN || (row.code===p.code&&now-row.at<WRITE_DAY_MS))))return json({allowed:false});
      const shared=p.kind==="submit"?writeDecision(global,{...input,scope:"global"}):null;
      if(shared&&!shared.allowed)return json({allowed:false});
      // Put both histories together atomically. All requests use a single budget DO.
      const entries={[key]:decision.history};
      if(shared)entries.global=shared.history;
      await this.storage.put(entries);
      // One alarm removes expired private rate history; no public chat data.
      if(await this.storage.getAlarm()===null)await this.storage.setAlarm(now+WRITE_DAY_MS);
      return json({allowed:true});
    }
    if(new URL(request.url).pathname!=="/submit"||typeof p.code!=="string"||!CODE.test(p.code||"")||
       !Number.isSafeInteger(p.updateId)||p.updateId<0||!USER.test(p.username||""))return json({},400);
    const now=Date.now(), receipt=await this.storage.get("receipt");
    if(receipt?.code===p.code&&receipt.expires>now){
      return json({...receipt.result,kind:"pending"});
    }
    const result=await this.submit(p.code,p.updateId,this.env.GITHUB_ISSUES_TOKEN,p.username,inviteRegistry(this.env.BOT_DB));
    if(result.kind==="submitted"){
      await this.storage.put("receipt",{code:p.code,result,expires:now+WRITE_DAY_MS});
      await this.storage.setAlarm(now+WRITE_DAY_MS);
    }
    return json(result);
  }
  alarm(){
    const work=this.tail.catch(()=>{}).then(()=>this.cleanup());
    this.tail=work.catch(()=>{});
    return work;
  }
  async cleanup(){
    const now=Date.now();
    const expired=[];
    for(const [key,value] of await this.storage.list()){
      if(key==="receipt"){if(value.expires<=now)expired.push(key);}
      else if(Array.isArray(value)&&!value.some(row=>now-row.at<WRITE_DAY_MS))expired.push(key);
    }
    if(expired.length)await this.storage.delete(expired);
    if((await this.storage.list({limit:1})).size)await this.storage.setAlarm(now+WRITE_DAY_MS);
  }
}
