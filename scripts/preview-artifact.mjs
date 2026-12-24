/* Transport PR-produced static output without executing any PR code on the publisher. */
import {execFileSync} from "node:child_process";
import {lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from "node:fs";
import {dirname, join} from "node:path";
import {tmpdir} from "node:os";
import {isSafeSiteFile, REQUIRED_FILES} from "./preview-core.mjs";
import {validateCatalog} from "./validate.mjs";
import {held} from "./catalog-publication.mjs";
import {recordPath} from "./catalog.mjs";

const SHA = /^[a-f0-9]{40}$/;
const MAX_FILE = 5 * 1024 * 1024;
const MAX_TOTAL = 192 * 1024 * 1024;
const MAX_JSON = 270 * 1024 * 1024;
const MAX_ZIP = 64 * 1024 * 1024;
const MAX_FILES = 20000;
const BUNDLE = "preview-bundle.json";
const DETAIL = /^codes\/([A-Z0-9]{6})\/index\.html$/;
export const artifactName = number => "muse-hosted-preview-" + number;

export function artifactPath(path) {
  return typeof path === "string" && path.length < 200 &&
    path.split("/").every(part => part && part !== "." && part !== "..") &&
    (isSafeSiteFile(path) || DETAIL.test(path) || path === "preview-meta.json" ||
      path === ".nojekyll" || /^contributors\/(?:index\.html|contributors\.json|wall\.svg|badge\.svg)$/.test(path));
}

function assertSize(count, size, total) {
  if (count > MAX_FILES || size > MAX_FILE || total > MAX_TOTAL) throw Error("Preview artifact exceeds size limits");
}

export function packHostedPreview(root, output, expected) {
  const files = [];
  let size = 0;
  function walk(dir, prefix = "") {
    for (const entry of readdirSync(dir, {withFileTypes:true})) {
      const path = prefix + entry.name;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full, path + "/");
      else if (entry.isFile() && artifactPath(path)) {
        const st = lstatSync(full);
        size += st.size;
        assertSize(files.length + 1, st.size, size);
        files.push({path, data:readFileSync(full).toString("base64")});
      } else throw Error("Unsafe generated preview path: " + path);
    }
  }
  walk(root);
  const bundle = {version:1, files};
  if (expected) validateHostedBundle(bundle, expected);
  const body = JSON.stringify(bundle);
  if (Buffer.byteLength(body) > MAX_JSON) throw Error("Preview artifact JSON exceeds size limit");
  mkdirSync(output, {recursive:true});
  writeFileSync(join(output, BUNDLE), body);
}

export function selectValidationRun(runs, pr, repo) {
  return runs.find(run => Number.isSafeInteger(run.id) && run.id > 0 &&
    run.event === "pull_request" && run.status === "completed" && run.conclusion === "success" &&
    run.head_sha === pr.head.sha && run.head_branch === pr.head.ref &&
    run.head_repository?.full_name === repo && run.actor?.login === "hoangsvit" &&
    (!run.pull_requests?.length || run.pull_requests.some(p => p.number === pr.number)));
}

export function selectArtifact(artifacts, number) {
  const matches = artifacts.filter(a => a.name === artifactName(number) && !a.expired &&
    Number.isSafeInteger(a.id) && a.id > 0 && Number.isSafeInteger(a.size_in_bytes) &&
    a.size_in_bytes > 0 && a.size_in_bytes <= MAX_ZIP);
  if (matches.length !== 1) throw Error("Exact validated hosted preview artifact unavailable; rerun PR CI");
  return matches[0];
}

