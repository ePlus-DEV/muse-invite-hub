/* Canonical issue thread per published invite code; trusted main only. */
export const REPO = "ePlus-DEV/muse-invite-hub";
export const MARKER = "muse-code-feedback-thread";
const CODE = /^[A-Z0-9]{6}$/;

// Only deterministic record-level conflicts can be quarantined. API and
// integrity failures must still abort production.
export class CanonicalMappingConflict extends Error {}

// Issue Forms accept one or more public invite codes. Never silently drop
// malformed or duplicate tokens: each code must be reviewed individually.
export function parseInviteCodes(value) {
  const input=String(value ?? "").trim();
  const dated=/^([A-Za-z0-9]{6})[,，]\s*(\d{4})\.(\d{2})\.(\d{2})$/.exec(input);
  if(dated){
    const day=dated.slice(2).join("-");
    const stamp=Date.parse(day);
    if(Number.isFinite(stamp)&&new Date(stamp).toISOString().startsWith(day))
      return [dated[1].toUpperCase()];
  }
  const tokens=input.toUpperCase().split(/[\s,;，；]+/).filter(Boolean);
  const valid=tokens.length >= 1 && tokens.length <= 10 &&
    tokens.every(code => CODE.test(code)) &&
    new Set(tokens).size === tokens.length;
  if (valid) return tokens;

  // Localized heading pasted into the structured code field (#3148).
  // Accept a single explicit bracketed label, never scan arbitrary prose.
  const localized=/^\[(?:邀请码|邀請碼|邀请代码|邀請代碼)\][ \t]+([A-Z0-9]{6})(?:[ \t]+[—–][ \t]+([^\r\n]+))?$/u.exec(input);
  if (localized && (!localized[2] || !/\b[A-Z0-9]{6}\b/i.test(localized[2])))return [localized[1]];

  // A structured Invite code field sometimes contains the Chinese Muse
  // referral template. Only recognize an explicit first-line own-code label;
  // never infer consent, ownership, counts or an invite code from the title.
  const rows=input.split(/\r?\n/);
  const chinese=/^分享我(?:的|本人的|自己的)\s*Muse\s*(?:邀请码|邀請碼)\s*[:：]\s*([A-Z0-9]{6})[，,]\s*免费分享[。.]?$/iu.exec(rows[0]);
  if(chinese) {
    if(rows.slice(1).some(line=>
      /(?:邀请码|邀請碼|邀请代码|邀請代碼|Invite\s+code|Code|C[oó]digo)\s*[:：]/iu.test(line) ||
      /^\s*(?:[-*]\s*)?[A-Z0-9]{6}\s*$/iu.test(line)))
      throw Error("Invite code must contain a single unambiguous referral code");
    return [chinese[1].toUpperCase()];
  }

  // Full Muse referral messages may include a standalone Spanish "Código:"
  // line. Accept exactly one explicit label, not arbitrary 6-character tokens
  // from promotional text or links. Preserve consent/source validation.
  const labelled=input.split(/\r?\n/).filter(line =>
    /^\s*(?:Invite\s+code|Code|C[oó]digo|邀请码 \/ Code|邀请码|邀請碼|邀请代码|邀請代碼)\s*[:：]/iu.test(line));
  if (labelled.length === 1) {
    const exact=/^\s*(?:Invite\s+code|Code|C[oó]digo|邀请码 \/ Code|邀请码|邀請碼|邀请代码|邀請代碼)\s*[:：]\s*([A-Z0-9]{6})\s*$/iu.exec(labelled[0]);
    if(exact && labelled[0].includes("邀请码 / Code") &&
        input.split(/\r?\n/).some(line=>/^\s*[A-Za-z0-9]{6}\s*$/.test(line)))throw Error("Invite code must contain a single unambiguous referral code");
    if (exact) return [exact[1].toUpperCase()];
  }
  throw Error("Invite code must contain 1–10 distinct 6-character codes (letters A–Z or digits 0–9; no hyphens), separated by whitespace, commas or semicolons; or a single standalone 'Code: ABC123' / 'Código: ABC123' line in a pasted referral message.");
}


