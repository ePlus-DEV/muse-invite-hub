/* Shared Telegram HTML escaping and canonical URL helpers. */
export const SITE = "https://muse.eplus.dev";

export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function codeUrl(code) {
  return SITE + "/codes/" + encodeURIComponent(code) + "/";
}

export function safeHref(url) {
  return typeof url === "string" && /^https:\/\//i.test(url) ? escapeHtml(url) : null;
}

export function link(url, label) {
  const href = safeHref(url);
  return href ? '<a href="' + href + '">' + escapeHtml(label) + "</a>" : escapeHtml(label);
}

export function formatResourceLink(url, fallbackLabel) {
  const issueMatch = /^https:\/\/github\.com\/ePlus-DEV\/muse-invite-hub\/issues\/([1-9]\d*)$/.exec(url || "");
  if (issueMatch) return link(url, "Issue #" + issueMatch[1]);
  return link(url, fallbackLabel || url);
}
