import {createHash} from "node:crypto";
import {existsSync, mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import features from "../assets/directory-features.js";
import {parsePublicSource} from "./source-platform.mjs";

// Build only from the post-publication catalog. Never scan raw PR records here.
export function buildDirectory(root, items, lifecycle, preview = false, downloadable = false) {
  const read = name => {
    const file = join(root, "data", name + ".json");
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  };
  // The publisher installs trusted Issue links and counts after preview generation.
  // Downloadable previews never receive that overlay. Prefer the copied map,
  // then use the validated catalog number for codes missing from the map.
  const hosted = preview && !downloadable;
  const issues = hosted ? {} : read("code-issues");
  const baseline = read("quota-update-baseline");
  const feedback = preview ? {} : read("feedback-counts");
  const counts = feedback?.source === "reviewed-github-feedback" &&
    Number.isFinite(Date.parse(feedback.generatedAt)) ? feedback.codes : null;
  const contributors = new Set();
  const days = {};
  const byCode = new Map();
  for (const item of items) {
    const {code, addedAt, id} = item;
    const social = parsePublicSource(item.sourceUrl);
    const handle = social ? social.handle : item.submittedBy;
    if (handle) contributors.add((social?.platform || "GitHub") + ":" + handle.toLowerCase());
    days[addedAt] = (days[addedAt] || 0) + 1;
    const entry = lifecycle?.source === "github-lifecycle-v1" && lifecycle.codes?.[code];
    const row = {code, addedAt};
    for (const key of ["submittedBy", "sourceUrl", "note", "checkedAt", "featured", "ownerConfirmed",
      "reportedCapacity", "reportedUses", "reportedRemaining", "usageReportedAt", "quotaUpdateCount"]) {
      if (item[key] !== undefined) row[key] = item[key];
    }
    if (item.status !== "unverified") row.status = item.status;
    if (!hosted) {
      row.feedbackIssueNumber = features.issueNumberFor(issues, code) ?? item.feedbackIssueNumber;
    }
    if (baseline?.[code]) row.baseline = baseline[code];
    if (counts?.[code]) {
      const {worked, failed} = counts[code];
      row.feedback = {worked, failed};
    }
    if (entry && entry.id === id && entry.addedAt === addedAt) {
      const {submittedAt, integratedAt, mergedAt, updatedAt} = entry;
      row.lifecycle = {submittedAt, integratedAt, mergedAt, updatedAt};
    }
    byCode.set(code, row);
  }

  const dir = join(root, "data/directory");
  mkdirSync(dir, {recursive:true});
  function publish(rows) {
    const json = JSON.stringify(rows);
    const hash = createHash("sha256").update(json).digest("hex").slice(0,24);
    writeFileSync(join(dir, hash + ".json"), json);
    return hash;
  }
  const all = [...byCode.values()].sort((a,b) => features.compareCodes(a,b,"newest"));
  const visible = all.filter(item => !features.isReportedExhausted(item));
  const first = visible.slice(0,24);
  const chunks = [];
  // Anchor pages at the oldest end so new arrivals do not invalidate older files.
  for (let end = visible.length; end > first.length; end -= 96) {
    const start = Math.max(first.length, end - 96);
    chunks.push({start, end, hash:publish(visible.slice(start,end))});
  }
  // Keep the optional global index compact. Repeated note text is common
  // across bot submissions. Only non-default fields live in the last column.
  const notes = new Map();
  const index = all.map(({code, addedAt, submittedBy, sourceUrl, note, feedbackIssueNumber,
    feedback, ...extra}) => {
    if (note && !notes.has(note)) notes.set(note, notes.size);
    if (feedback && (feedback.worked !== 0 || feedback.failed !== 0)) extra.feedback = feedback;
    return [code, addedAt, submittedBy, sourceUrl, notes.get(note), feedbackIssueNumber,
      feedback ? 1 : 0, Object.keys(extra).length ? extra : null];
  });
  const manifest = {
    version:1, preview, first, chunks:chunks.reverse(), index:publish([[...notes.keys()], ...index]),
    // Saved membership includes exhausted records; ticket offsets must follow
    // exactly the ordered visible rows used by first and chunks.
    membership:publish(all.map(item => item.code)),
    drawKeys:publish(visible.map(item => item.code)),
    total:all.length, available:visible.length, contributors:contributors.size,
    days, potential:features.tokenPotential(items)
  };
  writeFileSync(join(dir,"index.json"), JSON.stringify(manifest));
  return {manifest, byCode, generatedAt:counts ? feedback.generatedAt : null};
}

// JSON inside a script data block must never contain a literal closing tag.
export function dataBlock(id, data) {
  return '<script type="application/json" id="' + id + '">' +
    JSON.stringify(data).replaceAll("<","\\u003c") + '</script>';
}
