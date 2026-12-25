import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeContributors } from "./contributors.mjs";
import { runInNewContext } from "node:vm";
import { renderDetailPage } from "./site-pages.mjs";
import { renderSiteHeader, renderAppearanceDialog } from "./site-navigation.mjs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const sample = {
  id: "test-invite", code: "DPNIHH", status: "unverified",
  addedAt: "2026-11-11", submittedBy: "hoangsvit",
  ownerConfirmed: true, featured: true
};
const tmp = mkdtempSync(join(tmpdir(), "muse-contributors-nav-"));
let contributorHtml;
try {
  writeContributors(tmp,{people:[],images:new Map(),updated:null,commitsAt:null});
  contributorHtml = readFileSync(join(tmp,"contributors/index.html"),"utf8");
} finally { rmSync(tmp,{recursive:true,force:true}); }
const variants = [
  {name: "home", html: read("index.html"), prefix: "./", current: "home"},
  {name: "country map", html: read("countries/index.html"), prefix: "../", current: "countries"},
  {name: "invite detail", html: renderDetailPage(sample), prefix: "../../", current: "detail"},
  {name: "contributors", html: contributorHtml, prefix:"../", current:"contributors"}
];

test("home, country map and generated details share canonical, identical navigation", () => {
  for (const {name, html, prefix, current} of variants) {
    const actual = html.match(/<header class="site-header">[\s\S]*?<\/header>/)?.[0];
    assert.ok(actual, name + ": header missing");
    assert.equal(actual.trim(), renderSiteHeader({prefix, current}).trim(),
      name + ": header drifted from canonical navigation renderer");
    assert.match(actual, /id="site-nav" aria-label="Main navigation"/);
    assert.match(actual, /aria-controls="site-nav"[^>]*aria-expanded="false"|aria-expanded="false"[^>]*aria-controls="site-nav"/);
    assert.match(actual, /Share code<\/a>/);
    assert.match(actual, /<i class="fa-solid fa-house" aria-hidden="true"><\/i> Home/);
    assert.match(actual, /<i class="fa-regular fa-circle-question" aria-hidden="true"><\/i> About/);
    assert.match(html, /assets\/site-ui\.js(?:\?v=[A-Za-z0-9-]+)?" defer/);
    assert.match(html, /assets\/appearance\.js(?:\?v=[A-Za-z0-9-]+)?" defer/);
  }
  const primary = variants.map(({html}) => html.match(/<nav class="nav-links"[\s\S]*?<\/nav>/)?.[0]);
  const visibleLabels = menu => [...menu.matchAll(/<\/i>\s*(Home|Country map|About|GitHub|Telegram|Share code)<\/a>/g)].map(m => m[1]);
  assert.deepEqual(visibleLabels(primary[0]), ["Home", "Country map", "About", "GitHub", "Telegram", "Share code"]);
  for (const menu of primary.slice(1)) assert.deepEqual(visibleLabels(menu), visibleLabels(primary[0]));
  // Every page uses an actual, identical dialog, outside the hamburger menu.
  for (const {html,name} of variants) {
    const header=html.match(/<header class="site-header">[\s\S]*?<\/header>/)?.[0];
    assert.match(header, /<\/nav>[\s\S]*?id="view-button" type="button" aria-label="Appearance" title="Appearance" aria-haspopup="dialog" aria-controls="view-dialog" data-nav-dialog-trigger hidden><i class="fa-solid fa-sliders" aria-hidden="true"><\/i><\/button>\s*<button class="nav-toggle"/);
    assert.equal((html.match(/id="view-button"/g)||[]).length,1,name);
    assert.equal((html.match(/id="view-dialog"/g)||[]).length,1,name);
    const dialog=html.match(/<dialog class="view-dialog"[\s\S]*?<\/dialog>/)?.[0];
    const normalize=value=>value.trim().split("\n").map(line=>line.trim()).join("\n");
    assert.equal(normalize(dialog),normalize(renderAppearanceDialog()),name+" dialog drift");
  }
  for (const menu of primary) assert.doesNotMatch(menu, /id="view-button"/);
  assert.match(contributorHtml,/muse\.theme\.v1/);
  assert.match(contributorHtml,/href="\.\.\/assets\/styles\.css"/);

});

test("mobile dropdown is progressive, keyboard accessible and closes on navigation/outside/resize", () => {
  const source = read("assets/site-ui.js");
  const css = read("assets/styles.css");
  assert.match(css, /\.site-header\.nav-enhanced \.nav-links:not\(\.is-open\)\{display:none\}/);
  assert.match(css, /\.site-header\.nav-enhanced \.nav-toggle\{display:inline-flex\}/);
  assert.match(css, /\.nav-links \.nav-mobile-share\{display:flex/);
  assert.match(css, /\.nav-shell>\.view-button\{[^}]*width:44px;height:44px;min-height:44px/);
  assert.match(css, /\.nav-shell>\.view-button\{margin-left:auto\}/);
  assert.match(css, /\.nav-shell>\.view-button:not\(\[hidden\]\)\+\.nav-toggle\{margin-left:0;width:44px;height:44px\}/);
  assert.doesNotMatch(css, /\.nav-links \.view-button/);
  assert.match(read("assets/app.js"), /viewButton\.focus\(\{ preventScroll: true \}\)/);
  let focused = 0;
  const bind = () => {
    const members = new Set();
    return {
      add: key => members.add(key),
      remove: key => members.delete(key),
      contains: key => members.has(key),
      toggle(key, enabled) { if (enabled) members.add(key); else members.delete(key); }
    };
  };
  const headerClass = bind(), navClass = bind(), toggleAttributes = new Map([["aria-expanded","false"]]);
  const callbacks = {}, docCallbacks = {}, winCallbacks = {};
  const toggle = {
    setAttribute: (name, value) => toggleAttributes.set(name, value),
    addEventListener: (name, fn) => { callbacks["toggle:"+name] = fn; },
    focus: () => {focused++;}
  };
  const appearance = { addEventListener: (name, fn) => { callbacks["appearance:"+name] = fn; } };
  const nav = {
    classList: navClass,
    addEventListener: (name, fn) => { callbacks["nav:"+name] = fn; }
  };
  const header = {
    classList: headerClass,
    contains: element => element === toggle || element === nav,
    querySelector: selector => selector === ".nav-links" ? nav : selector === ".nav-toggle" ? toggle : selector === "[data-nav-dialog-trigger]" ? appearance : null
  };
  const document = {
    readyState: "complete",
    getElementById: () => null,
    querySelector: selector => selector === ".site-header" ? header : null,
    addEventListener: (name, fn) => {docCallbacks[name] = fn;}
  };
  const window = {
    innerWidth: 375,
    addEventListener: (name, fn) => {winCallbacks[name] = fn;}
  };
  runInNewContext(source, {document, window});
  assert.ok(headerClass.contains("nav-enhanced"));
  const open = () => callbacks["toggle:click"]();
  open();
  assert.ok(navClass.contains("is-open"));
  assert.equal(toggleAttributes.get("aria-expanded"), "true");
  open();
  assert.equal(toggleAttributes.get("aria-expanded"), "false");
  open();
  docCallbacks.pointerdown({target: {}});
  assert.ok(!navClass.contains("is-open"));
  open();
  callbacks["nav:click"]({target:{closest: name => name === "a" ? {} : null}});
  assert.ok(!navClass.contains("is-open"));
  open();
  callbacks["appearance:click"]();
  assert.ok(!navClass.contains("is-open"));
  assert.equal(toggleAttributes.get("aria-expanded"), "false");
  assert.equal(focused, 0, "Opening a dialog must not move focus back to the menu toggle");
  open();
  docCallbacks.keydown({key: "Escape"});
  assert.ok(!navClass.contains("is-open"));
  assert.equal(focused, 1);
  open();
  window.innerWidth = 1200;
  winCallbacks.resize();
  assert.ok(!navClass.contains("is-open"));
});

test("appearance on other pages opens, restores focus and saves preferences for Home",()=>{
  const source=read("assets/appearance.js");
  const viewKey="muse.directory.view.v1";
  function harness(initial,blocked=false,onHome=false) {
    const values=new Map([[viewKey,initial]]), replayed=[];
    let opened=0,focused=0;
    const button={hidden:true,addEventListener(k,fn){this[k]=fn},focus(opts){if(opts.preventScroll)focused++}};
    const form={elements:{layout:{},browse:{},pageSize:{}},dispatchEvent(event){this.dispatched=event.type},addEventListener(k,fn){this[k]=fn}};
    const dialog={open:false,querySelector:()=>form,showModal(){opened++;this.open=true},addEventListener(k,fn){this[k]=fn}};
    const window={
      localStorage:{
        getItem(k){if(blocked===true)throw Error("blocked");return values.get(k)??null},
        setItem(k,v){if(blocked)throw Error("blocked");values.set(k,v)}
      },
      addEventListener(k,fn){this[k]=fn},
      dispatchEvent(event){replayed.push(event);this[event.type](event)}
    };
    const document={getElementById(id){return id==="view-dialog"?dialog:id==="view-button"?button:id==="code-grid"&&onHome?{}:null}};
    class Event {constructor(type,options){this.type=type;Object.assign(this,options)}}
    runInNewContext(source,{window,document,Event,StorageEvent:Event});
    return {button,form,dialog,window,values,replayed,opened:()=>opened,focused:()=>focused,stored:()=>values.get(viewKey),
      change(name,value){form.elements[name].value=value;form.change({target:{name}});}};
  }
  const h=harness(JSON.stringify({layout:"ticket",browse:"pages",pageSize:48}));
  assert.equal(h.button.hidden,false);
  h.button.click();assert.equal(h.opened(),1);
  assert.equal(h.form.elements.layout.value,"ticket");
  assert.equal(h.form.elements.browse.value,"pages");
  assert.equal(h.form.elements.pageSize.value,"48");
  h.change("pageSize","96");
  assert.deepEqual(JSON.parse(h.stored()),{layout:"ticket",browse:"pages",pageSize:96});
  h.change("layout","classic");
  assert.deepEqual(JSON.parse(h.stored()),{layout:"classic",browse:"pages",pageSize:96});
  h.dialog.close();assert.equal(h.focused(),1);
  const invalid=harness("{bad");assert.equal(invalid.form.elements.pageSize.value,"12");
  const blocked=harness(null,true);blocked.change("pageSize","24");blocked.button.click();
  assert.equal(blocked.form.elements.pageSize.value,"24");
  const readOnly=harness('{"pageSize":12}',"writes");
  readOnly.change("pageSize","24");
  readOnly.button.click();
  assert.equal(readOnly.form.elements.pageSize.value,"24");
  readOnly.values.set(viewKey,'{"pageSize":96}');
  readOnly.window.storage({key:viewKey});
  assert.equal(readOnly.form.elements.pageSize.value,"96");

  const home=harness(null,"writes",true);
  assert.equal(home.button.hidden,true,"Home retains its own directory controller");
  const {window,values,replayed}=home;
  window.pagehide({persisted:true});
  window.pageshow({persisted:true});
  assert.equal(replayed.length,0);
  window.pagehide({persisted:true});
  values.set("muse.theme.v1","dark");
  values.set("muse.accent.v1","rose");
  values.set(viewKey,'{"pageSize":48}');
  window.pageshow({persisted:false});
  assert.equal(replayed.length,0);
  window.pageshow({persisted:true});
  assert.deepEqual(replayed.map(e=>[e.key,e.newValue]),[["muse.theme.v1","dark"],["muse.accent.v1","rose"],[viewKey,values.get(viewKey)]]);
  assert.equal(home.form.elements.pageSize.value,"48");
  assert.equal(home.form.dispatched,"muse:sync-view");
});
