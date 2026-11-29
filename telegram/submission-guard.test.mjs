import test from "node:test";
import assert from "node:assert/strict";
import {SubmissionGuard, guardedSubmission, atomicWriteAllowed} from "./submission-guard.mjs";

function storage(){
  const data=new Map();let alarm=null;
  return {
    async get(key){return structuredClone(data.get(key));},
    async put(key,value){if(typeof key==="string")data.set(key,structuredClone(value));
      else for(const [k,v] of Object.entries(key))data.set(k,structuredClone(v));},
    async getAlarm(){return alarm;},async setAlarm(value){alarm=value;},
    async list(){return new Map(data);},async delete(keys){for(const key of keys)data.delete(key);}
  };
}
function namespace(submit){
  const instances=new Map(), stores=new Map();
  return {idFromName:name=>name,get(name){
    if(!stores.has(name))stores.set(name,storage());
    if(!instances.has(name))instances.set(name,new SubmissionGuard({storage:stores.get(name)},{GITHUB_ISSUES_TOKEN:"test"},submit));
    return {fetch:(url,init)=>instances.get(name).fetch(new Request(url,init))};
  },restart(){instances.clear();}};
}
test("concurrent same-code confirmations from separate senders create a single issue, even after restart",async()=>{
  let writes=0;
  const ns=namespace(async()=>{writes++;await new Promise(r=>setTimeout(r,10));return {kind:"submitted",url:"https://github.com/ePlus-DEV/muse-invite-hub/issues/1"};});
  const [one,two]=await Promise.all([
    guardedSubmission(ns,{code:"ABC123",updateId:1,username:"alice_dev"}),
    guardedSubmission(ns,{code:"ABC123",updateId:2,username:"other_dev"})
  ]);
  assert.equal(writes,1);assert.equal(one.kind,"submitted");assert.equal(two.kind,"pending");
  assert.equal(one.url,two.url);ns.restart();
  assert.equal((await guardedSubmission(ns,{code:"ABC123",updateId:3,username:"alice_dev"})).kind,"pending");
  assert.equal(writes,1);
});
test("concurrent confirmations cannot bypass per-chat cooldown; retries and feedback are separate",async()=>{
  const ns=namespace(async()=>{throw Error("unexpected GitHub call");});
  const allow=(id,code,kind="submit",chatId=7)=>atomicWriteAllowed(ns,{chatId,updateId:id,kind,code});
  assert.deepEqual(await Promise.all([allow(10,"ABC123"),allow(11,"XYZ789")]),[true,false]);
  assert.equal(await allow(10,"ABC123"),true);
  assert.equal(await allow(12,"ABC123"),false);
  assert.equal(await allow(13,"ABC123","report"),true);
  assert.equal(await allow(14,"ABC123","report"),false);
  assert.equal(await allow(15,"XYZ789","submit",8),true);
});
test("upstream error does not permanently lock an invite",async()=>{
  let calls=0;
  const ns=namespace(async()=>{if(++calls===1)throw Error("temporary failure");return {kind:"pending",url:"existing"};});
  const payload={code:"ABC123",updateId:1,username:"alice_dev"};
  await assert.rejects(()=>guardedSubmission(ns,payload),/temporary failure/);
  assert.equal((await guardedSubmission(ns,payload)).kind,"pending");
  assert.equal(calls,2);
});
