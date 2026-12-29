import features from "../assets/directory-features.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateSite, renderDetailPage } from "./site-pages.mjs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const home = read("index.html");
const css = read("assets/styles.css");
const source = read("assets/site-ui.js");
const sample = {
  id: "test-invite", code: "DPNIHH", status: "unverified",
  addedAt: "2026-11-11", submittedBy: "hoangsvit",
  ownerConfirmed: true, featured: true
};

function createBrowser({ hash = "", loading = false, reduced = false, readyState = "complete", detail = false, panels = [] } = {}) {
  const listeners = new Map();
  const windowListeners = new Map();
  const linkListeners = new Map();
  const topListeners = new Map();
  const calls = { aboutScrolls: [], topScrolls: [], observers: [], footerObservers: [] };
  let loadingState = loading;
  const disclosure = { open: false };
  const about = detail ? null : {
    querySelector: name => name === "details.help-disclosure" ? disclosure : null,
    scrollIntoView: options => calls.aboutScrolls.push(options)
  };
  const top = {
    hidden: true,
    addEventListener: (type, cb) => topListeners.set(type, cb)
  };
  const link = { addEventListener: (type, cb) => linkListeners.set(type, cb) };
  const footer = { className: "site-footer" };
  const document = {
    readyState,
    documentElement: { classList: { contains: name => name === "is-page-loading" && loadingState } },
    getElementById: id => id === "about" ? about : id === "back-to-top" ? top : null,
    querySelector: selector => selector === ".site-footer" ? footer : null,
    querySelectorAll: selector => selector === '.availability-content' ? panels : selector === 'a[href="#about"]' && !detail ? [link] : [],
    addEventListener: (type, cb) => listeners.set(type, cb)
  };
  const window = {
    location: { hash }, scrollY: 0,
    matchMedia: () => ({ matches: reduced }),
    requestAnimationFrame: cb => cb(),
    scrollTo: options => calls.topScrolls.push(options),
    addEventListener: (type, cb) => windowListeners.set(type, cb)
  };
  class MockMutationObserver {
    constructor(callback) { this.callback = callback; calls.observers.push(this); }
    observe(target, options) { this.target = target; this.options = options; }
    disconnect() { this.disconnected = true; }
  }
  class MockIntersectionObserver {
    constructor(callback, options) { this.callback = callback; this.options = options; calls.footerObservers.push(this); }
    observe(target) { this.target = target; }
  }
  runInNewContext(source, { window, document, MutationObserver: MockMutationObserver,
    IntersectionObserver: MockIntersectionObserver });
  return {
    window, document, disclosure, top, calls,
    triggerDoc: type => listeners.get(type)?.(),
    triggerWindow: type => windowListeners.get(type)?.(),
    clickAbout: () => linkListeners.get("click")?.(),
    clickTop: () => topListeners.get("click")?.(),
    setFooterVisible: value => {
      for (const observer of calls.footerObservers) {
        observer.callback([{ isIntersecting:value }]);
      }
    },
    finishLoading: () => {
      loadingState = false;
      calls.observers.forEach(observer => observer.callback());
    }
  };
}

test("About has a visible target, expandable instructions, and a deep-link route from code details", () => {
  assert.match(home, /href="#about"/);
  assert.match(home, /<section class="help-section container" id="about" aria-labelledby="about-title">/);
  assert.match(home, /<h2 class="about-title" id="about-title">About Muse Invite Hub<\/h2>/);
  assert.match(home, /<details class="help-disclosure">/);
  const detail = renderDetailPage(sample);
  assert.match(detail, /href="\.\.\/\.\.\/#about"/);
  assert.match(detail, /src="\.\.\/\.\.\/assets\/site-ui.js" defer/);
  assert.match(home, /src="\.\/assets\/site-ui.js" defer/);
});

test("About opens when directly loaded with #about, then scrolls after full-page skeleton clears", () => {
  const browser = createBrowser({ hash: "#about", loading: true });
  assert.equal(browser.disclosure.open, true);
  assert.equal(browser.calls.aboutScrolls.length, 0, "do not scroll hidden content");
  assert.equal(browser.calls.observers.length, 1);
  browser.finishLoading();
  assert.equal(browser.calls.aboutScrolls.length, 1);
  assert.equal(browser.calls.aboutScrolls[0].block, "start");
  assert.equal(browser.calls.observers[0].disconnected, true);
});

test("About opens again for repeated click on same hash, and honors reduced motion", () => {
  const browser = createBrowser({ reduced: true });
  browser.window.location.hash = "#about";
  browser.clickAbout();
  assert.equal(browser.disclosure.open, true);
  assert.equal(browser.calls.aboutScrolls[0].behavior, "auto");
  browser.disclosure.open = false;
  browser.triggerWindow("hashchange");
  assert.equal(browser.disclosure.open, true);
  assert.equal(browser.calls.aboutScrolls.length, 2);
});

test("Back to top is only shown after scrolling and honors reduced motion", () => {
  const browser = createBrowser({ reduced: true });
  assert.equal(browser.top.hidden, true);
  browser.window.scrollY = 480;
  browser.triggerWindow("scroll");
  assert.equal(browser.top.hidden, false);
  browser.clickTop();
  assert.equal(browser.calls.topScrolls.length, 1);
  assert.equal(browser.calls.topScrolls[0].top, 0);
  assert.equal(browser.calls.topScrolls[0].behavior, "auto");
  browser.window.scrollY = 0;
  browser.triggerWindow("scroll");
  assert.equal(browser.top.hidden, true);
});

test("floating Back to top never covers footer links on desktop or mobile", () => {
  const browser = createBrowser({ detail: true });
  assert.equal(browser.calls.footerObservers.length, 1);
  assert.equal(browser.calls.footerObservers[0].target.className, "site-footer");
  browser.window.scrollY = 1200;
  browser.triggerWindow("scroll");
  assert.equal(browser.top.hidden, false);
  browser.setFooterVisible(true);
  assert.equal(browser.top.hidden, true);
  browser.setFooterVisible(false);
  assert.equal(browser.top.hidden, false);
  browser.clickTop();
  assert.equal(browser.calls.topScrolls.at(-1).top, 0);
});

test("Navigation also initializes when script executes before DOMContentLoaded", () => {
  const browser = createBrowser({ hash: "#about", readyState: "loading" });
  assert.equal(browser.disclosure.open, false);
  browser.triggerDoc("DOMContentLoaded");
  assert.equal(browser.disclosure.open, true);
  assert.equal(browser.calls.aboutScrolls.length, 1);
});

