import {readFileSync} from "node:fs";
import {syncPublished} from "./invite-registry.mjs";

// Only the trusted production artifact, never a PR preview or Issue body.
// Legacy rows may have a canonical Issue only in the deployed mapping.
const catalog=JSON.parse(readFileSync("_site/data/invites.json","utf8"));
const roots=JSON.parse(readFileSync("_site/data/code-issues.json","utf8"));
const entries=catalog.map(({code})=>({code,feedbackIssueNumber:roots[code]}));
console.log("Production invite registry rows updated: "+await syncPublished(entries));
