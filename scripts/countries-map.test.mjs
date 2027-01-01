import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPreview, isSafeSiteFile } from "./preview-core.mjs";
import { generateSitemap, renderDetailPage } from "./site-pages.mjs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const home = read("index.html");
const page = read("countries/index.html");
const js = read("assets/countries.js");
const css = read("assets/countries.css");
const expected = ["US", "CA", "JP", "SG", "MX", "AU", "GB", "BR", "CH", "TW", "KR", "NZ", "HK", "NO", "IS", "LI", "AE", "SA", "QA", "KW", "OM", "BH", "IN", "IL", "EU"];

test("map page and homepage retain the same twenty-five documented rollout entries", () => {
  const homeCodes = [...home.matchAll(/<li data-country="([A-Z]{2})">/g)].map(x => x[1]);
  const pageCodes = [...page.matchAll(/<article class="country-card(?: is-selected)?" data-code="([A-Z]{2})"/g)].map(x => x[1]);
  assert.deepEqual(homeCodes, expected);
  assert.deepEqual(pageCodes, expected);
  const sources = [...home.matchAll(/href="(https:\/\/about\.fb\.com\/[^"]+)"/g)].map(x => x[1]);
  assert.equal(sources.length, 9); // Nine Newsroom sources (including EU); UK and Switzerland use launch coverage.
  assert.ok(sources.includes("https://about.fb.com/news/2026/12/meet-muse-your-personal-ai-agent-now-in-the-eu/"));
  for (const url of sources) assert.equal(page.split('href="' + url + '"').length - 1, 1);
  for (const code of expected) {
    const flag = code.toLowerCase();
    assert.ok(page.includes('../assets/flags/' + flag + '.svg'));
    assert.ok(page.includes('data-select="' + code + '"'));
  }
  for (const date of ["2026-09-08", "2026-09-29", "2026-10-23", "2026-10-27", "2026-11-05", "2026-11-17", "2026-11-24", "2026-12-03", "2026-12-07"]) {
    assert.ok(home.includes('datetime="' + date + '"'));
    assert.ok(page.includes('datetime="' + date + '"'));
  }
  assert.ok(page.includes('datetime="2026-11-24"'));
  assert.match(page, /Countries without a confirmed announcement are not necessarily blocked/);
  assert.match(page, /Availability ≠ eligibility/);
  assert.ok(!/guaranteed access|live availability|globally available/i.test(page));
});

