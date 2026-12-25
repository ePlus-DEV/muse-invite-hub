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

test("voucher tear alternates stub and full-ticket modes per shuffle", () => {
  assert.match(effects, /function watchTicketTear\(\)/);
  assert.match(effects, /let tearStubNext = true;/);
  assert.match(effects, /tearStubNext = !tearStubNext;/);
  // Capture phase: clones are taken before app.js starts scrambling, so
  // they show the outgoing code; a disabled/hidden shuffle never tears.
  assert.match(effects,
    /document\.addEventListener\("click", onShuffleClick, true\)/);
  assert.match(effects, /button\.getAttribute\("aria-disabled"\) === "true"/);
  assert.match(effects, /if \(!ticket \|\| ticket\.hidden \|\| !face \|\| !stub\) return;/);
});

test("tear clones are decorative and always cleaned up", () => {
  assert.match(effects, /clone\.setAttribute\("aria-hidden", "true"\)/);
  assert.match(effects, /clone\.inert = true;/);
  assert.match(effects, /el\.setAttribute\("tabindex", "-1"\)/);
  // Cleanup removes the overlay and restores the real ticket/stub, and is
  // wired to grid replacement, ticket hiding, resize, a safety timeout
  // and matchMedia revert — no stranded clones or hidden real ticket.
  assert.match(effects, /layer\.remove\(\);/);
  assert.match(effects,
    /gsap\.set\(\[ticket, stub\],\s*\n?\s*\{ clearProps: "transform,opacity,visibility,transformOrigin" \}\)/);
  assert.match(effects, /const gridWatch = new MutationObserver\(cleanup\);/);
  assert.match(effects, /if \(ticket\.hidden\) cleanup\(\);/);
  assert.match(effects, /safety = window\.setTimeout\(cleanup, 1800\);/);
  assert.match(effects, /if \(activeCleanup\) activeCleanup\(\);/);
});

test("voucher tear is unmistakable, not a subtle nudge", () => {
  // Preview feedback: the first tear read as an instant code swap. Both
  // modes must travel far, rotate clearly and use deep jagged teeth over
  // ~1.05-1.1s, with the real ticket/stub revealed as the scramble
  // settles (~600ms) while clones keep falling clear of the new code.
  assert.match(effects, /teeth\(11, stubRect\.width, 11, false\)/);
  assert.match(effects, /teeth\(split, length, 11, !stacked\)/);
  assert.match(effects, /\{ x: 150, y: 90, rotation: 11,/);
  assert.match(effects, /\{ x: 6, y: 128, rotation: 5,/);
  assert.match(effects, /\{ x: -24, rotation: -2\.2, duration: 0\.38,/);
  assert.match(effects, /\{ x: 26, rotation: 2\.6, duration: 0\.38,/);
  assert.match(effects, /\{ x: -92, y: 80, rotation: -7\.5, duration: 0\.68,/);
  assert.match(effects, /\{ x: 98, y: 90, rotation: 8, duration: 0\.68,/);
  assert.match(effects, /\.set\(stub, \{ visibility: "visible" \}, 0\.58\)/);
  assert.match(effects, /\.set\(ticket, \{ visibility: "visible" \}, 0\.6\)/);
});
