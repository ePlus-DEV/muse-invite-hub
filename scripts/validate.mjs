import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { parsePublicSource } from "./source-platform.mjs";
import { readCatalog } from "./catalog.mjs";
import { MAX_INVITES_PER_CODE, displayQuota } from "./invite-quota-policy.mjs";

const withdrawnHashes=new Set(JSON.parse(readFileSync(new URL("./reviewed-withdrawals.json",import.meta.url),"utf8")).map(x=>x.hash));
const statuses = new Set(["unverified", "reported-working", "reported-not-working"]);
const allowedKeys = new Set(["id", "code", "status", "addedAt", "submittedBy", "note", "sourceUrl", "checkedAt", "reportedUses", "reportedCapacity", "reportedRemaining", "usageReportedAt", "quotaUpdateCount", "submittedById", "featured", "ownerConfirmed", "feedbackIssueNumber", "quotaDisplay", "reporterOnly"]);

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function validateCatalog(data) {
  const errors = [];
  if (!Array.isArray(data)) return ["Catalog must be a JSON array."];
  const ids = new Set();
  const codes = new Set();
  const feedbackIssues = new Map();
  const groupedCode = (entry, issueNo) =>
    typeof entry?.code === "string" &&
    entry.id === "community-issue-"+issueNo+"-"+entry.code.toLowerCase();
  let featuredCount = 0;

  data.forEach((item, index) => {
    const at = "Entry " + (index + 1);
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      errors.push(at + ": must be an object.");
      return;
    }
    for (const key of Object.keys(item)) {
      if (!allowedKeys.has(key)) errors.push(at + ": unsupported field " + key + ".");
    }
    if (typeof item.id !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.id)) {
      errors.push(at + ": id must be a lowercase slug.");
    } else if (ids.has(item.id)) {
      errors.push(at + ": duplicate id " + item.id + ".");
    } else ids.add(item.id);

    if (typeof item.code !== "string" || !/^[A-Z0-9]{6}$/.test(item.code)) {
      errors.push(at + ": code must be exactly 6 uppercase letters or digits (A–Z, 0–9).");
    } else if (codes.has(item.code.toUpperCase())) {
      errors.push(at + ": duplicate code " + item.code + ".");
    } else {
      codes.add(item.code.toUpperCase());
      if(withdrawnHashes.has(createHash("sha256").update(item.code).digest("hex")))errors.push(at+": owner-withdrawn code cannot be republished.");
    }

    if (item.feedbackIssueNumber !== undefined) {
      const issueNo = item.feedbackIssueNumber;
      if (!Number.isSafeInteger(issueNo) || issueNo <= 0) {
        errors.push(at + ": feedbackIssueNumber must be a positive GitHub Issue number.");
      } else {
        const group=feedbackIssues.get(issueNo) || [];
        // Only independently named records from the same original multi-code
        // submission may intentionally share its canonical feedback Issue.
        if (group.length && (!groupedCode(item,issueNo) ||
            group.some(other => !groupedCode(other,issueNo) ||
              other.submittedBy !== item.submittedBy ||
              other.submittedById !== item.submittedById ||
              other.reporterOnly !== item.reporterOnly ||
              other.sourceUrl !== item.sourceUrl))) {
          errors.push(at + ": duplicate feedback Issue #"+issueNo+".");
        } else if (group.length >= 10) {
          errors.push(at + ": at most 10 invite codes may share a feedback Issue.");
        } else {
          feedbackIssues.set(issueNo,[...group,item]);
        }
      }
    }
    if (!statuses.has(item.status)) errors.push(at + ": invalid community status.");
    if (item.featured !== undefined && typeof item.featured !== "boolean") errors.push(at + ": featured must be a boolean.");
    if (item.ownerConfirmed !== undefined && typeof item.ownerConfirmed !== "boolean") errors.push(at + ": ownerConfirmed must be a boolean.");
    if (item.ownerConfirmed === true && (item.submittedBy !== "hoangsvit")) errors.push(at + ": only an ePlus.DEV owner code may be ownerConfirmed.");
    if (item.featured === true) {
      featuredCount += 1;
      if (item.status !== "unverified" && item.status !== "reported-working") errors.push(at + ": do not feature a code reported not working.");
    }
    if (!validDate(item.addedAt)) errors.push(at + ": addedAt must be a real YYYY-MM-DD date.");
    if (item.checkedAt !== undefined && !validDate(item.checkedAt)) errors.push(at + ": checkedAt must be YYYY-MM-DD.");
    const fullPresent = item.reportedUses !== undefined || item.reportedCapacity !== undefined;
    const remainingPresent = item.reportedRemaining !== undefined;
    const usagePresent = fullPresent || remainingPresent || item.usageReportedAt !== undefined;
    if (item.reporterOnly !== undefined && typeof item.reporterOnly !== "boolean") errors.push(at + ": reporterOnly must be a boolean.");
    if (item.reporterOnly === true && (!item.submittedBy || item.submittedById !== undefined ||
        item.sourceUrl !== undefined || item.ownerConfirmed === true || item.featured === true ||
        (usagePresent && (!Number.isSafeInteger(item.feedbackIssueNumber) ||
          item.id!=="community-issue-"+item.feedbackIssueNumber)))) {
      errors.push(at + ": reporter-only attribution requires canonical quota attribution and cannot establish ownership or social source.");
    }
    if (usagePresent) {
      if (!validDate(item.usageReportedAt)) errors.push(at + ": usageReportedAt must be YYYY-MM-DD when usage data exists.");
      if (fullPresent && remainingPresent) errors.push(at + ": use either full counts or remaining-only, not both.");
      if (fullPresent) {
        if (!Number.isInteger(item.reportedUses) || item.reportedUses < 0) errors.push(at + ": reportedUses must be a non-negative integer.");
        if (!Number.isInteger(item.reportedCapacity) || item.reportedCapacity <= 0 || item.reportedCapacity > MAX_INVITES_PER_CODE) errors.push(at + ": reportedCapacity must be an integer from 1 to "+MAX_INVITES_PER_CODE+".");
        if (Number.isInteger(item.reportedUses) && Number.isInteger(item.reportedCapacity) && item.reportedUses > item.reportedCapacity) {
          errors.push(at + ": reportedUses cannot exceed reportedCapacity.");
        }
      } else if (remainingPresent) {
        if (!Number.isInteger(item.reportedRemaining) || item.reportedRemaining < 0 || item.reportedRemaining > MAX_INVITES_PER_CODE) {
          errors.push(at + ": reportedRemaining must be an integer from 0 to "+MAX_INVITES_PER_CODE+".");
        }
      } else errors.push(at + ": usageReportedAt requires a reported count.");
    }
    if (item.quotaDisplay !== undefined &&
        JSON.stringify(item.quotaDisplay)!==JSON.stringify(displayQuota(item))) {
      errors.push(at + ": quotaDisplay must match the derived 30-invite display policy and dated owner reports.");
    }
    // Number of accepted revisions to an existing reported quota, not clicks or a Muse balance.
    if (item.quotaUpdateCount !== undefined &&
        (!Number.isSafeInteger(item.quotaUpdateCount) || item.quotaUpdateCount < 1 ||
         item.quotaUpdateCount > 9999 || !usagePresent)) {
      errors.push(at + ": quotaUpdateCount must be 1–9999 and require a dated reported quota.");
    }
    if (item.submittedById !== undefined && (!Number.isSafeInteger(item.submittedById) || item.submittedById <= 0)) {
      errors.push(at + ": submittedById must be a positive GitHub numeric ID.");
    }
    if (item.note !== undefined && (typeof item.note !== "string" || item.note.length > 180)) errors.push(at + ": note must contain at most 180 characters.");
    if (item.submittedBy !== undefined && (typeof item.submittedBy !== "string" || !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(item.submittedBy))) errors.push(at + ": invalid GitHub username.");
    if (item.sourceUrl !== undefined) {
      try {
        const url = new URL(item.sourceUrl);
        if (url.protocol !== "https:" || !url.hostname.includes(".")) throw new Error("HTTPS only");
        const socialHosts = [
          "threads.com", "www.threads.com",
          "x.com", "www.x.com", "twitter.com", "www.twitter.com",
          "facebook.com", "www.facebook.com", "m.facebook.com", "mbasic.facebook.com", "web.facebook.com", "fb.com", "www.fb.com", "fb.watch",
          "t.me", "www.t.me"
        ];
        if (socialHosts.includes(url.hostname.toLowerCase())) {
          const social = parsePublicSource(item.sourceUrl);
          if (!social) errors.push(at + ": sourceUrl must be a supported public social profile or post URL.");
          if (item.submittedBy !== undefined || item.submittedById !== undefined) {
            errors.push(at + ": social sourceUrl must not reuse a GitHub owner identity.");
          }
          if (item.ownerConfirmed === true) {
            errors.push(at + ": social-source codes cannot claim owner confirmation.");
          }
        }
        if (url.hostname.toLowerCase() === "github.com") {
          const parts = url.pathname.split("/").filter(Boolean);
          if (parts.length >= 2 && (parts[0].toLowerCase() !== "eplus-dev" || parts[1].toLowerCase() !== "muse-invite-hub")) {
            errors.push(at + ": sourceUrl cannot point to an unrelated GitHub repository.");
          }
        }
      } catch { errors.push(at + ": sourceUrl must be a valid public HTTPS URL."); }
    }
  });
  if (featuredCount > 1) errors.push("Only one featured invite code is allowed.");
  return errors;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let data;
  try {
    data = readCatalog();
  } catch (error) {
    console.error("Could not read catalog:", error.message);
    process.exitCode = 1;
  }
  if (data !== undefined) {
    const errors = validateCatalog(data);
    if (errors.length) {
      console.error(errors.join("\n"));
      process.exitCode = 1;
    } else {
      console.log("✓ Valid Muse invite catalog: " + data.length + " entries.");
    }
  }
}
