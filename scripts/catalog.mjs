/* Git-friendly per-code records layered on the legacy seed.
 * A trusted build assembles a single data/invites.json for browsers.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";

export const RECORD_DIR = "data/invite-records";
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const RECORD_PATH = /^data\/invite-records\/([a-z0-9]+(?:-[a-z0-9]+)*)\.json$/;
const SHA = /^[a-f0-9]{40}$/;

export function recordPath(record) {
  if (!record || typeof record.id !== "string" || !SLUG.test(record.id)) {
    throw Error("Invalid invite record ID");
  }
  return RECORD_DIR + "/" + record.id + ".json";
}

export function assembleCatalog(paths, readFile) {
  if (!paths.includes("data/invites.json")) throw Error("Missing legacy invite seed");
  const base = JSON.parse(readFile("data/invites.json").toString("utf8"));
  if (!Array.isArray(base)) throw Error("Legacy invite seed must be an array");
  const merged = [...base];
  const positions = new Map(base.map((item, index) => [item?.id, index]));
  if (positions.size !== base.length) throw Error("Duplicate legacy invite IDs");
  const overlays = paths.filter(path => path.startsWith(RECORD_DIR + "/")).sort();
  if (new Set(overlays).size !== overlays.length) throw Error("Duplicate invite record filenames");
  for (const path of overlays) {
    const match = RECORD_PATH.exec(path);
    if (!match) throw Error("Invalid invite record path: " + path);
    const item = JSON.parse(readFile(path).toString("utf8"));
    if (!item || Array.isArray(item) || typeof item !== "object" || item.id !== match[1]) {
      throw Error("Invite record filename must match its record ID: " + path);
    }
    if (positions.has(item.id)) {
      const index = positions.get(item.id);
      if (merged[index]?.code !== item.code) {
        throw Error("Invite record cannot change the original code for ID " + item.id);
      }
      merged[index] = item;
    } else {
      positions.set(item.id, merged.length);
      merged.push(item);
    }
  }
  const codes = new Map();
  const overlayIds = new Set(overlays.map(path => RECORD_PATH.exec(path)[1]));
  const location = entry => overlayIds.has(entry.id) ? recordPath(entry) : "data/invites.json (id: " + entry.id + ")";
  for (const entry of merged) {
    if (!entry || typeof entry.code !== "string") throw Error("Invalid invite record");
    const code = entry.code.toUpperCase();
    if (codes.has(code)) {
      throw Error("Duplicate invite code: " + code + " in " +
        location(codes.get(code)) + " and " + location(entry));
    }
    codes.set(code, entry);
  }
  return merged.sort((a,b) =>
    Number(Boolean(b.featured)) - Number(Boolean(a.featured)) ||
    String(b.addedAt || "").localeCompare(String(a.addedAt || "")) ||
    String(a.id).localeCompare(String(b.id)));
}

export function readCatalog(root = process.cwd()) {
  const directory = join(root, RECORD_DIR);
  const records = existsSync(directory)
    ? readdirSync(directory).map(name => RECORD_DIR + "/" + name)
    : [];
  return assembleCatalog(["data/invites.json", ...records],
    path => readFileSync(join(root,path)));
}

// Read committed objects only. A local edit or untracked file cannot enter a proposal.
export function readCommittedCatalog(sha) {
  if (!SHA.test(sha)) throw Error("Exact commit SHA required for catalog read");
  if (spawnSync("git", ["cat-file", "-e", sha + "^{commit}"]).status !== 0) return null;
  const listing = execFileSync("git", [
    "ls-tree", "-r", "-z", "-l", sha, "--", "data/invites.json", RECORD_DIR
  ], {encoding: "utf8", maxBuffer: 16 * 1024 * 1024});
  const blobs = new Map();
  for (const row of listing.split("\0").filter(Boolean)) {
    const match = /^100644 blob ([a-f0-9]{40}) +([0-9]+)\t([^\t\n]+)$/.exec(row);
    if (!match) throw Error("Unexpected catalog tree entry");
    const [, blob, size, path] = match;
    if (path !== "data/invites.json" && (!RECORD_PATH.test(path) || Number(size) > 16000)) {
      throw Error("Invalid committed invite record " + path);
    }
    blobs.set(path, {blob, size: Number(size)});
  }
  // Bound memory by bytes and read all objects in one Git process.
  const input = [...blobs.values()].map(({blob}) => blob).join("\n") + "\n";
  const output = execFileSync("git", ["cat-file", "--batch"], {
    input, maxBuffer: 64 * 1024 * 1024
  });
  let offset = 0;
  const buffers = new Map();
  for (const [path, {blob, size}] of blobs) {
    const header = Buffer.from(blob + " blob " + size + "\n");
    const start = offset + header.length;
    if (!output.subarray(offset, start).equals(header) || output[start + size] !== 10) {
      throw Error("Invalid Git batch response for " + path);
    }
    buffers.set(path, output.subarray(start, start + size));
    offset = start + size + 1;
  }
  return assembleCatalog([...buffers.keys()], path => buffers.get(path));
}

// Use the Git transport for immutable snapshots that arrived after checkout.
// One exact-SHA fetch replaces one REST request per record. Never execute
// fetched code or fall back to a partial catalog if Git is unavailable.
export function loadProposalCatalog(sha,{read=readCommittedCatalog,fetchCommit=fetchProposalCommit}={}) {
  if (!SHA.test(sha)) throw Error("Exact commit SHA required for catalog read");
  const present=read(sha);
  if(present!==null)return present;
  fetchCommit(sha);
  const fetched=read(sha);
  if(fetched===null)throw Error("Git catalog fetch failed; retry on a fresh trusted checkout");
  return fetched;
}
function fetchProposalCommit(sha) {
  // Checkout config is trusted, but verify the remote before fetching.
  const remote=new URL(execFileSync("git",["remote","get-url","origin"],{encoding:"utf8"}).trim());
  if(remote.protocol!=="https:"||remote.host!=="github.com"||remote.username||remote.password||
      remote.search||remote.hash||!/^\/ePlus-DEV\/muse-invite-hub(?:\.git)?$/i.test(remote.pathname))
    throw Error("Unexpected Git catalog origin");
  const result=spawnSync("git",["fetch","--no-tags","--depth=1","origin",sha],{
    timeout:60000,stdio:"ignore",env:{...process.env,GIT_TERMINAL_PROMPT:"0"}
  });
  if(result.status!==0)throw Error("Git catalog fetch failed; retry on a fresh trusted checkout");
}

// GitHub Contents reads are pinned to one immutable commit SHA. Limiting
// concurrency avoids excess secondary API rate limits on large catalogs.
export async function fetchGitHubCatalog(get,sha,blobCache = new Map()) {
  if (!SHA.test(sha)) throw Error("Exact commit SHA required for catalog read");
  const seed = await get("contents/data/invites.json?ref=" + sha);
  if (seed?.encoding !== "base64") throw Error("Unexpected legacy catalog encoding");
  const buffers = new Map([["data/invites.json",
    Buffer.from(seed.content.replace(/\s/g, ""),"base64")]]);
  // Contents directory listings stop at 1,000 files. Never check duplicates
  // against a partial tree, even when the requested record is visible.
  const listing = await get("git/trees/" + sha + "?recursive=1");
  if (listing?.truncated !== false || !Array.isArray(listing.tree)) {
    throw Error("Incomplete GitHub catalog tree");
  }
  const directory = listing.tree.filter(item => item.path.startsWith(RECORD_DIR + "/"));
  if (directory.length) {
    for (let start = 0; start < directory.length; start += 8) {
      await Promise.all(directory.slice(start,start+8).map(async item => {
        if (item.type !== "blob" || item.mode !== "100644" || !RECORD_PATH.test(item.path) ||
            !SHA.test(item.sha || "") || !Number.isSafeInteger(item.size) ||
            item.size < 0 || item.size > 16000) throw Error("Invalid remote invite record " + item.path);
        let bytes = blobCache.get(item.sha);
        if (!bytes) {
          const blob = await get("git/blobs/" + item.sha);
          if (blob?.encoding !== "base64") throw Error("Invalid GitHub blob " + item.path);
          bytes = Buffer.from(blob.content.replace(/\s/g, ""), "base64");
          blobCache.set(item.sha, bytes);
        }
        buffers.set(item.path, bytes);
      }));
    }
  }
  return assembleCatalog([...buffers.keys()],path=>buffers.get(path));
}

export function changedRecord(before,after,code) {
  if (!Array.isArray(before) || !Array.isArray(after)) throw Error("Expected catalog arrays");
  const original=new Map(before.map(entry=>[entry.id,entry]));
  const updated=new Map(after.map(entry=>[entry.id,entry]));
  const ids=new Set([...original.keys(),...updated.keys()]);
  const differences=[...ids].filter(id=>
    JSON.stringify(original.get(id))!==JSON.stringify(updated.get(id)));
  const item=after.find(entry=>entry.code===code);
  if (!item || differences.length!==1 || differences[0]!==item.id) {
    throw Error("A contribution must change exactly its own invite record");
  }
  return {path:recordPath(item),content:JSON.stringify(item,null,2)+"\n"};
}

export function changedRecords(before, after, codes) {
  if (!Array.isArray(before) || !Array.isArray(after) ||
      !Array.isArray(codes) || codes.length < 2 ||
      new Set(codes).size !== codes.length) {
    throw Error("Expected distinct invite codes and catalog arrays");
  }
  const original = new Map(before.map(entry => [entry.id, entry]));
  const updated = new Map(after.map(entry => [entry.id, entry]));
  const ids = new Set([...original.keys(), ...updated.keys()]);
  const differences = [...ids].filter(id =>
    JSON.stringify(original.get(id)) !== JSON.stringify(updated.get(id)));
  const items = codes.map(code => after.find(entry => entry.code === code));
  const changedIds = new Set(items.map(item => item?.id));
  if (items.some(item => !item) || changedIds.size !== codes.length ||
      differences.length !== codes.length ||
      differences.some(id => !changedIds.has(id))) {
    throw Error("A multi-code contribution must change exactly its own invite records");
  }
  return items.map(item => ({
    path: recordPath(item),
    content: JSON.stringify(item, null, 2) + "\n"
  }));
}
