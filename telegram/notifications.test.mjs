import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hmacSignature,parseSignedEvent,publishNotifications,notificationResponse } from "./notifications.mjs";
import { makeNodeNotifyState } from "./notify-oci.mjs";
import { makeWorkerNotifyState } from "./notify-worker.mjs";

const secret="0123456789abcdef0123456789abcdef0123456789abcdef";
const sha="a".repeat(40);
async function request({body={event:"pages-published",sha,cursor:null},ts=Date.now(),bad=false}={}) {
  const raw=JSON.stringify(body);
  const signature=await hmacSignature(secret,ts,raw);
  return new Request("https://bot.example.com/telegram/notify",{
    method:"POST",headers:{
      "Content-Type":"application/json",
      "x-muse-notify-timestamp":String(ts),
      "x-muse-notify-signature":"sha256="+(bad?"0".repeat(64):signature)
    },body:raw
  });
}
function fakeState(profiles=[]) {
  let baseline=null;
  const sent=new Set(),digests=new Map();
  return {
    async getDigest(id){return digests.get(id)||null;},
    async setDigest(id,value){digests.set(id,{...value,codes:[...value.codes]});},
    async getBaseline(){return baseline;},
    async setBaseline(codes){baseline=[...codes];},
    async listProfiles(cursor,limit) {
      const index=Number(cursor||0);
      return {profiles:profiles.slice(index,index+limit),
        cursor:index+limit<profiles.length?String(index+limit):null};
    },
    async wasSent(id,code){return sent.has(id+":"+code);},
    async markSent(id,code){sent.add(id+":"+code);}
  };
}
const event={sha};
const catalog=()=>[];
const user=(chatId,values={})=>({
  chatId,profile:{subscribed:false,watching:[],submitted:[],...values}
});

test("HMAC auth rejects tampering, stale events and missing signature",async()=>{
  const valid=await request();
  assert.deepEqual(await parseSignedEvent(valid,secret),{sha,cursor:undefined});
  assert.equal(await parseSignedEvent(await request({bad:true}),secret),null);
  assert.equal(await parseSignedEvent(await request({ts:Date.now()-3600000}),secret),null);
  assert.equal(await parseSignedEvent(await request({
    body:{event:"pages-published",sha:"BAD",cursor:null}
  }),secret),null);
  const invalid=new Request("https://bot.example.com/telegram/notify",{method:"POST",body:"{}"});
  assert.equal(await parseSignedEvent(invalid,secret),null);
});

test("first publication only initializes baseline, then opts in safely",async()=>{
  const state=fakeState([
    user(42,{subscribed:true}),
    user(43,{watching:["BBB222"]}),
    user(44,{submitted:[{code:"BBB222",url:"https://github.com/ePlus-DEV/muse-invite-hub/issues/90"}]}),
    user(45)
  ]);
  let items=[{code:"AAA111"}];
  const sent=[];
  const args={event,state,catalog:async()=>items,send:async(id,message)=>sent.push({id,message})};
  assert.deepEqual(await publishNotifications(args),{initialized:true,sent:0,complete:true});
  assert.equal(sent.length,0,"must not blast historic codes");
  items=[{code:"AAA111"},{code:"BBB222"}];
  assert.deepEqual(await publishNotifications(args),{sent:3,complete:true});
  assert.deepEqual(sent.map(x=>x.id),[42,43,44]);
  assert.match(sent.find(x=>x.id===44).message,/Your Telegram contribution is now published/);
  assert.match(sent[0].message,/NOT Muse-verified/);
  assert.deepEqual(await publishNotifications(args),{sent:0,complete:true});
  assert.equal(sent.length,3,"no duplicate notification on repeated deployment");
});

