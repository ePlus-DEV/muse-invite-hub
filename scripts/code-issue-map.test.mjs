import test from "node:test";
import assert from "node:assert/strict";
import {
  issueMarker, issueCode, issueCodes, reviewedFreeformInviteCode, parseInviteCodes, originalIssueNumber, canonicalThreadBody,
  syncCodeIssueMap, validIssueMap, resolveExistingIssue, withCanonicalIssueRefs
} from "./code-issue-map.mjs";
import { feedbackCodeForIssue, shouldReopen, unrelatedReferralCode, hasForeignCodeReference, reopenOnFeedback } from "./reopen-code-feedback.mjs";

const contributor = {id:"community-issue-55",code:"IY56PP"};
const seeded = {id:"eplus-owner-dpnihh",code:"DPNIHH"};
const foreign = {id:"jx-issue-63",code:"UPWS4W"};
const oldIssue={number:55,title:"[Invite] IY56PP",state:"closed",
  body:"### Invite code\n\nIY56PP\n\n### Code source\n\nGitHub (my own code)"};
const regularComment={id:101,body:"Code: IY56PP\nResult: Muse rejected my code",
  user:{login:"reviewer",type:"User"}};

test("parse original contribution Issue, but never treat foreign repo issue IDs as local",()=>{
  assert.equal(originalIssueNumber(contributor),55);
  assert.equal(originalIssueNumber(seeded),null);
  assert.equal(originalIssueNumber(foreign),null);
  assert.equal(issueCode(oldIssue),"IY56PP");
  assert.equal(issueCode({...oldIssue,pull_request:{url:"fake"}}),null);
  assert.equal(issueCode({...oldIssue,body:"### Invite code\n\nOTHER1"}),"OTHER1");
  assert.equal(issueCode({number:5,title:"[Code] ABC123",body:issueMarker("ABC123")}),"ABC123");
  assert.throws(()=>issueMarker("../evil"),/Invalid invite code/);
});

