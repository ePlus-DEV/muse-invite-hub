import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {artifactName,artifactPath,packHostedPreview,selectValidationRun,selectArtifact,validateHostedBundle} from "./preview-artifact.mjs";

const head="a".repeat(40), mergeSha="b".repeat(40), number=42, repo="ePlus-DEV/muse-invite-hub";
const item={id:"owner-invite",code:"DPNIHH",featured:true,ownerConfirmed:true,submittedBy:"hoangsvit",status:"unverified",addedAt:"2026-11-11",reportedCapacity:30,reportedUses:27,usageReportedAt:"2026-11-11"};
const html=path=>'<html><head><meta name="robots" content="noindex,nofollow,noarchive"><meta name="muse-preview-head" content="'+head+'"><base href="/pr-preview/pr-42/'+path+'"></head><body>PR generated content</body></html>';
function fixture(){
 const raw={"index.html":html(""),"countries/index.html":html("countries/"),"codes/DPNIHH/index.html":html("codes/DPNIHH/"),
  "assets/app.js":"PR script bytes","assets/styles.css":"body{}","assets/countries.js":"map","assets/countries.css":"map style",
  "assets/detail.js":"detail","assets/social-preview.png":"image","data/world-countries.json":"{}","data/invites.json":JSON.stringify([item]),
  "preview-meta.json":JSON.stringify({pr_number:number,head_sha:head,merge_sha:mergeSha,noindex:true,detail_pages:1})};
 return {version:1,files:Object.entries(raw).map(([path,value])=>({path,data:Buffer.from(value).toString("base64")}))};
}
const validate=bundle=>validateHostedBundle(bundle,{number,head,mergeSha});
test("accepts only exact validated PR output including the generated detail bytes",()=>{
 const {files,meta}=validate(fixture());
 assert.equal(meta.merge_sha,mergeSha);
 assert.equal(files.get("codes/DPNIHH/index.html").toString(),html("codes/DPNIHH/"));
 assert.equal(files.get("assets/app.js").toString(),"PR script bytes");
});
test("rejects traversal, non-static files, duplicate entries, stale metadata and indexable detail",()=>{
 for(const path of ["../CNAME","/index.html","assets/./a.js","assets/../a.js","assets//a.js","scripts/build.mjs","CNAME","pr-preview/pr-1/index.html","codes/invalid/index.html"]) assert.equal(artifactPath(path),false,path);
 for(const change of [
  b=>b.files.push({path:"../CNAME",data:"YQ=="}),
  b=>b.files.push(b.files[0]),
  b=>b.files[0].data="bad!",
  b=>b.files.find(f=>f.path==="preview-meta.json").data=Buffer.from(JSON.stringify({pr_number:number,head_sha:head,merge_sha:"c".repeat(40),noindex:true,detail_pages:1})).toString("base64"),
  b=>b.files.find(f=>f.path==="codes/DPNIHH/index.html").data=Buffer.from("<html>indexable</html>").toString("base64"),
  b=>b.files.splice(b.files.findIndex(f=>f.path==="codes/DPNIHH/index.html"),1),
 ]) {const b=fixture();change(b);assert.throws(()=>validate(b));}
 assert.throws(()=>validateHostedBundle(fixture(),{number,head,mergeSha,excluded:new Set(["DPNIHH"])}),/publication hold/);
});
test("selects a successful same-repo maintainer validation for exact head and one bounded artifact",()=>{
 const pr={number,head:{sha:head,ref:"feature"}};
 const run={id:7,event:"pull_request",status:"completed",conclusion:"success",head_sha:head,head_branch:"feature",head_repository:{full_name:repo},actor:{login:"hoangsvit"},pull_requests:[{number}]};
 assert.equal(selectValidationRun([run],pr,repo),run);
 for(const change of [{head_sha:"c".repeat(40)},{head_branch:"wrong"},{conclusion:"failure"},{actor:{login:"other"}},{head_repository:{full_name:"fork/repo"}},{pull_requests:[{number:99}]}]) assert.equal(selectValidationRun([{...run,...change}],pr,repo),undefined);
 const artifact={id:8,name:artifactName(number),expired:false,size_in_bytes:100};
 assert.equal(selectArtifact([artifact],number),artifact);
 for(const list of [[],[artifact,artifact],[{...artifact,expired:true}],[{...artifact,name:"different"}],[{...artifact,size_in_bytes:100*1024*1024}]]) assert.throws(()=>selectArtifact(list,number));
});
test("packer serializes a bounded allowlisted bundle rather than executable scripts",()=>{
 const dir=mkdtempSync(join(tmpdir(),"muse-artifact-test-"));
 try {
   const root=join(dir,"site"),out=join(dir,"artifact");
   for(const f of fixture().files){const path=join(root,f.path);mkdirSync(join(path,".."),{recursive:true});writeFileSync(path,Buffer.from(f.data,"base64"));}
   packHostedPreview(root,out);
   validate(JSON.parse(readFileSync(join(out,"preview-bundle.json"),"utf8")));
   writeFileSync(join(root,"CNAME"),"invalid");
   assert.throws(()=>packHostedPreview(root,out),/Unsafe generated preview path/);
 } finally {rmSync(dir,{recursive:true,force:true});}
});
test("hosted build runs in read-only PR CI and trusted publisher reports actual preview status",()=>{
 const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
 const validateYml=read(".github/workflows/validate.yml"),pages=read(".github/workflows/pages.yml"),progress=read(".github/workflows/preview-progress.yml"),build=read("scripts/build-pages.mjs"),report=read("scripts/post-preview-status.mjs");
 assert.match(validateYml,/Build hosted PR preview from validated merge checkout[\s\S]*?MUSE_HOSTED_PREVIEW: "1"/);
 assert.match(validateYml,/path: _hosted-artifact\/preview-bundle\.json/);
 assert.doesNotMatch(validateYml,/pages: write|id-token: write|statuses: write/);
 assert.match(validateYml,/persist-credentials: false/);
 assert.match(build,/await publishHostedArtifact\(/);
 assert.doesNotMatch(pages,/statuses: write/);assert.match(progress,/statuses: write/);
 assert.match(progress,/Deploy website to GitHub Pages/);
 assert.match(read("scripts/preview-progress.mjs"),/context:"Preview deployment"/);
 assert.match(read("scripts/preview-progress.mjs"),/verified \? "success" : "failure"/);
 assert.match(report,/muse-preview-published:/);
 assert.match(report,/meta\.merge_sha !== record\.merge_sha/);
});
