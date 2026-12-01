import test from "node:test";
import assert from "node:assert/strict";
import { validateCatalog } from "./validate.mjs";
import { parsePublicSource } from "./source-platform.mjs";

const sample = () => ({ id: "community-001", code: "MUSE42", status: "unverified", addedAt: "2026-11-11", submittedBy: "contributor-1" });

test("empty catalog is valid before first contribution", () => {
  assert.deepEqual(validateCatalog([]), []);
});
test("valid community entry is accepted", () => {
  assert.deepEqual(validateCatalog([sample()]), []);
});
test("catalog only accepts exactly six uppercase ASCII letters or digits",()=>{
  for(const code of ["ABC123","123456","QWERTY","0A1B2C"]){
    assert.deepEqual(validateCatalog([{...sample(),code}]),[]);
  }
  for(const code of ["ABCDE","ABCDEFG","ABC-12","ABC_12","abc123","ABC 12","A1B2C!"]){
    assert.ok(validateCatalog([{...sample(),code}]).some(e=>e.includes("exactly 6")),
      "Expected invalid code: "+code);
  }
});

test("duplicate codes and IDs are rejected", () => {
  const errors = validateCatalog([sample(), { ...sample() }]);
  assert.ok(errors.some(e => e.includes("duplicate id")));
  assert.ok(errors.some(e => e.includes("duplicate code")));
});
test("unverified claims cannot be marked as officially verified", () => {
  assert.ok(validateCatalog([{ ...sample(), status: "verified-by-muse" }]).some(e => e.includes("invalid community status")));
});
test("invalid dates, unsafe URLs and non-objects are rejected", () => {
  assert.ok(validateCatalog([{ ...sample(), addedAt: "2026-02-30", sourceUrl: "javascript:alert(1)" }]).length >= 2);
  assert.ok(validateCatalog([null]).length > 0);
});

test("source-linked, dated self-reported usage is accepted", () => {
  const entry = {
    ...sample(), sourceUrl: "https://github.com/ePlus-DEV/muse-invite-hub/issues/14",
    reportedUses: 1, reportedCapacity: 30, usageReportedAt: "2026-11-11"
  };
  assert.deepEqual(validateCatalog([entry]), []);
});
test("undated, invalid, or exaggerated usage claims are rejected", () => {
  assert.ok(validateCatalog([{ ...sample(), reportedUses: 1, reportedCapacity: 30 }]).some(e => e.includes("usageReportedAt")));
  assert.ok(validateCatalog([{ ...sample(), reportedUses: 31, reportedCapacity: 30, usageReportedAt: "2026-11-11" }]).some(e => e.includes("cannot exceed")));
  assert.ok(validateCatalog([{ ...sample(), reportedUses: -1, reportedCapacity: 30, usageReportedAt: "2026-11-11" }]).some(e => e.includes("non-negative")));
});

test("30 is an inclusive upper bound on each reported code, not a default allocation",()=>{
  const at="2026-11-18";
  for(const n of [0,30]){
    assert.deepEqual(validateCatalog([{...sample(),reportedRemaining:n,usageReportedAt:at}]),[]);
  }
  assert.deepEqual(validateCatalog([{...sample(),reportedCapacity:20,reportedUses:3,usageReportedAt:at}]),[]);
  assert.deepEqual(validateCatalog([{...sample(),reportedCapacity:30,reportedUses:30,usageReportedAt:at}]),[]);
  for(const count of [31,50,1000]){
    assert.ok(validateCatalog([{...sample(),reportedCapacity:count,reportedUses:0,usageReportedAt:at}])
      .some(error=>error.includes("reportedCapacity")),String(count));
    assert.ok(validateCatalog([{...sample(),reportedRemaining:count,usageReportedAt:at}])
      .some(error=>error.includes("reportedRemaining")),String(count));
    assert.ok(validateCatalog([{...sample(),reportedCapacity:30,reportedUses:count,usageReportedAt:at}])
      .some(error=>error.includes("cannot exceed")),String(count));
  }
  assert.deepEqual(validateCatalog([sample()]),[],"Unknown quota does not default to 30");
});