// GitHub Issue Form titles are editable. Identify structured Share Code forms
// by the submitted fields, not by an optional [Invite] prefix.
// A copied form can lose all Markdown headings. Require the entire ordered
// template, including the contributor's own checklist, before restoring them.
export function normalizeShareForm(raw) {
  const body=String(raw??"");
  if(!/^Invite code\r?\n/.test(body)||/^#/m.test(body))return body;
  const headings=["Invite code","Code source","Social post or profile URL (optional)",
    "Public confirmation or context (optional)","Remaining invites (optional; self-reported)",
    "Notes (optional)","Contributor checklist"];
  const lines=body.split(/\r?\n/);
  const found=lines.filter(line=>headings.includes(line));
  if(found.length!==headings.length||found.some((line,i)=>line!==headings[i]))return body;
  return lines.map(line=>headings.includes(line)?"### "+line:line).join("\n");
}

export function isShareCodeIssue(issue) {
  if (!issue || issue.pull_request) return false;
  const body = normalizeShareForm(issue.body);
  return /^### Invite code\s*$/m.test(body) &&
    /^### Code source\s*$/m.test(body) &&
    (/^### Contributor checklist\s*$/m.test(body) ||
     /^### Code source[ \t]*\r?\n\s*GitHub \(my own code\)\s*$/m.test(body));
}

export function issueMarker(code) {
  if (!CODE.test(code)) throw Error("Invalid invite code");
  return "<!-- " + MARKER + ": " + code + " -->";
}

// Resolve the same trusted canonical map in the Issue reopener and PR proposer.
export function withCanonicalIssueRefs(records, mapping) {
  if (!Array.isArray(records) || !mapping || Array.isArray(mapping) ||
      typeof mapping !== "object") throw Error("Expected catalog and canonical Issue map");
  return records.map(entry => {
    const issueNumber = mapping[entry.code];
    if (issueNumber === undefined) return entry;
    if (!Number.isSafeInteger(issueNumber) || issueNumber <= 0) {
      throw Error("Invalid canonical Issue mapping for " + entry.code);
    }
    if (Number.isSafeInteger(entry.feedbackIssueNumber) &&
        entry.feedbackIssueNumber !== issueNumber) {
      throw Error("Conflicting canonical Issue mapping for " + entry.code);
    }
    return {...entry,feedbackIssueNumber:issueNumber};
  });
}

export function originalIssueNumber(item) {
  const linked = item?.feedbackIssueNumber;
  if (Number.isSafeInteger(linked) && linked > 0) return linked;
  const match = /^community-issue-([1-9][0-9]*)$/.exec(item?.id || "");
  return match ? Number(match[1]) : null;
}

// This extracts an explicitly public, single-code freeform submission for
// maintainer review only. It never fabricates form consent or grants ownership.
export function reviewedFreeformInviteCode(issue) {
  if (!issue || issue.pull_request || isShareCodeIssue(issue)) return null;
  const body=String(issue.body||"");
  const title=/^\[(?:Invite|邀请码|邀請碼)\]\s+([A-Z0-9]{6})(?:\s*[—–-]\s*[^\r\n]+)?$/u.exec(String(issue.title||"").trim());
  if(!title || !/^This code is not a password, 2FA code, session token or private credential\.\s*$/m.test(body))return null;
  if(!/(?:分享我(?:的|本人的|自己的)\s*Muse\s*邀请码|这是我(?:的|本人的|自己的)\s*(?:Muse\s*)?邀请码|免费分享我(?:的|本人的|自己的)\s*Muse\s*邀请码)/u.test(body) ||
      !/免费分享/u.test(body) || !/https:\/\/muse\.ai\/join\b/u.test(body))return null;
  const labels=[...body.matchAll(/(?:邀请码|邀請碼|Invite\s+code|Code)\s*[:：]\s*\*{0,2}([A-Z0-9]{6})(?![A-Z0-9])/gu)].map(m=>m[1]);
  const field=/^### Invite code[ \t]*\r?\n(?:[ \t]*\r?\n)*([A-Z0-9]{6})[ \t]*(?:\r?\n|$)/m.exec(body);
  if(field)labels.push(field[1]);
  // Title-only submissions require explicit publication authorization too.
  if(!labels.length && !/^I am authorized to share this code publicly; I understand this Issue is public\.\s*$/m.test(body))return null;
  if(labels.some(c=>c!==title[1]))return null;
  if(/withdrawn|撤回|下架|not (?:my|mine)|not authorized/i.test(body))return null;
  return title[1];
}

export function issueCodes(issue) {
  if (issue?.pull_request) return [];
  const body = normalizeShareForm(issue?.body);
  const marker = new RegExp("<!-- " + MARKER + ": ([A-Z0-9]{6}) -->").exec(body) ||
    /<!-- muse-code-feedback-root:([A-Z0-9]{6}) -->/.exec(body);
  if (marker) return [marker[1]];
  const reviewed=reviewedFreeformInviteCode(issue);
  if(reviewed)return [reviewed];
  // Existing English referral threads may lack form headings. Require the same
  // explicit code in the title and first line. This grants no intake consent.
  const referral=/^Muse invite code: ([A-Z0-9]{6}) — \d+ spots left, 1B bonus tokens each$/.exec(issue?.title||"");
  if(referral && body.startsWith("Muse invite code: **"+referral[1]+"** (") &&
      !/\n### /.test(body) && !/withdrawn/i.test(body) &&
      ![...body.matchAll(/\b[A-Z0-9]{6}\b/g)].some(m=>m[0]!==referral[1]))return [referral[1]];
  // D1's minimal projection retains the normalized heading and title for
  // reviewed localized submissions. This does not make them Issue Forms.
  const localizedTitle=/^\[(?:邀请码|邀請碼)\]\s+([A-Z0-9]{6})(?:\s*[—–-]\s*[^\r\n]+)?$/u.exec(String(issue?.title||"").trim());
  if (!/^\[(?:Invite|Count update|Code feedback)\]/.test(String(issue?.title || "")) &&
      !isShareCodeIssue(issue) && !localizedTitle) return [];
  const heading = /^### Invite code[ \t]*\r?$/m.exec(body);
  if (!heading) return [];
  const rest = body.slice(heading.index + heading[0].length).replace(/^\r?\n/, "");
  const next = rest.search(/^### /m);
  const value = (next < 0 ? rest : rest.slice(0, next)).trim();
  try {
    const parsed=parseInviteCodes(value);
    if(localizedTitle&&!isShareCodeIssue(issue) && (parsed.length!==1||parsed[0]!==localizedTitle[1]))return [];
    return parsed;
  } catch {
    return [];
  }
}

export function issueCode(issue) {
  return issueCodes(issue)[0] || null;
}

export function canonicalThreadBody(item) {
  if (!CODE.test(item?.code || "")) throw Error("Invalid invite code");
  return [
    issueMarker(item.code),
    "## Muse invite code " + item.code,
    "",
    "This is the canonical community feedback thread for [**" + item.code +
      "**](https://muse.eplus.dev/codes/" + item.code + "/).",
    "",
    "Share your experience as a comment here. The existing issue is reused for future feedback, even after it has been closed.",
    "For a clear report, tell us whether Muse accepted, rejected or exhausted the code, and when you tried it.",
    "Do not post passwords, account data, login tokens or private screenshots.",
    "",
    "A visitor report is not proof of Muse acceptance or live availability. Maintainers review status changes before publication."
  ].join("\n");
}

export function resolveExistingIssue(item, issues) {
  const code = item.code;
  const issueNo = originalIssueNumber(item);
  const candidates = issues.filter(issue => !issue.pull_request &&
    Number.isSafeInteger(issue.number) && issue.number > 0 &&
    issueCodes(issue).includes(code) &&
    (issue.number === issueNo ||
      /^\[(?:Invite|Count update|Code feedback)\]/.test(String(issue.title || "")) ||
      isShareCodeIssue(issue) ||
      String(issue.body || "").includes(issueMarker(code)) ||
      /<!-- muse-code-feedback-root:[A-Z0-9]{6} -->/.test(String(issue.body || ""))));
  const source = candidates.find(x => x.number === issueNo);
  if (item.feedbackIssueNumber && !source) {
    throw new CanonicalMappingConflict("Explicit code Issue mapping not found or code mismatch for " + code);
  }
  // A code can have many historical quota/feedback Issues. A reviewed
  // feedbackIssueNumber is the canonical conversation, not a duplicate report.
  // Still fail closed if there is a *different* explicitly marked root thread.
  if (source) {
    const competingRoot = candidates.find(issue => issue.number !== source.number &&
      (String(issue.body || "").includes(issueMarker(code)) ||
       String(issue.body || "").includes("<!-- muse-code-feedback-root:" + code + " -->")));
    if (competingRoot) throw new CanonicalMappingConflict("Duplicate canonical feedback issues for " + code);
    return source;
  }
  // Without a reviewed mapping, multiple plausible Issues remain ambiguous.
  if (candidates.length > 1) throw new CanonicalMappingConflict("Duplicate canonical feedback issues for " + code);
  return candidates[0] || null;
}

export async function syncCodeIssueMap(items, listIssues, createIssue, {allowMissing = false, onQuarantine = null} = {}) {
  if (!Array.isArray(items) || typeof listIssues !== "function" || typeof createIssue !== "function") {
    throw Error("Expected catalog and GitHub API callbacks");
  }
  const issues = await listIssues();
  if (!Array.isArray(issues)) throw Error("Expected GitHub Issues array");
  const seen = new Set();
  for (const item of items) {
    if (!CODE.test(item?.code || "") || seen.has(item.code)) throw Error("Invalid or duplicate published invite code");
    seen.add(item.code);
  }
  if (onQuarantine !== null && (allowMissing || typeof onQuarantine !== "function")) {
    throw Error("Quarantine is only supported for trusted production mapping");
  }
  const quarantined = new Set();
  // Preflight all explicit mappings before creating any feedback threads.
  // Report every broken reference in one deploy failure; never auto-rebind an
  // existing attribution to a different contributor or hide an API failure.
  if (!allowMissing) {
    const errors = [];
    for (const item of items) {
      if (!item?.feedbackIssueNumber) continue;
      try {
        resolveExistingIssue(item, issues);
      } catch (error) {
        if (onQuarantine && error instanceof CanonicalMappingConflict) {
          quarantined.add(item.code);
          onQuarantine({code:item.code, issueNumber:originalIssueNumber(item), reason:error.message});
        } else {
          errors.push(item.code + " (#" + item.feedbackIssueNumber + "): " + error.message);
        }
      }
    }
    if (errors.length) throw Error("Canonical Issue mapping preflight failed: " + errors.join("; "));
  }
  const map = {};
  for (const item of items) {
    if (quarantined.has(item.code)) continue;
    if (!CODE.test(item?.code || "") || Object.hasOwn(map, item.code)) {
      throw Error("Invalid or duplicate published invite code");
    }
    let existing;
    try {
      existing = resolveExistingIssue(item, issues);
    } catch (error) {
      // PR validation uses a read-only partial GitHub Issue view. It must never
      // create Issues or require the production map before the trusted deploy.
      if (allowMissing && error.message.startsWith("Explicit code Issue mapping not found")) continue;
      if (onQuarantine && error instanceof CanonicalMappingConflict) {
        onQuarantine({code:item.code, issueNumber:originalIssueNumber(item), reason:error.message});
        continue;
      }
      throw error;
    }
    if (!existing && allowMissing) continue;
    if (!existing) {
      const created = await createIssue({
        title: "[Code] " + item.code + " — community feedback",
        body: canonicalThreadBody(item)
      });
      if (!Number.isSafeInteger(created?.number) || created.number <= 0 ||
          issueCode(created) !== item.code) {
        throw Error("Could not verify GitHub issue created for " + item.code);
      }
      issues.push(created);
      existing = created;
    }
    map[item.code] = existing.number;
  }
  return map;
}

export function validIssueMap(map, entries) {
  if (!map || typeof map !== "object" || Array.isArray(map)) return false;
  return Object.keys(map).length === entries.length &&
    entries.every(entry => Number.isSafeInteger(map[entry.code]) && map[entry.code] > 0);
}
