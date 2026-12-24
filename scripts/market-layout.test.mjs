import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { renderDetailPage, renderDetailMarketAvailability } from "./site-pages.mjs";

const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const home = read("index.html");
const css = read("assets/styles.css");
const item = {id:"owner",code:"DPNIHH",addedAt:"2026-11-11",submittedBy:"hoangsvit",
  status:"unverified",ownerConfirmed:true,featured:true};

test("mobile Search and Sort share one horizontal row, preserving keyboard-friendly controls",()=>{
  assert.match(home, /<div class="directory-toolbar">[\s\S]*?<label class="search-field"[\s\S]*?<div class="sort-field">/);
  assert.match(home, /id="code-search" type="search"/);
  assert.match(home, /id="sort-trigger" aria-haspopup="menu"/);
  assert.match(home, /id="sort-menu" role="menu"/);
  assert.match(home, /<div class="source-filters" role="group"/);
  assert.match(css, /@media\(max-width:620px\)\{[\s\S]*?\.directory-toolbar\{flex-direction:row;align-items:stretch;gap:8px/);
  assert.match(css, /\.directory-toolbar \.search-field\{flex:1 1 0;width:auto;min-width:0/);
  assert.match(css, /\.directory-toolbar \.sort-field\{flex:0 0 clamp\(122px,37vw,148px\)/);
  assert.match(css, /\.directory-toolbar #sort-current\{min-width:0;overflow:hidden;text-overflow:ellipsis/);
  assert.match(css, /@media\(max-width:360px\)\{[\s\S]*?\.directory-toolbar \.sort-field\{flex-basis:118px/);
  assert.match(css, /\.directory-toolbar \.sort-menu\{min-width:188px/);
  // CSS keeps the sorting list available; no mobile-only second control.
  assert.equal((home.match(/id="sort-trigger"/g)||[]).length,1);
});

test("country disclosure summary is compact and lists the same twenty-five sourced rollout entries",()=>{
  assert.match(home, /<section class="availability-section" id="availability" aria-labelledby="availability-title">/);
  assert.match(home, /<details class="availability-disclosure">[\s\S]*?<summary>/);
  assert.match(home, /class="availability-summary-main"/);
  assert.match(home, /class="availability-summary-end"/);
  assert.match(home, /Where is Muse available\?/);
  assert.match(home, /25 supported markets · Updated 18 Dec 2026/);
  assert.match(css, /\.availability-summary-main\{display:flex;align-items:center/);
  assert.match(css, /\.availability-market-list\{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css, /\.availability-market-list\{grid-template-columns:1fr;gap:7px\}/);
  const codes=[...home.matchAll(/<li data-country="([A-Z]{2})">/g)].map(x=>x[1]);
  assert.deepEqual(codes,["US","CA","JP","SG","MX","AU","GB","BR","CH","TW","KR","NZ","HK","NO","IS","LI","AE","SA","QA","KW","OM","BH", "IN", "IL", "EU"]);
  assert.equal((home.match(/class="availability-market"/g)||[]).length,25);
  assert.match(home, /Vietnam is not among these announced launch markets/);
  assert.match(home, /An invite code does not override geographic restrictions/);
  assert.equal((home.match(/class="availability-flags"/g)||[]).length,1);
  assert.equal((home.match(/<details class="availability-disclosure">/g)||[]).length,1);
});

test("mobile countries use a single compact row list, horizontal map and search, and an accessible expander",()=>{
  assert.match(home,/<ul class="availability-market-list" id="availability-market-list">/);
  assert.match(home,/<button type="button" class="market-list-toggle" aria-controls="availability-market-list" aria-expanded="false" hidden>Show all markets<\/button>/);
  assert.match(home,/<span class="market-map-label-full">Explore interactive country map<\/span><span class="market-map-label-short">Map<\/span>/);
  const list=home.match(/<ul class="availability-market-list"[^>]*>([\s\S]*?)<\/ul>/)?.[1];
  assert.equal((list.match(/<li data-country=/g)||[]).length,25);
  assert.doesNotMatch(list,/<li[^>]*\bhidden\b/,"all static sourced entries remain available without JS");
  assert.match(css,/\.market-list-toggle\{display:none\}/);
  assert.match(css,/\.availability-market-list,\.detail-market-section \.availability-market-list\{grid-template-columns:minmax\(0,1fr\);gap:0/);
  assert.match(css,/\.availability-market-list li\{min-height:48px;[^}]*padding:3px 8px;[^}]*border:0/);
  assert.match(css,/\.availability-market-list a,\.detail-market-section \.availability-market-list a\{grid-column:2;grid-row:1\/3;min-width:44px;min-height:44px/);
  assert.match(css,/\.market-search:not\(\[hidden\]\)\{flex:1 1 0;max-width:none/);
  assert.match(css,/\.availability-map-link \.button\{width:auto;min-height:44px/);
  assert.match(css,/\.market-list-toggle:not\(\[hidden\]\)\{display:block;width:100%;min-height:44px/);
  const detail=renderDetailMarketAvailability();
  assert.match(detail,/id="availability-market-list"/);
  assert.match(detail,/aria-controls="availability-market-list"/);
});

test("detail pages reuse the exact homepage source list and flag assets with correct relative paths",()=>{
  const markup=renderDetailMarketAvailability();
  const detail=renderDetailPage(item);
  const preview=renderDetailPage(item,{basePath:"/pr-preview/pr-123/",preview:true});
  for (const html of [detail,preview]) {
    assert.match(html, /<section class="availability-section detail-market-section" id="detail-availability"/);
    assert.match(html, /aria-labelledby="detail-availability-title"/);
    assert.match(html, /id="detail-availability-title">Where is Muse available\?/);
    assert.equal((html.match(/<li data-country="[A-Z]{2}">/g)||[]).length,25);
    assert.ok(html.includes(markup),"Detail should show the trusted static country disclosure");
    assert.match(html, /src="\.\.\/\.\.\/assets\/flags\/jp\.svg"/);
    assert.match(html, /src="\.\.\/\.\.\/assets\/flags\/mx\.svg"/);
    assert.match(html, /https:\/\/about\.fb\.com\/news\/2026\/09\/introducing-muse-personal-ai-agent/);
    assert.match(html, /Check your eligibility with Muse/);
  }
  assert.match(detail, /<meta name="robots" content="index,follow">/);
  assert.match(detail, /rel="canonical" href="https:\/\/muse\.eplus\.dev\/codes\/DPNIHH\/"/);
  assert.match(preview, /noindex,nofollow,noarchive/);
  assert.equal((detail.match(/id="detail-availability"/g)||[]).length,1);
  assert.ok(detail.indexOf('id="detail-availability"') > detail.indexOf('id="how-to-redeem"'));
  assert.ok(detail.indexOf('id="detail-availability"') > detail.indexOf('class="detail-side"'),
    "Market disclosure follows listing and feedback in mobile reading order");
});

test("every homepage flag and Meta confirmation is present exactly once in the detail disclosure",()=>{
  const detail=renderDetailMarketAvailability();
  for(const code of ["us","ca","jp","sg","mx","au","gb","br","ch","tw","kr","nz","hk","no","is","li","ae","sa","qa","kw","om","bh", "in", "il", "eu"]){
    assert.equal((home.match(new RegExp('src="\\./assets/flags/'+code+'\\.svg"','g'))||[]).length,["il","in","bh","om"].includes(code)?2:1);
    assert.equal((detail.match(new RegExp('src="\\.\\./\\.\\./assets/flags/'+code+'\\.svg"','g'))||[]).length,["il","in","bh","om"].includes(code)?2:1);
  }
  const sources=[...home.matchAll(/href="(https:\/\/about\.fb\.com\/[^"]+)"/g)].map(x=>x[1]);
  assert.equal(sources.length,9);
  assert.ok(sources.includes("https://about.fb.com/news/2026/12/muse-is-now-available-in-india-the-worlds-first-personal-ai-agent-built-for-everyone/"));
  assert.ok(sources.includes("https://about.fb.com/news/2026/12/meet-muse-your-personal-ai-agent-now-in-the-eu/"));
  for(const url of sources){
    assert.equal(detail.split('href="'+url+'"').length-1,1);
  }
});


test("directory heading stays independent of the Appearance navigation control",()=>{
  const heading=home.match(/<div class="directory-heading">([\s\S]*?)\n      <\/div>/)?.[1];
  assert.ok(heading);
  assert.match(heading, /id="directory-title"[\s\S]*?id="result-count"/);
  assert.doesNotMatch(heading, /view-button/);
  assert.match(css, /@media\(max-width:620px\)\s*\{\s*\.directory-heading\s*\{[^}]*flex-wrap:wrap/);
});