test("quota revision badge requires a positive real count and a dated quota", () => {
  const published={...sample(), reportedCapacity:30,reportedUses:7,
    usageReportedAt:"2026-11-15",quotaUpdateCount:1};
  assert.deepEqual(validateCatalog([published]),[]);
  for(const value of [0,-1,1.5,"2",null,10000]) {
    assert.ok(validateCatalog([{...published,quotaUpdateCount:value}])
      .some(error=>error.includes("quotaUpdateCount")),String(value));
  }
  assert.ok(validateCatalog([{...sample(),quotaUpdateCount:1}])
    .some(error=>error.includes("quotaUpdateCount")));
});

test("remaining-only reports with a date and GitHub numeric owner ID are supported", () => {
  assert.deepEqual(validateCatalog([{...sample(),reportedRemaining:17,usageReportedAt:"2026-11-11",submittedById:316039127}]),[]);
  assert.ok(validateCatalog([{...sample(),reportedRemaining:17}]).some(e=>e.includes("usageReportedAt")));
  assert.ok(validateCatalog([{...sample(),reportedRemaining:-1,usageReportedAt:"2026-11-11"}]).some(e=>e.includes("reportedRemaining")));
  assert.ok(validateCatalog([{...sample(),reportedRemaining:18,reportedCapacity:30,reportedUses:12,usageReportedAt:"2026-11-11"}]).some(e=>e.includes("either full")));
  assert.ok(validateCatalog([{...sample(),submittedById:0}]).some(e=>e.includes("submittedById")));
});
test("one unverified featured owner-submitted code is valid", () => {
  assert.deepEqual(validateCatalog([{ ...sample(), featured: true }]), []);
});
test("only one featured code is allowed", () => {
  const errors = validateCatalog([
    { ...sample(), featured: true },
    { ...sample(), id: "community-002", code: "MUSE43", featured: true }
  ]);
  assert.ok(errors.some(e => e.includes("Only one featured")));
});
test("featured must be boolean and cannot be reported not working", () => {
  assert.ok(validateCatalog([{ ...sample(), featured: "true" }]).some(e => e.includes("must be a boolean")));
  assert.ok(validateCatalog([{ ...sample(), featured: true, status: "reported-not-working" }]).some(e => e.includes("do not feature")));
});

test("featured code can have confirmed owner without claiming Muse redemption", () => {
  assert.deepEqual(validateCatalog([{ ...sample(), submittedBy: "hoangsvit", featured: true, ownerConfirmed: true, status: "unverified" }]), []);
});
test("ownership and editorial featuring are independent", () => {
  assert.ok(validateCatalog([{ ...sample(), featured: true, ownerConfirmed: true }]).some(e => e.includes("only an ePlus.DEV")));
  assert.deepEqual(validateCatalog([{ ...sample(), submittedBy: "hoangsvit", ownerConfirmed: true }]), []);
  assert.ok(validateCatalog([{ ...sample(), ownerConfirmed: "true" }]).some(e => e.includes("must be a boolean")));
});

test("full allocation is allowed and means zero reported remaining", () => {
  const entry = { ...sample(), reportedUses: 30, reportedCapacity: 30, usageReportedAt: "2026-11-11" };
  assert.deepEqual(validateCatalog([entry]), []);
  assert.equal(entry.reportedCapacity - entry.reportedUses, 0);
});
test("reported usage must never be greater than capacity", () => {
  assert.ok(validateCatalog([{ ...sample(), reportedUses: 31, reportedCapacity: 30, usageReportedAt: "2026-11-11" }]).some(e => e.includes("cannot exceed")));
});

test("external repository links are not accepted in public catalog references", () => {
  const unrelated = "https://github.com/" + "someone-else" + "/" + "another-project" + "/issues/1";
  const error = validateCatalog([{ ...sample(), sourceUrl: unrelated }]);
  assert.ok(error.some(x => x.includes("unrelated GitHub repository")));
  assert.deepEqual(validateCatalog([{ ...sample(), sourceUrl: "https://muse.ai/join" }]), []);
});