test("three rapid Pages publishes become one editable thirty-minute notification",async()=>{
  const state=fakeState([user(42,{subscribed:true})]);
  let items=[{code:"AAA111"}],time=1_800_000_000_000;
  let nextId=101;
  const sent=[],edits=[];
  const args={event,state,catalog:async()=>items,now:time,
    send:async (id,message)=>{
      sent.push({id,message});return {message_id:nextId++};
    },
    edit:async (id,messageId,message)=>{edits.push({id,messageId,message});}
  };
  assert.equal((await publishNotifications(args)).initialized,true);
  items.push({code:"BBB222"});
  assert.equal((await publishNotifications({...args,now:time+1000})).sent,1);
  items.push({code:"CCC333"});
  assert.equal((await publishNotifications({...args,now:time+120000})).sent,1);
  items.push({code:"DDD444"});
  assert.equal((await publishNotifications({...args,now:time+1799000})).sent,1);
  assert.equal(sent.length,1,"One push notification across three rapid deploys");
  assert.equal(edits.length,2);
  assert.equal(edits[0].messageId,101);
  for(const code of ["BBB222","CCC333","DDD444"])
    assert.ok(edits.at(-1).message.includes(code),code);
  assert.deepEqual((await state.getDigest(42)).codes,["BBB222","CCC333","DDD444"]);
  assert.equal((await publishNotifications({...args,now:time+1799001})).sent,0,
    "Repeat deployment must not re-deliver already acknowledged codes");
  items.push({code:"EEE555"});
  assert.equal((await publishNotifications({...args,now:time+1801000})).sent,1);
  assert.equal(sent.length,2,"New thirty-minute window produces a new push");
  assert.equal(edits.length,2);
});

test("expired/deleted Telegram digest falls back to a new message without losing codes",async()=>{
  const state=fakeState([user(42,{subscribed:true})]);
  let items=[{code:"AAA111"}];
  const sent=[],args={event,state,catalog:async()=>items,now:1_800_000_000_000,
    send:async(id,text)=>{sent.push(text);return {message_id:sent.length+100};},
    edit:async()=>{throw Error("Bad Request: message to edit not found");}
  };
  await publishNotifications(args);
  items.push({code:"BBB222"});
  await publishNotifications({...args,now:args.now+1000});
  items.push({code:"CCC333"});
  await publishNotifications({...args,now:args.now+2000});
  assert.equal(sent.length,2);
  assert.match(sent[1],/CCC333/);
  assert.equal(await state.wasSent(42,"CCC333"),true);
});

test("transient digest edit failure retries and accepts Telegram not-modified",async()=>{
  const state=fakeState([user(42,{subscribed:true})]);
  let items=[{code:"AAA111"}],edits=0,failMode="ok";
  const sent=[];
  const args={event,state,catalog:async()=>items,now:1_800_000_000_000,
    send:async(_,text)=>{sent.push(text);return {message_id:141};},
    edit:async()=>{edits++;if(failMode==="timeout")throw Error("network timeout");
      if(failMode==="unchanged")throw Error("Bad Request: message is not modified");}
  };
  await publishNotifications(args);
  items.push({code:"BBB222"});
  await publishNotifications({...args,now:args.now+1000});
  items.push({code:"CCC333"});
  failMode="timeout";
  await assert.rejects(()=>publishNotifications({...args,now:args.now+2000,
    logger:()=>{}}),/network timeout/);
  assert.equal(await state.wasSent(42,"CCC333"),false);
  failMode="unchanged";
  assert.equal((await publishNotifications({...args,now:args.now+3000})).sent,1);
  assert.equal(await state.wasSent(42,"CCC333"),true);
  assert.equal(sent.length,1,"Failed edit must never create duplicate push");
  assert.equal(edits,2,"One failed edit and one idempotent retry");
});

test("pagination and retries preserve per-chat/code delivery markers",async()=>{
  const users=Array.from({length:13},(_,i)=>user(i+1,{subscribed:true}));
  const state=fakeState(users);
  let items=[{code:"AAA111"}];
  const delivered=[];
  const args={event,state,catalog:async()=>items,send:async(id,txt)=>delivered.push(id)};
  await publishNotifications(args);
  items.push({code:"BBB222"});
  const first=await publishNotifications(args);
  assert.equal(first.sent,5);
  assert.equal(first.complete,false);
  assert.equal(first.nextCursor,"5");
  const second=await publishNotifications({...args,event:{sha,cursor:first.nextCursor}});
  assert.deepEqual(second,{sent:5,complete:false,nextCursor:"10"});
  const last=await publishNotifications({...args,event:{sha,cursor:second.nextCursor}});
  assert.deepEqual(last,{sent:3,complete:true});
  assert.equal(delivered.length,13);
  assert.deepEqual(await publishNotifications(args),{sent:0,complete:true});
});

