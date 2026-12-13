// Offline conversion only. Never import this module in the Worker.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

function literal(value) {
  return "CAST(X'" + Buffer.from(value).toString("hex") + "' AS TEXT)";
}

export function missingStateSql(entries) {
  if (!Array.isArray(entries)) throw Error("Expected an array of records");
  const statements = [];
  const seen = new Set();
  for (const {key, value} of entries) {
    if (typeof key !== "string" || typeof value !== "string") throw Error("Invalid record");
    if (!/^(profile:-?\d+|notify:sent:-?\d+:.+|notify:baseline)$/.test(key)) {
      if (/^(profile:|notify:sent:)/.test(key)) throw Error("Unexpected durable key");
      continue;
    }
    if (seen.has(key)) throw Error("Duplicate durable key");
    seen.add(key);
    if (key.startsWith("profile:") || key === "notify:baseline") {
      let parsed;
      try { parsed = JSON.parse(value); } catch { throw Error("Invalid stored JSON"); }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) !== (key === "notify:baseline"))
        throw Error("Unexpected stored JSON type");
    }
    const sql = "INSERT INTO bot_state(key,value,expires_at) VALUES (" +
      literal(key) + "," + literal(value) + ",NULL) ON CONFLICT(key) DO NOTHING;";
    if (sql.length > 99000) throw Error("Oversized record requires manual review");
    statements.push(sql);
  }
  return statements.join("\n") + "\n";
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , input, output] = process.argv;
  if (!input || !output) throw Error("Supply private JSON input and a new SQL output path");
  let records;
  try { records = JSON.parse(readFileSync(input,"utf8")); }
  catch { throw Error("Cannot read private input JSON"); }
  writeFileSync(output, missingStateSql(records), {flag:"wx",mode:0o600});
}