test("Footer layout, links and back-to-top button are shared by home/detail; SEO is untouched", () => {
  const detail = renderDetailPage(sample);
  for (const html of [home, detail]) {
    assert.match(html, /class="footer-main-row"/);
    assert.match(html, /class="footer-brand"/);
    assert.match(html, /<nav class="footer-links" aria-label="Footer navigation">/);
    assert.match(html, /class="footer-tagline">Small gestures\. Bigger possibilities\./);
    assert.match(html, /class="container footer-bottom"/);
    assert.match(html, /Independent project · Not affiliated with Meta or Muse/);
    assert.match(html, /id="back-to-top" type="button" aria-label="Back to top"[^>]*hidden>/);
    assert.match(html, /Official Muse/);
    assert.match(html, /Contribute/);
  }
  assert.match(home, /<title>Muse Invite Hub — Share the spark<\/title>/);
  assert.match(home, /<link rel="canonical" href="https:\/\/muse\.eplus\.dev\/"/);
  assert.match(home, /G-N1MZ8YLNLJ/);
  assert.match(detail, /<meta name="robots" content="index,follow">/);
  assert.match(detail, /rel="canonical" href="https:\/\/muse\.eplus\.dev\/codes\/DPNIHH\/"/);
  assert.match(css, /\.footer-main-row\{display:flex;align-items:center;justify-content:space-between/);
  assert.match(css, /\.footer-bottom\{display:grid;grid-template-columns:minmax\(0,1fr\) auto/);
  assert.match(css, /\.footer-bottom\{grid-template-columns:1fr;gap:11px\}/);
  assert.match(css, /\.back-to-top\{position:fixed/);
  assert.match(css, /\.help-section\{[^}]*scroll-margin-top:90px/);
});

test("market search supports ISO codes, EU members, no results and keyboard reset", () => {
  const events = {}, label = { hidden:true }, status = {};
  const field = { value:"", closest:()=>label, addEventListener:(type,fn)=>{events[type]=fn;} };
  const rows = [...home.matchAll(/<li data-country="(\w+)"><span[^>]*><img[^>]+>([^<]+)/g)]
    .map(([,country,textContent])=>({dataset:{country},querySelector:()=>({textContent})}));
  const members = home.match(/data-members="([^"]+)"/)[1];
  const panel = {
    querySelectorAll:()=>rows,
    querySelector:q=>({".market-search input":field,".market-results":status,"[data-members]":{dataset:{members}}})[q]
  };
  createBrowser({panels:[panel]});
  assert.equal(label.hidden,false);
  for(const [term,codes] of [["il",["IL"]],[" Israel ",["IL"]],["France",["EU"]],["Atlantis",[]]]) {
    field.value=term;
    events.input();
    assert.deepEqual(rows.filter(r=>!r.hidden).map(r=>r.dataset.country),codes);
  }
  assert.equal(status.textContent,"No matches");
  events.keydown({key:"Escape"});
  assert.equal(rows.filter(r=>!r.hidden).length,25);
});

test("mobile market list previews six entries, searches all markets, and restores desktop rows", () => {
  const code=source.slice(source.indexOf("  const normalize"),source.indexOf("  // IANA zone.tab"));
  const events={}, mediaEvents={}, toggleEvents={}, label={hidden:true}, status={};
  let scrolls=0;
  const field={value:"",closest:()=>label,addEventListener:(type,fn)=>{events[type]=fn}};
  const toggle={hidden:true,attrs:{},setAttribute(k,v){this.attrs[k]=v},addEventListener(type,fn){toggleEvents[type]=fn},scrollIntoView(){scrolls++}};
  const media={matches:true,addEventListener(type,fn){mediaEvents[type]=fn}};
  const rows=[...home.matchAll(/<li data-country="(\w+)"><span[^>]*><img[^>]+>([^<]+)/g)]
    .map(([,country,textContent])=>({dataset:{country},querySelector:()=>({textContent})}));
  const members=home.match(/data-members="([^"]+)"/)[1];
  const panel={querySelectorAll:()=>rows,querySelector:q=>({".market-search input":field,".market-results":status,".market-list-toggle":toggle,"[data-members]":{dataset:{members}}})[q]};
  runInNewContext(code+"\nsetupMarketSearch(panel);",{panel,window:{matchMedia(query){assert.equal(query,"(max-width: 620px)");return media}}});
  const visible=()=>rows.filter(row=>!row.hidden).map(row=>row.dataset.country);
  assert.equal(label.hidden,false);
  assert.equal(visible().length,6);
  assert.equal(toggle.hidden,false);
  assert.equal(toggle.textContent,"Show all 25 markets");
  assert.equal(toggle.attrs["aria-expanded"],"false");
  field.value="France";events.input();
  assert.deepEqual(visible(),["EU"]);
  assert.equal(status.textContent,"1 of 25");
  assert.equal(toggle.hidden,true);
  events.keydown({key:"Escape"});
  assert.equal(visible().length,6);
  field.value="Atlantis";events.input();
  assert.equal(visible().length,0);
  assert.equal(status.textContent,"No matches");
  field.value="";events.input();
  toggleEvents.click();
  assert.equal(visible().length,25);
  assert.equal(toggle.attrs["aria-expanded"],"true");
  assert.equal(toggle.textContent,"Show fewer markets");
  field.value="Israel";events.input();assert.deepEqual(visible(),["IL"]);
  field.value="";events.input();assert.equal(visible().length,25,"expanded preference survives search");
  toggleEvents.click();assert.equal(visible().length,6);assert.equal(scrolls,1);
  media.matches=false;mediaEvents.change();assert.equal(visible().length,25);assert.equal(toggle.hidden,true);
  media.matches=true;mediaEvents.change();assert.equal(visible().length,6);assert.equal(toggle.hidden,false);
});

test("country hint respects EU scope, manual selection and missing IP data", async () => {
  const members = read("countries/index.html").match(/data-members="([^"]+)"/)[1];
  assert.ok(source.includes(JSON.stringify(members)));
  async function visit(zone, trace, manual) {
    const parts = new Map();
    function element() {
      return {
        children: [], replaceChildren() { this.children = []; }, append(...items) { this.children.push(...items); },
        setAttribute() {}, showModal() { this.open = true; }, close() { this.open = false; this.onClose?.(); },
        querySelector(key) {
          if (!parts.has(key)) parts.set(key, element());
          return parts.get(key);
        },
        addEventListener(event, handler) { this[event === "close" ? "onClose" : event] = handler; }
      };
    }
    let trigger, hint;
    const resize = new Set();
    const document = {
      readyState: "loading", addEventListener() {}, body: element(),
      querySelector: key => key.startsWith(".hero-intro") ? { matches: () => true, append(button, note) { trigger = button; hint = note; } } : null,
      querySelectorAll: () => ["US", "EU"].map(country => ({ dataset: { country } })),
      createElement: element
    };
    runInNewContext(source.replace("  function initialize() {", "  setupVisitorCountry(); function initialize() {"), {
      document, matchMedia: () => ({matches:false}), window: {
        addEventListener(type, handler) { if (type === "resize") resize.add(handler); },
        removeEventListener(type, handler) { if (type === "resize") resize.delete(handler); }
      }, AbortSignal, location: { hostname: "muse.eplus.dev" },
      Intl: { DisplayNames: Intl.DisplayNames, DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: zone }) }) },
      fetch: async url => ({ ok: url === "/cdn-cgi/trace", text: async () => trace })
    });
    if (manual) {
      trigger.click();
      const list = parts.get(".market-options");
      const input = parts.get("input");
      input.value = "no such country";
      input.input();
      assert.equal(list.hidden, true);
      for (const [query, code] of [["turkiye","TR"],["cote d'ivoire","CI"],["Côte d’Ivoire","CI"],["VN","VN"]]) {
        input.value = query;
        input.input();
        assert.deepEqual(list.children.filter(item => !item.hidden).map(item => item.value), [code], query);
      }
      input.value = "france";
      input.input();
      assert.equal(list.hidden, false);
      const matches = list.children.filter(item => !item.hidden);
      assert.deepEqual(matches.map(item => item.value), [manual]);
      assert.equal(resize.size, 1);
      list.click({ target: { closest: () => matches[0] } });
      assert.equal(resize.size, 0);
      assert.match(hint.textContent, /eligibility may vary/);
      assert.match(trigger.textContent, /France · EU rollout/);
    }
    await new Promise(resolve => setImmediate(resolve));
    return [trigger.textContent, parts.get("[role=status]").textContent];
  }
  assert.deepEqual(await visit("UTC", "loc=XX"), ["Check availability", ""]);
  for (const [zone, name] of [["Europe/Vatican","Vatican City"], ["Europe/Bratislava","Slovakia"],
    ["Asia/Ho_Chi_Minh","Vietnam"], ["Asia/Saigon","Vietnam"]]) {
    assert.ok((await visit(zone, ""))[0].includes(name), zone);
  }
  assert.match((await visit("Asia/Saigon", ""))[1], /No verified Muse launch announcement for Vietnam/);
  assert.match((await visit("Asia/Ho_Chi_Minh", "loc=US\n"))[1], /Muse rollout announced/);
  assert.match((await visit("UTC", "loc=US", "FR"))[1], /EU rollout/);
});


test("theme bootstrap is identical and precedes styles on home, map and generated details", () => {
  const pages = [home, read("countries/index.html"), renderDetailPage(sample)];
  const scripts = pages.map(html => {
    const match = html.match(/<script>([^<]*muse\.theme\.v1[^<]*)<\/script>/);
    assert.ok(match, "early theme bootstrap is present");
    assert.ok(html.indexOf(match[0]) < html.indexOf('rel="stylesheet"'));
    return match[1];
  });
  assert.equal(scripts[0], scripts[1]);
  assert.equal(scripts[0], scripts[2]);
  for (const [stored, systemDark, expected] of [["dark",false,"dark"],["light",true,"light"],["system",true,"dark"],["system",false,"light"],["invalid",true,"light"],[null,true,"light"]]) {
    let theme, bar;
    runInNewContext(scripts[0],{
      localStorage:{getItem:()=>stored},
      window:{matchMedia:()=>({matches:systemDark})},
      document:{documentElement:{setAttribute:(key,val)=>{if(key==="data-theme")theme=val;}},
        querySelector:()=>({setAttribute:(key,val)=>{if(key==="content")bar=val;}})}
    });
    assert.equal(theme,expected);
    assert.equal(bar,expected==="dark"?"#101827":"#f4f6f9");
  }
});