test("transient Telegram failure does not advance baseline",async()=>{
  const state=fakeState([user(42,{subscribed:true})]);
  let items=[{code:"AAA111"}];
  await publishNotifications({event,state,catalog:async()=>items,send:async()=>{}});
  items.push({code:"BBB222"});
  await assert.rejects(()=>publishNotifications({
    event,state,catalog:async()=>items,
    send:async()=>{throw Error("temporary");},
    logger:()=>{}
  }),/temporary/);
  const delivered=[];
  assert.equal((await publishNotifications({
    event,state,catalog:async()=>items,
    send:async id=>delivered.push(id)
  })).sent,1);
  assert.deepEqual(delivered,[42]);
});

test("HTTP endpoint protects secrets and responds with resumable JSON",async()=>{
  const state=fakeState();
  const deps={secret,state,catalog:async()=>[{code:"AAA111"}],send:async()=>{}};
  assert.equal((await notificationResponse(await request({bad:true}),deps)).status,403);
  const result=await notificationResponse(await request(),deps);
  assert.equal(result.status,200);
  assert.deepEqual(await result.json(),{initialized:true,sent:0,complete:true});
});

test("OCI notification state survives process restart without exposing private data",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"muse-notify-"));
  try{
    writeFileSync(join(dir,"private-profiles.json"),JSON.stringify({
      "42":{subscribed:true,watching:[],submitted:[],pending:null}
    }));
    const first=makeNodeNotifyState(dir);
    assert.equal(await first.getBaseline(),null);
    await first.setBaseline(["AAA111"]);
    assert.deepEqual((await first.listProfiles(null,10)).profiles[0].chatId,42);
    await first.markSent(42,"BBB222");
    await first.setDigest(42,{messageId:110,at:Date.now(),codes:["BBB222"]});
    const second=makeNodeNotifyState(dir);
    assert.deepEqual(await second.getDigest(42),await first.getDigest(42));
    assert.deepEqual(await second.getBaseline(),["AAA111"]);
    assert.equal(await second.wasSent(42,"BBB222"),true);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test("Worker storage keeps subscriber records private and supports cursor paging",async()=>{
  const map=new Map();
  map.set("profile:42",JSON.stringify({subscribed:true}));
  map.set("profile:43",JSON.stringify({subscribed:false}));
  const kv={
    async get(key){return map.has(key)?map.get(key):null;},
    async put(key,value){map.set(key,value);},
    async list({prefix,limit,cursor}){
      const keys=[...map.keys()].filter(x=>x.startsWith(prefix)).sort();
      const offset=Number(cursor||0),selected=keys.slice(offset,offset+limit);
      return {keys:selected.map(name=>({name})),
        list_complete:offset+limit>=keys.length,cursor:String(offset+limit)};
    }
  };
  const state=makeWorkerNotifyState(kv);
  assert.equal(await state.getBaseline(),null);
  await state.setBaseline(["AAA111"]);
  assert.deepEqual(await state.getBaseline(),["AAA111"]);
  const page=await state.listProfiles(undefined,1);
  assert.equal(page.profiles[0].chatId,42);
  assert.equal(page.cursor,"1");
  assert.equal((await state.listProfiles(page.cursor,1)).profiles[0].chatId,43);
  assert.equal(await state.wasSent(42,"BBB222"),false);
  await state.markSent(42,"BBB222");
  assert.equal(await state.wasSent(42,"BBB222"),true);
  const digest={messageId:140,at:Date.now(),codes:["BBB222"]};
  await state.setDigest(42,digest);
  assert.deepEqual(await state.getDigest(42),digest);
});


test("master switch and each category are evaluated per recipient",async()=>{
  const state=fakeState([
    user(1,{subscribed:true,notifications:{enabled:false},watching:["BBB222"]}),
    user(2,{subscribed:false,notifications:{personal:false,watched:false},watching:["BBB222"],submitted:[{code:"BBB222"}]}),
    user(3,{watching:["BBB222"],notifications:{watched:true}}),
    user(4,{submitted:[{code:"BBB222"}],notifications:{personal:true}}),
    user(5,{subscribed:true,notifications:{watched:false,personal:false}})
  ]);
  let items=[{code:"AAA111"}];
  const delivered=[],args={event,state,catalog:async()=>items,send:async(id)=>{delivered.push(id);}};
  await publishNotifications(args);
  items.push({code:"BBB222"});
  assert.equal((await publishNotifications(args)).sent,3);
  assert.deepEqual(delivered,[3,4,5]);
});

test("quota changes notify opted-in watchers only, not defaults or repeat deploys",async()=>{
  const state=fakeState([
    user(1,{watching:["AAA111"],notifications:{quota:true}}),
    user(2,{subscribed:true,watching:["AAA111"]}),
    user(3,{watching:["AAA111"],notifications:{enabled:false,quota:true}})
  ]);
  let items=[{code:"AAA111",reportedRemaining:10,usageReportedAt:"2026-11-25"}];
  const delivered=[],args={event,state,catalog:async()=>items,send:async(id,text)=>{delivered.push({id,text});}};
  await publishNotifications(args);
  items=[{...items[0],reportedRemaining:7,usageReportedAt:"2026-11-26",quotaUpdateCount:1}];
  assert.equal((await publishNotifications(args)).sent,1);
  assert.equal(delivered[0].id,1);
  assert.match(delivered[0].text,/Reported remaining: 7/);
  assert.equal((await publishNotifications(args)).sent,0);
  items=[{...items[0],usageReportedAt:"2026-11-27"}];
  assert.equal((await publishNotifications(args)).sent,0,"same remaining is not a quota change");
});

test("frequency is private: immediate sends, one-hour window edits",async()=>{
  const state=fakeState([user(1,{subscribed:true,notifications:{minutes:0}}),
    user(2,{subscribed:true,notifications:{minutes:60}})]);
  let items=[{code:"AAA111"}];
  const sent=[],edited=[],t=1_800_000_000_000;
  const args={event,state,catalog:async()=>items,send:async(id)=>{sent.push(id);return {message_id:sent.length};},
    edit:async(id)=>{edited.push(id);}};
  await publishNotifications({...args,now:t});
  items.push({code:"BBB222"});await publishNotifications({...args,now:t+1000});
  items.push({code:"CCC333"});await publishNotifications({...args,now:t+1800000});
  assert.deepEqual(sent,[1,2,1]);
  assert.deepEqual(edited,[2]);
});

test("blocked Telegram recipient never stalls other users or baseline advancement",async()=>{
  const state=fakeState([user(1,{subscribed:true}),user(2,{subscribed:true})]);
  let items=[{code:"AAA111"}];
  const delivered=[],args={event,state,catalog:async()=>items,send:async(id)=>{
    if(id===1)throw Object.assign(Error("Forbidden: bot was blocked by the user"),{status:403});
    delivered.push(id);
  }};
  await publishNotifications(args);
  items.push({code:"BBB222"});
  assert.deepEqual(await publishNotifications(args),{sent:1,complete:true});
  assert.deepEqual(delivered,[2]);
  assert.equal(await state.wasSent(1,"BBB222"),false);
  assert.equal((await publishNotifications(args)).sent,0);
});

test("notification provides compact linked codes, clean copy grid and browse button for the latest 12 codes",async()=>{
  const {notificationTransport}=await import("./notification-view.mjs");
  const state=fakeState([user(42,{subscribed:true,language:"vi"})]);
  const calls=[];
  let items=[];
  const args={event,state,catalog:async()=>items,...notificationTransport(async(method,data)=>{
    calls.push({method,data});return {message_id:10};
  })};
  await publishNotifications(args);
  items=Array.from({length:1289},(_,i)=>({code:String(i).padStart(6,"0"),feedbackIssueNumber:i+1}));
  await publishNotifications(args);
  const {method,data}=calls[0];
  assert.equal(method,"sendMessage");
  assert.equal(data.parse_mode,"HTML");
  assert.equal(data.reply_markup.inline_keyboard.length,6,"4 copy rows of 3 + browse-all + join-channel rows");
  assert.deepEqual(data.reply_markup.inline_keyboard.slice(0,4).map(r=>r.length),[3,3,3,3]);
  const copyButtons=data.reply_markup.inline_keyboard.slice(0,4).flat();
  assert.deepEqual(copyButtons.map(b=>b.copy_text.text),items.slice(-12).reverse().map(i=>i.code));
  assert.deepEqual(copyButtons.map(b=>b.text),items.slice(-12).reverse().map(i=>i.code),
    "multi-code copy buttons avoid redundant clipboard emojis and repeated Copy text");
  assert.match(data.text,/Có 1289 mã mời Muse Invite Hub mới/);
  assert.match(data.text,/<b><a href="https:\/\/muse\.eplus\.dev\/codes\/001288\/">001288<\/a><\/b>/);
  assert.doesNotMatch(data.text,/🔗 Chi tiết/);
  const footerButton=data.reply_markup.inline_keyboard[4][0];
  assert.equal(footerButton.url,"https://muse.eplus.dev/#codes");
  assert.match(footerButton.text,/Xem tất cả mã \(\+1277\)/);
  assert.deepEqual(data.reply_markup.inline_keyboard[5][0],
    {text:"📣 Tham gia kênh",url:"https://t.me/muse_invite_hub"});
  assert.doesNotMatch(data.text,/000000/);
  assert.equal((await publishNotifications(args)).sent,0);
});

test("single, 4-code, 6-code and quota notifications render clean balanced grids",async()=>{
  const {notificationTransport,notificationView}=await import("./notification-view.mjs");
  const single=notificationView("vi","A & B",[{code:"IT8ZP2"}]);
  const calls=[];
  const transport=notificationTransport(async(method,payload)=>calls.push([method,payload]));
  await transport.send(1,single.text,single);
  const [method,data]=calls[0];
  assert.equal(method,"sendMessage");
  assert.match(data.text,/^<b>A &amp; B<\/b>\n\n<b><a href="https:\/\/muse\.eplus\.dev\/codes\/IT8ZP2\/">IT8ZP2<\/a><\/b>/);
  assert.match(data.text,/Nhấn vào mã để xem chi tiết/);
  assert.deepEqual(data.reply_markup.inline_keyboard,[
    [{text:"IT8ZP2",copy_text:{text:"IT8ZP2"}}],
    [{text:"Xem tất cả mã",url:"https://muse.eplus.dev/#codes"}],
    [{text:"📣 Tham gia kênh",url:"https://t.me/muse_invite_hub"}]
  ]);
  const four=notificationView("en","4 new codes",["AAA111","BBB222","CCC333","DDD444"].map(code=>({code})));
  assert.deepEqual(four.reply_markup.inline_keyboard.map(r=>r.length),[2,2,1,1]);
  const six=notificationView("vi","Có 6 mã mời Muse Invite Hub mới",
    ["UOTM0E","7DJPBY","4BMMUZ","UHUDDV","8A0EXB","X6OP05"].map(code=>({code})));
  assert.deepEqual(six.reply_markup.inline_keyboard.map(r=>r.length),[3,3,1,1]);
  assert.doesNotMatch(six.text,/🔗 Chi tiết|📋/);
  const updated=notificationView("en","A & B",[{code:"ABC123",detail:"Reported remaining: 0 & <script>"}]);
  await transport.edit(1,88,updated.text,updated);
  const [edit,payload]=calls[1];
  assert.equal(edit,"editMessageText");
  assert.equal(payload.message_id,88);
  assert.match(payload.text,/Reported remaining: 0 &amp; &lt;script&gt;/);
  assert.equal(payload.reply_markup.inline_keyboard[0][0].copy_text.text,"ABC123");
  const multiQuota=notificationView("vi","Cập nhật 2 mã mời",[
    {code:"ABC123",detail:"Lượt còn lại được báo cáo: 7 (2026-11-26)"},
    {code:"DEF456",detail:"Lượt còn lại được báo cáo: 0 (2026-11-26)"}
  ]);
  assert.match(multiQuota.text,/• <b><a href="https:\/\/muse\.eplus\.dev\/codes\/ABC123\/">ABC123<\/a><\/b> — Lượt còn lại/);
  assert.deepEqual(multiQuota.reply_markup.inline_keyboard.map(r=>r.length),[2,1,1]);
  let attempts=0;
  await assert.rejects(notificationTransport(async()=>{attempts++;throw Error("timeout");}).send(1,single.text,single));
  assert.equal(attempts,1);
});

test("signed error stage survives lease release and hides private values",async()=>{
  const state=fakeState([user(42,{subscribed:true})]);
  await state.setBaseline(["U:AAA111"]);
  state.acquireDelivery=async()=>({});
  state.releaseDelivery=async()=>{};
  const deps={state,secret,catalog:async()=>[{code:"BBB222"}],
    send:async()=>{throw Error("profile:42");}};
  let r=await notificationResponse(await request(),deps);
  assert.equal(r.status,503);
  assert.equal(r.headers.get("X-Muse-Notify-Error"),"send:failure");
  state.getBaseline=async()=>{throw Error("D1_ERROR: daily write limit exceeded for profile:42");};
  r=await notificationResponse(await request(),deps);
  assert.equal(r.headers.get("X-Muse-Notify-Error"),"state-getBaseline:limit");
  assert.equal(await r.text(),"retry");
});

test("D1 error causes expose safe storage and quota categories",async()=>{
  for(const [detail,label] of [["database or disk is full","storage"],["Exceeded maximum DB size.","storage"],["maximum account storage limit","storage"],["daily row write limit","limit"],["SQLITE_BUSY","busy"]]){
    const state=fakeState();
    state.getBaseline=async()=>{throw Error("D1_ERROR",{cause:Error(detail+" profile:42")});};
    const r=await notificationResponse(await request(),{state,secret,catalog:async()=>[]});
    assert.equal(r.headers.get("X-Muse-Notify-Error"),"state-getBaseline:"+label);
  }
});

test("large batches roll over in one message and retain every delivery marker",async()=>{
  const state=fakeState([user(42,{subscribed:true})]);
  const items=[{code:"AAA111"}],start=1_800_000_000_000;
  let pushes=0;
  const edits=[];
  const publish=offset=>publishNotifications({state,event,now:start+offset,catalog:async()=>items,
    send:async()=>({message_id:++pushes}),
    edit:async(id,messageId,text)=>edits.push({messageId,text})});
  await publish(0);
  for(let i=0;i<30;i++)items.push({code:"XYZ"+String(i).padStart(3,"0"),feedbackIssueNumber:i+1});
  await publish(1);
  assert.equal((await state.getDigest(42)).codes.at(-1),"XYZ029");
  assert.equal((await state.getDigest(42)).codes.length,25);
  for(const {code} of items.slice(1))assert.ok(await state.wasSent(42,code));
  items.push({code:"BBB222",feedbackIssueNumber:32},{code:"AAA333",feedbackIssueNumber:31});
  await publish(1000);
  assert.match(edits[0].text,/BBB222.*AAA333.*XYZ029/s);
  items.push({code:"CCC333"});
  await publish(1800000);
  assert.equal(pushes,1);
  assert.deepEqual(edits.map(e=>e.messageId),[1,1]);
  assert.match(edits[1].text,/CCC333.*BBB222/s);
  const digest=await state.getDigest(42);
  assert.equal(digest.at,start+1);
  assert.equal(digest.codes.length,25);
  assert.deepEqual(digest.codes.slice(-2),["BBB222","CCC333"]);
  items.push({code:"DDD444"});
  await publish(1800001);
  assert.equal(pushes,2);
});