export function validateHostedBundle(bundle, {number, head, mergeSha, excluded = new Set()}) {
  if (!Number.isSafeInteger(number) || number < 1 || !SHA.test(head) || !SHA.test(mergeSha) ||
      bundle?.version !== 1 || !Array.isArray(bundle.files)) throw Error("Invalid hosted preview bundle");
  const files = new Map();
  let total = 0;
  for (const entry of bundle.files) {
    const path = entry?.path;
    if (!artifactPath(path) || files.has(path) || typeof entry.data !== "string" ||
        entry.data.length > Math.ceil(MAX_FILE / 3) * 4 ||
        entry.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(entry.data)) {
      throw Error("Invalid or duplicate artifact file");
    }
    const bytes = Buffer.from(entry.data, "base64");
    if (bytes.toString("base64") !== entry.data) throw Error("Noncanonical artifact encoding");
    total += bytes.length;
    assertSize(files.size + 1, bytes.length, total);
    files.set(path, bytes);
  }
  for (const path of [...REQUIRED_FILES, "preview-meta.json", "countries/index.html",
    "assets/countries.js", "assets/countries.css", "data/world-countries.json", "assets/detail.js",
    "assets/social-preview.png"]) if (!files.has(path)) throw Error("Missing hosted preview file: " + path);
  const json = path => JSON.parse(files.get(path).toString("utf8"));
  const meta = json("preview-meta.json");
  if (meta.pr_number !== number || meta.head_sha !== head || meta.merge_sha !== mergeSha ||
      meta.noindex !== true) throw Error("Stale or mismatched preview merge; rerun PR CI");
  const catalog = json("data/invites.json");
  if (!Array.isArray(catalog) || validateCatalog(catalog).length) throw Error("Invalid artifact catalog");
  const codes = new Set(catalog.map(item => item.code));
  if (catalog.some(item => excluded.has(item.code) || held(item.code))) throw Error("Artifact includes a publication hold; rebuild required");
  if (meta.detail_pages !== catalog.length || codes.size !== catalog.length) throw Error("Invalid artifact detail count");
  for (const code of codes) if (!files.has("codes/" + code + "/index.html")) throw Error("Missing artifact detail page");
  const byId = new Map(catalog.map(item=>[item.id,item.code]));
  for (const [path, bytes] of files) {
    if (path.startsWith("data/invite-records/")) {
      const record = json(path);
      if (recordPath(record) !== path || byId.get(record.id) !== record.code || excluded.has(record.code) || held(record.code))
        throw Error("Unlisted or held artifact invite record");
    }
    if (DETAIL.test(path) && !codes.has(DETAIL.exec(path)[1])) throw Error("Unlisted artifact detail page");
    if (!path.endsWith(".html")) continue;
    const html = bytes.toString("utf8");
    if (!/<meta\s+name=["']robots["']\s+content=["']noindex,nofollow(?:,noarchive)?["']/i.test(html) ||
        /<link\b[^>]*\brel\s*=\s*["']canonical["']/i.test(html)) throw Error("Indexable artifact page: " + path);
    if (path === "index.html" || path === "countries/index.html") {
      const sub = path === "index.html" ? "" : "countries/";
      if (!html.includes('<base href="/pr-preview/pr-' + number + '/' + sub + '">') ||
          !html.includes('muse-preview-head" content="' + head + '"')) throw Error("Missing artifact commit marker or base");
    }
  }
  return {files, meta};
}

// GitHub returns a signed download URL. Never forward the repository token to it.
async function getZip(repo, id, token) {
  const response = await fetch("https://api.github.com/repos/" + repo + "/actions/artifacts/" + id + "/zip", {
    headers:{Authorization:"Bearer " + token, Accept:"application/vnd.github+json"},
    redirect:"manual", signal:AbortSignal.timeout(25000)
  });
  if (response.status !== 302) throw Error("Artifact download HTTP " + response.status);
  const location = new URL(response.headers.get("location"));
  if (location.protocol !== "https:") throw Error("Unsafe artifact download URL");
  const zip = await fetch(location, {redirect:"error", signal:AbortSignal.timeout(90000)});
  if (!zip.ok || !zip.body) throw Error("Artifact archive HTTP " + zip.status);
  const chunks = [];
  let total = 0;
  for await (const chunk of zip.body) {
    total += chunk.length;
    if (total > MAX_ZIP) throw Error("Artifact ZIP exceeds download limit");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function publishHostedArtifact({api, repo, token, pr, mergeSha, excluded, dest}) {
  const runs = await api("repos/" + repo + "/actions/workflows/validate.yml/runs?event=pull_request&head_sha=" + pr.head.sha + "&per_page=10");
  const run = selectValidationRun(runs.workflow_runs ?? [], pr, repo);
  if (!run) throw Error("No successful exact-head PR validation run");
  const list = await api("repos/" + repo + "/actions/runs/" + run.id + "/artifacts?per_page=100");
  const artifact = selectArtifact(list.artifacts ?? [], pr.number);
  const root = mkdtempSync(join(tmpdir(), "muse-preview-artifact-"));
  try {
    const archive = join(root, "artifact.zip");
    writeFileSync(archive, await getZip(repo, artifact.id, token));
    // Only one known regular payload is read to stdout. No ZIP extraction,
    // shell interpolation, archive paths, symlinks or PR code execution.
    const names = execFileSync("unzip", ["-Z1", archive], {encoding:"utf8",maxBuffer:1024,timeout:10000}).trim();
    if (names !== BUNDLE) throw Error("Unexpected artifact archive entries");
    const raw = execFileSync("unzip", ["-p", archive, BUNDLE], {maxBuffer:MAX_JSON,timeout:60000});
    const {files,meta} = validateHostedBundle(JSON.parse(raw), {number:pr.number, head:pr.head.sha, mergeSha, excluded});
    for (const [path, bytes] of files) {
      const target = join(dest, path);
      mkdirSync(dirname(target), {recursive:true});
      writeFileSync(target, bytes);
    }
    return {...meta, validation_run_id:run.id, artifact_id:artifact.id};
  } finally {rmSync(root,{recursive:true,force:true});}
}