test("Threads sourceUrl works with trusted main preview schema", () => {
  const entry = { id: "threads-sample", code: "18I70N", status: "unverified",
    addedAt: "2026-11-12", sourceUrl: "https://www.threads.com/@baijiling2" };
  assert.deepEqual(validateCatalog([entry]), []);
  assert.ok(validateCatalog([{...entry, source: {platform:"threads"}}])
    .some(error => error.includes("unsupported field source")));
  assert.ok(validateCatalog([{...entry, sourceUrl:"https://www.threads.com/@baijiling2?redirect=https://evil.test"}])
    .some(error => error.includes("supported public social profile")));
  assert.ok(validateCatalog([{...entry, submittedBy:"baijiling2"}])
    .some(error => error.includes("must not reuse a GitHub owner identity")));
  assert.ok(validateCatalog([{...entry, sourceUrl:"https://www.threads.com/@baijiling2/post/abc123"}]).length === 0);
});

test("X and Facebook public provenance URLs validate without claiming GitHub ownership", () => {
  for (const url of [
    "https://x.com/example_handle/status/1234567890123456789",
    "https://twitter.com/example_handle/status/1234567890123456789",
    "https://www.facebook.com/example.user/posts/pfbid0123456789",
    "https://www.facebook.com/groups/referralcodeshare/posts/1169239249161106/",
    "https://www.facebook.com/example.user"
  ]) {
    const entry = {...sample(), submittedBy:undefined, sourceUrl:url};
    assert.deepEqual(validateCatalog([entry]), [], url);
    assert.ok(validateCatalog([{...entry, submittedBy:"example"}])
      .some(error => error.includes("must not reuse a GitHub owner identity")));
    assert.ok(validateCatalog([{...entry, featured:true, ownerConfirmed:true}]).length > 0);
  }
});
test("Facebook group post permalinks identify groups, not individual authors", () => {
  const url="https://www.facebook.com/groups/referralcodeshare/posts/1169239249161106/";
  assert.deepEqual(parsePublicSource(url),{
    platform:"Facebook",key:"facebook",handle:"referralcodeshare",
    url,post:true,group:true
  });
  for (const invalid of [
    "https://www.facebook.com.evil.test/groups/referralcodeshare/posts/1169239249161106/"
  ]) {
    assert.equal(parsePublicSource(invalid),null,invalid);
  }
});

test("reject malformed and impersonating X or Facebook source URLs", () => {
  for (const url of [
    "https://x.com.evil.invalid/someone/status/123456789",
    "https://twitter.com/someone/status/not-a-number",
    "https://x.com/i/status/123456789",
    "https://x.com/someone/status/123456789?redirect=https://evil.invalid",
    "https://www.facebook.com/someone/posts/a?token=secret",
    "https://www.facebook.com.evil.invalid/someone/posts/abcdef",
    "http://www.facebook.com/someone/posts/abc123"
  ]) {
    const entry = {...sample(), sourceUrl:url};
    const errors = validateCatalog([entry]);
    if (url.includes("evil.invalid") && !url.startsWith("http://")) {
      // Unrelated HTTPS context links remain supported by the legacy schema,
      // but they must never be recognized as X/Facebook provenance.
      const reference = parsePublicSource;
      assert.equal(reference(url),null);
    } else {
      assert.ok(errors.some(e => e.includes("sourceUrl")), url + " should be rejected");
    }
  }
});

test("Telegram profile attribution is supported without proving public-code ownership",()=>{
  const profile="https://t.me/alice_dev";
  const post="https://t.me/alice_dev/123456";
  assert.equal(parsePublicSource(profile).platform,"Telegram");
  assert.equal(parsePublicSource(profile).handle,"alice_dev");
  assert.equal(parsePublicSource(profile).post,false);
  assert.equal(parsePublicSource(post).post,true);
  assert.deepEqual(validateCatalog([{id:"tg-source",code:"TG1234",status:"unverified",
    addedAt:"2026-11-17",feedbackIssueNumber:228,sourceUrl:profile}]),[]);
  assert.ok(validateCatalog([{id:"tg-source",code:"TG1234",status:"unverified",
    addedAt:"2026-11-17",sourceUrl:profile,submittedBy:"alice-dev"}])
    .some(e=>e.includes("must not reuse a GitHub owner identity")));
  assert.equal(parsePublicSource("https://t.me/+privateInvite"),null);
  assert.equal(parsePublicSource("https://t.me/share/url?url=https://bad.invalid"),null);
});

