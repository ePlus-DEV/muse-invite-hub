import { existsSync, mkdirSync, readdirSync, lstatSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildPreview, isSafeSiteFile, publishedCodes } from "./preview-core.mjs";
import { packHostedPreview } from "./preview-artifact.mjs";
import { stampSiteAssets } from "./asset-version.mjs";

const number = Number(process.env.PR_NUMBER);
const sha = process.env.PR_HEAD_SHA || process.env.GITHUB_SHA;
if (!Number.isSafeInteger(number) || number <= 0) throw Error("Missing PR_NUMBER");
if (!/^[0-9a-f]{40}$/.test(sha || "")) throw Error("Missing PR_HEAD_SHA");
const paths = [];
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name).replace(/\\/g, "/");
    const st = lstatSync(path);
    if (st.isSymbolicLink()) throw Error("Symlinks not allowed: " + path);
    if (st.isDirectory()) walk(path);
    else if (st.isFile() && isSafeSiteFile(path)) paths.push(path);
  }
}
for (const dir of ["assets", "data"]) if (existsSync(dir)) walk(dir);
paths.push("index.html");
if (existsSync("llms.txt")) paths.push("llms.txt");
if (existsSync("countries/index.html")) paths.push("countries/index.html");
const hosted = process.env.MUSE_HOSTED_PREVIEW === "1";
const mergeSha = hosted ? process.env.GITHUB_SHA : null;
if (hosted && !/^[0-9a-f]{40}$/.test(mergeSha ?? "")) throw Error("Missing validated merge SHA");
const dest = hosted ? resolve("_hosted-preview", "pr-preview", "pr-" + number) : resolve("_offline-preview");
rmSync(dest, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });
buildPreview({ files: paths, readFile: readFileSync, dest,
  published: hosted ? await publishedCodes() : null,
  number, sha, mergeSha, origin: "https://muse.eplus.dev", hosted });
if (hosted) {
  stampSiteAssets(dest);
  rmSync("_hosted-artifact", {recursive:true,force:true});
  packHostedPreview(dest, "_hosted-artifact", {number,head:sha,mergeSha});
  console.log("Packed hosted preview built by the validated PR checkout.");
} else {
  writeFileSync(join(dest, "PREVIEW_README.txt"),
  "Muse Invite Hub PR #" + number + " offline preview\n" +
  "From the cloned repo root, run: node scripts/serve.mjs _offline-preview 8000\n" +
  "and visit http://localhost:8000/ . The invite catalog requires HTTP, not file://.\n" +
  "All code data comes from the PR being validated. This is not a public live preview.\n");
  console.log("Built downloadable PR #" + number + " preview at _offline-preview/");
}
