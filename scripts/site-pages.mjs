import { buildDirectory, dataBlock } from "./directory-bundle.mjs";
import { aggregate, writeContributors } from "./contributors.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { validateCatalog } from "./validate.mjs";
import { displayQuota } from "./invite-quota-policy.mjs";
import { parsePublicSource } from "./source-platform.mjs";
import { renderPageSkeleton } from "./page-skeleton.mjs";
import { renderSiteHeader, renderAppearanceDialog } from "./site-navigation.mjs";
import { renderContributionDialog } from "./contribution-dialog.mjs";

export const SITE_ORIGIN = "https://muse.eplus.dev";
export const DETAIL_PATH = "codes";
export const PAGE_SIZE = 12;
// Documented pre-tracking quota revisions; not clicks and not Muse-confirmed redemptions.
const quotaHistory = JSON.parse(readFileSync(new URL("../data/quota-update-baseline.json", import.meta.url),"utf8"));

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}
export function codePath(code) {
  if (typeof code !== "string" || !/^[A-Z0-9]{6}$/.test(code)) {
    throw Error("Invalid public invite code path");
  }
  return "/codes/" + encodeURIComponent(code) + "/";
}
export function canIndexDetail(item) {
  // Index every valid, published invite detail page without implying redemption.
  // Only validated catalog entries reach the production detail generator.
  return typeof item?.code === "string" && /^[A-Z0-9]{6}$/.test(item.code);
}
function dateText(value) {
  if (!value) return "Not reported";
  return new Date(value + "T00:00:00Z").toLocaleDateString("en-US",
    { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}
function jsonLd(data) {
  // Prevent a contributor-supplied string from closing its script element.
  return JSON.stringify(data).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}
function reportedSlots(item) {
  const q=displayQuota(item);
  return q.remaining===null?null:{
    remaining:q.remaining,capacity:q.capacity,used:q.used,
    date:q.reportedAt?dateText(q.reportedAt):null,basis:q.basis
  };
}
function detailDescription(item) {
  const owner = item.ownerConfirmed ? "The site owner confirms ownership of this code." :
    "Community-shared listing; redemption has not been verified.";
  const quota = reportedSlots(item);
  const slots = quota?.basis === "default"
    ? " Site policy displays 30 of 30 invites by default, but no owner availability has been reported or verified."
    : quota
      ? " " + quota.remaining + " of " + quota.capacity +
        (quota.basis==="reported-remaining" ? " maximum" : "")+
        " invites remained in an owner report dated " + quota.date + " (not live)."
      : " Remaining invite availability is unknown because the report is incomplete.";
  return "Explore Muse invite code " + item.code + ". " + owner + slots;
}
// The homepage is the single trusted source of the dated Meta-backed market list.
// Reuse its static accessible disclosure on each generated detail; no duplicate
// geography data or client-side network dependency. The flags stay relative.
export function renderDetailMarketAvailability() {
  const home = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const opener = '<section class="availability-section" id="availability"';
  const start = home.indexOf(opener);
  const end = home.indexOf("</section>", start);
  if (start < 0 || end < start) throw Error("Homepage availability disclosure missing");
  const html = home.slice(start, end + "</section>".length);
  const marketCodes=[...html.matchAll(/<li data-country="([A-Z]{2})">/g)].map(match=>match[1]);
  const declaredCount=Number(/class="availability-count">(\d+) supported markets/.exec(html)?.[1]);
  if (!Number.isSafeInteger(declaredCount) || declaredCount<1 ||
      marketCodes.length!==declaredCount || new Set(marketCodes).size!==marketCodes.length || !marketCodes.includes("EU")) {
    throw Error("Unexpected market list in homepage disclosure");
  }
  return html
    .replace('class="availability-section"', 'class="availability-section detail-market-section"')
    .replace('id="availability"', 'id="detail-availability"')
    .replace('aria-labelledby="availability-title"', 'aria-labelledby="detail-availability-title"')
    .replace('id="availability-title"', 'id="detail-availability-title"')
    .replaceAll('src="./assets/flags/', 'src="../../assets/flags/')
    .replace('href="./countries/"', 'href="../../countries/"');
}

function lifecycleRows(item,lifecycle){
  const entry=lifecycle?.codes?.[item.code];
  if(entry?.id!==item.id||entry.addedAt!==item.addedAt)
    return '<div><dt>Listed</dt><dd><span tabindex="0" data-tooltip="'+escapeHtml("Catalog listing date: "+dateText(item.addedAt)+". Exact time unavailable.")+'">'+escapeHtml(dateText(item.addedAt))+'</span></dd></div>';
  const rows=[];
  if(!entry.submittedAt&&!entry.integratedAt&&!entry.mergedAt)rows.push('<div><dt>Listed</dt><dd><span tabindex="0" data-tooltip="'+escapeHtml("Catalog listing date: "+dateText(item.addedAt)+". Exact time unavailable.")+'">'+escapeHtml(dateText(item.addedAt))+'</span></dd></div>');
  for(const [label,key] of [["Submitted","submittedAt"],["Approved","reviewedAt"],["Merged","mergedAt"],["Added to catalog","integratedAt"],["Published by","publishedAt"],["Updated","updatedAt"]]){
    if(key==="integratedAt"&&entry.mergedAt)continue;
    const value=entry[key];
    if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)||!Number.isFinite(Date.parse(value)))continue;
    const absolute=new Date(value).toISOString();
    rows.push('<div><dt>'+label+'</dt><dd><time datetime="'+escapeHtml(absolute)+'" data-lifecycle-time tabindex="0" data-tooltip="'+escapeHtml(absolute)+'">'+escapeHtml(absolute.replace("T"," ").replace(/\.\d{3}Z$/," UTC"))+'</time></dd></div>');
  }
  return rows.length?rows.join("")+'<div><dt>Time source</dt><dd>GitHub history. Published by is the earliest observed successful deployment, not necessarily the first publication.</dd></div>':
    '<div><dt>Listed</dt><dd><span tabindex="0" data-tooltip="'+escapeHtml("Catalog listing date: "+dateText(item.addedAt)+". Exact time unavailable.")+'">'+escapeHtml(dateText(item.addedAt))+'</span></dd></div>';
}
function detailHtml(item, { origin = SITE_ORIGIN, basePath = "/", preview = false, lifecycle = null } = {}) {
  const root = origin.replace(/\/+$/, "");
  const base = basePath.endsWith("/") ? basePath : basePath + "/";
  if (!/^\/(?:pr-preview\/pr-[0-9]+\/)?$/.test(base)) throw Error("Unsafe detail basePath");
  const path = codePath(item.code);
  const pageUrl = root + base.slice(0, -1) + path;
  const title = item.code + " Muse Invite Code | Muse Invite Hub";
  const description = detailDescription(item);
  const hasIndex = canIndexDetail(item) && !preview;
  const status = item.ownerConfirmed ? "Verified Owner" :
    item.status === "reported-working" ? "Reported working (community)" :
    item.status === "reported-not-working" ? "Reported not working" : "Unverified";
  const quota = reportedSlots(item);
  const exhausted = quota && quota.basis !== "default" && quota.remaining === 0;
  const unavailable = exhausted ? ' aria-disabled="true" data-tooltip="Reported exhausted: zero invites remained at the last report. Not a live Muse balance."' : '';
  const usage = quota
    ? '<strong class="detail-slots-number">' + escapeHtml(quota.remaining) +
      ' / ' + escapeHtml(quota.capacity) + '</strong><span class="detail-slots-caption">' +
      (exhausted ? 'Exhausted (reported) · Not live' : quota.basis==="default"
        ? 'Default 30-slot estimate · No owner report · Not live'
        : quota.basis==="reported-remaining"
          ? 'Remaining reported · 30 max, total unconfirmed · Not live'
          : 'Owner-reported remaining · Not live') + '</span>'
    : '<strong class="detail-slots-number">Not reported</strong><span class="detail-slots-caption">Incomplete quota report · Not live</span>';
  const baseUpdates = Number.isSafeInteger(quotaHistory[item.code]) && quotaHistory[item.code] > 0
    ? quotaHistory[item.code] : 0;
  const reviewedUpdates = Number.isSafeInteger(item.quotaUpdateCount) && item.quotaUpdateCount > 0
    ? item.quotaUpdateCount : 0;
  const totalUpdates = baseUpdates + reviewedUpdates;
  const updateLabel = totalUpdates > 0 ? totalUpdates + (totalUpdates === 1 ? " update" : " updates") : "—";
  const lastReported = quota?.date || "No report";
  const usedText = quota
    ? quota.used + (quota.basis==="default"
      ? " (default estimate, unconfirmed)"
      : quota.basis==="reported-remaining"
        ? " (calculated from 30-slot maximum)"
        : " (owner-reported)")
    : "Not reported";
  const social = parsePublicSource(item.sourceUrl);
  const platform = social?.platform || "GitHub";
  const handle = social ? social.handle : item.submittedBy;
  const author = social?.group ? "Group: " + social.handle :
    handle ? "@" + handle : social?.platform === "Facebook" ? "Source reference" : "Community contributor";
  const sourceUrl = social?.url || (handle ? "https://github.com/" + encodeURIComponent(handle) : null);
  const sourceLink = sourceUrl
    ? '<a href="' + escapeHtml(sourceUrl) + '" target="_blank" rel="noopener noreferrer">' +
      escapeHtml(platform + " · " + author) + ' <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i></a>'
    : escapeHtml(platform);
  const linkedIssue = Number.isSafeInteger(item.feedbackIssueNumber) && item.feedbackIssueNumber > 0
    ? item.feedbackIssueNumber : null;
  const feedbackUrl = new URL("https://github.com/ePlus-DEV/muse-invite-hub/issues" +
    (linkedIssue ? "/" + linkedIssue + "#issuecomment-new" : ""));
  const feedbackHref = (preview && !linkedIssue ? "data-preview-feedback " : "") +
    'href="' + escapeHtml(feedbackUrl.href) + '"';
  const feedbackUnavailable = exhausted ? 'role="link" tabindex="0" aria-disabled="true" data-tooltip="This invite code is reported as exhausted. Use Give feedback to report a correction."' : feedbackHref + ' target="_blank" rel="noopener noreferrer"';
  // Retain code-specific context, but avoid reprinting the generic verified-owner
  // disclaimer that is already represented by the badge and redemption metadata.
  const redundantOwnerNote = item.ownerConfirmed &&
    /owner.confirmed/i.test(item.note || "") &&
    /redeem|availability|independently/i.test(item.note || "");
  const notes = item.note && !redundantOwnerNote
    ? '<p class="detail-note">' + escapeHtml(item.note) + '</p>' : '';
  const redemptionLine = item.status === "reported-working" ?
    "Reported working (community; not Muse-verified)" :
    item.status === "reported-not-working" ?
    "Reported not working (community)" :
    "Not independently confirmed by Muse";
  const graph = [
    { "@context": "https://schema.org", "@type": "WebPage", "@id": pageUrl + "#webpage",
      url: pageUrl, name: title, description, isPartOf: { "@type": "WebSite", name: "Muse Invite Hub", url: root + "/" },
      inLanguage: "en" },
    { "@context": "https://schema.org", "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Muse Invite Hub", item: root + "/" },
        { "@type": "ListItem", position: 2, name: "Invite codes", item: root + "/#codes" },
        { "@type": "ListItem", position: 3, name: item.code, item: pageUrl }
      ] }
  ];
  const meta = preview
    ? '<meta name="robots" content="noindex,nofollow,noarchive">'
    : hasIndex
      ? '<meta name="robots" content="index,follow"><link rel="canonical" href="' + escapeHtml(pageUrl) + '">'
      : '<meta name="robots" content="noindex,follow"><link rel="canonical" href="' + escapeHtml(pageUrl) + '">';
  return '<!doctype html>\n<html lang="en">\n<head>\n' +
    '  <meta charset="utf-8">\n' +
    '  <meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    '  <meta name="theme-color" content="#f4f6f9">\n' +
    '  <script>(()=>{let theme;try{theme=localStorage.getItem("muse.theme.v1")}catch{}if(theme==="system")theme=window.matchMedia?.("(prefers-color-scheme: dark)").matches?"dark":"light";else if(theme!=="dark")theme="light";document.documentElement.setAttribute("data-theme",theme);let accent;try{accent=localStorage.getItem("muse.accent.v1")}catch{}document.documentElement.setAttribute("data-accent",["blue","violet","teal","rose","orange","indigo"].includes(accent)?accent:"blue");document.querySelector(\'meta[name="theme-color"]\')?.setAttribute("content",theme==="dark"?"#101827":"#f4f6f9")})()</script>\n' +
    '  <script>document.documentElement.classList.add("is-page-loading");window.setTimeout(() => document.documentElement.classList.remove("is-page-loading"), 9000);document.addEventListener("DOMContentLoaded", () => document.documentElement.classList.remove("is-page-loading"), { once: true });</script>\n' +
    '  <title>' + escapeHtml(title) + '</title>\n' +
    '  <meta name="description" content="' + escapeHtml(description) + '">\n' +
    '  ' + meta + '\n' +
    '  <meta property="og:type" content="website">\n' +
    '  <meta property="og:title" content="' + escapeHtml(title) + '">\n' +
    '  <meta property="og:description" content="' + escapeHtml(description) + '">\n' +
    '  <meta property="og:url" content="' + escapeHtml(pageUrl) + '">\n' +
    '  <meta property="og:image" content="' + root + base.slice(0, -1) + '/assets/social-preview.png">\n' +
    '  <meta name="twitter:card" content="summary_large_image">\n' +
    '  <link rel="icon" type="image/svg+xml" href="../../assets/favicon.svg">\n' +
    '  <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.2/css/all.min.css">\n' +
    '  <link rel="stylesheet" href="../../assets/styles.css">\n' +
    '  <!-- Google tag (gtag.js) -->\n' +
    '  <script async src="https://www.googletagmanager.com/gtag/js?id=G-N1MZ8YLNLJ"></script>\n' +
    '  <script>window.dataLayer = window.dataLayer || [];function gtag(){dataLayer.push(arguments);}gtag(\'js\', new Date());gtag(\'config\', \'G-N1MZ8YLNLJ\');</script>\n' +
    '  <script type="application/ld+json">' + jsonLd(graph) + '</script>\n' +
    '  <script src="../../assets/directory-features.js" defer></script>\n' +
    '  <script src="../../assets/site-ui.js" defer></script>\n' +
    '  <script src="../../assets/appearance.js" defer></script>\n' +
    '  <script src="../../assets/detail.js" defer></script>\n' +
    '</head>\n<body>\n' +
    '  <a class="skip-link" href="#detail-title">Skip to invite details</a>\n' +
    renderPageSkeleton("detail") + '\n' +
    renderSiteHeader({ prefix: "../../", current: "detail" }) + "\n" +
    renderAppearanceDialog() + "\n" +
    '  <main class="container detail-page">' +
    '    <nav class="detail-breadcrumb" aria-label="Breadcrumb"><a href="../../">Home</a><span aria-hidden="true">/</span>' +
    '      <a href="../../#codes">Invite codes</a><span aria-hidden="true">/</span><span aria-current="page">' + escapeHtml(item.code) + '</span></nav>' +
    '    <header class="detail-page-intro"><h1 id="detail-title">Invite code <span class="detail-title-code">' + escapeHtml(item.code) + '</span></h1>' +
    '      <p>A community-shared Muse invite code. Check reported availability and share your experience below.</p></header>' +
    '    <div class="detail-layout">' +
    '      <section class="detail-primary" aria-labelledby="detail-title">' +
    '        <div class="detail-code-panel detail-hero-unified">' +
    '          <div class="detail-code-heading"><span class="detail-status"' + (item.ownerConfirmed
    ? ' title="Ownership confirmed by ePlus.DEV; Muse redemption is not verified."'
    : '') + '>' + (item.ownerConfirmed ? '<i class="fa-solid fa-check" aria-hidden="true"></i> ' : '') + escapeHtml(status) + '</span>' +
    '            <button class="detail-save" id="detail-save" type="button" aria-pressed="false" aria-label="Save Muse invite code ' + escapeHtml(item.code) + '" hidden><i class="fa-regular fa-bookmark" aria-hidden="true"></i><span class="detail-save-label sr-only">Save code</span></button></div>' +
    '          <div class="detail-code-display"><p class="detail-code-text" id="detail-code">' + escapeHtml(item.code) + '</p>' +
    '            <button class="detail-copy-inline" type="button"' + unavailable + ' aria-label="Copy invite code ' + escapeHtml(item.code) + '" title="' + (exhausted ? 'Reported exhausted: zero invites remained at the last report. Not a live Muse balance.' : 'Copy invite code') + '"><i class="fa-regular fa-copy" aria-hidden="true"></i></button></div>' +
    (exhausted ? '<p class="detail-exhausted-notice"><i class="fa-solid fa-circle-exclamation" aria-hidden="true"></i> Exhausted: zero invites remained in the report dated ' + escapeHtml(quota.date) + '. This is not a live Muse balance. Browse the directory for another code.</p>' : '') +
    '          <div class="detail-action-row"><a class="button button-primary detail-open-invite" ' + (exhausted ? 'role="link" tabindex="0"' + unavailable : 'href="https://muse.ai/invite/' + encodeURIComponent(item.code) + '" target="_blank" rel="noopener noreferrer"') + ' aria-label="Open Muse invite link for code ' + escapeHtml(item.code) + '">Open invite <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i></a>' +
    '            <button class="button button-outlined" type="button" id="detail-copy"' + unavailable + '><i class="fa-regular fa-copy" aria-hidden="true"></i> <span class="detail-copy-label">Copy invite code</span></button></div>' +
    '          <div class="detail-stats" aria-label="Invite quota information">' +
    '            <div class="detail-stat"><i class="fa-solid fa-users" aria-hidden="true"></i><span class="detail-stat-body">' + usage + '</span></div>' +
    '            <div class="detail-stat"><i class="fa-regular fa-calendar" aria-hidden="true"></i><span class="detail-stat-body"><strong class="detail-stat-date">' + escapeHtml(lastReported) + '</strong><span class="detail-stat-label">Last reported</span></span></div>' +
    '            <div class="detail-stat"><i class="fa-solid fa-arrows-rotate" aria-hidden="true"></i><span class="detail-stat-body"><strong class="detail-stat-updates">' + escapeHtml(updateLabel) + '</strong><span class="detail-stat-label">' + (totalUpdates > 0 ? 'Quota updated' : 'No recorded updates') + '</span></span></div>' +
    '          </div>' + notes +
    '        </div>' +
    '        <details class="detail-instructions detail-mobile-fold" open><summary><i class="fa-solid fa-book-open" aria-hidden="true"></i><h2 id="how-to-redeem">How to use this code</h2><i class="fa-solid fa-chevron-down detail-fold-chevron" aria-hidden="true"></i></summary>' +
    '          <div class="detail-fold-body"><ol><li>Select <strong>Open invite</strong> above to visit Muse with this code.</li>' +
    '          <li>Follow Muse\'s instructions and check eligibility before redeeming.</li></ol></div>' +
    '        </details>' +
    '      </section>' +
    '      <aside class="detail-side" aria-label="Invite information">' +
    '        <details class="detail-info-card detail-listing detail-mobile-fold" open><summary><i class="fa-solid fa-circle-info" aria-hidden="true"></i><h2>Code details</h2><i class="fa-solid fa-chevron-down detail-fold-chevron" aria-hidden="true"></i></summary>' +
    '          <div class="detail-fold-body"><dl class="detail-meta"><div><dt>Contributor</dt><dd>' + escapeHtml(author) + '</dd></div>' +
    '            <div><dt>Source</dt><dd>' + sourceLink + '</dd></div>' +
    lifecycleRows(item,lifecycle) +
    '            <div><dt>Used invites</dt><dd>' + escapeHtml(usedText) + '</dd></div>' +
    '            <div><dt>Muse redemption</dt><dd>' + escapeHtml(redemptionLine) + '</dd></div></dl></div>' +
    '        </details><div class="detail-info-card detail-feedback"><h2>Does this code work?</h2><p>Share your experience to help the community keep listings accurate.</p>' +
    '          <div class="detail-feedback-actions"><a class="detail-quick-feedback" data-feedback-outcome="worked" ' + feedbackUnavailable + '><i class="fa-regular fa-thumbs-up" aria-hidden="true"></i> Worked for me</a>' +
    '            <a class="detail-quick-feedback" data-feedback-outcome="failed" ' + feedbackUnavailable + '><i class="fa-regular fa-thumbs-down" aria-hidden="true"></i> Didn\'t work</a></div>' +
    '          <a ' + feedbackHref + ' target="_blank" rel="noopener noreferrer"><i class="fa-regular fa-comment" aria-hidden="true"></i> Give feedback</a>' +
    (item.submittedBy && !item.sourceUrl ?
      '          <a class="detail-owner-count" data-feedback-outcome="count" ' + feedbackHref + ' target="_blank" rel="noopener noreferrer">Update owner count</a>' : '') +
    '        </div>' +
    '      </aside>' +
    renderDetailMarketAvailability() +
    '    </div><a class="detail-back" href="../../#codes"><i class="fa-solid fa-arrow-left" aria-hidden="true"></i> Back to all invite codes</a>' +
    '    <p class="detail-independent">Muse Invite Hub is independent and not affiliated with Muse or Meta.</p>' +
    '    <p id="detail-live" class="sr-only" role="status" aria-live="polite"></p>' +
    '  </main>\n' +
    renderContributionDialog("../../") + '\n' +
    '  <footer class="site-footer"><div class="container footer-inner">' +
    '    <div class="footer-main-row">' +
    '      <a class="footer-brand" href="../../"><span class="brand-icon brand-icon-small" aria-hidden="true"><img src="../../assets/favicon.svg" width="30" height="30" alt=""></span> Muse Invite Hub</a>' +
    '      <nav class="footer-links" aria-label="Footer navigation">' +
    '        <a href="../../countries/">Country map</a>' +
    '        <a href="https://muse.ai/" target="_blank" rel="noopener noreferrer">Official Muse <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i></a>' +
    '        <a href="https://github.com/ePlus-DEV/muse-invite-hub" target="_blank" rel="noopener noreferrer"><i class="fa-brands fa-github" aria-hidden="true"></i> GitHub</a>' +
    '        <a href="https://t.me/muse_invite_hub" target="_blank" rel="noopener noreferrer"><i class="fa-brands fa-telegram" aria-hidden="true"></i> Telegram channel</a>' +
    '        <a href="https://github.com/ePlus-DEV/muse-invite-hub/issues/new?template=share-code.yml" data-contribute-trigger aria-haspopup="dialog">Contribute <i class="fa-solid fa-plus" aria-hidden="true"></i></a>' +
    '      </nav></div><p class="footer-tagline">Small gestures. Bigger possibilities.</p></div>' +
    '    <div class="container footer-bottom"><span>© 2026 ePlus.DEV · Open source, community driven.</span>' +
    '      <span>Independent project · Not affiliated with Meta or Muse.</span></div></footer>' +
    '  <button class="back-to-top" id="back-to-top" type="button" aria-label="Back to top" title="Back to top" hidden><i class="fa-solid fa-arrow-up" aria-hidden="true"></i><span>Top</span></button>' +
    '\n</body>\n</html>\n';
}
export function renderDetailPage(item, options) {
  if (!item || !/^[A-Z0-9]{6}$/.test(item.code || "")) throw Error("Invalid detail entry");
  return detailHtml(item, options);
}
export function generateSitemap(items, origin = SITE_ORIGIN) {
  const base = origin.replace(/\/+$/, "");
  const paths = ["/", "/countries/", "/contributors/", ...items.filter(canIndexDetail).map(item => codePath(item.code))];
  const rows = paths.map(path => "  <url><loc>" + escapeHtml(base + path) + "</loc></url>").join("\n");
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + rows + '\n</urlset>\n';
}
export function generateSite(root, { origin = SITE_ORIGIN, basePath = "/", preview = false, downloadable = false, lifecycle = null, contributors = null } = {}) {
  const items = JSON.parse(readFileSync(join(root, "data/invites.json"), "utf8"));
  const errors = validateCatalog(items);
  if (errors.length) throw Error("Invalid catalog for static pages: " + errors.join("; "));
  const {manifest, byCode, generatedAt} = buildDirectory(root, items, lifecycle, preview, downloadable);
  const home = join(root, "index.html");
  if (existsSync(home)) {
    const html = readFileSync(home, "utf8");
    const links = manifest.first.slice(0, PAGE_SIZE).map(({code}) =>
      '<a href="./codes/' + code + '/">Invite code ' + code + '</a>').join(" · ");
    const loading = '<div class="loading-card">Loading community codes…</div>';
    const initial = links ? '<div class="loading-card">' + links + '</div>' : loading;
    writeFileSync(home, html.replace(loading, initial)
      .replace("</head>", () => dataBlock("directory-v1", manifest) + "\n</head>"));
  }
  let created = 0;
  for (const item of items) {
    const folder = join(root, DETAIL_PATH, item.code);
    mkdirSync(folder, { recursive: true });
    const row = byCode.get(item.code);
    const html = renderDetailPage({...item, feedbackIssueNumber:row.feedbackIssueNumber},
      { origin, basePath, preview, lifecycle });
    const {code, feedbackIssueNumber, feedback, baseline, quotaUpdateCount, sourceUrl} = row;
    writeFileSync(join(folder, "index.html"), html.replace("</head>", () =>
      dataBlock("invite-v1", {preview, code, feedbackIssueNumber, feedback, generatedAt, baseline, quotaUpdateCount, sourceUrl}) +
      "\n</head>"));
    created++;
  }
  writeContributors(root, contributors ?? {
    people:aggregate([],items,()=>null,[]), images:new Map(), updated:null, commitsAt:null
  }, preview);
  // Previews are never indexed; production sitemap includes every published code.
  if (!preview) writeFileSync(join(root, "sitemap.xml"), generateSitemap(items, origin));
  return { created, indexed: items.filter(canIndexDetail).length };
}