test("country recheck date and source list remain synchronized", () => {
  const guide=read("docs/PROJECT_GUIDE.md");
  const readme=read("README.md");
  const llms=read("llms.txt");
  const audit=read("docs/COUNTRY_AVAILABILITY_SOURCES.md");
  assert.ok(home.includes("25 supported markets · Updated 18 Dec 2026"));
  assert.ok(home.includes('As of <time datetime="2026-12-18">18 Dec 2026</time>'));
  assert.ok(page.includes('Last reviewed <time datetime="2026-12-18">18 Dec 2026</time>'));
  assert.ok(page.includes("Updated 18 Dec 2026"));
  assert.ok(readme.includes("as rechecked 18 December 2026"));
  assert.ok(llms.includes("checked 18 December 2026"));
  assert.ok(audit.includes("Last checked: **18 December 2026**"));
  for (const code of expected) assert.ok(audit.includes("| " + code + " |"), code);
  for (const text of [home,page,readme,llms,audit,guide]) assert.ok(text.includes("https://x.com/Muse/status/2131486894445736234"), "missing latest recap evidence");
  for (const text of [home,page,readme,llms,audit,guide]) assert.ok(text.includes("https://about.fb.com/news/2026/12/meet-muse-your-personal-ai-agent-now-in-the-eu/"), "missing direct EU launch evidence");
  assert.match(audit, /UK launch evidence/);
  assert.match(audit, /No verified announcement/);
  assert.match(page, /href="https:\/\/about\.fb\.com\/news\/tag\/muse\//);
  assert.ok(guide.includes("As rechecked 18 December 2026"));
  assert.equal(guide.split("# Project guide — Muse Invite Hub").length-1,1);
  assert.ok(guide.includes("`^[A-Z0-9]{6}$`"));
});

test("UK is included in the supported markets with launch evidence", () => {
  const sources = ["https://www.thesun.co.uk/tech/41117674/meta-muse-uk-ai-agent-app/", "https://www.theguardian.com/technology/2026/nov/24/meta-launches-muse-uk-ai-agent-do-christmas-shopping", "https://www.thetimes.com/uk/technology-uk/article/meta-muse-ai-agent-pk020505v", "https://www.threads.com/@muse/post/DgHSJbukY4c"];
  const detail=renderDetailPage({id:"uk",code:"DPNIHH",status:"unverified",addedAt:"2026-11-11",submittedBy:"hoangsvit"});
  assert.match(home, /25 supported markets · Updated 18 Dec 2026/);
  for (const source of sources) {
    assert.ok(home.includes(source), source);
    assert.ok(page.includes(source), source);
    assert.ok(detail.includes(source), source);
  }
  assert.match(page, /class="country-card" data-code="GB"/);
  assert.match(page, /Launched · <time datetime="2026-11-24">24 Nov 2026<\/time>/);
  assert.equal((page.match(/data-code="GB"/g)||[]).length,1);
  assert.equal((home.match(/<li data-country="[A-Z]{2}">/g)||[]).length,25);
  assert.equal((page.match(/class="country-card(?: is-selected)?"/g)||[]).length,25);
  assert.match(page, /<strong>51<\/strong><span>Countries and regions in rollout scope/);
  assert.doesNotMatch(page, /class="country-card reported-card" data-code="GB"/);
  assert.match(page, /map-legend-reported/);
  assert.match(page, /src="\.\.\/assets\/flags\/gb\.svg"/);
  assert.match(read("assets/flags/gb.svg"), /<svg\s[^>]*viewBox=/);
  assert.match(js, /const confirmedMarkets = new Map/);
  assert.match(js, /label: "United Kingdom"/);
  assert.ok(js.includes('["GB", "CH", "EU", "NO", "IS", "LI"].includes(code) ? "europe"'));
  assert.match(css, /\.map-land-confirmed\{/);
});

test("Brazil and Switzerland have separately sourced verified rollout entries", () => {
  const detail = renderDetailPage({id:"br",code:"DPNIHH",status:"unverified",addedAt:"2026-11-11",submittedBy:"hoangsvit"});
  for (const source of ["https://about.fb.com/br/news/2026/12/muse-o-agente-pessoal-de-ia-da-meta-chega-ao-brasil/", "https://en.hespress.com/150703-metas-muse-launches-in-eu.html", "https://www.watson.ch/digital/datenschutz/223230983-meta-bringt-persoenlichen-ki-assistenten-muse-in-die-schweiz", "https://www.uol.com.br/tilt/noticias/redacao/2026/12/03/meta-muse-brasil.ghtm"]) {
    for (const view of [home, page, detail]) assert.ok(view.includes(source), source);
  }
  for (const code of ["BR", "CH"]) {
    assert.ok(page.includes('class="country-card" data-code="' + code + '"'));
    assert.ok(!page.includes('class="country-card reported-card" data-code="' + code + '"'));
    assert.match(read("assets/flags/" + code.toLowerCase() + ".svg"), /<svg\s[^>]*viewBox=/);
  }
  assert.match(js, /label: "Brazil"/);
  assert.match(js, /label: "Switzerland"/);
});

test("accessible map uses bundled Natural Earth geometry and handles absent geometry", () => {
  const geo = JSON.parse(read("data/world-countries.json"));
  assert.equal(geo.type, "FeatureCollection");
  assert.ok(geo.features.length >= 170);
  assert.match(geo.attribution, /Natural Earth public domain/);
  for (const code of ["US", "CA", "JP", "MX", "AU", "GB"]) {
    assert.ok(geo.features.some(f => f.code === code && f.geometry), code);
  }
  assert.match(js, /document\.createElementNS/);
  assert.match(js, /response\.ok/);
  assert.match(js, /buildMarkers\(\)/);
  assert.match(js, /setSelected/);
  assert.match(js, /event\.key === "Enter" \|\| event\.key === " "/);
  assert.match(css, /@media\(max-width:620px\)/);
  assert.match(page, /id="map-loading" class="map-loading" role="status"/);
  assert.match(page, /id="availability-map"[^>]+role="group"/);
  assert.match(page, /data-region="world"[^>]+aria-pressed="true"/);
  assert.match(page, /<a class="skip-link" href="#markets">/);
  assert.match(page, /<link rel="canonical" href="https:\/\/muse\.eplus\.dev\/countries\/"/);
  assert.match(page, /src="\.\.\/assets\/countries\.js"/);
  assert.match(page, /href="\.\.\/assets\/countries\.css"/);
});

test("all three page types navigate to map and sitemap contains it exactly once", () => {
  assert.match(home, /href="\.\/countries\/"/);
  assert.match(page, /href="\.\.\/" aria-label="Muse Invite Hub homepage"/);
  const detail = renderDetailPage({
    id: "featured", code: "DPNIHH", status: "unverified",
    submittedBy: "hoangsvit", addedAt: "2026-11-11"
  });
  assert.match(detail, /href="\.\.\/\.\.\/countries\/"/);
  const urls = [...generateSitemap([{code:"DPNIHH"}]).matchAll(/<loc>([^<]+)<\/loc>/g)].map(x => x[1]);
  assert.deepEqual(urls, [
    "https://muse.eplus.dev/",
    "https://muse.eplus.dev/countries/",
    "https://muse.eplus.dev/contributors/",
    "https://muse.eplus.dev/codes/DPNIHH/"
  ]);
});

test("trusted preview supports deep country route with noindex and nested relative assets", () => {
  assert.equal(isSafeSiteFile("countries/index.html"), true);
  assert.equal(isSafeSiteFile("countries/../index.html"), false);
  assert.equal(isSafeSiteFile("countries/malicious.html"), false);
  const dir = mkdtempSync(join(tmpdir(), "muse-country-preview-"));
  const source = new Map([
    ["index.html", Buffer.from(home)],
    ["countries/index.html", Buffer.from(page)],
    ["assets/app.js", Buffer.from("console.log('preview')")],
    ["assets/countries.js", Buffer.from(js)],
    ["assets/countries.css", Buffer.from(css)],
    ["assets/styles.css", Buffer.from(read("assets/styles.css"))],
    ["data/world-countries.json", Buffer.from(read("data/world-countries.json"))],
    ["data/invites.json", Buffer.from("[]")]
  ]);
  try {
    buildPreview({
      files: [...source.keys()], readFile: path => source.get(path),
      dest: dir, number: 123, sha: "a".repeat(40),
      origin: "https://muse.eplus.dev"
    });
    const nested = readFileSync(join(dir, "countries/index.html"), "utf8");
    assert.match(nested, /name="robots" content="noindex,nofollow,noarchive"/);
    assert.match(nested, /<base href="\/pr-preview\/pr-123\/countries\/">/);
    assert.match(nested, /og:url" content="https:\/\/muse\.eplus\.dev\/pr-preview\/pr-123\/countries\/"/);
    assert.doesNotMatch(nested, /rel="canonical"/);
    for (const file of ["countries/index.html","assets/countries.js","assets/countries.css","data/world-countries.json"]) {
      assert.ok(readFileSync(join(dir,file)).length > 0, file);
    }
  } finally { rmSync(dir, { recursive:true, force:true }); }
});

 test("EU regional evidence, all 27 members and map selection stay synchronized", () => {
  const source = "https://www.reuters.com/technology/meta-launches-muse-ai-agent-eu-2026-12-07/";
  const expectedMembers = ["AT","BE","BG","HR","CY","CZ","DK","EE","FI","FR","DE","GR","HU","IE","IT","LV","LT","LU","MT","NL","PL","PT","RO","SK","SI","ES","SE"];
  const memberCodes = page.match(/data-members="([^"]+)"/)[1].split(" ");
  assert.deepEqual(memberCodes, expectedMembers);
  assert.equal(new Set(memberCodes).size, 27);
  for (const view of [home,page,renderDetailPage({id:"eu",code:"DPNIHH",status:"unverified",addedAt:"2026-11-11",submittedBy:"hoangsvit"})]) {
    assert.ok(view.includes(source));
    assert.ok(view.includes("regional launch evidence"));
  }
  assert.ok(js.includes('euMembers.has(country.code) ? "EU" : country.code'));
  assert.ok(js.includes('label: "European Union"'));
});

test("Taiwan and South Korea are independently documented launches", () => {
  const detail = renderDetailPage({id:"new-markets",code:"DPNIHH",status:"unverified",addedAt:"2026-11-11",submittedBy:"hoangsvit"});
  for (const source of ["https://www.inside.com.tw/article/43131-meta-muse-taiwan-hands-on-free-cloud-computer-agent", "https://www.digitaltoday.co.kr/en/view/137309/meta-muse-launches-in-south-korea-intensifying-ai-agent-race"]) {
    for (const view of [home,page,detail]) assert.ok(view.includes(source), source);
  }
  for (const code of ["TW", "KR"]) {
    assert.ok(expected.includes(code));
    assert.ok(js.includes(code + ": { longitude:"));
    assert.ok(page.includes('class="country-card" data-code="' + code + '"'));
    assert.ok(!page.includes('class="country-card reported-card" data-code="' + code + '"'));
    assert.match(read("assets/flags/" + code.toLowerCase() + ".svg"), /<svg\s[^>]*viewBox=/);
  }
  assert.match(page, /<strong>51<\/strong><span>Countries and regions in rollout scope/);
});

test("Hong Kong and New Zealand are verified through official Muse launch announcements", () => {
  const detail = renderDetailPage({id:"new-markets",code:"DPNIHH",status:"unverified",addedAt:"2026-11-11",submittedBy:"hoangsvit"});
  const primary = {"HK":"https://x.com/Muse/status/2130847074552103313","NZ":"https://x.com/Muse/status/2130783056785232035","TW":"https://x.com/Muse/status/2130781897156403306","KR":"https://x.com/Muse/status/2130780735736807506"};
  for (const [code, source] of Object.entries(primary)) {
    for (const view of [home,page,detail]) assert.ok(view.includes(source), source);
    assert.ok(expected.includes(code));
    assert.ok(js.includes(code + ": { longitude:"));
    assert.ok(page.includes('class="country-card" data-code="' + code + '"'));
    assert.ok(!page.includes('class="country-card reported-card" data-code="' + code + '"'));
    assert.match(read("assets/flags/" + code.toLowerCase() + ".svg"), /<svg\s[^>]*viewBox=/);
  }
  assert.match(page, /<strong>51<\/strong><span>Countries and regions in rollout scope/);
  assert.match(home, /25 supported markets/);
});


test("Nine new markets use official Muse posts and count separately from EU27",()=>{
  const detail=renderDetailPage({id:"new-rollout",code:"DPNIHH",status:"unverified",addedAt:"2026-11-11",submittedBy:"hoangsvit"});
  const entries=[{"code":"NO","country":"Norway","source":"https://x.com/Muse/status/2130922773182923013"},{"code":"IS","country":"Iceland","source":"https://x.com/Muse/status/2130924056975478895"},{"code":"LI","country":"Liechtenstein","source":"https://x.com/Muse/status/2130924056975478895"},{"code":"AE","country":"United Arab Emirates","source":"https://x.com/Muse/status/2130922118519128415"},{"code":"SA","country":"Saudi Arabia","source":"https://x.com/Muse/status/2130922118519128415"},{"code":"QA","country":"Qatar","source":"https://x.com/Muse/status/2130922118519128415"},{"code":"KW","country":"Kuwait","source":"https://x.com/Muse/status/2130922118519128415"},{"code":"OM","country":"Oman","source":"https://x.com/Muse/status/2130922118519128415"},{"code":"BH","country":"Bahrain","source":"https://x.com/Muse/status/2130922118519128415"}];
  for(const {code,country,source} of entries){
    for(const view of [home,page,detail])assert.ok(view.includes(source),source);
    assert.ok(expected.includes(code));
    assert.ok(page.includes('class="country-card" data-code="'+code+'"'));
    assert.ok(page.includes('data-select="'+code+'"'));
    assert.ok(js.includes(code+": { longitude:"));
    assert.ok(js.includes('label: "'+country+'"'));
    assert.match(read("assets/flags/"+code.toLowerCase()+".svg"),/<svg\s[^>]*viewBox=/);
  }
  assert.doesNotMatch(page,/watchlist-no/);
  assert.match(page,/<strong>51<\/strong><span>Countries and regions in rollout scope/);
  assert.match(home,/25 supported markets/);
});

test("map dashboard provides responsive controls and preserves source-linked static listings",()=>{
  for(const id of ["map-controls","inspector-name","inspector-date","inspector-source","inspector-list-link","market-search","market-search-clear","market-search-count","market-search-empty"])
    assert.equal((page.match(new RegExp('id="'+id+'"','g'))||[]).length,1,id);
  for(const region of ["world","americas","europe","middle-east","asia","oceania"])
    assert.ok(page.includes('data-region="'+region+'"'),region);
  for(const action of ["in","out","reset"]) assert.ok(page.includes('data-map-zoom="'+action+'"'),action);
  assert.match(js,/function setViewport\(/);
  assert.match(js,/function zoomBy\(/);
  assert.match(js,/function updateInspector\(/);
  assert.match(js,/function filterMarkets\(/);
  assert.ok(js.includes('["AE", "SA", "QA", "KW", "OM", "BH", "IL"].includes(code) ? "middle-east"'));
  assert.ok(js.includes('card.hidden = !visible'));
  assert.match(css,/\.country-card\[hidden\]/);
  assert.match(css,/\.map-dashboard\{display:grid/);
  assert.match(css,/\.map-dashboard\{display:block/);
  assert.match(css,/\.map-marker-text\{display:none/);
  const codes=[...page.matchAll(/<article class="country-card(?: is-selected)?" data-code="([A-Z]{2})"/g)].map(x=>x[1]);
  assert.deepEqual(codes,expected);
});


test("India launch is independently sourced, mapped and synchronized",()=>{
  const source="https://about.fb.com/news/2026/12/muse-is-now-available-in-india-the-worlds-first-personal-ai-agent-built-for-everyone/";
  const reuters="https://www.reuters.com/world/india/meta-launches-muse-ai-agent-india-days-after-booting-rival-agents-off-whatsapp-2026-12-16/";
  const detail=renderDetailPage({id:"india",code:"DPNIHH",status:"unverified",addedAt:"2026-11-11",submittedBy:"hoangsvit"});
  for(const view of [home,page,detail,read("README.md"),read("llms.txt"),read("docs/PROJECT_GUIDE.md"),read("docs/COUNTRY_AVAILABILITY_SOURCES.md")]){
    assert.ok(view.includes(source));assert.ok(view.includes(reuters));
  }
  assert.ok(expected.includes("IN"));assert.match(js,/label: "India"/);
  assert.ok(JSON.parse(read("data/world-countries.json")).features.some(f=>f.code==="IN"&&f.geometry));
  assert.match(read("assets/flags/in.svg"),/<svg\s[^>]*viewBox=/);
});

test("Israel rollout uses two launch reports and has a map location",()=>{
  for(const url of ["https://www.calcalistech.com/ctechnews/article/rjcfqzwb7g","https://www.israelnationalnews.com/news/438910"]){
    for(const view of [home,page,read("README.md"),read("llms.txt"),read("docs/PROJECT_GUIDE.md"),read("docs/COUNTRY_AVAILABILITY_SOURCES.md")])
      assert.ok(view.includes(url));
  }
  assert.match(js,/IL: .*label: "Israel"/);
  assert.ok(JSON.parse(read("data/world-countries.json")).features.some(f=>f.code==="IL"&&f.geometry));
});

test("country search resolves exact ISO codes and keeps EU coverage regional", () => {
  const members = [...page.matchAll(/data-member="([A-Z]{2})"><b>\1<\/b> ([^<]+)/g)]
    .map(([,member,name]) => ({dataset:{member}, textContent:member+" "+name}));
  assert.deepEqual(members.map(node => node.dataset.member), page.match(/data-members="([^"]+)"/)[1].split(" "));
  assert.equal(members.length, 27);
  const cards = expected.map(code => ({dataset:{code}, querySelector:() => ({
    textContent:code === "EU" ? "European Union" : new Intl.DisplayNames("en",{type:"region"}).of(code)
  })}));
  const search = {}, searchCount = {}, searchEmpty = {};
  const filter = new Function("document","cards","search","searchCount","searchEmpty","euSection",
    js.slice(js.indexOf("  const normalize ="), js.indexOf("  const project =")) + "return filterMarkets;")(
      {querySelectorAll:()=>members}, cards, search, searchCount, searchEmpty, {});
  for (const [value, code] of [["IN","IN"],["de","EU"],["Germany","EU"],["EU","EU"],["VN",null]]) {
    search.value = value;
    filter();
    assert.deepEqual(cards.filter(card=>!card.hidden).map(card=>card.dataset.code),code ? [code] : []);
    assert.equal(members.filter(node=>!node.hidden).length,value==="EU" ? 27 : code==="EU" ? 1 : 0);
  }
  search.value = "";
  filter();
  assert.match(searchCount.textContent,/^51 markets/);
});
