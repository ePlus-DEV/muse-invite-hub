import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishedCodes, applyPreviewIssueLinks, buildPreview, cleanPreviewHtml, isSafeSiteFile } from "./preview-core.mjs";

const head = "a".repeat(40);
const source = new Map([
  ["index.html", Buffer.from('<!doctype html><html><head><link rel="canonical" href="https://muse.eplus.dev/"><meta property="og:url" content="https://muse.eplus.dev/"><title>Test</title></head><body><a href="#codes">Codes</a><script src="./assets/app.js"></script></body></html>')],
  ["assets/app.js", Buffer.from('console.log("preview test")')],
  ["assets/styles.css", Buffer.from('body{color:red}')],
  ["data/invites.json", Buffer.from("[]")]
]);

test("preview site uses noindex, PR origin and relative assets", () => {
  const dir = mkdtempSync(join(tmpdir(), "muse-preview-"));
  try {
    const meta = buildPreview({ files: [...source.keys()], readFile: p => source.get(p),
      dest: dir, number: 42, sha: head, origin: "https://muse.eplus.dev" });
    const html = readFileSync(join(dir, "index.html"), "utf8");
    assert.match(html, /name="robots" content="noindex,nofollow,noarchive"/);
    assert.match(html, /<base href="\/pr-preview\/pr-42\/">/);
    assert.match(html, /muse-preview-head" content="aaaa/);
    assert.match(html, /og:url" content="https:\/\/muse.eplus.dev\/pr-preview\/pr-42\/"/);
    assert.doesNotMatch(html, /rel="canonical"/);
    assert.match(html, /src=".\/assets\/app.js"/);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "preview-meta.json"), "utf8")).pr_number, 42);
    assert.equal(meta.head_sha, head);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("unsafe paths, oversized payloads and broken catalogs are rejected", () => {
  assert.equal(isSafeSiteFile("../CNAME"), false);
  assert.equal(isSafeSiteFile("assets/../../foo.js"), false);
  assert.equal(isSafeSiteFile("assets/malware.sh"), false);
  const dir = mkdtempSync(join(tmpdir(), "muse-preview-"));
  try {
    const bad = new Map(source);
    bad.set("data/invites.json", Buffer.from('[{"code":"NOTVALID"}]'));
    assert.throws(() => buildPreview({ files: [...source.keys()], readFile: p => bad.get(p),
      dest: dir, number: 42, sha: head, origin: "https://muse.eplus.dev" }), /Invalid PR invite catalog/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test("broken head or HTML structure cannot publish", () => {
  assert.throws(() => cleanPreviewHtml("<html></html>", { number: 7, sha: head, origin: "https://muse.eplus.dev" }), /HTML/);
  assert.throws(() => cleanPreviewHtml("<head></head><body>", { number: 7, sha: "xyz", origin: "https://muse.eplus.dev" }), /SHA/);
});

test("trusted preview renderer publishes deep code routes and noindex without executing a PR script", () => {
  const dir = mkdtempSync(join(tmpdir(), "muse-preview-deep-"));
  const owner = {
    id: "owner-invite", code: "DPNIHH", featured: true, ownerConfirmed: true,
    submittedBy: "hoangsvit", status: "unverified", addedAt: "2026-11-11",
    reportedCapacity: 30, reportedUses: 27, usageReportedAt: "2026-11-11"
  };
  const rich = new Map(source);
  rich.set("assets/detail.js", Buffer.from("document.documentElement.dataset.preview = 'yes';"));
  rich.set("assets/social-preview.png", Buffer.from("test-image"));
  rich.set("data/invites.json", Buffer.from(JSON.stringify([owner])));
  try {
    const meta = buildPreview({
      files: [...rich.keys()], readFile: p => rich.get(p), dest: dir,
      number: 17, sha: head, origin: "https://muse.eplus.dev"
    });
    assert.equal(meta.detail_pages, 1);
    const detail = readFileSync(join(dir, "codes", "DPNIHH", "index.html"), "utf8");
    assert.match(detail, /DPNIHH/);
    assert.match(detail, /3 \/ 30/);
    assert.match(detail, /noindex,nofollow,noarchive/);
    assert.match(detail, /https:\/\/muse.eplus.dev\/pr-preview\/pr-17\/codes\/DPNIHH\//);
    assert.match(detail, /href="\.\.\/\.\.\/assets\/styles.css(?:\?v=[A-Za-z0-9-]+)?"/);
    assert.match(detail, /src="\.\.\/\.\.\/assets\/detail.js(?:\?v=[A-Za-z0-9-]+)?"/);
    assert.match(detail, /https:\/\/muse.eplus.dev\/pr-preview\/pr-17\/assets\/social-preview.png/);
    assert.equal(JSON.parse(readFileSync(join(dir, "preview-meta.json"), "utf8")).detail_pages, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("legacy PR without detail script still receives the original homepage preview", () => {
  const dir = mkdtempSync(join(tmpdir(), "muse-preview-legacy-"));
  try {
    const meta = buildPreview({
      files: [...source.keys()], readFile: p => source.get(p), dest: dir,
      number: 16, sha: head, origin: "https://muse.eplus.dev"
    });
    assert.equal(meta.detail_pages, 0);
    assert.match(readFileSync(join(dir, "index.html"), "utf8"), /noindex,nofollow,noarchive/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("publication hold removes the preview listing and its raw record",()=>{
  const dir=mkdtempSync(join(tmpdir(),"preview-hold-"));
  const files=new Map(source);
  const path="data/invite-records/community-issue-42.json";
  files.set(path,Buffer.from(JSON.stringify({id:"community-issue-42",code:"ABC123",status:"unverified",addedAt:"2026-12-10"})));
  try{
    buildPreview({files:[...files.keys()],readFile:p=>files.get(p),dest:dir,
      number:42,sha:head,origin:"https://muse.eplus.dev",excluded:new Set(["ABC123"])});
    assert.deepEqual(JSON.parse(readFileSync(join(dir,"data/invites.json"),"utf8")),[]);
    assert.throws(()=>readFileSync(join(dir,path)),{code:"ENOENT"});
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test("downloaded previews prefer copied mappings and keep catalog links when the map is incomplete", t => {
  const dest = mkdtempSync(join(tmpdir(), "muse-preview-download-"));
  t.after(() => rmSync(dest, {recursive:true,force:true}));
  const files = new Map(source);
  const records = ["TEST01","TEST02"].map((code,i) => ({
    code,id:"test-"+i,addedAt:"2026-12-01",status:"unverified",feedbackIssueNumber:111+i
  }));
  files.set("assets/detail.js",Buffer.from("// preview"));
  files.set("data/invites.json",Buffer.from(JSON.stringify(records)));
  files.set("data/code-issues.json",Buffer.from(JSON.stringify({TEST02:222})));
  buildPreview({files:[...files.keys()],readFile:path=>files.get(path),dest,
    hosted:false,number:42,sha:head,origin:"https://muse.eplus.dev"});
  const read = file => readFileSync(join(dest,file),"utf8");
  const manifest = JSON.parse(read("data/directory/index.json"));
  const index = JSON.parse(read("data/directory/"+manifest.index+".json"));
  for (const [code,number] of [["TEST01",111],["TEST02",222]]) {
    assert.equal(manifest.first.find(row=>row.code===code).feedbackIssueNumber,number);
    assert.equal(index.slice(1).find(row=>row[0]===code)[5],number);
    const html = read("codes/"+code+"/index.html");
    assert.ok(html.includes("/issues/"+number+"#issuecomment-new"));
    assert.doesNotMatch(html,/issues\/112#|data-preview-feedback/);
  }
});

test("hosted static feedback links use only the final Pages map, even before JavaScript runs", t => {
  const dest = mkdtempSync(join(tmpdir(),"muse-preview-publisher-"));
  t.after(()=>rmSync(dest,{recursive:true,force:true}));
  const files = new Map(source);
  files.set("assets/detail.js",Buffer.from("// preview"));
  files.set("data/invites.json",Buffer.from(JSON.stringify(["TEST01","TEST02"].map((code,i)=>({
    code,id:"test-"+i,submittedBy:"person",addedAt:"2026-12-01",status:"unverified",feedbackIssueNumber:111+i
  })))));
  files.set("data/code-issues.json",Buffer.from('{"TEST01":333}'));
  buildPreview({files:[...files.keys()],readFile:path=>files.get(path),dest,
    hosted:true,number:42,sha:head,origin:"https://muse.eplus.dev"});
  const detail = code=>readFileSync(join(dest,"codes",code,"index.html"),"utf8");
  assert.doesNotMatch(detail("TEST01"),/issues\/[0-9]/);
  applyPreviewIssueLinks(dest,{TEST01:222});
  assert.equal(detail("TEST01").split("/issues/222#issuecomment-new").length-1,4);
  assert.doesNotMatch(detail("TEST02"),/issues\/[0-9]/);
  assert.match(detail("TEST01"),/noindex,nofollow,noarchive/);
});

test("hosted preview omits unpublished records, mappings and detail pages", async t => {
  const dest = mkdtempSync(join(tmpdir(), "preview-public-"));
  t.after(() => rmSync(dest, {recursive:true,force:true}));
  const files = new Map(source);
  const live = {id:"test-1",code:"TEST01",status:"unverified",addedAt:"2026-12-01"};
  const raw = "data/invite-records/community-issue-42.json";
  files.set(raw,Buffer.from(JSON.stringify({...live,id:"community-issue-42",code:"TEST02"})));
  files.set("data/invites.json",Buffer.from(JSON.stringify([live])));
  files.set("data/code-issues.json",Buffer.from(JSON.stringify({TEST01:1,TEST02:42})));
  files.set("assets/detail.js",Buffer.from("// preview"));
  const published = await publishedCodes(async()=>({ok:true,json:()=>[live]}));
  const meta = buildPreview({files:[...files.keys()],readFile:p=>files.get(p),dest,
    number:42,sha:head,origin:"https://muse.eplus.dev",published});
  assert.equal(meta.detail_pages,1);
  assert.deepEqual(JSON.parse(readFileSync(join(dest,"data/code-issues.json"))),{TEST01:1});
  for (const path of [raw,"codes/TEST02/index.html"])
    assert.throws(()=>readFileSync(join(dest,path)),{code:"ENOENT"});
  await assert.rejects(publishedCodes(async()=>({ok:false,status:503})),/503/);
  await assert.rejects(publishedCodes(async()=>({ok:true,json:()=>[]})),/Invalid/);
});