test("social parser differentiates identical handles across networks", () => {
  const links = [
    ["https://www.threads.com/@sameperson/post/example", "Threads", "threads"],
    ["https://x.com/sameperson/status/123456789", "X (Twitter)", "x"],
    ["https://www.facebook.com/sameperson/posts/pfbid123456", "Facebook", "facebook"]
  ];
  for (const [url, platform, key] of links) {
    const parsed = parsePublicSource(url);
    assert.equal(parsed.platform, platform);
    assert.equal(parsed.key, key);
    assert.equal(parsed.handle, "sameperson");
    assert.equal(parsed.post, true);
  }
  assert.equal(parsePublicSource("https://www.facebook.com/share/p/123").reviewOnly,true);
  assert.equal(parsePublicSource("https://x.com/home"),null);
});


test("multi-code records may share one Issue only with matching source and safe IDs",()=>{
  const base={status:"unverified",addedAt:"2026-11-14",submittedBy:"contributor-1",feedbackIssueNumber:120};
  const entries=[
    {...base,id:"community-issue-120-alfa12",code:"ALFA12"},
    {...base,id:"community-issue-120-bravo2",code:"BRAVO2"}
  ];
  assert.deepEqual(validateCatalog(entries),[]);
  const unrelated={...entries[1],id:"unrelated-record"};
  assert.ok(validateCatalog([entries[0],unrelated]).some(e=>e.includes("duplicate feedback Issue")));
  const differentOwner={...entries[1],submittedBy:"another-owner"};
  assert.ok(validateCatalog([entries[0],differentOwner]).some(e=>e.includes("duplicate feedback Issue")));
  const tooMany=Array.from({length:11},(_,i)=>({
    ...base,id:"community-issue-120-code"+String(i).padStart(2,"0"),
    code:"CODE"+String(i).padStart(2,"0")
  }));
  assert.ok(validateCatalog(tooMany).some(e=>e.includes("at most 10")));
});

 test("Facebook accepts noncanonical references while retaining safe attribution", () => {
  const groupUrl="https://facebook.com/groups/940508922461482/permalink/1011091968736510/";
  assert.equal(parsePublicSource(groupUrl).group,true);
  assert.equal(parsePublicSource(groupUrl).handle,"940508922461482");
  for(const url of [groupUrl, "https://www.facebook.com/share/p/abc123/?mibextid=example", "https://facebook.com/story.php?story_fbid=123&id=456", "https://facebook.com/profile.php?id=123", "https://fb.watch/example/", "https://facebook.com/someone"]) {
    assert.equal(parsePublicSource(url).platform,"Facebook",url);
    assert.deepEqual(validateCatalog([{...sample(),submittedBy:undefined,sourceUrl:url}]),[],url);
  }
  for(const url of ["https://facebook.com/share/p/example","https://fb.watch/example/","https://facebook.com/someone"]) {
    assert.equal(parsePublicSource(url).handle,null);
    assert.equal(parsePublicSource(url).reviewOnly,true);
  }
  for(const url of ["https://facebook.com.evil.test/share/p/example","https://facebook.com@evil.test/share/p/example","http://facebook.com/share/p/example","https://facebook.com/l.php?u=https://evil.test","https://facebook.com/share/p/example?access_token=secret"]) assert.equal(parsePublicSource(url),null,url);
});

test("editorial pinning a public Telegram source does not claim ownership", () => {
  const entry = {...sample(), sourceUrl:"https://t.me/hoang_it", featured:true};
  delete entry.submittedBy;
  delete entry.submittedById;
  assert.deepEqual(validateCatalog([entry]), []);
  assert.ok(validateCatalog([{...entry,ownerConfirmed:true}]).length>0);
});