test("theme preferences persist, track system changes, sync tabs and tolerate blocked storage", () => {
  function browser(stored, systemDark, blocked=false) {
    const choices=["light","dark","system"].map(value=>({value,checked:false,addEventListener(type,fn){this.change=fn;}}));
    const events={}; let theme,bar,systemChanged;
    const media={matches:systemDark,addEventListener(type,fn){systemChanged=fn;}};
    const localStorage={getItem(){if(blocked)throw Error("blocked");return stored;},setItem(key,val){if(blocked)throw Error("blocked");assert.equal(key,"muse.theme.v1");stored=val;}};
    runInNewContext(source,{
      document:{readyState:"complete",documentElement:{setAttribute(key,val){if(key==="data-theme")theme=val;}},
        getElementById:()=>null,querySelector:selector=>selector==='meta[name="theme-color"]'?{setAttribute(key,val){bar=val;}}:null,
        querySelectorAll:selector=>selector==='input[name="theme"]'?choices:[]},
      window:{matchMedia:()=>media,localStorage,addEventListener(type,fn){events[type]=fn;}}
    });
    return {theme:()=>theme,bar:()=>bar,stored:()=>stored,choices,
      select(value){const choice=choices.find(c=>c.value===value);choice.checked=true;choice.change();},
      system(dark){media.matches=dark;systemChanged();},
      storage(value){stored=value;events.storage({key:"muse.theme.v1",newValue:value});}
    };
  }
  const b=browser(null,true);
  assert.equal(b.theme(),"light");
  assert.equal(b.choices.find(c=>c.checked).value,"light");
  b.select("light");assert.equal(b.theme(),"light");assert.equal(b.stored(),"light");
  b.system(true);assert.equal(b.theme(),"light");
  b.select("dark");assert.equal(b.theme(),"dark");assert.equal(b.bar(),"#101827");
  assert.equal(browser(b.stored(),false).theme(),"dark");
  b.select("system");b.system(false);assert.equal(b.theme(),"light");b.system(true);assert.equal(b.theme(),"dark");
  b.storage("light");assert.equal(b.theme(),"light");assert.equal(b.choices.find(c=>c.checked).value,"light");
  b.storage("invalid");assert.equal(b.theme(),"light");assert.equal(b.choices.find(c=>c.checked).value,"light");
  b.storage(null);assert.equal(b.theme(),"light");
  const blocked=browser("dark",true,true);assert.equal(blocked.theme(),"light");
  blocked.select("dark");assert.equal(blocked.theme(),"dark");
});

test("theme controls are independent of directory browsing and cover shared dark surfaces", () => {
  for (const theme of ["light","dark","system"]) assert.match(home,new RegExp('name="theme" value="'+theme+'"'));
  assert.match(home,/name="theme" value="light" checked/);
  assert.doesNotMatch(home,/name="theme" value="(?:dark|system)" checked/);
  assert.match(read("assets/app.js"),/if \(event\.target\.name === "theme" \|\| event\.target\.name === "accent"\) return;/);
  assert.match(css,/:root\[data-theme="dark"\]\{\s*color-scheme:dark/);
  assert.match(css,/\[data-theme="dark"\]\) \.view-dialog/);
  assert.match(css,/\[data-theme="dark"\]\) \.ticket-layout #code-grid \.code-card/);
  assert.match(read("assets/countries.css"),/\[data-theme="dark"\]\) \.map-land-reported/);
});

