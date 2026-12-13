/* Generate a D1-only Worker config for the checked-out revision. */
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const D1_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const SHA = /^[a-f0-9]{40}$/i;
const D1_PLACEHOLDER = "REPLACE_WITH_D1_DATABASE_ID";

export function prepareWorkerConfig(source, { databaseId, revision }) {
  if (typeof source !== "string" ||
      !/^name\s*=\s*"muse-invite-hub-telegram"\s*$/m.test(source) ||
      !/^main\s*=\s*"worker\.mjs"\s*$/m.test(source)) {
    throw Error("Unexpected Wrangler Worker name or entrypoint; refusing deployment");
  }
  if (/kv_namespaces|BOT_STATE/i.test(source)) throw Error("Unexpected legacy KV binding");
  const d1Bindings = [...source.matchAll(/^binding\s*=\s*"BOT_DB"\s*$/gm)];
  const d1Ids = [...source.matchAll(/^database_id\s*=\s*"([^"]+)"\s*$/gm)];
  if (d1Bindings.length !== 1 || d1Ids.length !== 1) {
    throw Error("Expected exactly one BOT_DB D1 binding and one database ID");
  }
  if (!SHA.test(revision || "")) {
    throw Error("A verified 40-character Git commit SHA is required");
  }
  if (/\[vars(?:\.|\])/.test(source)) {
    throw Error("This generator expects no existing [vars] section; review manually");
  }
  const existingDb = d1Ids[0][1];
  const configuredDb = databaseId || existingDb;
  if (!D1_ID.test(configuredDb)) {
    throw Error("MUSE_BOT_DB_ID must be the D1 database UUID " +
      "(create muse-invite-hub-bot-db first; see WORKERS.md)");
  }
  if (existingDb !== D1_PLACEHOLDER &&
      (!D1_ID.test(existingDb) ||
       existingDb.toLowerCase() !== configuredDb.toLowerCase())) {
    throw Error("Refusing to change an existing BOT_DB database ID");
  }
  const out = source.replace(/^database_id\s*=\s*"[^"]+"\s*$/m,
    'database_id = "' + configuredDb.toLowerCase() + '"');
  if (/^database_id\s*=\s*"REPLACE_WITH_D1_DATABASE_ID"\s*$/m.test(out)) {
    throw Error("Unresolved BOT_DB D1 database ID");
  }
  return out.trimEnd() + '\n\n# Public source revision for deployment verification.\n' +
    '[vars]\nBUILD_SHA = "' + revision.toLowerCase() + '"\n';
}

export function revisionFromGit(cwd) {
  const sha = execFileSync("git", ["rev-parse", "--verify", "HEAD"],
    {cwd, encoding:"utf8", stdio:["ignore","pipe","ignore"]}).trim();
  if (!SHA.test(sha)) throw Error("Cannot determine checkout commit revision");
  return sha;
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === self) {
  const dir = dirname(self);
  const input = readFileSync(join(dir,"wrangler.toml"),"utf8");
  const revision = revisionFromGit(dir);
  const prepared = prepareWorkerConfig(input,{
    databaseId: process.env.MUSE_BOT_DB_ID,
    revision
  });
  const destination = join(dir,"wrangler.deploy.toml");
  writeFileSync(destination,prepared,{mode:0o600});
  console.log("Prepared Cloudflare Worker deployment for revision " + revision.slice(0,12) +
    " (BOT_DB D1)");
}
