import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
const require=createRequire(import.meta.url);
const {SHUFFLE_STORAGE_KEY,STORAGE_KEY,COPIED_STORAGE_KEY,MAX_SHUFFLE_HISTORY,
  parseShuffleHistory,appendShuffleHistory,eligibleShuffleCodes,selectShuffleCode}=require("../assets/directory-features.js");
const code=(value,author,extra={})=>({code:value,submittedBy:author,status:"unverified",...extra});
const sourceOf=item=>({key:item.platform||"github",handle:item.submittedBy||null});
const remainingOf=item=>item.quota||null;
const rows=[code("ABC123","alice"),code("ABC124","alice"),code("ABC125","alice"),
  code("XYZ123","bob"),code("ZERO00","bob",{quota:{remaining:0,basis:"reported"}}),
  code("BAD123","bob",{status:"reported-not-working"}),code("FAIL","bob")];
test("shuffle selects a contributor before selecting a valid catalog code",()=>{
  const pick=values=>{let n=0;return selectShuffleCode(rows,{sourceOf,remainingOf,random:()=>values[n++]});};
  assert.equal(pick([.49,.99]).code,"ABC125");
  assert.equal(pick([.51,.01]).code,"XYZ123");
  assert.deepEqual(eligibleShuffleCodes(rows,remainingOf).map(r=>r.code),["ABC123","ABC124","ABC125","XYZ123"]);
  assert.equal(selectShuffleCode([rows[4]],{sourceOf,remainingOf}),null);
});
test("shuffle avoids revealed codes and does not automatically boost featured codes",()=>{
  const input=[code("FIRST1","alice",{featured:true}),code("OTHER1","bob")];
  assert.equal(selectShuffleCode(input,{sourceOf,remainingOf,seen:new Set(["FIRST1"]),random:()=>0}).code,"OTHER1");
  assert.equal(selectShuffleCode(input,{sourceOf,remainingOf,seen:new Set(input.map(r=>r.code)),previous:"OTHER1",random:()=>.99}).code,"FIRST1");
  assert.equal(selectShuffleCode([input[0]],{sourceOf,remainingOf,seen:new Set(["FIRST1"]),previous:"FIRST1"}).code,"FIRST1");
  assert.equal(selectShuffleCode(input,{sourceOf,remainingOf,random:()=>.9}).code,"OTHER1");
});
test("history stores only completed code and timestamp records, separate from copied and saved state",()=>{
  assert.notEqual(SHUFFLE_STORAGE_KEY,STORAGE_KEY);
  assert.notEqual(SHUFFLE_STORAGE_KEY,COPIED_STORAGE_KEY);
  assert.deepEqual(parseShuffleHistory("{broken"),[]);
  assert.deepEqual(parseShuffleHistory(JSON.stringify([{code:"ABC123",at:100,secret:"ignored"},{code:"../bad",at:20},{code:"XYZ123",at:200},{code:"ABC123",at:-1}])),[{code:"XYZ123",at:200},{code:"ABC123",at:100}]);
  let history=[];
  for(let i=1;i<=65;i++)history=appendShuffleHistory(history,"ABC123",i);
  assert.equal(history.length,MAX_SHUFFLE_HISTORY);
  assert.equal(history[0].at,65);
  assert.equal(history.at(-1).at,16);
});
test("homepage starts hidden, selects only in the click handler and respects reduced motion",()=>{
  const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
  const html=read("random/index.html"),app=read("assets/app.js"),css=read("assets/styles.css");
  assert.equal((html.match(/class="shuffle-slot">\?<\/span>/g)||[]).length,6);
  assert.match(html,/id="shuffle-trigger" disabled/);
  assert.match(html,/id="shuffle-result" hidden/);
  assert.match(html,/<details class="shuffle-history" id="shuffle-history">/);
  const section=app.slice(app.indexOf("function initShuffle()"),app.indexOf("function createCard(item)"));
  assert.equal((section.match(/features\.selectShuffleCode\(/g)||[]).length,1);
  assert.ok(section.indexOf('trigger.addEventListener("click"')<section.indexOf("features.selectShuffleCode("));
  assert.ok(section.indexOf("function reveal(item)")<section.indexOf("features.appendShuffleHistory("));
  assert.match(section,/prefers-reduced-motion: reduce/);
  assert.match(section,/history=\[\];persist\(\);renderHistory\(\)/);
  assert.doesNotMatch(section,/fetch\(|innerHTML/);
  assert.match(css,/\.shuffle-slots,\.skel-shuffle-slots\{display:grid;grid-template-columns:repeat\(6,minmax\(0,1fr\)\)/);
  assert.doesNotMatch(html,/id="code-grid"/);
  assert.doesNotMatch(read("index.html"),/id="code-grid"|id="invite-shuffle"/);
  assert.match(read("directory/index.html"),/id="code-grid"/);
  assert.match(read("directory/index.html"),/id="saved-filter"/);
});


test("pending clipboard write cannot label a different reveal or replace history buttons",async()=>{
  const app=readFileSync(new URL("../assets/app.js",import.meta.url),"utf8");
  const copySource=app.slice(app.indexOf("  async function copyCode("),app.indexOf("  function socialSource("));
  const shuffleSource=app.slice(app.indexOf("  function initShuffle()"),app.indexOf("  function createCard(item)"));
  const {runInNewContext}=await import("node:vm");
  const helpers=require("../assets/directory-features.js");
  function node(tag="div",className="",value=""){
    const events=new Map();
    return {tagName:tag,className,dataset:{},children:[],hidden:false,textContent:value,
      classList:{toggle(){},add(){},remove(){}},
      setAttribute(){},addEventListener(type,fn){events.set(type,fn);},
      click(){return events.get("click")?.();},
      replaceChildren(...children){this.children=children;},
      append(...children){this.children.push(...children);},
      querySelector(){return this.children[0];},
      querySelectorAll(selector){
        const find=parent=>parent.children.flatMap(child=>[
          ...(child.className?.split(" ").includes(selector.slice(1))?[child]:[]),
          ...(child.children?find(child):[])]);
        return find(this);
      },
      closest(){return null;},isConnected:true};
  }
  const ids=new Map(),byId=id=>{
    if(!ids.has(id))ids.set(id,node());
    return ids.get(id);
  };
  byId("shuffle-trigger").append(node("span"));
  byId("shuffle-slots").append(...Array.from({length:6},()=>node("span")));
  const docEvents=new Map(),storage=new Map(),pending=[];
  const document={
    getElementById:byId,createTextNode:textContent=>({textContent}),
    addEventListener(name,fn){docEvents.set(name,fn);},
    dispatchEvent(event){docEvents.get(event.type)?.(event);}
  };
  const records=[code("ABC123","alice"),code("XYZ123","bob")];
  const window={isSecureContext:true,localStorage:{
    getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value)
  },matchMedia:()=>({matches:true}),addEventListener(){},setTimeout(){}};
  const navigator={clipboard:{writeText:value=>new Promise(resolve=>pending.push({value,resolve}))}};
  const sourceInfo=item=>({key:"github",platform:"GitHub",handle:item.submittedBy,icon:"github"});
  const ctx={document,window,navigator,sitePrefix:"../",features:{...helpers,selectShuffleCode:(items,opts)=>helpers.selectShuffleCode(items,{...opts,random:()=>0})},
    codes:records,sourceInfo,reportedRemaining:()=>null,loadFailed:false,copiedCodes:new Set(),
    syncCopiedCards(){},updateSaveButton(){},toggleSaved(){},announcer:node(),
    el:node,icon:name=>node("i",name),Event:class{constructor(type){this.type=type;}},
    STATUS:{unverified:{label:"Unverified",description:"Community shared"}}};
  runInNewContext(copySource+shuffleSource+"\ninitShuffle();",ctx);
  const trigger=byId("shuffle-trigger"),copy=byId("shuffle-copy"),history=byId("shuffle-history-list");
  trigger.click();
  const first=copy.click();
  assert.equal(pending[0].value,"ABC123");
  trigger.click();
  assert.equal(byId("shuffle-state").textContent,"Invitation revealed: XYZ123");
  const buttons=history.querySelectorAll(".shuffle-history-copy");
  pending[0].resolve();await first;
  assert.equal(copy.children.at(-1).textContent," Copy code");
  assert.deepEqual(history.querySelectorAll(".shuffle-history-copy"),buttons);
  const historyCopy=buttons[0].click();
  assert.equal(pending[1].value,"XYZ123");
  pending[1].resolve();await historyCopy;
  assert.equal(copy.children.at(-1).textContent," Copied");
  assert.equal(history.querySelectorAll(".shuffle-history-copy")[0],buttons[0]);
  assert.equal(buttons[0].children.at(-1).textContent," Copied");
});

test("random excludes any valid dated zero-remaining report even without a quota projection",()=>{
  const exhausted={code:"FULL00",status:"unverified",reportedRemaining:0,usageReportedAt:"2026-12-01",featured:true};
  const unknown={code:"OPEN01",status:"unverified"};
  assert.deepEqual(eligibleShuffleCodes([exhausted,unknown],()=>null),[unknown]);
});