test("dark theme uses contrast-safe text, accents and primary actions", () => {
  const dark=css.match(/:root\[data-theme="dark"\]\{([^}]+)\}/)?.[1];
  assert.ok(dark);
  const palette=Object.fromEntries([...dark.matchAll(/(--[\w-]+):(#(?:[0-9a-f]{6}));/g)].map(m=>[m[1],m[2]]));
  function luminance(hex) {
    const channels=hex.slice(1).match(/../g).map(c=>parseInt(c,16)/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4);
    return channels[0]*.2126+channels[1]*.7152+channels[2]*.0722;
  }
  const pairs=[["--ink","--surface"],["--text","--surface"],["--muted","--surface"],["--faint","--bg"],["--blue","--surface"],["--blue","--blue-soft"],["--ink","--surface-raised"],["--text","--surface-raised"],["--muted","--surface-raised"],["--blue","--surface-raised"],["--ink","--contribute-highlight"],["--text","--contribute-highlight"],["--blue","--contribute-highlight"],["--green","--green-bg"],["--red","--red-bg"],["--amber","--amber-bg"],["#ffffff","--primary-fill"],["#ffffff","--primary-hover"]];
  for (const [fg,bg] of pairs) {
    const a=luminance(palette[fg]||fg),b=luminance(palette[bg]||bg);
    assert.ok((Math.max(a,b)+.05)/(Math.min(a,b)+.05)>=4.5,fg+" on "+bg);
  }
});

test("dark contribution dialog separates cards, readable descriptions and accessible focus", () => {
  assert.match(css,/\[data-theme="dark"\]\) \.contribute-dialog\{border-color:var\(--line\)/);
  assert.match(css,/\[data-theme="dark"\]\) \.contribute-option\{background:var\(--surface-raised\);border-color:var\(--contribute-border\)/);
  assert.match(css,/\[data-theme="dark"\]\) \.contribute-option-telegram\{background:var\(--contribute-highlight\)/);
  assert.match(css,/\[data-theme="dark"\]\) \.contribute-option>span>span\{color:var\(--text\);font-size:12px/);
  assert.match(css,/\[data-theme="dark"\]\) \.contribute-dialog-close:focus-visible\{outline:2px solid var\(--blue\)/);
});

test("accent preferences are applied before CSS and independently of light/dark", () => {
  const htmls=[home,read("countries/index.html"),renderDetailPage(sample)];
  for (const html of htmls) {
    const script=html.match(/<script>([^<]*muse\.accent\.v1[^<]*)<\/script>/)?.[1];
    assert.ok(script);
    for (const [stored,expected] of [["teal","teal"],["rose","rose"],["invalid","blue"],[null,"blue"]]) {
      const attrs={};
      runInNewContext(script,{localStorage:{getItem:k=>k==="muse.accent.v1"?stored:"dark"},
        window:{matchMedia:()=>({matches:false})},document:{documentElement:{setAttribute:(k,v)=>attrs[k]=v},querySelector:()=>null}});
      assert.equal(attrs["data-accent"],expected);
      assert.equal(attrs["data-theme"],"dark");
    }
  }
});

test("accent choices persist, synchronize and safely reset", () => {
  function browser(initial={},blocked=false) {
    const preferences={...initial},attrs={},events={};
    const choices=["blue","violet","teal","rose","orange","indigo"].map(value=>({value,checked:false,addEventListener(type,fn){this.change=fn;}}));
    const storage={getItem(k){if(blocked)throw Error("blocked");return preferences[k];},setItem(k,v){if(blocked)throw Error("blocked");preferences[k]=v;}};
    runInNewContext(source,{document:{readyState:"complete",documentElement:{setAttribute:(k,v)=>attrs[k]=v},
      getElementById:()=>null,querySelector:()=>null,querySelectorAll:s=>s==='input[name="accent"]'?choices:[]},
      window:{localStorage:storage,matchMedia:()=>({matches:false}),addEventListener:(t,fn)=>events[t]=fn}});
    return {attrs,choices,preferences,select(value){const c=choices.find(c=>c.value===value);c.checked=true;c.change();},
      sync(key,value){if(key===null){for(const k of Object.keys(preferences))delete preferences[k];}else preferences[key]=value;events.storage({key,newValue:value});}};
  }
  const key="muse.accent.v1",b=browser({"muse.theme.v1":"dark"});
  assert.equal(b.attrs["data-accent"],"blue");
  b.select("teal");assert.equal(b.preferences[key],"teal");assert.equal(b.attrs["data-accent"],"teal");assert.equal(b.attrs["data-theme"],"dark");
  assert.equal(browser(b.preferences).attrs["data-accent"],"teal");
  b.sync(key,"rose");assert.equal(b.choices.find(c=>c.checked).value,"rose");
  b.sync("muse.theme.v1","light");assert.equal(b.attrs["data-accent"],"rose");
  b.sync(key,"bad");assert.equal(b.attrs["data-accent"],"blue");
  b.select("indigo");b.sync(null,null);assert.equal(b.attrs["data-accent"],"blue");
  const blocked=browser({},true);blocked.select("orange");assert.equal(blocked.attrs["data-accent"],"orange");
});

test("alternate accent palettes maintain WCAG contrast for text and primary actions", () => {
  const lum=hex=>hex.slice(1).match(/../g).map(c=>parseInt(c,16)/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4).reduce((a,c,i)=>a+c*[.2126,.7152,.0722][i],0);
  const contrast=(a,b)=>(Math.max(lum(a),lum(b))+.05)/(Math.min(lum(a),lum(b))+.05);
  for(const color of ["violet","teal","rose","orange","indigo"]) {
    assert.match(home,new RegExp('name="accent" value="'+color+'"'));
    for(const dark of [false,true]) {
      const marker=':root'+(dark?'[data-theme="dark"]':'')+'[data-accent="'+color+'"]{';
      const body=css.split(marker)[1]?.split("}")[0];
      assert.ok(body,marker);
      const p=Object.fromEntries([...body.matchAll(/(--[\w-]+):(#(?:[0-9a-f]{6}));/g)].map(m=>[m[1],m[2]]));
      for(const [fg,bg] of [[p["--blue"],dark?"#1d2531":"#ffffff"],[p["--blue"],p["--blue-soft"]],[p["--blue-hover"],p["--blue-soft"]],["#ffffff",dark?p["--primary-fill"]:p["--blue"]],["#ffffff",dark?p["--primary-hover"]:p["--blue-hover"]]]) assert.ok(contrast(fg,bg)>=4.5,color+" "+dark+" "+fg+" on "+bg);
    }
  }
});

test("Ticket artwork, compact directory and preview use the same selected accent", () => {
  assert.doesNotMatch(css,/#codes\.ticket-layout\s*\{[^}]*--blue:/);
  assert.match(css,/--ticket-fill:var\(--primary-fill,var\(--blue\)\)/);
  assert.match(css,/--ticket-hover:var\(--primary-hover,var\(--blue-hover\)\)/);
  assert.match(css,/\.ticket-face\s*\{[^}]*color:white;[^}]*background:var\(--ticket-fill\)/s);
  assert.match(css,/\.ticket-stub\s*\{\s*background:var\(--blue-soft\);\s*color:var\(--ink\)/);
  assert.match(css,/\.ticket-stub \.ticket-copy\s*\{[^}]*background:var\(--ticket-fill\); color:white/);
  assert.match(css,/\.ticket-stub button:hover\s*\{ background:var\(--ticket-hover\)/);
  assert.match(css,/\.ticket-thumb::before\s*\{[^}]*var\(--ticket-fill\)[^}]*var\(--blue-line\)/);
  assert.match(css,/\.invite-meter::-webkit-progress-bar\s*\{ background:var\(--blue-line\)/);
  assert.match(css,/border-top:2px dashed var\(--blue\)/);
  assert.match(css,/\.ticket-stub \.ticket-next\s*\{ border:2px solid var\(--blue\)/);
  assert.match(css,/\.ticket-barcode::after\s*\{[^}]*currentColor/s);
});

test("Appearance keeps Done and Close visible while only settings scroll", () => {
  const dialog=home.match(/<dialog class="view-dialog"[^>]*>([\s\S]*?)<\/dialog>/)?.[1];
  assert.ok(dialog);
  const header=dialog.indexOf('class="view-heading"');
  const tabs=dialog.indexOf('class="view-tabs"');
  const body=dialog.indexOf('class="view-body"');
  const footer=dialog.indexOf('class="view-heading view-actions"');
  assert.ok(header>=0&&header<tabs&&tabs<body&&body<footer);
  assert.match(dialog.slice(header,tabs),/<button type="submit" aria-label="Close">×<\/button>/);
  assert.match(css,/\.view-heading button\[aria-label\]:focus-visible\{outline:2px solid var\(--blue\)/);
  const scrolling=dialog.slice(body,dialog.lastIndexOf("<div",footer));
  assert.equal((scrolling.match(/<fieldset>/g)||[]).length,4);
  assert.match(scrolling,/name="pageSize"/);
  assert.doesNotMatch(scrolling,/>Done<|aria-label="Close"/);
  assert.match(scrolling,/<\/fieldset>\s*<\/div>\s*<\/div>\s*$/,"body closes before the footer");
  assert.match(dialog.slice(footer),/<button type="submit" class="button button-primary">Done<\/button>/);
  assert.match(css,/\.view-dialog\s*\{[^}]*max-height:calc\(100dvh - 24px\);[^}]*overflow:hidden/s);
  assert.match(css,/\.view-dialog>form\{display:flex;flex-direction:column;min-height:0;max-height:calc\(100vh - 24px\);max-height:calc\(100dvh - 24px\);[^}]*overflow:hidden/);
  assert.match(css,/\.view-dialog>form>\.view-heading\{flex:none;[^}]*background:var\(--surface\)/);
  assert.match(css,/\.view-dialog \.view-body\{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior-y:contain/);
  assert.match(css,/\.view-dialog \.view-actions\{justify-content:flex-end;border-top:1px solid var\(--line\)/);
  assert.match(css,/@media\(max-width:640px\)\{\.view-dialog \.view-actions \.button\{width:100%;min-height:44px/);
  assert.match(read("assets/app.js"),/form\.addEventListener\("change"[\s\S]*?localStorage\.setItem\(viewKey/);
});

test("Appearance tabs split settings without removing form fields or scrolling the tab rail", () => {
  assert.match(home,/<div class="view-tabs" role="tablist" aria-label="Appearance settings" hidden>/);
  const style=home.slice(home.indexOf('id="view-panel-style" role="tabpanel"'),home.indexOf('id="view-panel-browse" role="tabpanel"'));
  const browse=home.slice(home.indexOf('id="view-panel-browse" role="tabpanel"'),home.indexOf('class="view-heading view-actions"'));
  assert.deepEqual([...style.matchAll(/<legend>([^<]+)<\/legend>/g)].map(m=>m[1]),["Theme","Accent color","Layout"]);
  assert.deepEqual([...browse.matchAll(/<legend>([^<]+)<\/legend>/g)].map(m=>m[1]),["Browse codes"]);
  assert.match(browse,/name="pageSize"/);
  assert.doesNotMatch(style,/\bname="browse"|name="pageSize"/);
  assert.match(css,/\.view-dialog \.view-tabs\{flex:none;display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css,/\.view-tabs button\[aria-selected="true"\]\{color:var\(--blue\)/);
  assert.match(css,/\.view-tabs button:focus-visible\{outline:2px solid var\(--blue\)/);
  assert.match(css,/html:has\(\.view-dialog\[open\]\),body:has\(\.view-dialog\[open\]\)\{overflow:hidden/);
});

test("Appearance tab controls support click, arrow keys, Home/End, close reset and incomplete markup fallback", () => {
  const code=source.slice(source.indexOf("  function setupAppearanceTabs()"),source.indexOf("  function initialize()"));
  function harness(incomplete=false) {
    const events={},panels=[{hidden:false},{hidden:false}];
    const tabs=panels.map((_,i)=>({
      attrs:{"aria-controls":"panel"+i},events:{},
      getAttribute(k){return this.attrs[k]},setAttribute(k,v){this.attrs[k]=v},
      addEventListener(k,fn){this.events[k]=fn},focus(opts){this.focused=opts}
    }));
    const list={hidden:true,querySelectorAll(){return tabs}};
    const body={scrollTop:80,contains(p){return panels.includes(p)}};
    const dialog={querySelector(s){return s===".view-tabs"?list:body},addEventListener(k,fn){events[k]=fn}};
    runInNewContext(code+"\nsetupAppearanceTabs();",{document:{getElementById(id){return id==="view-dialog"?dialog:id==="panel0"?panels[0]:incomplete?null:panels[1]}}});
    return {tabs,panels,list,body,events};
  }
  const h=harness(), {tabs,panels,list,body,events}=h;
  const state=()=>[tabs.map(t=>t.attrs["aria-selected"]),tabs.map(t=>t.tabIndex),panels.map(p=>p.hidden)];
  assert.equal(list.hidden,false);
  assert.deepEqual(state(),[["true","false"],[0,-1],[false,true]]);
  body.scrollTop=80;
  tabs[1].events.click();assert.deepEqual(state(),[["false","true"],[-1,0],[true,false]]);
  assert.equal(body.scrollTop,0);
  let prevented=false;
  tabs[1].events.keydown({key:"ArrowRight",preventDefault(){prevented=true}});
  assert.ok(prevented);assert.equal(tabs[0].focused.preventScroll,true);
  assert.deepEqual(state(),[["true","false"],[0,-1],[false,true]]);
  tabs[0].events.keydown({key:"End",preventDefault(){}});
  assert.deepEqual(state(),[["false","true"],[-1,0],[true,false]]);
  tabs[1].events.keydown({key:"Home",preventDefault(){}});
  assert.deepEqual(state(),[["true","false"],[0,-1],[false,true]]);
  tabs[0].events.keydown({key:"ArrowLeft",preventDefault(){}});
  assert.deepEqual(state(),[["false","true"],[-1,0],[true,false]]);
  events.close();assert.deepEqual(state(),[["true","false"],[0,-1],[false,true]]);
  const fallback=harness(true);
  assert.equal(fallback.list.hidden,true);assert.deepEqual(fallback.panels.map(p=>p.hidden),[false,false]);
});

test("Browse codes offers three compact, accessible accent-aware cards in one row", () => {
  const browse=home.match(/<div class="browse-options">([\s\S]*?)<\/div>/)?.[1];
  assert.ok(browse);
  const labels=[...browse.matchAll(/<label><input type="radio" name="browse" value="(more|pages|auto)"( checked)?><i class="fa-solid fa-[\w-]+" aria-hidden="true"><\/i><span>([^<]+)<\/span><\/label>/g)];
  assert.deepEqual(labels.map(m=>[m[1],Boolean(m[2]),m[3]]),[["more",true,"Load more"],["pages",false,"Pagination"],["auto",false,"Auto-scroll"]]);
  assert.match(css,/\.browse-options\{display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(css,/\.view-dialog \.browse-options label\{[^}]*min-height:60px/);
  assert.match(css,/\.view-dialog \.browse-options label:has\(:checked\)\{border-color:var\(--blue\);background:var\(--blue-soft\);color:var\(--blue\)/);
  assert.match(css,/\.view-dialog \.browse-options label:has\(:focus-visible\)\{outline:2px solid var\(--blue\)/);
});

test("Appearance offers bounded batch sizes without changing default or SEO", () => {
  const select = home.match(/<select id="view-page-size" name="pageSize">([\s\S]*?)<\/select>/)?.[1];
  assert.ok(select);
  assert.deepEqual([...select.matchAll(/<option value="(\d+)"/g)].map(m=>Number(m[1])),[12,24,48,96]);
  assert.match(select,/<option value="12" selected>/);
  assert.match(home,/<label class="view-page-size" for="view-page-size">Codes at a time/);
  assert.match(css,/\.view-page-size select\{[^}]*min-height:44px[^}]*background:var\(--surface\);color:var\(--ink\)/);
});

test("configured batch size drives initial render, manual/automatic loading, pagination and filter resets", () => {
  const app=read("assets/app.js");
  // Execute the real directory functions with a small DOM/storage fixture.
  const section=(start,end)=>app.slice(app.indexOf(start),app.indexOf(end,app.indexOf(start)));
  function browser(stored, blocked=false) {
    const data=Array.from({length:103},(_,i)=>({code:"CD"+String(i).padStart(4,"0"),status:"unverified"}));
    const events={},form={elements:{layout:{value:"classic"},browse:{value:"more"},pageSize:{value:"12"}},addEventListener:(t,fn)=>events[t]=fn};
    const grid={children:[],replaceChildren(...items){this.children=items;},append(...items){this.children.push(...items);}};
    const more={hidden:true},pager={hidden:true},resultCount={},moreButton={firstChild:{}},pageSelect={replaceChildren(...items){this.options=items;}},previousPage={},nextPage={},announcer={},searchInput={value:""},empty={};
    const observed=[];
    let saved=stored;
    const localStorage={getItem(){if(blocked)throw Error("blocked");return saved;},setItem(k,v){if(blocked)throw Error("blocked");saved=v;}};
    const context={codes:data,layout:"classic",browse:"more",pageIndex:0,matches:[],observer:undefined,viewKey:"muse.directory.view.v1",
      preferences:{showModal(){},querySelector:()=>form,addEventListener(){}},viewButton:{addEventListener(){}},hero:null,localStorage,
      applyLayout(){},grid,more,pager,resultCount,moreButton,pageSelect,previousPage,nextPage,announcer,searchInput,empty,
      availabilityFilter:"not-exhausted",sourceFilter:"all",sortValue:"newest",features:{matchesAvailability:()=>true,compareCodes:(a,b)=>a.code.localeCompare(b.code)},
      sourceInfo:()=>({handle:""}),updateTicket(){},createCard:item=>({code:item.code,focus(){},scrollIntoView(){}}),
      document:{getElementById:()=>({})},el:()=>({}),loadFailed:false,
      IntersectionObserver:class{constructor(cb){this.cb=cb;observed.push(this);}observe(){}disconnect(){this.disconnected=true;}}
    };
    const init = section("  const DEFAULT_PAGE_SIZE = 12;", "  let codes =");
    const render = section("  function render(resetLimit", "  async function initialize()");
    const controls = section("  function setupPreferences()", "  previousPage?.addEventListener");
    runInNewContext(init+render+controls+"\nsetupPreferences(); render(); globalThis.api={render,appendCodes,goToPage};",context);
    return {grid,more,pager,resultCount,moreButton,pageSelect,nextPage,previousPage,searchInput,observed,
      sync(size){form.elements.pageSize.value=size;events["muse:sync-view"]();},
      saved:()=>saved,api:context.api,
      change(name,value){form.elements[name].value=value;events.change({target:{name}});}};
  }
  const passive=browser('{"pageSize":12}');
  passive.sync("48");
  assert.equal(passive.grid.children.length,48);
  assert.equal(passive.saved(),'{"pageSize":12}');
  const b=browser(JSON.stringify({layout:"classic",browse:"more",pageSize:24}));
  assert.equal(b.grid.children.length,24);
  assert.match(b.moreButton.firstChild.textContent,/Load 24 more/);
  b.api.appendCodes(true);assert.equal(b.grid.children.length,48);
  b.change("pageSize","48");assert.equal(b.grid.children.length,48);
  assert.equal(JSON.parse(b.saved()).pageSize,48);
  b.api.appendCodes(false);assert.equal(b.grid.children.length,96);
  assert.match(b.moreButton.firstChild.textContent,/Load 7 more/);
  b.api.appendCodes(false);assert.equal(b.grid.children.length,103);assert.equal(b.more.hidden,true);
  assert.equal(new Set(b.grid.children.map(c=>c.code)).size,103);
  b.change("browse","pages");assert.equal(b.grid.children.length,48);assert.equal(b.pager.hidden,false);
  b.api.goToPage(2);assert.equal(b.grid.children.length,7);assert.equal(b.nextPage.disabled,true);
  assert.equal(b.resultCount.textContent,"Showing 97–103 of 103 codes");
  b.change("pageSize","24");assert.equal(b.pageSelect.value,"0");assert.equal(b.grid.children.length,24);
  b.api.goToPage(4);assert.equal(b.grid.children.length,7);
  b.searchInput.value="CD000";b.api.render(true);assert.equal(b.grid.children.length,10);assert.equal(b.pager.hidden,true);
  b.searchInput.value="";b.api.render(true);
  b.change("browse","auto");assert.equal(b.grid.children.length,24);
  const observer=b.observed.at(-1);observer.cb([{isIntersecting:true}],observer);assert.equal(b.grid.children.length,48);
  b.change("pageSize","96");assert.equal(b.grid.children.length,96);
  observer.cb([{isIntersecting:true}],observer);assert.equal(b.grid.children.length,96,"stale observer cannot append");
  const last=b.observed.at(-1);last.cb([{isIntersecting:true}],last);assert.equal(b.grid.children.length,103);
  assert.equal(browser(b.saved()).grid.children.length,96);
  for(const invalid of [0,10000,-1,"999","24.0",{},null]) assert.equal(browser(JSON.stringify({pageSize:invalid})).grid.children.length,12);
  assert.equal(browser("{broken").grid.children.length,12);
  const blocked=browser(null,true);blocked.change("pageSize","48");assert.equal(blocked.grid.children.length,48);
});

test("all interactive accent surfaces share the global palette, with semantic map colors intact", () => {
  const main=css.split("/* Appearance: global dark palette")[0];
  assert.doesNotMatch(main.slice(main.indexOf("\n*,*::before")),/#(?:a9c8ff|87baff|0057dd|d8e8ff|c7deff|248bff|0456ed)\b|rgba\(0,100,255,/i);
  assert.match(css,/\.source-filter\[aria-pressed="true"\]\{background:var\(--blue-soft\);border-color:var\(--blue-line\);color:var\(--blue-hover\)/);
  assert.match(css,/\.view-thumbnail::before\s*\{ background:linear-gradient\(115deg,var\(--primary-fill,var\(--blue\)\),var\(--primary-hover,var\(--blue-hover\)\)\)/);
  assert.match(css,/\.ticket-face\s*\{[^}]*background:var\(--ticket-fill\)/s);
  assert.doesNotMatch(css,/#codes\.ticket-layout\s*\{[^}]*--blue:/);
  assert.match(css,/\.availability-disclosure>summary:focus-visible\{outline:3px solid var\(--blue\)/);
  const map=read("assets/countries.css");
  assert.match(map,/\.inspector-source\{[^}]*background:var\(--primary-fill,var\(--blue\)\)/);
  assert.match(map,/\.map-land-confirmed\{fill:#71a9f3/);
  assert.match(map,/\.map-land-reported\{fill:#f7d28b/);
});

test("ticket draws scramble only decorative glyphs, avoid repeats and preserve controls", async () => {
  const app=read("assets/app.js");
  const block=app.slice(app.indexOf("  // The ticket is an enhancement."),app.indexOf("  function render(resetLimit"));
  assert.ok(block.includes("function updateTicket"));
  function browser({stored=null,reduced=true,blocked=false,snapshot=null,parts={},shardRows=[],browse="more"}={}) {
    const timers=new Map();let nextTimer=0,history=stored;
    const pending=[];
    const requests=[];
    const recoveries=[];
    const announcer={textContent:""};
    const nodes=[];
    const el=(tag,className,textContent="")=>{
      const classes=new Set(className.split(" ")),attrs=new Map(),listeners=new Map();
      const node={tag,className,textContent,children:[],attrs,listeners,style:{},
        replaceChildren(...children){this.children=children;children.forEach(c=>c.parent=this);},
        classList:{add(...values){values.forEach(v=>classes.add(v));},remove(...values){values.forEach(v=>classes.delete(v));},contains(v){return classes.has(v);},toggle(v,on){if(on)classes.add(v);else classes.delete(v);}},
        append(...children){this.children.push(...children);children.forEach(c=>c.parent=this);},
        insertBefore(child,before){this.children.splice(this.children.indexOf(before),0,child);child.parent=this;},
        remove(){if(this.parent)this.parent.children.splice(this.parent.children.indexOf(this),1);},
        setAttribute(k,v){attrs.set(k,v);},removeAttribute(k){attrs.delete(k);},addEventListener(k,fn){listeners.set(k,fn);}};
      nodes.push(node);return node;
    };
    const hero=el("div","hero");
    const context={directory:snapshot,browse,revision:0,grid:{hasAttribute:()=>false},
      async readPart(hash){requests.push(hash);if(!Object.hasOwn(parts,hash))throw Error("Missing part");return parts[hash];},
      async loadRange(snapshot,start,end){requests.push(["range",start,end]);for(let i=start;i<end;i++)snapshot.rows[i]=shardRows[i];},
      async recover(snapshot){recoveries.push(snapshot);},
      document:{querySelector:()=>hero,createTextNode:text=>({textContent:text})},el,icon:c=>el("i",c),announcer,
      features:{isReportedExhausted:item=>item.exhausted},reportedRemaining:item=>item.remaining===undefined?null:{remaining:item.remaining},
      sourceInfo:()=>({}),copyCode:(code,button,isCurrent)=>new Promise(resolve=>pending.push({code,finish(){if(isCurrent())button.replaceChildren({textContent:"Copied!"});resolve();}})),Math:Object.assign(Object.create(Math),{random:()=>0}),
      window:{sessionStorage:{getItem(){if(blocked)throw Error("blocked");return history;},setItem(k,v){if(blocked)throw Error("blocked");history=v;}},
        matchMedia:()=>({matches:reduced}),setTimeout(fn){const id=++nextTimer;timers.set(id,fn);return id;},clearTimeout:id=>timers.delete(id)}};
    runInNewContext(block+"\nglobalThis.api={updateTicket,shuffle,ticket,serial,serialGlyphs,face,stub,ticketCopy};",context);
    const api=context.api;
    return {api,timers,pending,requests,recoveries,announcer,history:()=>history,current:()=>api.serialGlyphs.map(g=>g.textContent).join(""),draw:()=>api.shuffle.listeners.get("click")(),copy:()=>api.ticketCopy.listeners.get("click")(),
      update:(items,reset=false)=>api.updateTicket(items,reset),tick(){const [id,fn]=timers.entries().next().value;timers.delete(id);fn();}};
  }
  const items=["AAA001","AAA002","AAA003","AAA004"].map(code=>({code}));
  const excluded=[{code:"BAD001",exhausted:true},{code:"BAD002",remaining:0}];
  const b=browser();
  b.update([...items,...excluded]);
  assert.equal(b.announcer.textContent,"","initial render does not announce a random draw");
  const drawn=[b.current()];
  for(let i=1;i<items.length;i++){b.draw();drawn.push(b.current());}
  assert.equal(new Set(drawn).size,4);assert.deepEqual(drawn,items.map(i=>i.code));
  assert.equal(b.announcer.textContent,"New invite code: A A A 0 0 4","reduced motion announces settled code despite unchanged caption");
  b.draw();assert.notEqual(b.current(),drawn.at(-1));assert.equal(b.current(),"AAA001");
  b.draw();assert.notEqual(b.current(),"AAA001");assert.notEqual(b.current(),"AAA004");
  const first=browser();first.update(items);first.draw();
  const resumed=browser({stored:first.history()});resumed.update(items);
  assert.equal(resumed.current(),"AAA003","same tab reload skips prior draws");
  resumed.draw();assert.equal(resumed.current(),"AAA004");
  first.update([items[1],items[2],items[3]],true);assert.equal(first.current(),"AAA003");
  first.draw();assert.equal(first.current(),"AAA004");
  first.update([items[0]]);assert.equal(first.api.shuffle.hidden,true);
  first.draw();assert.equal(first.current(),"AAA001");
  first.update(excluded,true);assert.equal(first.api.ticket.hidden,true);
  for(const invalid of ["{broken",JSON.stringify(["../bad","AAA001",42])]){
    const safe=browser({stored:invalid});safe.update(items);assert.ok(items.some(i=>i.code===safe.current()));
  }
  const blocked=browser({blocked:true});blocked.update(items);blocked.draw();assert.equal(blocked.current(),"AAA002");
  // The lazy draw pool must follow shard order, not the all-code saved membership.
  // The generator currently sorts exhausted records last; deliberately vary
  // membership ordering here to protect the independent draw contract.
  const eligible=Array.from({length:25},(_,i)=>({code:"TK"+String(i).padStart(4,"0")}));
  const keys=eligible.map(item=>item.code);
  for(const membership of [
    ["BAD001",...keys], [...keys.slice(0,12),"BAD001",...keys.slice(12)], [...keys,"BAD001"]
  ]){
    const snapshot={available:25,total:26,membership:"members",drawKeys:"draws",rows:eligible.slice(0,24)};
    snapshot.rows.length=25;
    const lazy=browser({snapshot,parts:{members:membership,draws:keys},shardRows:eligible,stored:JSON.stringify(keys.slice(0,23))});
    lazy.update(eligible.slice(0,24));
    assert.equal(lazy.current(),keys[23]);
    await lazy.draw();
    assert.equal(lazy.current(),keys[24],"draw the final unseen code before restarting");
    assert.deepEqual(lazy.requests,["draws",["range",24,25]]);
    assert.equal(lazy.recoveries.length,0);
    await lazy.draw();
    assert.equal(lazy.current(),keys[0],"restart only after the complete eligible cycle");
  }
  // An old/mismatched manifest must recover rather than silently repeat or
  // treat an all-code membership offset as a visible shard offset.
  const old={available:25,total:26,membership:"members",rows:eligible.slice(0,24)};
  old.rows.length=25;
  const stale=browser({snapshot:old,parts:{members:["BAD001",...keys]},shardRows:eligible});
  stale.update(eligible.slice(0,24));
  await stale.draw();
  assert.equal(stale.current(),keys[0]);
  assert.equal(stale.recoveries.length,1);
  const allVisible={...old,total:25,rows:eligible.slice(0,24)};
  allVisible.rows.length=25;
  const compatible=browser({snapshot:allVisible,parts:{members:keys},shardRows:eligible,stored:JSON.stringify(keys.slice(0,23))});
  compatible.update(eligible.slice(0,24));await compatible.draw();
  assert.equal(compatible.current(),keys[24],"old manifest with no exhausted rows can still draw lazily");
  assert.deepEqual(compatible.requests,["members",["range",24,25]]);
  const malformed={...old,drawKeys:"draws"};
  const bad=browser({snapshot:malformed,parts:{draws:["BAD001",...keys.slice(1)]},shardRows:eligible});
  bad.update(eligible.slice(0,24));await bad.draw();
  assert.equal(bad.recoveries.length,1,"an eligible list must agree with already loaded rows");
  const wrongShard={...old,drawKeys:"draws"};
  const mismatched=browser({snapshot:wrongShard,parts:{draws:keys},shardRows:[...eligible.slice(0,24),{code:"BAD001"}],stored:JSON.stringify(keys.slice(0,23))});
  mismatched.update(eligible.slice(0,24));await mismatched.draw();
  assert.equal(mismatched.current(),keys[23],"mismatched shard never settles a draw");
  assert.equal(mismatched.recoveries.length,1);
  const paged=browser({snapshot:old,browse:"pages"});
  paged.update(eligible.slice(0,12));await paged.draw();
  assert.equal(paged.current(),keys[1]);assert.deepEqual(paged.requests,[],"paged draws stay on the visible page");

  const instant=browser({reduced:true});instant.update(items);
  const originalFace=instant.api.ticket.children[0], originalStub=instant.api.stub, originalCopy=instant.api.ticketCopy;
  const initialCopyLabel=originalCopy.children[1].textContent;
  instant.draw();assert.equal(instant.current(),"AAA002");
  instant.draw();assert.equal(instant.current(),"AAA003");
  assert.equal(instant.timers.size,0,"random never schedules animation or reveal timers");
  assert.equal(instant.api.ticket.children.length,2);
  assert.equal(instant.api.ticket.children[0],originalFace);
  assert.equal(instant.api.ticket.children[1],originalStub);
  assert.equal(instant.api.stub.children[1],originalCopy,"copy control stays mounted");
  const copying=instant.copy();assert.equal(instant.pending[0].code,"AAA003");
  instant.draw();assert.equal(instant.current(),"AAA004");
  instant.pending[0].finish();await copying;
  assert.equal(originalCopy.children[1].textContent,initialCopyLabel,"late copy result cannot relabel new code");
  assert.equal(instant.timers.size,0);
  const currentCopy=instant.copy();instant.pending[1].finish();await currentCopy;
  assert.equal(originalCopy.children[0].textContent,"Copied!");
  instant.draw();assert.equal(originalCopy.children[1].textContent,initialCopyLabel);
  assert.equal(instant.timers.size,0,"old copy feedback timer is cleared when code changes");
  const animated=browser({reduced:false});animated.update(items);
  const originalGlyphs=[...animated.api.serialGlyphs];
  assert.equal(animated.api.serial.attrs.get("href"),"./codes/AAA001/");
  assert.equal(animated.api.serial.attrs.get("aria-label"),"Invite code AAA001");
  assert.equal(animated.api.face.attrs.has("aria-live"),false,"avoid a competing live region");
  animated.draw();
  assert.equal(animated.announcer.textContent,"","no announcement while drawing");
  assert.notEqual(animated.current(),"AAA002","the visual starts scrambled");
  assert.equal(animated.api.serial.attrs.has("href"),false);
  assert.equal(animated.api.serial.attrs.get("aria-label"),"Selecting another code");
  assert.equal(animated.api.face.attrs.get("aria-busy"),"true");
  assert.equal(animated.api.ticketCopy.disabled,true);
  assert.equal(animated.api.shuffle.attrs.get("aria-disabled"),"true");
  assert.equal(animated.timers.size,1);
  assert.equal(JSON.parse(animated.history()).includes("AAA002"),false,"unsettled draws are not saved");
  await animated.copy();assert.equal(animated.pending.length,0,"temporary text cannot be copied");
  animated.draw();assert.equal(animated.timers.size,1,"rapid clicks cannot start a second draw");
  for(let i=0;i<5;i++)animated.tick();
  assert.equal(animated.current().slice(0,3),"AAA","first three glyphs lock from left to right");
  assert.notEqual(animated.current(),"AAA002");
  assert.equal(animated.announcer.textContent,"","partial glyphs are never announced");
  for(let i=0;i<5;i++)animated.tick();
  assert.equal(animated.current(),"AAA002");
  assert.equal(animated.announcer.textContent,"New invite code: A A A 0 0 2","settled code is announced even if caption did not change");
  assert.equal(animated.api.serial.attrs.get("href"),"./codes/AAA002/");
  assert.equal(animated.api.serial.attrs.get("aria-label"),"Invite code AAA002");
  assert.equal(animated.api.face.attrs.has("aria-busy"),false);
  assert.equal(animated.api.ticketCopy.disabled,false);
  assert.equal(animated.api.shuffle.attrs.has("aria-disabled"),false);
  assert.equal(animated.timers.size,0);
  assert.deepEqual([...animated.api.serialGlyphs],originalGlyphs,"glyph nodes never remount");
  animated.draw();animated.update([items[3]],true);
  assert.equal(animated.current(),"AAA004");
  assert.equal(animated.announcer.textContent,"New invite code: A A A 0 0 2","cancelled draw does not announce a false result");
  assert.equal(animated.timers.size,0,"filter changes cancel the unfinished draw");
  assert.equal(JSON.parse(animated.history()).includes("AAA003"),false);
  assert.equal(animated.api.serial.attrs.get("href"),"./codes/AAA004/");
  assert.equal(animated.api.serial.children[0].attrs.get("aria-hidden"),"true");
  assert.match(css,/\.ticket-code-visual\{[^}]*grid-template-columns:repeat\(6,1ch\)[^}]*monospace/);
  assert.match(css,/\.ticket-code\.is-scrambling\{pointer-events:none;user-select:none/);
  assert.match(app,/ticketScrambleTimer = window\.setTimeout\(tick, 60\)/);
  assert.doesNotMatch(app,/ticketTransition|ticketOutgoing|is-tearing|is-revealing/);
  assert.doesNotMatch(css,/ticket-tear|ticket-reveal|ticket-outgoing|is-tearing|is-revealing/);
  assert.match(app,/if \(isCurrent\(\)\) button\.replaceChildren/);
});

test("published HTML serves the first batch and details offline, then loads only requested shards", async t => {
  const root = mkdtempSync(join(tmpdir(),"muse-directory-"));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,"data"));
  const items = Array.from({length:130}, (_,i) => ({
    id:"code-"+i, code:"CD"+String(i).padStart(4,"0"), submittedBy:"user"+i,
    addedAt:"2026-12-01", status:"unverified",
    note:i===0 ? "</script><script>bad()</script>" : "Shared by community",
    ...(i===129 ? {usageReportedAt:"2026-12-02",reportedRemaining:0} : {})
  }));
  const write = (name, data) => writeFileSync(join(root,"data",name+".json"),JSON.stringify(data));
  const output = file => readFileSync(join(root,file),"utf8");
  writeFileSync(join(root,"index.html"),home);
  write("invites",items);
  write("code-issues",{CD0000:1234});
  write("feedback-counts",{source:"reviewed-github-feedback",generatedAt:"2026-12-01T00:00:00Z",
    codes:{CD0000:{worked:3,failed:0}}});
  generateSite(root);
  const html = output("index.html");
  const manifest = JSON.parse(output("data/directory/index.json"));
  assert.ok(read("llms.txt").includes("https://muse.eplus.dev/data/directory/index.json"));
  assert.equal(manifest.first.length,24);
  assert.equal(manifest.available,129);
  assert.equal(manifest.total,130);
  assert.doesNotMatch(html,/<script>bad/);
  assert.ok(html.includes('href="./codes/CD0000/"'));
  assert.ok(html.includes('rel="canonical" href="https://muse.eplus.dev/"'));
  assert.equal(JSON.parse(html.match(/id="directory-v1">(.+?)<\/script>/)[1]).total,130);
  const detail = output("codes/CD0000/index.html");
  assert.match(detail,/issues\/1234/);
  const local = JSON.parse(detail.match(/id="invite-v1">(.+?)<\/script>/)[1]);
  assert.equal(local.feedback.worked,3);
  assert.equal(local.code,"CD0000");
  assert.match(output("sitemap.xml"),/codes\/CD0129\//);
  const part = hash => JSON.parse(output("data/directory/"+hash+".json"));
  const rebuilt = manifest.first.concat(...manifest.chunks.map(chunk=>part(chunk.hash)));
  assert.deepEqual(rebuilt.map(row=>row.code),items.slice(0,-1).map(row=>row.code));
  assert.deepEqual(part(manifest.drawKeys), rebuilt.map(row=>row.code),"draw keys must exactly match visible shard offsets");
  assert.deepEqual(part(manifest.membership),items.map(row=>row.code),"saved membership retains exhausted listings");

  const requests = [];
  const app = read("assets/app.js");
  const section = (a,b) => app.slice(app.indexOf(a),app.indexOf(b,app.indexOf(a)));
  const context = {
    features, AbortSignal, codes:[], codeIssueMap:{}, feedbackCounts:null, quotaUpdateBaselines:{},
    syncSavedUi(){}, fetch:async (url, options) => {
      assert.equal(options.cache,"force-cache");
      requests.push(url);
      return {ok:true,json:async()=>JSON.parse(output(url))};
    }
  };
  runInNewContext(section("  let directory = null;", "  function feedbackIssue(") +
    section("  function useIndex(", "  function render(resetLimit") +
    "\nglobalThis.api={loadRange,readPart,useIndex,start:d=>directory=d,all:()=>codes};",context);
  const snapshot = {...manifest,rows:new Array(manifest.available)};
  context.api.start(snapshot);
  const range = (a,b)=>context.api.loadRange(snapshot,a,b);
  await range(0,24);
  assert.equal(requests.length,0);
  await Promise.all([range(120,129),range(120,129)]);
  assert.equal(requests.length,1);
  assert.equal(snapshot.rows[128].code,"CD0128");
  await range(108,120);
  assert.equal(requests.length,1);
  context.api.useIndex(snapshot,await context.api.readPart(manifest.index));
  assert.equal(context.api.all().length,130);
  assert.equal(context.api.all()[0].note,items[0].note);
  assert.equal(context.api.all()[0].feedback.worked,3);
  assert.ok(features.isReportedExhausted(context.api.all().at(-1)));
});

test("preview reads final publisher metadata without baking stale feedback or Issue links into shards", async t => {
  const root = mkdtempSync(join(tmpdir(),"muse-preview-directory-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,"data"));
  const write = (key,value)=>writeFileSync(join(root,"data",key+".json"),JSON.stringify(value));
  const output = file=>readFileSync(join(root,file),"utf8");
  const overlay = (issue,worked)=>{
    write("code-issues",{CD0000:issue});
    write("feedback-counts",{source:"reviewed-github-feedback",generatedAt:"2026-12-01T00:00:00Z",
      codes:{CD0000:{worked,failed:0}}});
  };
  writeFileSync(join(root,"index.html"),home);
  write("invites",[{id:"code-0",code:"CD0000",status:"unverified",addedAt:"2026-12-01",feedbackIssueNumber:111}]);
  overlay(111,1);
  generateSite(root,{preview:true,basePath:"/pr-preview/pr-23/"});
  overlay(222,3);
  const detail = output("codes/CD0000/index.html");
  assert.doesNotMatch(detail,/issues\/111/);
  const inline = JSON.parse(detail.match(/id="invite-v1">(.+?)<\/script>/)[1]);
  assert.equal(inline.preview,true);
  assert.equal(inline.feedback,undefined);
  const manifest = output("data/directory/index.json");
  assert.equal(JSON.parse(manifest).first[0].feedbackIssueNumber,undefined);
  const app = read("assets/app.js");
  const context = {AbortSignal,console,document:{getElementById:()=>({textContent:manifest}),
    documentElement:{classList:{remove(){}}}},updateStats(){},setStat(){},syncSavedUi(){},render(){},
    fetch:async url=>({ok:true,json:async()=>JSON.parse(output(url))})};
  await runInNewContext(app.slice(app.indexOf("  let directory = null;"),app.indexOf("  function feedbackIssue(")) +
    app.slice(app.indexOf("  async function initialize()"),app.indexOf("  async function initializeLegacy()")) +
    "\ninitialize().then(()=>{globalThis.result=[codeIssueMap.CD0000, feedbackCounts.CD0000.worked];});",context);
  assert.deepEqual([...context.result],[222,3]);
});

test("busy grid ignores repeat appends and missing membership leaves saved count unknown", async () => {
  const app = read("assets/app.js");
  const context = {directory:{total:1},savedCodes:new Set(["CD0000","GONE00"]),savedCount:{},
    grid:{hasAttribute:key=>key==="aria-busy",querySelectorAll:()=>[]},updateSaveButton(){},
    more:{hidden:false},browse:"more",readPart:async()=>{throw Error("missing shard");}};
  runInNewContext(app.slice(app.indexOf("  function syncSavedUi()"),app.indexOf("  function toggleSaved(")) +
    app.slice(app.indexOf("  function appendCodes("),app.indexOf("  function goToPage(")) +
    "\nappendCodes(true); syncSavedUi();",context);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(context.savedCount.textContent,"—");
  context.readPart = async()=>["CD0000"];
  context.syncSavedUi();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(context.savedCount.textContent,"1");
});

test("shard recovery respects the publisher's Issue map and reuses loaded preview metadata", async () => {
  const app = read("assets/app.js");
  const section = (from,to)=>app.slice(app.indexOf(from),app.indexOf(to,app.indexOf(from)));
  for (const hosted of [true,false]) {
    const calls = [];
    const dialogs = [];
    const context = {
      features:{...features,openFeedbackDialog:(code,outcome,number)=>dialogs.push(number)},
      AbortController, window:{setTimeout,clearTimeout}, STATUS:{unverified:{}},
      document:{querySelector:()=>hosted ? {} : null,documentElement:{classList:{remove(){}}}},
      grid:{setAttribute(){}},updateStats(){},setStat(){},syncSavedUi(){},render(){},loadLifecycle(){},
      fetch:async url=>{
        calls.push(url);
        const files = {
          "./data/invites.json":["CD0000","CD0001"].map((code,i)=>({
            code,status:"unverified",addedAt:"2026-12-01",feedbackIssueNumber:111+i
          })),
          "./data/code-issues.json":{CD0000:222},
          "./data/feedback-counts.json":{source:"reviewed-github-feedback",generatedAt:"2026-12-01",
            codes:{CD0000:{worked:3,failed:0}}},
          "./data/quota-update-baseline.json":{}
        };
        return {ok:true,json:async()=>files[url]};
      }
    };
    await runInNewContext(section("  let directory = null;","  function readSavedCodes(") +
      section("  async function loadIssueMap(","  async function loadLifecycle(") + `
      (async()=>{
        directory = {preview:true};
        if (isHostedPreview()) await Promise.all([loadIssueMap(),loadFeedbackCounts()]);
        await recover(directory);
        globalThis.links = codes.map(item=>feedbackIssue(item.code));
        for (const item of codes) prepareFeedback({preventDefault(){}}, item, "worked");
        globalThis.worked = feedbackCounts.CD0000.worked;
      })();`,context);
    assert.match(context.links[0],/issues\/222#issuecomment-new$/);
    assert.match(context.links[1],hosted ? /\/issues$/ : /issues\/112#issuecomment-new$/);
    assert.deepEqual(dialogs,[222,hosted ? null : 112]);
    assert.equal(context.worked,3);
    for (const name of ["code-issues","feedback-counts"]) {
      assert.equal(calls.filter(url=>url.endsWith(name+".json")).length,1);
    }
  }
});
