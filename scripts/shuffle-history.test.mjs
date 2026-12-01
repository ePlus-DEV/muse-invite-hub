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
  const html=read("index.html"),app=read("assets/app.js"),css=read("assets/styles.css");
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
  assert.match(html,/id="code-grid"/);
  assert.match(html,/id="saved-filter"/);
});
