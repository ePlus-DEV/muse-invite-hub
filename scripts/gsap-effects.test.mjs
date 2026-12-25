import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const effects = read("assets/gsap-effects.js");
const app = read("assets/app.js");

test("grid mutations refresh ScrollTrigger positions, coalesced per frame", () => {
  assert.match(effects, /function scheduleRefresh\(\)/);
  assert.match(effects, /requestAnimationFrame/);
  assert.match(effects, /window\.ScrollTrigger\.refresh\(\)/);
  // inspect() runs for replacements and appends alike, animating or not.
  const inspect = effects.slice(effects.indexOf("const inspect = () => {"));
  assert.match(inspect, /scheduleRefresh\(\);/);
  // Pending refresh is cancelled when the matchMedia context reverts.
  assert.match(effects, /cancelAnimationFrame\(refreshFrame\)/);
});

test("card stagger requires retained node identity, not code sequence", () => {
  assert.match(effects, /previousCards\.every\(\(card, index\) => cards\[index\] === card\)/);
  assert.doesNotMatch(effects, /previousCodes/);
  // An emptied grid can never look like an append.
  assert.match(effects, /previousCards\.length > 0/);
});

test("watcher inspects pre-existing cards once instead of arming first render", () => {
  assert.match(effects, /observer\.observe\(grid, \{ childList: true \}\);\n(?:.*\n)*?\s+inspect\(\);/);
  assert.match(effects, /previousCards === null/);
});

test("copy pulse consumes app.js one-shot marker, no click time window", () => {
  const copy = app.slice(app.indexOf("async function copyCode("),
    app.indexOf("function socialSource("));
  const marker = copy.indexOf('button.dataset.copyConfirmed = "true";');
  assert.ok(marker > copy.indexOf("await navigator.clipboard.writeText(value);"));
  assert.ok(marker < copy.indexOf("syncCopiedCards();"));
  // Failure path never sets the marker; the timeout always clears it.
  assert.equal(copy.match(/dataset\.copyConfirmed = "true"/g).length, 1);
  assert.match(copy, /delete button\.dataset\.copyConfirmed;/);
  assert.match(effects, /attributeFilter: \["data-copy-confirmed"\]/);
  assert.match(effects, /delete button\.dataset\.copyConfirmed;/);
  assert.doesNotMatch(effects, /clickedAt|1500/);
});

test("pagination turns animate via one-shot control flag, replacements stay instant", () => {
  assert.match(effects, /closest\("#previous-page, #next-page"\)/);
  assert.match(effects, /target\.id === "directory-page"/);
  // Flag expires on the next macrotask if no grid mutation consumes it.
  assert.match(effects, /setTimeout\(\(\) => \{ pageTurnPending = false; \}, 0\)/);
  assert.match(effects, /else if \(pageTurn && cards\.length\)/);
  // Rapid turns settle the previous batch instead of stacking tweens.
  assert.match(effects, /gsap\.killTweensOf\(activeBatch\)/);
});

test("start re-checks reduced motion and creates tweens inside the context", () => {
  assert.match(effects,
    /!window\.matchMedia\("\(prefers-reduced-motion: no-preference\)"\)\.matches\) return;/);
  assert.match(effects, /context\.add\(\(\) => \{\n\s+introTimeline\(\);\n\s+scrollReveals\(\);\n\s+\}\);/);
});

test("detached card batches are released, reduced-motion revert unmarks", () => {
  // Search/filter/sort replacements detach the animating batch: its tween
  // is killed and the nodes released instead of retained until next batch.
  assert.match(effects, /!activeBatch\.every\(card => card\.isConnected\)/);
  assert.match(effects, /if \(activeBatch === batch\) activeBatch = \[\];/);
  // Toggling reduced motion mid-animation must not strand .gsap-animating
  // (transition:none) on elements after the context reverts.
  assert.match(effects,
    /querySelectorAll\("\.gsap-animating"\)\s*\n\s*\.forEach\(el => el\.classList\.remove\("gsap-animating"\)\)/);
});

test("no voucher tear effect remains", () => {
  // Removed at maintainer request after preview: "Try another" is the
  // app.js glyph scramble only, with no GSAP clones or overlay layers.
  const styles = read("assets/styles.css");
  assert.doesNotMatch(effects, /watchTicketTear|gsap-tear|tearStubNext/);
  assert.doesNotMatch(styles, /gsap-tear/);
  assert.match(styles, /\.gsap-animating\{transition:none!important\}/);
});
