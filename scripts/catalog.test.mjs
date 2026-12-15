import test from "node:test";
import assert from "node:assert/strict";
import { fetchGitHubCatalog, loadProposalCatalog, assembleCatalog, changedRecord, recordPath } from "./catalog.mjs";
import { validateCatalog } from "./validate.mjs";

const entry=(id,code,addedAt="2026-11-13")=>({
  id,code,addedAt,status:"unverified",submittedBy:"community"
});
function assemble(base,overlays={}) {
  const files=new Map([["data/invites.json",JSON.stringify(base)],...Object.entries(overlays)]);
  return assembleCatalog([...files.keys()],path=>Buffer.from(files.get(path)));
}
test("two simultaneous codes use independent paths and one generated catalog",()=>{
  const base=[entry("old-code","ORIG12","2026-11-11")];
  const a=entry("community-issue-94","1X1Y90");
  const b=entry("community-issue-96","OTHER6");
  const entries=assemble(base,{[recordPath(a)]:JSON.stringify(a),[recordPath(b)]:JSON.stringify(b)});
  assert.deepEqual(entries.map(e=>e.code),["1X1Y90","OTHER6","ORIG12"]);
  assert.deepEqual(validateCatalog(entries),[]);
  assert.notEqual(changedRecord(base,[a,...base],a.code).path,
    changedRecord(base,[b,...base],b.code).path);
});
test("owner quota update overrides only its stable legacy record",()=>{
  const previous=entry("old-code","ORIG12");
  const next={...previous,reportedRemaining:3,usageReportedAt:"2026-11-14"};
  assert.deepEqual(assemble([previous],{[recordPath(next)]:JSON.stringify(next)}),[next]);
  assert.equal(changedRecord([previous],[next],next.code).path,recordPath(previous));
});
test("same code with different IDs fails validation even across separate files",()=>{
  const a=entry("community-issue-94","1X1Y90"),b=entry("community-issue-96","1X1Y90");
  assert.throws(()=>assemble([],{[recordPath(a)]:JSON.stringify(a),
    [recordPath(b)]:JSON.stringify(b)}),/Duplicate invite code/);
});
test("wrong filenames and identity changes are blocked",()=>{
  const a=entry("old-code","ORIG12");
  assert.throws(()=>assemble([],{["data/invite-records/other.json"]:JSON.stringify(a)}),/filename must match/);
  assert.throws(()=>assemble([a],{[recordPath(a)]:JSON.stringify({...a,code:"FAKE12"})}),/cannot change/);
  assert.throws(()=>assemble([],{["data/invite-records/../bad.json"]:"{}"}),/Invalid invite record path/);
  assert.throws(()=>changedRecord([a],[a],a.code),/exactly its own/);
});

test("stale independently valid PRs fail on their combined catalog with both paths",()=>{
  const a=entry("community-issue-764","0V7GB3");
  const b=entry("community-issue-765","0V7GB3");
  assert.deepEqual(assemble([],{[recordPath(a)]:JSON.stringify(a)}),[a]);
  assert.deepEqual(assemble([],{[recordPath(b)]:JSON.stringify(b)}),[b]);
  assert.throws(()=>assemble([],{[recordPath(a)]:JSON.stringify(a),
    [recordPath(b)]:JSON.stringify(b)}),error=>
      error.message.includes("Duplicate invite code: 0V7GB3") &&
      error.message.includes(recordPath(a)) && error.message.includes(recordPath(b)));
});
test("duplicate diagnostics also identify the legacy seed and normalize case",()=>{
  const a=entry("legacy-code","ABC123"), b=entry("community-issue-999","abc123");
  assert.throws(()=>assemble([a],{[recordPath(b)]:JSON.stringify(b)}),
    /Duplicate invite code: ABC123 in data\/invites.json \(id: legacy-code\) and data\/invite-records\/community-issue-999.json/);
});

test("remote catalogs reuse unchanged blobs and load a changed record at a new commit", async () => {
  const cache = new Map();
  const requests = [];
  const record = entry("community-issue-1", "ABC123");
  const path = recordPath(record);
  const commits = ["1".repeat(40), "2".repeat(40), "3".repeat(40)];
  const blobIds = ["a".repeat(40), "a".repeat(40), "b".repeat(40)];
  for (const [i, commit] of commits.entries()) {
    const content = JSON.stringify({...record, note: i === 2 ? "updated" : "original"});
    const encode = value => ({encoding: "base64", content: Buffer.from(value).toString("base64")});
    const get = async url => {
      if (url === "contents/data/invites.json?ref=" + commit) return encode("[]");
      if (url === "git/trees/" + commit + "?recursive=1") {
        return {truncated:false, tree:[{type: "blob", mode:"100644", path, size: Buffer.byteLength(content), sha: blobIds[i]}]};
      }
      assert.equal(url, "git/blobs/" + blobIds[i]);
      requests.push(url);
      return encode(content);
    };
    const [result] = await fetchGitHubCatalog(get, commit, cache);
    assert.deepEqual(result, JSON.parse(content));
  }
  assert.equal(requests.length, 2);
});

test("remote duplicate checks include files beyond 1,000 and reject partial trees", async () => {
  const sha = "a".repeat(40);
  const cache = new Map();
  const tree = Array.from({length:1001}, (_, i) => {
    const record = entry("issue-" + i, String(i).padStart(6,"0"));
    const id = i.toString(16).padStart(40,"0");
    const bytes = Buffer.from(JSON.stringify(record));
    cache.set(id, bytes);
    return {path:recordPath(record), type:"blob", mode:"100644", sha:id, size:bytes.length};
  });
  const listing = {tree, truncated:false};
  const get = async url => url.startsWith("contents/") ? {encoding:"base64", content:"W10="} : listing;
  assert.equal((await fetchGitHubCatalog(get,sha,cache)).length,1001);
  cache.set(tree.at(-1).sha, Buffer.from(JSON.stringify(entry("issue-1000","000000"))));
  await assert.rejects(fetchGitHubCatalog(get,sha,cache), /Duplicate invite code/);
  listing.truncated = true;
  await assert.rejects(fetchGitHubCatalog(get,sha,cache), /Incomplete GitHub catalog tree/);
});


test("proposal snapshot fetches exact commit once and refuses unavailable or malformed snapshots",()=>{
  const sha="a".repeat(40),records=[entry("test-entry","ABC123")];
  let fetched=false,calls=0;
  assert.deepEqual(loadProposalCatalog(sha,{read:ref=>{assert.equal(ref,sha);return fetched?records:null;},fetchCommit:ref=>{assert.equal(ref,sha);calls++;fetched=true;}}),records);
  assert.equal(calls,1);
  assert.deepEqual(loadProposalCatalog(sha,{read:()=>records,fetchCommit:()=>assert.fail("unexpected fetch")}),records);
  assert.throws(()=>loadProposalCatalog(sha,{read:()=>null,fetchCommit:()=>{}}),/Git catalog fetch failed/);
  assert.throws(()=>loadProposalCatalog("--help",{read:()=>assert.fail("invalid ref")}),/Exact commit SHA/);
});
