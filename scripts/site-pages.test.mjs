import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canIndexDetail, codePath, renderDetailPage, generateSitemap, generateSite, PAGE_SIZE } from "./site-pages.mjs";

const owner = () => ({
  id: "owner-1", code: "DPNIHH", featured: true, ownerConfirmed: true,
  submittedBy: "hoangsvit", addedAt: "2026-11-11", usageReportedAt: "2026-11-11",
  status: "unverified", reportedCapacity: 30, reportedUses: 27,
  note: "Owner-confirmed; redemption is not independently tested."
});
const community = () => ({
  id: "community-1", code: "TEST42", submittedBy: "community",
  status: "unverified", addedAt: "2026-11-11",
  note: "Community-shared; availability not verified."
});
test("directory and static generator use the same default Load more batch size", () => {
  const source = readFileSync(new URL("../assets/app.js", import.meta.url), "utf8");
  assert.match(source, new RegExp("const DEFAULT_PAGE_SIZE = " + PAGE_SIZE + ";"));
  assert.match(source, /visible\.slice\(0, displayLimit\)/);
  assert.match(source, /render\(true\)/);
});
test("detail links are predictable and safely validated", () => {
  assert.equal(codePath("DPNIHH"), "/codes/DPNIHH/");
  assert.throws(() => codePath("../DPNIHH"), /Invalid/);
  assert.equal(PAGE_SIZE, 12);
});
test("owner detail is HTML with canonical, status, structured data and dated quota", () => {
  const html = renderDetailPage(owner());
  assert.match(html, /<title>DPNIHH Muse Invite Code \| Muse Invite Hub<\/title>/);
  assert.match(html, /rel="canonical" href="https:\/\/muse.eplus.dev\/codes\/DPNIHH\/"/);
  assert.match(html, /<meta name="robots" content="index,follow">/);
  assert.match(html, /Verified Owner/);
  assert.doesNotMatch(html, /<dt>Code owner<\/dt>/);
  assert.doesNotMatch(html, /class="detail-lead"|class="detail-caution"|class="detail-owner"/);
  assert.match(html, /<span class="detail-status" title="Ownership confirmed by ePlus.DEV; Muse redemption is not verified."/);
  assert.match(html, /<div class="detail-code-panel detail-hero-unified">/);
  assert.match(html, /<h1 id="detail-title">Invite code <span class="detail-title-code">DPNIHH<\/span><\/h1>/);
  assert.match(html, /<p class="detail-code-text" id="detail-code">DPNIHH<\/p>/);
  assert.match(html, /class="detail-page-intro"/);
  assert.match(html, /class="detail-stats" aria-label="Invite quota information"/);
  assert.equal((html.match(/<h1\b/g)||[]).length,1,"Exactly one visible and SEO-readable H1");
  assert.equal((html.match(/id="detail-code"/g)||[]).length,1,"Only one copy source ID");
  assert.doesNotMatch(html, /<p class="detail-code" id="detail-code">/);
  const introAt=html.indexOf('class="detail-page-intro"');
  const titleAt=html.indexOf('id="detail-title"');
  const heroStart=html.indexOf('class="detail-code-panel detail-hero-unified"');
  const codeAt=html.indexOf('id="detail-code"');
  const actionsAtHero=html.indexOf('class="detail-action-row"');
  const statsAt=html.indexOf('class="detail-stats"');
  const instructionsAt=html.indexOf('class="detail-instructions detail-mobile-fold"');
  const sidebarAt=html.indexOf('class="detail-side"');
  const marketAt=html.indexOf('class="availability-section detail-market-section"');
  assert.ok(introAt < titleAt && titleAt < heroStart &&
    heroStart < codeAt && codeAt < actionsAtHero &&
    actionsAtHero < statsAt && statsAt < instructionsAt &&
    instructionsAt < sidebarAt && sidebarAt < marketAt,
    "Approved mockup: SEO H1 above hero, quota stats below actions, sidebar and market last");
  assert.equal((html.match(/class="detail-slots-number"/g)||[]).length,1);
  assert.doesNotMatch(html.slice(sidebarAt),/REPORTED AVAILABILITY/);
  assert.match(html, /<strong class="detail-stat-updates">1 update<\/strong>/);
  assert.match(html, /<strong class="detail-stat-date">Nov 11, 2026<\/strong>/);
  assert.match(html, /class="detail-copy-inline" type="button" aria-label="Copy invite code DPNIHH"/);
  assert.match(html, /<details class="detail-info-card detail-listing detail-mobile-fold"/);
  assert.match(html, /<summary><i class="fa-solid fa-book-open"/);
  assert.equal((html.match(/REPORTED AVAILABILITY/g)||[]).length,0,
    "Stats footer replaces standalone Reported Availability box");
    assert.match(html, /<dt>Muse redemption<\/dt><dd>Not independently confirmed by Muse/);
  assert.doesNotMatch(html, /<dt>Redemption status<\/dt><dd>Unverified/);
  assert.match(html, /3 \/ 30/);
  assert.match(html, /Not live/);
  assert.match(html, /"BreadcrumbList"/);
  assert.match(html, /"WebPage"/);
  assert.match(html, /href="\.\.\/\.\.\/assets\/styles.css"/);
  const actions = html.match(/<div class="detail-action-row">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(actions, "Detail action row should be present");
  assert.doesNotMatch(actions, /href="https:\/\/muse.ai\/join"/);
  assert.doesNotMatch(actions, />Open Muse <i/);
  assert.match(actions, /class="button button-primary detail-open-invite"/);
  assert.match(actions, /id="detail-copy"/);
  assert.doesNotMatch(actions, /id="detail-save"/);
  assert.equal((actions.match(/class="button /g)||[]).length,2,"Only two large actions allowed");
  assert.ok(actions.indexOf("detail-open-invite") < actions.indexOf("detail-copy"),
    "Open invite must precede Copy in keyboard and reading order");
  const saveAt=html.indexOf('id="detail-save"');
  const headingAt=html.indexOf('class="detail-code-heading"');
  const actionsAt=html.indexOf('class="detail-action-row"');
  assert.ok(headingAt>=0 && saveAt>headingAt && saveAt<actionsAt,
    "Secondary Save icon belongs beside the verification badge");
  assert.match(html, /class="detail-save" id="detail-save" type="button" aria-pressed="false" aria-label="Save Muse invite code DPNIHH" hidden/);
  assert.match(html, /class="detail-save-label sr-only">Save code/);
    assert.match(actions, />Open invite <i/);
  assert.equal((html.match(/class="detail-action-row"/g) || []).length, 1);
  assert.equal((html.match(/href="https:\/\/muse.ai\/invite\/DPNIHH"/g) || []).length, 1);
  assert.match(html, /href="https:\/\/muse.ai\/invite\/DPNIHH"/);
  assert.match(html, /aria-label="Open Muse invite link for code DPNIHH"/);
  assert.doesNotMatch(html, /<p class="detail-caption">These figures are dated/);
  assert.doesNotMatch(html, /Owner-confirmed; redemption is not independently tested/);
  assert.match(html, /Select <strong>Open invite<\/strong> above to visit Muse with this code/);
  assert.doesNotMatch(html, /<li>Copy the invitation code shown above/);
  assert.doesNotMatch(html, /Ownership confirmation does not mean the code/);
  assert.doesNotMatch(html, /Muse has verified this code/);
});
test("detail visual restructure keeps SEO metadata, readable links and structured data intact", () => {
  const item=owner();
  const html=renderDetailPage(item);
  const preview=renderDetailPage(item,{preview:true,basePath:"/pr-preview/pr-261/"});
  const head=html.split("</head>")[0];
  assert.match(head,/<title>DPNIHH Muse Invite Code \| Muse Invite Hub<\/title>/);
  assert.match(head,/<meta name="description" content="[^"]+">/);
  assert.match(head,/<meta name="robots" content="index,follow">/);
  assert.match(head,/rel="canonical" href="https:\/\/muse.eplus.dev\/codes\/DPNIHH\/"/);
  assert.match(head,/<meta property="og:title"/);
  assert.match(head,/<meta property="og:description"/);
  assert.match(head,/<meta property="og:url"/);
  const ld=head.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(ld,"Static structured data is preserved without depending on JS");
  const graph=JSON.parse(ld[1]);
  assert.ok(graph.some(e=>e["@type"]==="WebPage" && e.url==="https://muse.eplus.dev/codes/DPNIHH/"));
  assert.ok(graph.some(e=>e["@type"]==="BreadcrumbList" &&
    e.itemListElement.length===3));
  assert.match(html, /href="\.\.\/\.\.\/#codes"/);
  assert.match(html, /href="https:\/\/muse.ai\/invite\/DPNIHH"/);
  assert.match(html, /<h2 id="how-to-redeem">How to use this code<\/h2>/);
  assert.match(html, /<h2>Code details<\/h2>/);
  assert.match(preview,/noindex,nofollow,noarchive/);
  assert.doesNotMatch(preview,/rel="canonical"/);
  assert.equal((preview.match(/<h1\b/g)||[]).length,1);
  assert.match(generateSitemap([item]), /\/codes\/DPNIHH\//);
});

test("detail page never represents an invalid >30 quota as available invites",()=>{
  const overTotal=renderDetailPage({...owner(),reportedCapacity:31,reportedUses:0});
  const overRemaining=renderDetailPage({...owner(),reportedCapacity:undefined,
    reportedUses:undefined,reportedRemaining:31});
  for(const html of [overTotal,overRemaining]){
    assert.match(html,/Not reported/);
    assert.doesNotMatch(html,/31 of 31 invites remained/);
  }
});

test("unreported community codes show policy default but no owner report or update history", () => {
  const html=renderDetailPage(community());
  assert.match(html, /class="detail-slots-number">30 \/ 30<\/strong>/);
  assert.match(html, /class="detail-stat-date">No report<\/strong>/);
  assert.match(html, /class="detail-stat-updates">—<\/strong>/);
  assert.match(html, /Default 30-slot estimate · No owner report · Not live/);
  assert.match(html, /<dt>Used invites<\/dt><dd>0 \(default estimate, unconfirmed\)<\/dd>/);
  assert.equal((html.match(/class="detail-stats"/g)||[]).length,1);
  assert.equal((html.match(/<h1\b/g)||[]).length,1);
});
test("mobile unreported quota has a full-width row and never overflows a 3-column strip", () => {
  const html = renderDetailPage({
    ...community(),
    code:"2MAL34",
    note:"Community-submitted in issue #259; redemption not independently verified."
  });
  const css = readFileSync(new URL("../assets/styles.css",import.meta.url),"utf8");
  const heroStart = html.indexOf('class="detail-code-panel detail-hero-unified"');
  const statsStart = html.indexOf('class="detail-stats"',heroStart);
  const noteStart = html.indexOf('class="detail-note"',statsStart);
  const heroEnd = html.indexOf('</div>',statsStart);
  const foldStart = html.indexOf('class="detail-instructions detail-mobile-fold"',heroStart);
  assert.ok(statsStart > heroStart && noteStart > statsStart && noteStart < foldStart,
    "Community caveat must be visually attached to the invite card, not floating below it");
  assert.match(html, /class="detail-slots-number">30 \/ 30<\/strong>/);
  assert.match(html, /class="detail-stat-date">No report<\/strong>/);
  assert.match(css, /@media\(max-width:620px\)\{\s*\.detail-hero-unified \.detail-stats\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css, /\.detail-hero-unified \.detail-stat:first-child\{[\s\S]*?grid-column:1\/-1/);
  assert.match(css, /\.detail-hero-unified \.detail-stat:first-child \.detail-slots-number\{[^}]*white-space:normal/);
  assert.match(css, /\.detail-hero-unified \.detail-stat:nth-child\(2\)\{border-right:1px/);
  assert.match(css, /\.detail-hero-unified \.detail-note\{margin:0 -22px/);
  const js=readFileSync(new URL("../assets/detail.js",import.meta.url),"utf8");
  assert.match(js, /hero\.append\(contributorNote\)/);
  assert.equal((html.match(/<h1\b/g)||[]).length,1);
  assert.match(html, /<details class="detail-instructions detail-mobile-fold"/);
});

test("approved desktop/mobile layout retains real counts and accessible controls", () => {
  const css=readFileSync(new URL("../assets/styles.css",import.meta.url),"utf8");
  const js=readFileSync(new URL("../assets/detail.js",import.meta.url),"utf8");
  assert.match(css, /Approved invite-detail mockup/);
  assert.match(css, /\.detail-hero-unified \.detail-stats\{[^}]*grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(css, /\.detail-instructions\.detail-mobile-fold ol\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css, /@media\(max-width:620px\)\{/);
  assert.match(css, /\.detail-hero-unified \.detail-action-row\{display:grid;grid-template-columns:1fr/);
  assert.match(css, /\.detail-mobile-fold>summary\{/);
  assert.match(js, /document\.querySelector\("\.detail-side > \.detail-info-card:first-child"\)/);
  assert.match(js, /detailLayout\.append\(market\)/);
  assert.match(js, /foldMedia\.addEventListener\?\.\("change",syncFolds\)/);
});
test("desktop and mobile instruction steps wrap as complete sentences, not flex columns", () => {
  const html=renderDetailPage(owner());
  const css=readFileSync(new URL("../assets/styles.css",import.meta.url),"utf8");
  const section=html.match(/<details class="detail-instructions detail-mobile-fold"[\s\S]*?<\/details>/)?.[0];
  assert.ok(section,"How-to remains present in prerendered HTML");
  assert.match(section, /<li>Select <strong>Open invite<\/strong> above to visit Muse with this code\.<\/li>/);
  assert.match(section, /<li>Follow Muse's instructions and check eligibility before redeeming\.<\/li>/);
  const instructionRule=css.match(/\.detail-instructions\.detail-mobile-fold li\{([^}]+)\}/)?.[1];
  assert.ok(instructionRule,"How-to item CSS selector exists");
  assert.match(instructionRule, /display:block/);
  assert.match(instructionRule, /position:relative/);
  assert.doesNotMatch(instructionRule, /display:flex/);
  assert.match(css, /\.detail-instructions\.detail-mobile-fold li::before\{[^}]*position:absolute;top:0;left:0/);
  assert.match(css, /@media\(max-width:1160px\)\{\.detail-instructions\.detail-mobile-fold ol\{grid-template-columns:1fr/);
  assert.match(css, /@media\(max-width:620px\)\{[\s\S]*?\.detail-instructions\.detail-mobile-fold ol\{grid-template-columns:1fr/);
});

test("confirmed owner card and non-owner detail keep verification meanings separate", () => {
  const app = readFileSync(new URL("../assets/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../assets/styles.css", import.meta.url), "utf8");
  assert.match(app, /ownerConfirmed \? "Verified Owner" : featured \? "Featured"/);
  assert.match(app, /status-owner-verified/);
  assert.match(app, /Owner-confirmed by ePlus.DEV\. Muse redemption has not been independently confirmed/);
  assert.match(css, /\.status-owner-verified\{/);
  assert.match(css, /\.card-status-row\{display:flex/);
  assert.doesNotMatch(css, /\.card-redemption\{/);
  const communityHtml = renderDetailPage(community());
  assert.match(communityHtml, /href="https:\/\/muse.ai\/invite\/TEST42"/);
  assert.doesNotMatch(communityHtml, /Verified Owner \(ePlus\.DEV\)/);
  assert.match(communityHtml, /<dt>Muse redemption<\/dt><dd>Not independently confirmed by Muse/);
});

test("detail responsive layout groups feedback actions and stacks long metadata values", () => {
  const css = readFileSync(new URL("../assets/styles.css", import.meta.url), "utf8");
  const js = readFileSync(new URL("../assets/site-ui.js", import.meta.url), "utf8");
  const githubOwner = renderDetailPage({...owner(),feedbackIssueNumber:14});
  const social = renderDetailPage({
    id:"social-code",code:"SOCIA1",status:"unverified",addedAt:"2026-11-12",
    sourceUrl:"https://x.com/testperson/status/123456789",feedbackIssueNumber:74
  });
  assert.match(css, /\.detail-layout\{display:grid;grid-template-columns:minmax\(0,1\.55fr\) minmax\(340px,0\.95fr\)/);
  assert.match(css, /\.detail-meta div\{display:grid;grid-template-columns:minmax\(0,1fr\);gap:6px/);
  assert.match(css, /\.detail-meta dd\{margin:0;text-align:left;/);
  assert.match(css, /\.detail-feedback\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css, /\.detail-feedback-actions\{grid-column:1\/-1;grid-row:3;display:grid/);
  assert.match(css, /\.card-quick-worked i\{color:var\(--green\)\}/);
  assert.match(css, /\.card-quick-failed i\{color:var\(--red\)\}/);
  assert.match(css, /\.detail-feedback-actions \.detail-quick-feedback\[data-feedback-outcome="worked"\] i\{color:var\(--green\)\}/);
  assert.match(css, /\.detail-feedback-actions \.detail-quick-feedback\[data-feedback-outcome="failed"\] i\{color:var\(--red\)\}/);
  assert.match(css, /\.detail-feedback-actions \.detail-quick-feedback:first-child\{background:#fff/);
  assert.match(css, /\[data-feedback-outcome="worked"\]:hover[^}]*var\(--green-bg\)/);
  assert.match(css, /\[data-feedback-outcome="failed"\]:hover[^}]*var\(--red-bg\)/);
  assert.match(css, /\.detail-feedback>a:not\(\.detail-owner-count\):only-of-type\{grid-column:1\/-1\}/);
  assert.match(css, /@media\(max-width:390px\)\{\.detail-feedback-actions\{grid-template-columns:1fr\}/);
  assert.match(css, /\.footer-links\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css, /\.back-to-top span\{display:none\}/);
  assert.match(js, /new IntersectionObserver\(entries =>/);
  const outcomesIndex = githubOwner.indexOf('class="detail-feedback-actions"');
  const secondaryIndex = githubOwner.indexOf('fa-regular fa-comment');
  assert.ok(outcomesIndex > 0 && secondaryIndex > outcomesIndex,
    "keyboard and screen-reader order must follow primary actions before secondary links");
  assert.match(readFileSync(new URL("../assets/detail.js", import.meta.url), "utf8"),
    /feedbackCard\.insertBefore\(outcomeControls, firstSecondary\)/);
  assert.match(githubOwner, /class="detail-owner-count" data-feedback-outcome="count"/);
  assert.match(githubOwner, /class="detail-quick-feedback" data-feedback-outcome="worked"/);
  assert.match(githubOwner, /class="detail-quick-feedback" data-feedback-outcome="failed"/);
  assert.doesNotMatch(social, /class="detail-owner-count"/);
  assert.match(social, /class="detail-quick-feedback"/);
});

test("Facebook group sources are labeled as groups, not code owners", () => {
  const html=renderDetailPage({
    ...community(),code:"FT4SHN",
    sourceUrl:"https://www.facebook.com/groups/referralcodeshare/posts/1169239249161106/"
  });
  assert.match(html,/Facebook · Group: referralcodeshare/);
  assert.doesNotMatch(html,/@referralcodeshare/);
  assert.match(html,/href="https:\/\/www.facebook.com\/groups\/referralcodeshare\/posts\/1169239249161106\/"/);
});

test("all published invite details, including unverified codes, are indexable and in the sitemap", () => {
  const html = renderDetailPage(community());
  assert.match(html, /<meta name="robots" content="index,follow">/);
  assert.match(html, /rel="canonical" href="https:\/\/muse.eplus.dev\/codes\/TEST42\/"/);
  assert.match(html, /30 of 30 invites by default/);
  assert.match(html, /redemption has not been verified/i);
  assert.equal(canIndexDetail(community()), true);
  const sitemap = generateSitemap([owner(), community()]);
  assert.match(sitemap, /\/codes\/DPNIHH\//);
  assert.match(sitemap, /\/codes\/TEST42\//);
  assert.match(sitemap, /https:\/\/muse.eplus.dev\/<\/loc>/);
});
test("preview detail remains noindex despite all production codes being indexable", () => {
  const html = renderDetailPage(owner(), {
    preview: true, origin: "https://muse.eplus.dev", basePath: "/pr-preview/pr-17/"
  });
  assert.match(html, /noindex,nofollow,noarchive/);
  assert.doesNotMatch(html, /rel="canonical"/);
  assert.match(html, /https:\/\/muse.eplus.dev\/pr-preview\/pr-17\/codes\/DPNIHH\//);
  assert.match(html, /href="\.\.\/\.\.\/assets\/styles.css"/);
});
test("unsafe notes and contributor names are escaped in HTML and JSON-LD", () => {
  const item = { ...community(), note: '<img src=x onerror="alert(1)">', submittedBy: '<script>' };
  const html = renderDetailPage(item);
  assert.doesNotMatch(html, /<img src=x onerror/);
  assert.doesNotMatch(html, /<script><\/script>/);
  assert.match(html, /&lt;img/);
  assert.match(html, /&lt;script&gt;/);
});
test("generateSite creates all detail pages and a sitemap for every published code", () => {
  const dir = mkdtempSync(join(tmpdir(), "muse-static-detail-"));
  try {
    mkdirSync(join(dir, "data"));
    writeFileSync(join(dir, "data", "invites.json"), JSON.stringify([owner(), community()]));
    const result = generateSite(dir);
    assert.deepEqual(result, { created: 2, indexed: 2 });
    assert.match(readFileSync(join(dir, "codes", "DPNIHH", "index.html"), "utf8"), /Verified Owner/);
    assert.match(readFileSync(join(dir, "codes", "TEST42", "index.html"), "utf8"), /index,follow/);
    const map = readFileSync(join(dir, "sitemap.xml"), "utf8");
    assert.match(map, /DPNIHH/);
    assert.match(map, /TEST42/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("header, footer, favicon and nav use the same logo asset on home and detail pages", () => {
  const home = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const favicon = readFileSync(new URL("../assets/favicon.svg", import.meta.url), "utf8");
  const detail = renderDetailPage(owner());
  const preview = renderDetailPage(owner(), {
    preview: true, basePath: "/pr-preview/pr-25/"
  });
  assert.match(favicon, /viewBox="0 0 64 64"/);
  assert.equal((home.match(/<img src="\.\/assets\/favicon\.svg"/g) || []).length, 2);
  assert.match(home, /<link rel="icon" type="image\/svg\+xml" href="\.\/assets\/favicon\.svg">/);
  assert.doesNotMatch(home, /<svg viewBox="0 0 64 64"/);

  for (const page of [detail, preview]) {
    assert.equal((page.match(/<img src="\.\.\/\.\.\/assets\/favicon\.svg"/g) || []).length, 2);
    assert.match(page, /<link rel="icon" type="image\/svg\+xml" href="\.\.\/\.\.\/assets\/favicon\.svg">/);
    assert.match(page, /<div class="container footer-inner">/);
    assert.match(page, /href="https:\/\/github\.com\/ePlus-DEV\/muse-invite-hub" target="_blank" rel="noopener noreferrer"><i class="fa-brands fa-github"/);
    assert.match(page, /font-awesome\/6\.5\.2\/css\/all\.min\.css/);
    assert.doesNotMatch(page, /<svg viewBox="0 0 64 64"/);
  }
  assert.match(home, /href="\.\/" aria-label="Muse Invite Hub homepage"/);
  assert.match(detail, /href="\.\.\/\.\.\/" aria-label="Muse Invite Hub homepage"/);
});

test("directory redesign preserves SEO, GA4, a single featured listing and verified-owner meaning", () => {
  const home = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const app = readFileSync(new URL("../assets/app.js", import.meta.url), "utf8");
  assert.match(home, /<title>Muse Invite Hub — Share the spark<\/title>/);
  assert.match(home, /href="https:\/\/muse.eplus.dev\/"/);
  assert.match(home, /G-N1MZ8YLNLJ/);
  assert.match(home, /id="stat-contributors"/);
  assert.match(home, /id="stat-weekly"/);
  assert.match(home, /Codes Added in 7 Days/);
  assert.match(app, /setStat\("stat-weekly", codes\.filter/);
  assert.match(home, /id="code-grid"/);
  assert.match(home, /id="load-more-codes"/);
  assert.doesNotMatch(home, /id="featured-invite"/);
  assert.match(app, /new Set\(codes\.map/);
  assert.match(app, /ownerConfirmed/);
  assert.match(app, /Owner-confirmed by ePlus.DEV\. Muse redemption has not been independently confirmed/);
  assert.match(app, /visible\.slice\(0, displayLimit\)/);
  assert.match(renderDetailPage(owner()), /G-N1MZ8YLNLJ/);
});

test("sort dropdown uses a styled accessible menu with keyboard and outside-click dismissal", () => {
  const home = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../assets/styles.css", import.meta.url), "utf8");
  const app = readFileSync(new URL("../assets/app.js", import.meta.url), "utf8");
  assert.doesNotMatch(home, /<select id="sort-codes"/);
  assert.match(home, /id="sort-trigger" aria-haspopup="menu"/);
  assert.match(home, /id="sort-menu" role="menu"/);
  assert.equal((home.match(/role="menuitemradio"/g) || []).length, 4);
  assert.match(home, /data-sort="newest" aria-checked="true"/);
  assert.match(css, /\.sort-menu\{position:absolute/);
  assert.match(css, /\.sort-option\[aria-checked="true"\]/);
  assert.match(app, /sortValue = option\.dataset\.sort/);
  assert.match(app, /sortMenu\.addEventListener\("keydown"/);
  assert.match(app, /document\.addEventListener\("pointerdown"/);
  assert.match(app, /render\(true\)/);
});

test("Threads codes retain attribution and are included in the production sitemap", () => {
  const entry = { id:"threads-sample", code:"XZ4PV6", status:"unverified",
    addedAt:"2026-11-12", sourceUrl:"https://www.threads.com/@zkeir1914" };
  const html = renderDetailPage(entry);
  assert.match(html, /Threads · @zkeir1914/);
  assert.match(html, /https:\/\/www\.threads\.com\/@zkeir1914/);
  assert.match(html, /<meta name="robots" content="index,follow">/);
  assert.match(generateSitemap([owner(), entry]), /codes\/XZ4PV6/);
  const home = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const app = readFileSync(new URL("../assets/app.js", import.meta.url), "utf8");
  assert.equal((home.match(/class="source-filter(?: is-active)?"/g) || []).length, 6);
  assert.match(home, /data-source="x"/);
  assert.match(home, /data-source="facebook"/);
  assert.match(home, /data-source="threads"/);
  assert.match(home, /data-source="telegram"/);
  assert.match(app, /"Telegram","telegram","fa-brands fa-telegram"/);
  assert.match(app, /sourceInfo\(item\)\.handle/);
  assert.match(app, /sourceFilter === "all"/);
  assert.match(app, /render\(true\)/);
});

test("published detail routes feedback to the canonical GitHub Issue, never a new Issue form", () => {
  const homeJs = readFileSync(new URL("../assets/app.js", import.meta.url), "utf8");
  const detailJs = readFileSync(new URL("../assets/detail.js", import.meta.url), "utf8");
  assert.match(homeJs, /fetch\("\.\/data\/code-issues\.json"/);
  assert.match(detailJs, /fetch\("\.\.\/\.\.\/data\/code-issues\.json"/);
  assert.match(detailJs, /features\.issueNumberFor\(map, detailCode\)/);
  assert.match(homeJs, /features\.issueNumberFor\(codeIssueMap, code\)/);
  for (const entry of [owner(), community()]) {
    const html = renderDetailPage(entry);
    const href = html.match(/<a href="([^"]+)" target="_blank" rel="noopener noreferrer"><i class="fa-regular fa-comment"/);
    assert.ok(href, "detail feedback link must be present");
    const url = new URL(href[1]);
    assert.equal(url.origin, "https://github.com");
    assert.equal(url.pathname, "/ePlus-DEV/muse-invite-hub/issues");
    assert.ok(!html.includes("issues/new?template=report-code.yml"));
  }
});

test("X and Facebook social codes use correct links and appear in production sitemap", () => {
  for (const [code, url, label] of [
    ["X12345", "https://x.com/muse_helper/status/1234567890123456789", "X (Twitter) · @muse_helper"],
    ["FB1234", "https://www.facebook.com/muse.helper/posts/pfbid0123456789", "Facebook · @muse.helper"]
  ]) {
    const entry = {id:"test-"+code.toLowerCase(),code,status:"unverified",addedAt:"2026-11-12",sourceUrl:url};
    const html = renderDetailPage(entry);
    assert.ok(html.includes(label), "wrong source attribution: " + code);
    assert.ok(html.includes(url), "missing source permalink: " + code);
    assert.match(html, /name="robots" content="index,follow"/);
    assert.match(generateSitemap([owner(),entry]), new RegExp("/codes/" + code + "/"));
  }
  const app = readFileSync(new URL("../assets/app.js", import.meta.url), "utf8");
  assert.match(app, /"X \(Twitter\)","x","fa-brands fa-x-twitter"/);
  assert.match(app, /"Facebook","facebook","fa-brands fa-facebook-f"/);
  assert.match(app, /sourceInfo\(item\)\.key === sourceFilter/);
});

test("Facebook share links render a source reference without inventing an author", () => {
  const url="https://www.facebook.com/share/p/example/";
  const html=renderDetailPage({...community(),submittedBy:undefined,code:"52LSG4",sourceUrl:url});
  assert.match(html,/Facebook · Source reference/);
  assert.ok(html.includes(url));
  assert.doesNotMatch(html,/@share/);
  const mixed=renderDetailPage({...community(),code:"52LSG4",sourceUrl:url});
  assert.match(mixed,/Facebook · Source reference/);
  assert.doesNotMatch(mixed,/Facebook · @community/);
});

test("reported exhausted details retain canonical URL and distinguish owner from availability", () => {
  const html=renderDetailPage({...owner(),featured:false,reportedCapacity:30,reportedUses:30,usageReportedAt:"2026-12-01"});
  assert.match(html,/Verified Owner/);
  assert.match(html,/Exhausted: zero invites remained/);
  assert.match(html,/rel="canonical" href="https:\/\/muse\.eplus\.dev\/codes\/DPNIHH\/"/);
  assert.match(generateSitemap([{...owner(),featured:false}]),/codes\/DPNIHH\//);
});

test("only redemption and quick outcome actions are locked for reported exhaustion", () => {
  const exhausted = renderDetailPage({...owner(),reportedUses:30});
  const available = renderDetailPage(owner());
  const unknown = renderDetailPage(community());
  for (const [html,locked] of [[exhausted,true],[available,false],[unknown,false]]) {
    for (const selector of ['class="detail-copy-inline"', 'id="detail-copy"', 'detail-open-invite"', 'data-feedback-outcome="worked"', 'data-feedback-outcome="failed"']) {
      const tag = [...html.matchAll(/<(?:a|button)\b[^>]*>/g)].map(m=>m[0]).find(t=>t.includes(selector));
      assert.ok(tag,selector);
      assert.equal(tag.includes('aria-disabled="true"'),locked,selector);
      assert.equal(tag.includes('data-tooltip='),locked,selector);
      if (tag.startsWith("<a")) assert.equal(tag.includes('href='),!locked,selector);
    }
    const save = html.match(/<button[^>]*id="detail-save"[^>]*>/)?.[0];
    assert.ok(save && !save.includes('aria-disabled'));
    if (locked) {
      const count = html.match(/<a[^>]*class="detail-owner-count"[^>]*>/)?.[0];
      assert.ok(count?.includes('href=') && !count.includes('aria-disabled'));
    }
  }
});