test("retain contributor Issue and create one canonical thread for manually-added or external codes",async()=>{
  const apiIssues=[oldIssue];const created=[];
  const entries=[contributor,seeded,foreign];
  const create=async field=>{
    const issue={number:100+created.length,title:field.title,body:field.body,state:"open"};
    created.push(issue);
    return issue;
  };
  const map=await syncCodeIssueMap(entries,async()=>apiIssues,create);
  assert.deepEqual(map,{IY56PP:55,DPNIHH:100,UPWS4W:101});
  assert.equal(created.length,2);
  assert.match(created[0].body,/muse-code-feedback-thread: DPNIHH/);
  assert.match(created[0].body,/https:\/\/muse\.eplus\.dev\/codes\/DPNIHH\//);
  assert.ok(validIssueMap(map,entries));
  const rerun=await syncCodeIssueMap(entries,async()=>apiIssues,create);
  assert.deepEqual(rerun,map);
  assert.equal(created.length,2,"idempotent rerun must never duplicate Issues");
});

test("canonical owner mapping survives unrelated Issue numbers and old foreign references",async()=>{
  const entries=[foreign,seeded];
  const already={number:97,title:"[Code] UPWS4W",body:canonicalThreadBody(foreign),state:"closed"};
  const map=await syncCodeIssueMap(entries,async()=>[already],async fields=>({
    number:98,title:fields.title,body:fields.body
  }));
  assert.deepEqual(map,{UPWS4W:97,DPNIHH:98});
  assert.equal(resolveExistingIssue(foreign,[oldIssue]),null);
  assert.equal(resolveExistingIssue(contributor,[oldIssue]),oldIssue);
  assert.equal(validIssueMap({IY56PP:55},entries),false);
});

test("reuse original count / Invite Issues and already-created feedback threads without duplication",async()=>{
  const published = [
    {id:"eplus-owner-dpnihh",code:"DPNIHH",feedbackIssueNumber:14},
    {id:"jx-issue-19",code:"ARKHZZ",feedbackIssueNumber:28},
    {id:"community-issue-55",code:"IY56PP",feedbackIssueNumber:55},
    {id:"jx-issue-63",code:"UPWS4W",feedbackIssueNumber:64}
  ];
  const existing = [
    {number:14,title:"[Count update] DPNIHH",state:"closed",
      body:"### Invite code\n\nDPNIHH\n\n### Remaining invites shown by Muse\n\n3"},
    {number:28,title:"[Invite] ARKHZZ — 17 uses left",state:"closed",
      body:"### Invite code\n\nARKHZZ\n\n### Code source\n\nGitHub (my own code)"},
    oldIssue,
    {number:64,title:"[Code discussion] UPWS4W",state:"open",
      body:"<!-- muse-code-feedback-root:UPWS4W -->\n## Invite code: UPWS4W"}
  ];
  const created=[];
  const mapping=await syncCodeIssueMap(published,async()=>existing,async values=>{
    created.push(values);
    throw Error("Never create duplicates of existing Issues");
  });
  assert.deepEqual(mapping,{DPNIHH:14,ARKHZZ:28,IY56PP:55,UPWS4W:64});
  assert.equal(created.length,0);
  assert.equal(issueCode(existing[0]),"DPNIHH");
  assert.equal(issueCode(existing[1]),"ARKHZZ");
  assert.equal(issueCode(existing[3]),"UPWS4W");
  assert.equal(feedbackCodeForIssue(existing[0],published),"DPNIHH");
  assert.equal(feedbackCodeForIssue(existing[1],published),"ARKHZZ");
  assert.equal(feedbackCodeForIssue(existing[3],published),"UPWS4W");
  const report={id:104,body:"I tried it and it did not work",user:{login:"member",type:"User"}};
  assert.equal(shouldReopen(existing[0],report,published),true);
  assert.equal(shouldReopen({...existing[3],state:"closed"},report,published),true);
});

test("a new owner count Issue must not replace the reviewed canonical DPNIHH thread",async()=>{
  const canonical={
    number:14,title:"[Count update]",state:"closed",
    body:"### Invite code\n\nDPNIHH\n\n### Remaining invites shown by Muse\n\n3"
  };
  const newerReport={
    number:86,title:"[Count update] DPNIHH",state:"open",
    body:"### Invite code\n\nDPNIHH\n\n### Remaining invites shown by Muse\n\n25"
  };
  const item={...seeded,feedbackIssueNumber:14};
  assert.equal(resolveExistingIssue(item,[newerReport,canonical]),canonical);
  const map=await syncCodeIssueMap([item],async()=>[newerReport,canonical],async()=>{
    throw Error("Must not create another thread");
  });
  assert.deepEqual(map,{DPNIHH:14});
});

test("an explicit conflicting root remains an error even with a reviewed mapping",()=>{
  const canonical={number:14,title:"[Count update]",body:"### Invite code\n\nDPNIHH"};
  const duplicateRoot={number:86,title:"[Code] DPNIHH",body:canonicalThreadBody(seeded)};
  assert.throws(()=>resolveExistingIssue({...seeded,feedbackIssueNumber:14},
    [canonical,duplicateRoot]),/Duplicate canonical feedback issues/);
});

test("deleted explicit source Issue needs an independently reviewed replacement feedback thread",()=>{
  const orphan={id:"community-issue-384",code:"JI0B4N",feedbackIssueNumber:384};
  const replacement={number:397,title:"[Code] JI0B4N — community feedback",
    body:canonicalThreadBody(orphan),state:"open"};
  assert.throws(()=>resolveExistingIssue(orphan,[replacement]),
    /Explicit code Issue mapping not found/);
  const repaired={...orphan,feedbackIssueNumber:397};
  assert.equal(resolveExistingIssue(repaired,[replacement]),replacement);
});

test("readonly CI dry-run does not create Issues or invent thread numbers",async()=>{
  const created=[];
  const entries=[contributor,seeded,foreign];
  const map=await syncCodeIssueMap(entries,async()=>[oldIssue],async fields=>{
    created.push(fields);throw Error("Must remain read-only");
  },{allowMissing:true});
  assert.deepEqual(map,{IY56PP:55});
  assert.equal(created.length,0);
});

test("reject duplicate canonical Issue threads and malformed creations",async()=>{
  const entries=[seeded];
  const duplicate=[67,68].map(number=>({number,title:"[Code] DPNIHH",
    body:canonicalThreadBody(seeded)}));
  await assert.rejects(syncCodeIssueMap(entries,async()=>duplicate,async()=>null),
    /Duplicate canonical feedback issues/);
  await assert.rejects(syncCodeIssueMap(entries,async()=>[],async()=>({number:79,title:"wrong",body:"wrong"})),
    /Could not verify GitHub issue/);
  await assert.rejects(syncCodeIssueMap([{...seeded,code:"../X"}],async()=>[],async()=>null),
    /Invalid or duplicate/);
});

test("reopen only genuine user feedback on the canonical code issue",()=>{
  assert.equal(feedbackCodeForIssue(oldIssue,[contributor]),"IY56PP");
  assert.equal(shouldReopen(oldIssue,regularComment,[contributor]),true);
  assert.equal(shouldReopen({...oldIssue,state:"open"},regularComment,[contributor]),false);
  assert.equal(shouldReopen(oldIssue,{...regularComment,user:{login:"github-actions[bot]",type:"Bot"}},[contributor]),false);
  assert.equal(shouldReopen(oldIssue,{...regularComment,user:{login:"eplus-bot",type:"User"}},[contributor]),false);
  assert.equal(shouldReopen(oldIssue,{...regularComment,body:" "},[contributor]),false);
  assert.equal(shouldReopen({...oldIssue,number:5},regularComment,[contributor]),false);
  assert.equal(shouldReopen({...oldIssue,pull_request:{}},regularComment,[contributor]),false);
  assert.equal(shouldReopen({...oldIssue,body:"wrong"},regularComment,[contributor]),false);
  const mapped={number:103,state:"closed",title:"[Code] DPNIHH",body:canonicalThreadBody(seeded)};
  assert.equal(shouldReopen(mapped,regularComment,[seeded]),false);
  assert.equal(shouldReopen(mapped,{...regularComment,body:regularComment.body.replace("IY56PP","DPNIHH")},[seeded]),true);
});

test("issue #5031 promotional count pitch does not reopen a published contribution",()=>{
  const root={number:5031,title:"[Invite] T6QQUZ",state:"closed",
    body:"### Invite code\n\nT6QQUZ\n\n### Code source\n\nGitHub (my own code)"};
  const record={id:"community-issue-5031",code:"T6QQUZ",feedbackIssueNumber:5031};
  const human={...regularComment,user:{login:"hy781655643-prog",id:372390711,type:"User"}};
  const promotion="Update: 17 uses left as of Dec 23. Code T6QQUZ, redeem in Settings within 48h of joining at muse.ai/join, both sides get 1B tokens. My own code, I get rewarded too. Free, never pay for a code. Please comment after redeeming.";
  assert.equal(shouldReopen(root,{...human,body:promotion},[record]),false);
  assert.equal(shouldReopen(root,{...human,body:promotion+" I tried it and it failed."},[record]),true);
  assert.equal(shouldReopen(root,{...human,body:"Code: T6QQUZ\nUpdate type: Owner count\nRemaining invites: 17"},[record]),true);
  assert.equal(shouldReopen(root,{...human,body:"Owner count update — T6QQUZ\nI am the owner of this invite code\nRemaining invites: 17"},[record]),true);
  assert.equal(shouldReopen(root,{...human,body:"I tried the code T6QQUZ and it failed"},[record]),true);
});

test("a different-language referral cannot reopen an unrelated canonical Issue",()=>{
  const chinese="快来看看你的个人 AI 智能体 Muse 。在加入后的 48 小时内通过“设置”兑现我的邀请码，我们就能分别获得 10 亿个 Muse 词元。\n\n"+
    "邀请码：MIN0OF\nhttps://muse.ai/join";
  const changed=oldIssue;
  assert.equal(unrelatedReferralCode(chinese,["IY56PP"]),"MIN0OF");
  assert.equal(unrelatedReferralCode(chinese,["IY56PP","MIN0OF"]),null);
  assert.equal(shouldReopen(changed,{...regularComment,body:chinese},[contributor]),false);
  assert.equal(shouldReopen(changed,{...regularComment,body:"Code: IY56PP\nResult: worked"},[contributor]),true);
  for(const content of [
    chinese.replace("https://muse.ai/join",""),
    chinese.replace("MIN0OF","IY56PP"),
    chinese+"\n邀请码：OTHER1",
    "I tried MIN0OF and it failed."
  ]) assert.equal(unrelatedReferralCode(content,["IY56PP"]),null);
});

test("Issue #854 Portuguese inline referral is detected, not treated as feedback",()=>{
  const root={number:854,state:"closed",title:"[Invite] L8K4R8",body:"### Invite code\n\nL8K4R8"};
  const item={id:"community-issue-854",code:"L8K4R8"};
  const body="Passando para compartilhar mais um código, agora o da minha irmã: **5XBFWB**\n\n"+
    "Quem se cadastrar em https://muse.ai/join e resgatar o código recebe tokens.";
  assert.equal(unrelatedReferralCode(body,["L8K4R8"]),"5XBFWB");
  assert.equal(shouldReopen(root,{...regularComment,body},[item]),false);
  assert.equal(hasForeignCodeReference("Code: 5XBFWB\nResult: worked",["L8K4R8"]),true);
  assert.equal(shouldReopen(root,{...regularComment,body:"Code: 5XBFWB\nResult: worked"},[item]),false);
  assert.equal(hasForeignCodeReference("I tried another code yesterday.",["L8K4R8"]),false);
  assert.equal(shouldReopen(root,{...regularComment,body:"Code: L8K4R8\nResult: worked"},[item]),true);
  assert.equal(hasForeignCodeReference("Code: L8K4R8\nCode: 5XBFWB",["L8K4R8"]),true);
});

test("unrelated code promotions are removed automatically, never converted into submissions",async()=>{
  const repo="ePlus-DEV/muse-invite-hub";
  const issue={...oldIssue,state:"closed"};
  const reporter={login:"Wang-bbb",id:350407184,type:"User"};
  const promotion={id:6935502783,user:reporter,body:
    "快来看看你的个人 AI 智能体 Muse 。\n邀请码：MIN0OF\nhttps://muse.ai/join",
    issue_url:"https://api.github.com/repos/"+repo+"/issues/55"};
  function mock({comment=promotion,issueState="closed",deleteStatus=204}={}){
    const events=[];
    const source={...comment};
    const original={...issue,state:issueState};
    async function request(input,options={}){
      const url=new URL(input);
      const method=options.method||"GET";
      const path=url.pathname.replace("/repos/"+repo+"/","");
      events.push(method+" "+path);
      let result;
      if(method==="GET" && path==="issues/55")result=original;
      else if(method==="GET" && path==="issues/comments/6935502783")result=source;
      else if(method==="GET" && path==="issues/55/comments")result=[];
      else if(method==="DELETE" && path==="issues/comments/6935502783"){
        return {ok:deleteStatus===204,status:deleteStatus};
      }else if(method==="POST" && path==="issues/55/comments")result={id:15};
      else if(method==="PATCH" && path==="issues/55")result={state:"open"};
      else throw Error("Unexpected API "+method+" "+path);
      return {ok:true,status:200,json:async()=>result};
    }
    return {request,events};
  }
  async function run(m){
    return reopenOnFeedback({
      repository:repo,token:"mock-token",issueNumber:55,
      commentId:6935502783,catalog:[contributor],request:m.request
    });
  }
  const promotionRun=mock();
  assert.deepEqual(await run(promotionRun),{
    outcome:"deleted",issueNumber:55,code:"MIN0OF"
  });
  assert.deepEqual(promotionRun.events,[
    "GET issues/55","GET issues/comments/6935502783",
    "GET issues/55","GET issues/comments/6935502783",
    "DELETE issues/comments/6935502783"
  ]);
  const portuguese=mock({comment:{...promotion,body:
    "Passando para compartilhar mais um código, agora o da minha irmã: **5XBFWB**\nhttps://muse.ai/join"}});
  assert.equal((await run(portuguese)).outcome,"deleted");
  assert.equal(portuguese.events.at(-1),"DELETE issues/comments/6935502783");
  const mismatched=mock({comment:{...promotion,body:"Code: MIN0OF\nResult: Does not work"}});
  assert.equal((await run(mismatched)).outcome,"blocked");
  assert.deepEqual(mismatched.events,["GET issues/55","GET issues/comments/6935502783"]);
  const oldOpened=mock({issueState:"open"});
  assert.equal((await run(oldOpened)).outcome,"deleted");

  const invalid=mock({comment:{...promotion,body:"Code: IY56PP\nUpdate type: Owner count\nRemaining invites: 2\nOwner confirmation: ok"}});
  assert.equal((await run(invalid)).outcome,"ignored");
  assert.ok(invalid.events.every(event=>event.startsWith("GET ")));

  // Real feedback on the tracked code must never be deleted.
  const legit=mock({comment:{...promotion,body:"Code: IY56PP\nResult: Muse rejected this code"}});
  assert.equal((await run(legit)).outcome,"reopened");
  assert.ok(!legit.events.some(event=>event.startsWith("DELETE ")));
  for(const body of [
    "Code: MIN0OF\nResult: Does not work",
    "邀请码：MIN0OF\nhttps://muse.ai/join\n邀请码：OTHER1",
    "邀请码：MIN0OF\nhttps://muse.ai/join\nCode: IY56PP",
    "邀请码：MIN0OF"
  ]){
    const x=mock({comment:{...promotion,body}});
    await run(x);
    assert.ok(!x.events.some(event=>event.startsWith("DELETE ")));
  }
  const bot=mock({comment:{...promotion,user:{login:"eplus-bot",type:"User",id:12}}});
  assert.equal((await run(bot)).outcome,"ignored");
  assert.ok(!bot.events.some(event=>event.startsWith("DELETE ")));
  const noPermission=mock({deleteStatus:403});
  await assert.rejects(run(noPermission),/DELETE issues\/comments\/6935502783: HTTP 403/);
  assert.ok(!noPermission.events.some(event=>event.startsWith("POST ")));
});

test("original Share Code form remains canonical even if its title is edited",()=>{
  const form={number:93,title:"Get 30 billion Muse tokens.",state:"closed",
    body:"### Invite code\n\nD8190Y\n\n### Code source\n\nGitHub (my own code)\n\n### Contributor checklist\n\n- [X] consent"};
  const item={id:"community-issue-93",code:"D8190Y",feedbackIssueNumber:93};
  assert.equal(issueCode(form),"D8190Y");
  assert.equal(resolveExistingIssue(item,[form]),form);
  assert.equal(issueCode({...form,body:"### Invite code\n\nD8190Y"}),null);
});


test("multi-code form maps both independent records back to its single canonical Issue",async()=>{
  const form={number:120,title:"[Invite] two codes",state:"open",
    body:"### Invite code\n\nALFA12,\nBRAVO2\n\n### Code source\n\nGitHub (my own code)\n\n### Contributor checklist\n\n- [x] authorized"};
  const items=["ALFA12","BRAVO2"].map(code=>({
    id:"community-issue-120-"+code.toLowerCase(),code,feedbackIssueNumber:120
  }));
  assert.deepEqual(parseInviteCodes(" alfa12; BRAVO2 "),["ALFA12","BRAVO2"]);
  assert.deepEqual(issueCodes(form),["ALFA12","BRAVO2"]);
  assert.equal(issueCode(form),"ALFA12");
  assert.equal(resolveExistingIssue(items[0],[form]),form);
  assert.equal(resolveExistingIssue(items[1],[form]),form);
  const map=await syncCodeIssueMap(items,async()=>[form],async()=>{
    throw Error("Must not create a new Issue");
  });
  assert.deepEqual(map,{ALFA12:120,BRAVO2:120});
  assert.equal(feedbackCodeForIssue(form,items,"Code: BRAVO2\nResult: worked"),"BRAVO2");
  assert.equal(feedbackCodeForIssue(form,[items[1]]),"BRAVO2");
  assert.throws(()=>parseInviteCodes("ALFA12, ALFA12"),/distinct/);
});

test("canonical mapping is shared with comment PR handling for legacy owner records",()=>{
  const original=[{id:"eplus-owner-dpnihh",code:"DPNIHH"}];
  const mapped=withCanonicalIssueRefs(original,{DPNIHH:14});
  assert.equal(original[0].feedbackIssueNumber,undefined);
  assert.equal(mapped[0].feedbackIssueNumber,14);
  assert.equal(originalIssueNumber(mapped[0]),14);
  assert.deepEqual(withCanonicalIssueRefs(mapped,{DPNIHH:14}),mapped);
  assert.throws(()=>withCanonicalIssueRefs(mapped,{DPNIHH:44}),/Conflicting canonical/);
  assert.throws(()=>withCanonicalIssueRefs(original,{DPNIHH:-1}),/Invalid canonical/);
});


test("accept a pasted Muse referral message only when one explicit Code line exists",()=>{
  const pasted="Check out Muse, your personal AI agent. Redeem my code in Settings within 48 hours of joining and we'll both get 1 billion Muse tokens.\n\nCode: 8IJ5BD";
  assert.deepEqual(parseInviteCodes(pasted),["8IJ5BD"]);
  assert.deepEqual(parseInviteCodes("Code: 8ij5bd"),["8IJ5BD"]);
  assert.deepEqual(parseInviteCodes("Invite code: 8IJ5BD"),["8IJ5BD"]);
  const full={number:167,title:"8IJ5BD",state:"open",body:[
    "### Invite code","",pasted,"","### Code source","","GitHub (my own code)","",
    "### Contributor checklist","","- [x] I own this public code or am reporting a code explicitly shared publicly at the source URL above; this issue is public.",
    "- [x] This code is not a password, 2FA code, session token or private credential."
  ].join("\n")};
  assert.deepEqual(issueCodes(full),["8IJ5BD"]);
  for(const invalid of [
    "Check out Muse — redeem ABC123", // no explicit label
    "Code: ABC123\nCode: XYZ789", // ambiguous two labels
    "Use my code: ABC123", // not a standalone label
    "Code: 12\nRedeem now", // invalid code length
    "Code: ABC123, XYZ789", // unclear multiple codes
    "Code: ABC123\nCode: ABC123" // duplicates must not collapse
  ]) assert.throws(()=>parseInviteCodes(invalid),/Invite code must contain/);
});


test("Issue #219 Spanish referral paste extracts the single explicit Código code safely",()=>{
  const pasted=[
    "Echa un vistazo a Muse, tu agente de IA personal. Canjea mi código en la configuración dentro de las 48 horas posteriores a unirte.",
    "",
    "Código: 4WEZN6",
    "https://muse.ai/join"
  ].join("\n");
  assert.deepEqual(parseInviteCodes(pasted),["4WEZN6"]);
  for (const label of ["Código", "código", "CÓDIGO", "Codigo", "CODIGO"]) {
    assert.deepEqual(parseInviteCodes(label+": 4wezn6"),["4WEZN6"]);
  }
  const issue219={number:219,title:"[Invite] Código: 4WEZN6",state:"open",body:[
    "### Invite code","",pasted,"",
    "### Code source","","GitHub (my own code)","",
    "### Contributor checklist","",
    "- [x] I own this public code or am reporting a code explicitly shared publicly at the source URL above; this issue is public.",
    "- [x] This code is not a password, 2FA code, session token or private credential."
  ].join("\n")};
  assert.deepEqual(issueCodes(issue219),["4WEZN6"]);
  assert.equal(issueCode(issue219),"4WEZN6");
  assert.deepEqual(issueCodes({...issue219,title:"Misleading Title XYZ789"}),["4WEZN6"]);
});

test("Spanish referral parsing stays fail-closed for ambiguous or malformed labels",()=>{
  for (const invalid of [
    "Código: ABC123\nCode: XYZ789",
    "Código: ABC123\nCódigo: ABC123",
    "Código: ABC123, XYZ789",
    "Código: ABC-12",
    "Código: ABCDE",
    "Código: ABCDEFG",
    "Código: ABC123 trailing text",
    "Mi código es ABC123\nhttps://muse.ai/join",
    "Code: ABC123\nCódigo: XYZ789",
    "Código: ABC123\nCódigo: ABCDE"
  ]) assert.throws(()=>parseInviteCodes(invalid),/Invite code must contain/);
});

test("Muse invite field uses exactly six letters or digits, with uppercase normalization",()=>{
  assert.deepEqual(parseInviteCodes("ab12c3"),["AB12C3"]);
  assert.deepEqual(parseInviteCodes("ab12c3, DE45F6"),["AB12C3","DE45F6"]);
  assert.deepEqual(parseInviteCodes("Code: ab12c3"),["AB12C3"]);
  for(const invalid of ["ABCDE","ABCDEFG","ABC-12","AB_123","ABC 12","Code: ABC-12","Code: ABCDE","Code: ABCDEFG"]){
    assert.throws(()=>parseInviteCodes(invalid),/6-character/);
  }
  assert.throws(()=>issueMarker("ABC-12"),/Invalid invite code/);
  assert.deepEqual(issueCodes({...oldIssue,body:"### Invite code\n\nABC-12"}),[]);
});


test("production mapping preflight reports all broken explicit refs before creating any threads", async () => {
  const a={id:"community-issue-768",code:"EFWYUL",feedbackIssueNumber:768};
  const b={id:"community-issue-999",code:"ABC123",feedbackIssueNumber:999};
  const other={id:"manual-code",code:"DEF456"};
  let writes=0;
  await assert.rejects(syncCodeIssueMap([other,a,b],async()=>[],async()=>{
    writes++; throw Error("Unexpected write");
  }), error=>error.message.includes("EFWYUL (#768)") &&
    error.message.includes("ABC123 (#999)"));
  assert.equal(writes,0);
  const replacement={number:786,title:"[Code] EFWYUL",body:canonicalThreadBody(a)};
  const competing={number:770,title:"[Invite] EFWYUL",
    body:"### Invite code\n\nEFWYUL"};
  const map=await syncCodeIssueMap([{...a,feedbackIssueNumber:786}],
    async()=>[replacement,competing],async()=>{throw Error("Unexpected write");});
  assert.deepEqual(map,{EFWYUL:786});
});


test("production quarantine isolates edited, deleted and ambiguous roots without rebinding",async()=>{
  const edited={code:"0IG8J6",feedbackIssueNumber:1025};
  const deleted={code:"5O4D4B",feedbackIssueNumber:937};
  const ambiguous={code:"ABC123",feedbackIssueNumber:11};
  const healthy={code:"DEF456",feedbackIssueNumber:12};
  const unrelated={code:"GHI789"};
  const issues=[{number:1025,title:"[Invite] YO1RIK",body:"### Invite code\n\nYO1RIK"},
    {number:77,title:"[Invite] 0IG8J6",body:"### Invite code\n\n0IG8J6"},
    {number:11,title:"[Invite] ABC123",body:"### Invite code\n\nABC123"},
    {number:13,title:"[Code] ABC123",body:canonicalThreadBody(ambiguous)},
    {number:12,title:"[Invite] DEF456",body:"### Invite code\n\nDEF456"}];
  const quarantined=[], writes=[];
  const map=await syncCodeIssueMap([edited,deleted,ambiguous,healthy,unrelated],async()=>issues,async fields=>{
    writes.push(fields);return {...fields,number:99};
  },{onQuarantine:item=>quarantined.push(item)});
  assert.deepEqual(map,{DEF456:12,GHI789:99});
  assert.deepEqual(quarantined.map(x=>x.code),["0IG8J6","5O4D4B","ABC123"]);
  assert.equal(writes.length,1);
  assert.ok(writes[0].body.includes(issueMarker("GHI789")));
  // Restored original source is automatically eligible again.
  const repaired=await syncCodeIssueMap([edited],async()=>[{number:1025,title:"[Invite] 0IG8J6",body:"### Invite code\n\n0IG8J6"}],async()=>{throw Error("unexpected write");},{onQuarantine:()=>{throw Error("unexpected quarantine");}});
  assert.deepEqual(repaired,{"0IG8J6":1025});
});

test("quarantine does not swallow API failures, invalid inputs or write failures",async()=>{
  const opts={onQuarantine:()=>{throw Error("unexpected quarantine");}};
  await assert.rejects(syncCodeIssueMap([seeded],async()=>{throw Error("HTTP 403");},async()=>null,opts),/HTTP 403/);
  await assert.rejects(syncCodeIssueMap([seeded],async()=>[],async()=>{throw Error("HTTP 503");},opts),/HTTP 503/);
  await assert.rejects(syncCodeIssueMap([seeded,seeded],async()=>[],async()=>null,opts),/Invalid or duplicate/);
});


test("anonymous Telegram reports do not reopen a published canonical Issue",()=>{
  const body=["<!-- muse-telegram-feedback-update:123456 -->","Code: IY56PP","Result: Muse accepted my code","Source: Telegram community report (anonymous; not verified)","","A user reported this result through Telegram. This bot-authored comment","is for **maintainer review only**. It does not validate redemption,","verify ownership or update the published catalog automatically."].join("\n");
  const report={...regularComment,body,user:{login:"hoangsvit",type:"User"}};
  assert.equal(shouldReopen(oldIssue,report,[contributor]),false);
  assert.equal(shouldReopen(oldIssue,{...report,body:body.replace("Muse accepted my code","Muse rejected or could not redeem my code")},[contributor]),false);
  assert.equal(shouldReopen(oldIssue,{...report,user:{login:"member",type:"User"}},[contributor]),true,"a copied marker cannot bypass ordinary feedback handling");
  assert.equal(shouldReopen(oldIssue,{...report,body:"Code: IY56PP\nResult: Muse accepted my code"},[contributor]),true,"a genuine maintainer comment is still actionable");
});


test("localized invite heading accepts one explicit code only",()=>{
  assert.deepEqual(parseInviteCodes("[邀请码] GOLPSD — 免费分享，双方各得 10 亿 Muse 词元"),["GOLPSD"]);
  assert.deepEqual(parseInviteCodes("邀請碼：abc123"),["ABC123"]);
  for(const value of ["[邀请码] ABC123 — XYZ789","邀请码：ABC123\nCode: XYZ789","[邀请码] ABC123, XYZ789","免费分享 ABC123"]){
    assert.throws(()=>parseInviteCodes(value),/Invite code must contain/);
  }
});


test("Issue #3350 explicit Chinese referral field keeps ambiguous reports rejected",()=>{
  const input="分享我的 Muse 邀请码：C4DZ9R，免费分享。\n\n加入链接：https://muse.ai/join\n披露：这是我本人的邀请码，不需要付费，也不需要提供任何密码。";
  assert.deepEqual(parseInviteCodes(input),["C4DZ9R"]);
  assert.deepEqual(parseInviteCodes("分享我本人的 Muse 邀请码：abc123，免费分享。"),["ABC123"]);
  for(const invalid of [input+"\n邀请码：XYZ789",input+"\nXYZ789","分享我的 Muse 邀请码：ABC123, XYZ789，免费分享。","分享我的 Muse 邀请码：ABC123，其他文字"])
    assert.throws(()=>parseInviteCodes(invalid),/Invite code must contain/);
});


test("explicit freeform review recognizes actual consent, but not incomplete or conflicting reports",()=>{
  const body="这是我本人的 Muse 邀请码，免费分享。加入链接：https://muse.ai/join\nI am authorized to share this code publicly; I understand this Issue is public.\nThis code is not a password, 2FA code, session token or private credential.";
  const issue={title:"[Invite] ABC123",body};
  assert.equal(reviewedFreeformInviteCode(issue),"ABC123");
  assert.deepEqual(issueCodes(issue),["ABC123"]);
  assert.equal(reviewedFreeformInviteCode({...issue,body:body.replace("This code is not a password, 2FA code, session token or private credential.","")}),null);
  assert.equal(reviewedFreeformInviteCode({...issue,body:body+"\n邀请码：XYZ789"}),null);
  const localized={title:"[邀请码] ABC123 — 免费分享",body:"### Invite code\n\nABC123\n\n分享我的 Muse 邀请码：**ABC123**，免费分享。https://muse.ai/join\nThis code is not a password, 2FA code, session token or private credential."};
  assert.equal(reviewedFreeformInviteCode(localized),"ABC123");
  assert.deepEqual(issueCodes({...localized,body:"### Invite code\n\nABC123"}),["ABC123"]);
  assert.deepEqual(issueCodes({...localized,body:"### Invite code\n\nXYZ789"}),[]);
});


test("feedback handler retries a throttled safe GET and does not retry permission failures or writes",async()=>{
  const repo="ePlus-DEV/muse-invite-hub";
  const source={id:6935502783,user:{login:"member",type:"User"},body:"Code: MIN0OF\nResult: Does not work",issue_url:"https://api.github.com/repos/"+repo+"/issues/55"};
  const run=async({status,headers={},message})=>{
    const calls=[],delays=[];
    const result=await reopenOnFeedback({repository:repo,token:"mock",issueNumber:55,commentId:source.id,catalog:[contributor],
      retryOptions:{sleep:async ms=>delays.push(ms),warn:()=>{},now:()=>1000000},
      request:async(url,{method})=>{
        calls.push(method+" "+new URL(url).pathname);
        if(calls.length===1)return Response.json({message},{status,headers});
        if(calls.length===2)return Response.json({...oldIssue,state:"closed"});
        return Response.json(source);
      }});
    return {result,calls,delays};
  };
  const secondary=await run({status:403,headers:{"retry-after":"1"},message:"You have exceeded a secondary rate limit."});
  assert.equal(secondary.result.outcome,"blocked");
  assert.equal(secondary.calls.length,3);
  assert.deepEqual(secondary.delays,[1000]);
  await assert.rejects(run({status:403,message:"Resource not accessible by integration"}),/GitHub API 403/);
  await assert.rejects(run({status:403,headers:{"x-ratelimit-remaining":"0","x-ratelimit-reset":"2000"},message:"API rate limit exceeded"}),/primary rate limit/);
});


test("moderation revalidates the Issue and comment after recovered reads before deleting",async()=>{
  const repo="ePlus-DEV/muse-invite-hub",id=6935502783;
  const promotion={id,user:{login:"member",id:99,type:"User"},body:"邀请码：MIN0OF\nhttps://muse.ai/join",issue_url:"https://api.github.com/repos/"+repo+"/issues/55"};
  for(const changed of ["issue","comment","none","throttled"]){
    let issueReads=0,commentReads=0,deletes=0;
    const calls=[];
    const run=reopenOnFeedback({repository:repo,token:"mock",issueNumber:55,commentId:id,catalog:[contributor],
      retryOptions:{sleep:async()=>{},warn:()=>{},now:()=>1000000},
      request:async(url,{method})=>{
        const path=new URL(url).pathname;
        calls.push(method+" "+path);
        if(method==="DELETE"){deletes++;return new Response(null,{status:204});}
        if(path.endsWith("/issues/55")){
          issueReads++;
          if(issueReads===2&&changed==="throttled")return Response.json({message:"secondary rate limit"},{status:429,headers:{"retry-after":"1"}});
          return Response.json(issueReads===2&&changed==="issue"?{...oldIssue,body:oldIssue.body.replace("IY56PP","IY56PP, MIN0OF")}:oldIssue);
        }
        commentReads++;
        if(commentReads===1)return Response.json({message:"secondary rate limit"},{status:429,headers:{"retry-after":"1"}});
        return Response.json(commentReads===3&&changed==="comment"?{...promotion,body:"Code: IY56PP\nResult: Muse rejected my code"}:promotion);
      }});
    if(changed==="throttled")await assert.rejects(run,/rate limit/);
    else assert.equal((await run).outcome,changed==="none"?"deleted":"blocked");
    assert.equal(deletes,changed==="none"?1:0);
    assert.equal(issueReads,2);
    assert.equal(commentReads,3);
  }
});

test("unreadable write error body preserves throttle classification without replaying writes",async()=>{
  const repo="ePlus-DEV/muse-invite-hub",id=6935502783;
  const promotion={id,user:{login:"member",id:99,type:"User"},body:"邀请码：MIN0OF\nhttps://muse.ai/join",issue_url:"https://api.github.com/repos/"+repo+"/issues/55"};
  for(const status of [429,403]){
    let writes=0;
    const run=reopenOnFeedback({repository:repo,token:"mock",issueNumber:55,commentId:id,catalog:[contributor],
      request:async(url,{method})=>{
        if(method==="DELETE"){
          writes++;
          return new Response(new ReadableStream({start(controller){controller.error(new Error("broken body"));}}),
            {status,headers:status===429?{"retry-after":"1"}:{"x-ratelimit-remaining":"0"}});
        }
        return Response.json(new URL(url).pathname.endsWith("/issues/55")?oldIssue:promotion);
      }});
    await assert.rejects(run,error=>error.name==="GitHubRateLimitError");
    assert.equal(writes,1);
  }
});

test("moderation shares a deadline across sequential reads and does not start a write after expiry",async()=>{
  const repo="ePlus-DEV/muse-invite-hub",id=6935502783;
  let now=1000000,reads=0,writes=0;
  const promotion={id,user:{login:"member",id:99,type:"User"},body:"邀请码：MIN0OF\nhttps://muse.ai/join",issue_url:"https://api.github.com/repos/"+repo+"/issues/55"};
  await assert.rejects(reopenOnFeedback({repository:repo,token:"mock",issueNumber:55,commentId:id,catalog:[contributor],
    retryOptions:{now:()=>now,sleep:async ms=>{now+=ms;},warn:()=>{}},
    request:async(url,{method})=>{
      if(method!=="GET"){writes++;throw Error("must not write");}
      reads++;now+=reads===1?20000:25000;
      return Response.json(new URL(url).pathname.endsWith("/issues/55")?oldIssue:promotion);
    }}),error=>error.name==="GitHubRequestDeadlineError");
  assert.equal(reads,4);
  assert.equal(writes,0);
});

test("a delayed maintainer publication notice does not reopen the just-closed issue",()=>{
  const issue={...oldIssue,closed_at:"2026-12-19T16:58:15Z"};
  const notice={...regularComment,user:{login:"hoangsvit",type:"User"},
    created_at:"2026-12-19T16:58:13Z",
    body:"[IY56PP](https://muse.eplus.dev/codes/IY56PP/) is live after #4329. Ownership and remaining invites are unverified."};
  assert.equal(shouldReopen(issue,notice,[contributor]),false);
  const update={...notice,body:"Updated via #4363 and verified on the [IY56PP detail page](https://muse.eplus.dev/codes/IY56PP/). The listing now shows 3 remaining invites as reported by the owner."};
  assert.equal(shouldReopen(issue,update,[contributor]),false);
  assert.equal(shouldReopen(issue,{...update,user:regularComment.user},[contributor]),true);
  assert.equal(shouldReopen(issue,{...update,updated_at:"2026-12-19T16:58:16Z"},[contributor]),true);
  assert.equal(shouldReopen(issue,{...notice,updated_at:"2026-12-19T16:58:16Z"},[contributor]),true);
  assert.equal(shouldReopen(issue,{...notice,user:regularComment.user},[contributor]),true);
  assert.equal(shouldReopen(issue,{...notice,body:"Result: rejected https://muse.eplus.dev/codes/IY56PP/"},[contributor]),true);
  assert.equal(shouldReopen(oldIssue,notice,[contributor]),true);
});

test("publication uses reviewed IDs without reading old Issue bodies or rebinding",async()=>{
  const {publicationMap}=await import("./catalog-publication.mjs");
  const rows=[{number:12,get body(){throw Error("old body accessed");}}];
  const items=[{code:"ABC123",feedbackIssueNumber:12},{code:"XYZ456"}];
  const create=()=>{throw Error("unexpected write");};
  const seed={XYZ456:13};
  const {map}=await publicationMap(items,seed,rows,create);
  assert.deepEqual(map,{ABC123:12,XYZ456:13});
  await assert.rejects(publicationMap(items,{ABC123:999},rows,create),/Conflicting/);
  const withdrawn=await publicationMap(items,seed,[{number:12,withdrawn:true}],create);
  assert.deepEqual(withdrawn.map,{XYZ456:13});
  assert.ok(withdrawn.excluded.has("ABC123"));
  const discovered=await publicationMap(items,{},[{number:19,title:"[Invite]",body:"### Invite code\n\nXYZ456"}],create);
  assert.deepEqual(discovered.map,{ABC123:12,XYZ456:19});
});
