import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderDetailPage, generateSitemap } from "./site-pages.mjs";
import { buildPreview, isSafeSiteFile } from "./preview-core.mjs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const origin = "https://muse.eplus.dev";

test("homepage metadata and WebSite structured data remain intact", () => {
  const html = read("index.html");
  assert.match(html, /<title>Muse Invite Hub — Share the spark<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/muse\.eplus\.dev\/"/);
  assert.match(html, /G-N1MZ8YLNLJ/);
  const match = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(match);
  const data = JSON.parse(match[1]);
  assert.equal(data["@type"], "WebSite");
  assert.equal(data.url, origin + "/");
  assert.equal(data.name, "Muse Invite Hub");
});

test("Q&A provides factual answers in HTML without unsupported rich-result claims", () => {
  const html = read("index.html");
  for (const question of ["What is Muse Invite Hub?", "Does a listed invite code guarantee Muse access?", "How can I share or report a code?"]) {
    assert.ok(html.includes(question));
  }
  assert.match(html, /Only Muse can confirm whether a code can be redeemed/);
  assert.match(html, /Maintainers review submissions before publication/);
  assert.doesNotMatch(html, /FAQPage|AggregateRating|guaranteed free tokens/i);
});

test("llms.txt contains only trustworthy indexable code-page links", () => {
  const llms = read("llms.txt");
  assert.match(llms, /^# Muse Invite Hub\n/);
  assert.match(llms, /not a live code-validity feed/);
  assert.ok(llms.includes(origin + "/"));
  assert.ok(llms.includes(origin + "/sitemap.xml"));
  assert.ok(llms.includes(origin + "/countries/"));
  assert.ok(llms.includes("https://github.com/ePlus-DEV/muse-invite-hub/issues/new?template=share-code.yml"));
  const catalog = JSON.parse(read("data/invites.json"));
  const owner = catalog.find(entry => entry.ownerConfirmed === true);
  assert.ok(owner);
  assert.ok(llms.includes(origin + "/codes/" + owner.code + "/"));
  for (const item of catalog.filter(entry => !entry.ownerConfirmed)) {
    assert.ok(!llms.includes(origin + "/codes/" + item.code + "/"));
  }
});

test("robots and generated sitemap include all published codes while previews remain noindex", () => {
  const robots = read("robots.txt");
  assert.match(robots, /User-agent: \*/);
  assert.match(robots, /Sitemap: https:\/\/muse\.eplus\.dev\/sitemap\.xml/);
  const catalog = JSON.parse(read("data/invites.json"));
  const sitemap = generateSitemap(catalog);
  const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
  assert.equal(urls.length, catalog.length + 3, "Sitemap must list Home, Country map, contributors and every code");
  assert.deepEqual(urls, [
    origin + "/", origin + "/countries/", origin + "/contributors/", ...catalog.map(item => origin + "/codes/" + item.code + "/")
  ]);
  assert.equal(new Set(urls).size, urls.length, "Sitemap must not contain duplicate URLs");
  for (const item of catalog) {
    const page = renderDetailPage(item);
    assert.match(page, /<meta name="robots" content="index,follow">/);
    assert.ok(page.includes('rel="canonical" href="' + origin + "/codes/" + item.code + '/"'));
  }
  assert.doesNotMatch(sitemap, /pr-preview\//);
  assert.match(renderDetailPage(catalog[0], { preview:true, basePath:"/pr-preview/pr-21/" }), /noindex,nofollow,noarchive/);
});

test("public and preview build allow the llms.txt file safely", () => {
  assert.equal(isSafeSiteFile("llms.txt"), true);
  assert.equal(isSafeSiteFile("llms-full.txt"), false);
  assert.equal(isSafeSiteFile("../llms.txt"), false);
  assert.match(read("scripts/build-pages.mjs"), /"llms.txt"/);
  assert.match(read(".github/workflows/pages.yml"), /test -s _site\/llms.txt/);
  const map = new Map([
    ["index.html", Buffer.from('<!doctype html><html><head><title>Preview</title></head><body>OK</body></html>')],
    ["assets/app.js", Buffer.from('console.log("hello")')],
    ["assets/styles.css", Buffer.from('body{}')],
    ["data/invites.json", Buffer.from("[]")],
    ["llms.txt", Buffer.from(read("llms.txt"))]
  ]);
  const dir = mkdtempSync(join(tmpdir(), "muse-llms-preview-"));
  try {
    buildPreview({ files:[...map.keys()], readFile:p=>map.get(p),dest:dir,number:71,sha:"a".repeat(40),origin });
    assert.equal(readFileSync(join(dir,"llms.txt"),"utf8"),read("llms.txt"));
  } finally { rmSync(dir,{recursive:true,force:true}); }
});


test("country availability panel lists twenty-five supported markets with exact sources", () => {
  const html = read("index.html");
  const expected = [
  {
    "code": "US",
    "country": "United States",
    "iso": "2026-09-08",
    "source": "https://about.fb.com/news/2026/09/introducing-muse-personal-ai-agent/"
  },
  {
    "code": "CA",
    "country": "Canada",
    "iso": "2026-09-29",
    "source": "https://about.fb.com/news/2026/09/introducing-muse-small-business/"
  },
  {
    "code": "JP",
    "country": "Japan",
    "iso": "2026-10-23",
    "source": "https://about.fb.com/ja/news/2026/10/muse-personal-ai-agent-launches-in-japan/"
  },
  {
    "code": "SG",
    "country": "Singapore",
    "iso": "2026-10-27",
    "source": "https://about.fb.com/news/2026/10/muse-is-now-available-in-singapore-the-worlds-first-personal-ai-agent-built-for-everyone/"
  },
  {
    "code": "MX",
    "country": "Mexico",
    "iso": "2026-11-05",
    "source": "https://about.fb.com/ltam/news/2026/09/presentamos-muse-el-primer-agente-de-ia-personal-del-mundo-creado-para-todos/"
  },
  {
    "code": "AU",
    "country": "Australia",
    "iso": "2026-11-17",
    "source": "https://about.fb.com/news/2026/11/muse-is-now-available-in-australia/"
  },
  {
    "code": "GB",
    "country": "United Kingdom",
    "iso": "2026-11-24",
    "source": "https://www.thesun.co.uk/tech/41117674/meta-muse-uk-ai-agent-app/"
  },
  {
    "code": "BR",
    "country": "Brazil",
    "iso": "2026-12-03",
    "source": "https://about.fb.com/br/news/2026/12/muse-o-agente-pessoal-de-ia-da-meta-chega-ao-brasil/"
  },
  {
    "code": "CH",
    "country": "Switzerland",
    "iso": "2026-12-07",
    "source": "https://en.hespress.com/150703-metas-muse-launches-in-eu.html"
  },
  {
    "code": "TW",
    "country": "Taiwan",
    "iso": "2026-12-10",
    "source": "https://x.com/Muse/status/2130781897156403306"
  },
  {
    "code": "KR",
    "country": "South Korea",
    "iso": "2026-12-10",
    "source": "https://x.com/Muse/status/2130780735736807506"
  },
  {
    "code": "NZ",
    "country": "New Zealand",
    "iso": "2026-12-10",
    "source": "https://x.com/Muse/status/2130783056785232035"
  },
  {
    "code": "HK",
    "country": "Hong Kong",
    "iso": "2026-12-10",
    "source": "https://x.com/Muse/status/2130847074552103313"
  },
  {
    "code": "NO",
    "country": "Norway",
    "iso": "2026-12-10",
    "source": "https://x.com/Muse/status/2130922773182923013"
  },
  {
    "code": "IS",
    "country": "Iceland",
    "iso": "2026-12-10",
    "source": "https://x.com/Muse/status/2130924056975478895"
  },
  {
    "code": "LI",
    "country": "Liechtenstein",
    "iso": "2026-12-10",
    "source": "https://x.com/Muse/status/2130924056975478895"
  },
  {
    "code": "AE",
    "country": "United Arab Emirates",
    "iso": "2026-12-10",
    "source": "https://x.com/Muse/status/2130922118519128415"
  },
  {
    "code": "SA",
    "country": "Saudi Arabia",
    "iso": "2026-12-10",
    "source": "https://x.com/Muse/status/2130922118519128415"
  },
  {
    "code": "QA",
    "country": "Qatar",
    "iso": "2026-12-10",
    "source": "https://x.com/Muse/status/2130922118519128415"
  },
  {
    "code": "KW",
    "country": "Kuwait",
    "iso": "2026-12-10",
    "source": "https://x.com/Muse/status/2130922118519128415"
  },
  {
    "code": "OM",
    "country": "Oman",
    "iso": "2026-12-10",
    "source": "https://x.com/Muse/status/2130922118519128415"
  },
  {
    "code": "BH",
    "country": "Bahrain",
    "iso": "2026-12-10",
    "source": "https://x.com/Muse/status/2130922118519128415"
  },
  {
    "code": "IN",
    "country": "India",
    "iso": "2026-12-16",
    "source": "https://about.fb.com/news/2026/12/muse-is-now-available-in-india-the-worlds-first-personal-ai-agent-built-for-everyone/"
  },
  {
    "code": "IL",
    "country": "Israel",
    "iso": "2026-12-17",
    "source": "https://www.calcalistech.com/ctechnews/article/rjcfqzwb7g"
  },
  {
    "code": "EU",
    "country": "European Union",
    "iso": "2026-12-07",
    "source": "https://www.reuters.com/technology/meta-launches-muse-ai-agent-eu-2026-12-07/"
  }
];
  assert.match(html, /<section class="availability-section" id="availability"/);
  assert.match(html, /Where is Muse available\?/);
  assert.match(html, new RegExp(expected.length + " supported markets"));
  const listed = [...html.matchAll(/<li data-country="([A-Z]{2})">/g)].map(match => match[1]);
  assert.deepEqual(listed, expected.map(entry => entry.code));
  for (const item of expected) {
    const row = html.match(new RegExp('<li data-country="' + item.code + '">[\\s\\S]*?</li>'))?.[0];
    assert.ok(row, "Missing row for " + item.code);
    assert.ok(row.includes(item.country));
    assert.ok(row.includes('datetime="' + item.iso + '"'));
    assert.ok(row.includes('href="' + item.source + '"'));
    const flagPath = "assets/flags/" + item.code.toLowerCase() + ".svg";
    assert.equal(html.split('src="./' + flagPath + '"').length - 1, ["IL","IN","BH","OM"].includes(item.code) ? 2 : 1,
      "All rows have flags, with four repeated in the summary");
    const svg = read(flagPath);
    assert.match(svg, /<svg\s[^>]*viewBox=/);
    assert.doesNotMatch(svg, /<script\b|<foreignObject\b/i);
  }
  assert.match(html, /Vietnam is not among these announced launch markets/);
  assert.match(html, /An invite code does not override geographic restrictions or guarantee signup or rewards/);
  assert.match(html, /25 supported markets · Updated 18 Dec 2026/);
  assert.match(html, /As of <time datetime="2026-12-18">18 Dec 2026<\/time>/);
  assert.doesNotMatch(html, /FAQPage|guaranteed access|available everywhere/i);
});
