(() => {
  "use strict";
  const features = window.MuseDirectoryFeatures;
  if (!features) throw Error("Missing directory helpers");
  // Must match MAX_INVITES_PER_CODE in scripts/invite-quota-policy.mjs.
  const MAX_INVITES_PER_CODE = 30;
  const STATUS = {
    "reported-working": { label: "Reported working", description: "A community member reported this code worked; not verified by Muse." },
    "unverified": { label: "Unverified", description: "Shared by the community; no confirmed redemption feedback." },
    "reported-not-working": { label: "Reported not working", description: "A community member reported a redemption problem." }
  };
  const grid = document.getElementById("code-grid");
  const searchInput = document.getElementById("code-search");
  const sortTrigger = document.getElementById("sort-trigger");
  const sortMenu = document.getElementById("sort-menu");
  const sortCurrent = document.getElementById("sort-current");
  const sortOptions = [...sortMenu.querySelectorAll(".sort-option")];
  let sortValue = "newest";
  const sourceFilters = [...document.querySelectorAll(".source-filter, .saved-filter")];
  const savedFilter = document.getElementById("saved-filter");
  const savedCount = document.getElementById("saved-count");
  let sourceFilter = "all";
  let availabilityFilter = "not-exhausted";
  const availabilityFilters = [...document.querySelectorAll(".availability-filter")];
  const resultCount = document.getElementById("result-count");
  const more = document.getElementById("directory-more");
  const moreButton = document.getElementById("load-more-codes");
  const empty = document.getElementById("empty-state");
  const announcer = document.getElementById("live-message");
  const DEFAULT_PAGE_SIZE = 12;
  const PAGE_SIZES = [12, 24, 48, 96];
  const validPageSize = value => PAGE_SIZES.find(size => value === size || value === String(size)) ?? DEFAULT_PAGE_SIZE;
  let pageSize = DEFAULT_PAGE_SIZE;
  let displayLimit = pageSize;
  let directory = null;
  let revision = 0;
  let codes = [];
  let loadFailed = false;
  let codeIssueMap = {};
  let issueMapLoaded = false;
  let feedbackCounts = null;
  let quotaUpdateBaselines = {};
  const pending = new Map();

  // One request per content hash, even while typing, scrolling or switching views.
  function readPart(hash) {
    if (!pending.has(hash)) {
      const request = (async () => {
        if (!/^[a-f0-9]{24}$/.test(hash)) throw Error("Invalid directory hash");
        const response = await fetch("./data/directory/" + hash + ".json", {
          cache:"force-cache", signal:AbortSignal.timeout(7500)
        });
        if (!response.ok) throw Error("Directory HTTP " + response.status);
        const rows = await response.json();
        if (!Array.isArray(rows)) throw Error("Invalid directory data");
        return rows;
      })();
      pending.set(hash, request);
      request.catch(() => pending.delete(hash));
    }
    return pending.get(hash);
  }

  function prepareRows(rows) {
    for (const item of rows) {
      if (!/^[A-Z0-9]{6}$/.test(item.code)) throw Error("Invalid directory code");
      item.status ??= "unverified";
      if (item.baseline) quotaUpdateBaselines[item.code] = item.baseline;
      if (item.feedback) (feedbackCounts ??= {})[item.code] = item.feedback;
      if (item.feedbackIssueNumber) codeIssueMap[item.code] = item.feedbackIssueNumber;
    }
    return rows;
  }

  async function loadRange(snapshot, start, end) {
    const parts = snapshot.chunks.filter(part =>
      part.end > start && part.start < end && !snapshot.rows[part.start]);
    await Promise.all(parts.map(async part => {
      const rows = await readPart(part.hash);
      if (directory !== snapshot) return;
      if (rows.length !== part.end - part.start) throw Error("Incomplete directory page");
      prepareRows(rows).forEach((item, i) => { snapshot.rows[part.start + i] = item; });
    }));
  }

  // A deploy may retire an older content hash. Recover once via the legacy feed.
  async function recover(snapshot) {
    if (directory !== snapshot) return;
    grid.setAttribute("aria-busy","true");
    directory = null;
    revision++;
    // Hosted previews receive their final maps from Pages. Keep successful
    // responses while recovering a missing shard, including an empty map.
    if (!isHostedPreview()) {
      codeIssueMap = {};
      issueMapLoaded = false;
      feedbackCounts = null;
    }
    quotaUpdateBaselines = {};
    await initializeLegacy();
  }

  function isHostedPreview() {
    return Boolean(document.querySelector?.('base[href^="/pr-preview/pr-"]'));
  }

  function feedbackIssue(code, outcome = "other") {
    const item = directory || codeIssueMap[code] ? null : codes.find(entry => entry.code === code);
    const number = features.issueNumberFor(codeIssueMap, code) ??
      (Number.isSafeInteger(item?.feedbackIssueNumber) ? item.feedbackIssueNumber : null);
    return features.quickFeedbackUrl(code, outcome, number);
  }
  function prepareFeedback(event, item, outcome) {
    const number = features.issueNumberFor(codeIssueMap, item.code) ??
      (Number.isSafeInteger(item.feedbackIssueNumber) ? item.feedbackIssueNumber : null);
    if (features.openFeedbackDialog(item.code, outcome, number, event.currentTarget)) {
      event.preventDefault(); // Keep plain GitHub links as no-JS fallbacks.
    }
  }
  function readSavedCodes() {
    try {
      return new Set(features.parseSaved(window.localStorage.getItem(features.STORAGE_KEY)));
    } catch {
      // Private browsing and blocked storage should not break the directory.
      return new Set();
    }
  }
  let savedCodes = readSavedCodes();

  function readCopiedCodes() {
    try {
      return new Set(features.parseCopied(window.localStorage.getItem(features.COPIED_STORAGE_KEY)));
    } catch {
      return new Set();
    }
  }
  let copiedCodes = readCopiedCodes();

  function updateCopiedCard(card) {
    const code = card.dataset.code;
    const copied = copiedCodes.has(code);
    card.classList.toggle("code-card-copied", copied);
    const button = card.querySelector(".card-copy");
    if (!button || button.getAttribute("aria-disabled") === "true") return;
    button.dataset.copied = String(copied);
    button.dataset.tooltip = copied
      ? "Copied on this device. Click to copy again; this does not confirm Muse redemption."
      : "Copy this code. Copying does not redeem it in Muse.";
    button.setAttribute("aria-label",
      (copied ? "Copy again Muse invite code " : "Copy Muse invite code ") + code);
    const label = copied ? " Copied" : " Copy code";
    button.replaceChildren(icon(copied ? "fa-solid fa-check" : "fa-regular fa-copy"),
      document.createTextNode(label));
  }
  function syncCopiedCards() {
    grid.querySelectorAll(".code-card").forEach(updateCopiedCard);
  }

  function updateSaveButton(button) {
    const code = button.dataset.code;
    const saved = savedCodes.has(code);
    button.setAttribute("aria-pressed", String(saved));
    button.setAttribute("aria-label",
      (saved ? "Remove saved Muse invite code " : "Save Muse invite code ") + code);
    button.dataset.tooltip = saved ?
      "Remove this bookmark from this browser." :
      "Save this code on this device. No login or cloud sync.";
    features.enableTooltips()?.refresh();
    button.replaceChildren(icon(saved ? "fa-solid fa-bookmark" : "fa-regular fa-bookmark"));
  }
  function syncSavedUi() {
    const snapshot = directory;
    if (snapshot && savedCodes.size && !snapshot.members) {
      readPart(snapshot.membership).then(values => {
        if (snapshot !== directory) return;
        const members = new Set(values);
        if (members.size !== snapshot.total || members.size !== values.length) return;
        snapshot.members = members;
        syncSavedUi();
      }).catch(() => { /* The saved filter still resolves against the full index. */ });
    }
    if (snapshot && savedCodes.size && !snapshot.members) {
      savedCount.textContent = "—";
    } else {
      savedCount.textContent = String(snapshot ?
        [...savedCodes].filter(code => snapshot.members.has(code)).length :
        codes.filter(item => savedCodes.has(item.code)).length);
    }
    grid.querySelectorAll(".card-save").forEach(updateSaveButton);
  }
  function toggleSaved(code) {
    if (savedCodes.has(code)) savedCodes.delete(code);
    else if (savedCodes.size < features.MAX_SAVED) savedCodes.add(code);
    else {
      announcer.textContent = "Saved code limit reached.";
      return;
    }
    let persisted = true;
    try {
      window.localStorage.setItem(features.STORAGE_KEY, JSON.stringify([...savedCodes]));
    } catch {
      persisted = false;
    }
    syncSavedUi();
    if (sourceFilter === "saved") {
      render(true);
      savedFilter.focus();
    }
    announcer.textContent = code + (savedCodes.has(code) ?
      " saved on this device." : " removed from saved codes.") +
      (persisted ? "" : " Storage is unavailable; changes last only for this tab.");
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function icon(className) {
    const node = el("i", className);
    node.setAttribute("aria-hidden", "true");
    return node;
  }
  function formatDate(date) {
    if (!date) return "Date unknown";
    const parsed = new Date(date + "T00:00:00Z");
    if (Number.isNaN(parsed.getTime())) return "Date unknown";
    return parsed.toLocaleDateString("en-US", {
      year: "numeric", month: "short", day: "numeric", timeZone: "UTC"
    });
  }
  function reportedRemaining(item) {
    if (!item) return null;
    const projection=item.quotaDisplay;
    if (projection && Number.isSafeInteger(projection.capacity) &&
        projection.capacity>=1 && projection.capacity<=MAX_INVITES_PER_CODE &&
        Number.isSafeInteger(projection.remaining) &&
        projection.remaining>=0 && projection.remaining<=projection.capacity &&
        ["default","reported","reported-remaining"].includes(projection.basis)) {
      return {
        remaining:projection.remaining,total:projection.capacity,
        used:projection.capacity-projection.remaining,
        date:projection.reportedAt?formatDate(projection.reportedAt):null,
        basis:projection.basis
      };
    }
    // Non-built legacy JSON receives the same 30-slot display fallback.
    // Never turn a corrupt dated report into a default balance.
    if (typeof item.usageReportedAt !== "string") {
      if (["reportedRemaining","reportedCapacity","reportedUses"].some(key=>
          item[key]!==undefined)) return null;
      return {remaining:MAX_INVITES_PER_CODE,total:MAX_INVITES_PER_CODE,
        used:0,date:null,basis:"default"};
    }
    const date=formatDate(item.usageReportedAt);
    if (Number.isSafeInteger(item.reportedRemaining) &&
        item.reportedRemaining>=0 && item.reportedRemaining<=MAX_INVITES_PER_CODE &&
        item.reportedCapacity===undefined && item.reportedUses===undefined) {
      return {remaining:item.reportedRemaining,total:MAX_INVITES_PER_CODE,
        used:MAX_INVITES_PER_CODE-item.reportedRemaining,date,basis:"reported-remaining"};
    }
    if (!Number.isSafeInteger(item.reportedCapacity) ||
        !Number.isSafeInteger(item.reportedUses) ||
        item.reportedCapacity<1 || item.reportedCapacity>MAX_INVITES_PER_CODE ||
        item.reportedUses<0 || item.reportedUses>item.reportedCapacity) return null;
    return {remaining:item.reportedCapacity-item.reportedUses,
      total:item.reportedCapacity,used:item.reportedUses,date,basis:"reported"};
  }
  const statAnimations = new WeakMap();
  function setStat(id, value, format = n => Math.round(n).toLocaleString("en-US")) {
    const target = document.getElementById(id);
    if (!target) return;
    const previous = statAnimations.get(target);
    if (previous && previous.end === value && typeof value === "number") return;
    if (previous) {
      cancelAnimationFrame(previous.frame);
      previous.observer?.disconnect();
    }
    if (typeof value !== "number" || !Number.isFinite(value)) {
      statAnimations.delete(target);
      target.textContent = value;
      return;
    }
    const state = {end: value, current: previous?.current ?? 0, frame: 0};
    statAnimations.set(target, state);
    target.style.fontVariantNumeric = "tabular-nums";
    const finish = () => {
      state.current = value;
      target.textContent = format(value);
    };
    const start = () => {
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return finish();
      const from = state.current;
      let started;
      const tick = time => {
        if (statAnimations.get(target) !== state) return;
        started ??= time;
        const progress = Math.min(1, (time - started) / 1600);
        state.current = from + (value - from) * (1 - Math.pow(1 - progress, 3));
        target.textContent = format(state.current);
        if (progress < 1) state.frame = requestAnimationFrame(tick);
        else finish();
      };
      state.frame = requestAnimationFrame(tick);
    };
    finish();
    state.current = previous?.current ?? 0;
    if ("IntersectionObserver" in window && !previous) {
      state.observer = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        state.observer.disconnect();
        if (statAnimations.get(target) === state) start();
      });
      state.observer.observe(target);
    } else start();
  }
  function updateStats() {
    if (loadFailed) {
      ["stat-total", "stat-contributors", "stat-weekly", "stat-tokens"].forEach(id => setStat(id, "—"));
      setStat("stat-token-context", "Token estimates unavailable because the directory could not load.");
      return;
    }
    const contributors = new Set(codes.map(c => {
      const origin = sourceInfo(c);
      return origin.handle ? origin.platform.toLowerCase() + ":" + origin.handle.toLowerCase() : null;
    }).filter(Boolean));
    setStat("stat-total", directory?.total ?? codes.length);
    setStat("stat-contributors", directory?.contributors ?? contributors.size);
    const potential = directory?.potential ?? features.tokenPotential(codes);
    const now = Date.now();
    const today = new Date(now).toISOString().slice(0, 10);
    const firstDay = new Date(now - 6 * 86400000).toISOString().slice(0, 10);
    if (directory) setStat("stat-weekly", Object.entries(directory.days)
      .reduce((sum,[day,n]) => sum + (day >= firstDay && day <= today ? n : 0), 0));
    else setStat("stat-weekly", codes.filter(({ addedAt }) => addedAt >= firstDay && addedAt <= today).length);
    setStat("stat-tokens", potential.reportedCodes ? potential.potentialBillions : "—",
      n => potential.potentialBillions >= 1000 ? (n / 1000).toFixed(2) + "T" : Math.round(n).toLocaleString("en-US") + "B");
    setStat("stat-token-context", potential.reportedCodes ?
      potential.remainingUses.toLocaleString("en-US") + " reported remaining uses across " +
      potential.reportedCodes.toLocaleString("en-US") + " codes; " +
      potential.unknownCodes.toLocaleString("en-US") +
      " codes have no owner-reported availability. The 30/30 default shown on cards is a policy estimate, not a validated balance. This is potential, not earned tokens." :
      "No codes have reported remaining invite uses. Token potential is unknown.");
  }
  function fallbackCopy(value) {
    const input = el("textarea");
    input.value = value;
    input.readOnly = true;
    input.style.position = "fixed";
    input.style.left = "-9999px";
    document.body.append(input);
    input.select();
    const copied = document.execCommand("copy");
    input.remove();
    return copied;
  }
  async function copyCode(value, button, isCurrent = () => true) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(value);
      } else if (!fallbackCopy(value)) {
        throw Error("Copy failed");
      }
      let stored = null;
      try {
        stored = features.rememberCopiedCode(window.localStorage, value);
      } catch { /* Disabled storage should not undo a successful clipboard copy. */ }
      if (stored) copiedCodes = new Set(stored);
      else copiedCodes.add(value);
      // One-shot marker for the GSAP copy pulse: set only here, after a
      // resolved clipboard write/fallback, never on cross-tab re-sync.
      button.dataset.copyConfirmed = "true";
      window.dispatchEvent?.(new CustomEvent("muse:code-copied"));
      syncCopiedCards();
      if (isCurrent()) button.replaceChildren(icon("fa-solid fa-check"), document.createTextNode(" Copied!"));
      announcer.textContent = "Copied " + value + " on this device. This does not confirm Muse redemption.";
    } catch {
      if (isCurrent()) button.replaceChildren(icon("fa-solid fa-xmark"), document.createTextNode(" Copy failed"));
      announcer.textContent = "Unable to copy automatically. Open details to select the code.";
    }
    window.setTimeout(() => {
      // The pulse normally consumes the marker immediately; clear it here
      // too so it never lingers when GSAP is absent or motion is reduced.
      delete button.dataset.copyConfirmed;
      if (button.isConnected && isCurrent()) {
        const card = button.closest(".code-card");
        if (card) updateCopiedCard(card);
      }
    }, 2200);
  }
  function socialSource(value) {
    if (typeof value !== "string") return null;
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.username || url.password) return null;
      const host = url.hostname.toLowerCase(), path = url.pathname;
      const facebookHost = ["facebook.com","www.facebook.com","m.facebook.com","mbasic.facebook.com","web.facebook.com","fb.com","www.fb.com","fb.watch"].includes(host);
      if (!facebookHost && (url.search || url.hash)) return null;
      let found, platform, key, iconName, group = false;
      if (["threads.com", "www.threads.com"].includes(host)) {
        found = /^\/@([A-Za-z0-9_.]{1,30})(?:\/post\/[A-Za-z0-9_-]+)?\/?$/.exec(path);
        [platform,key,iconName] = ["Threads","threads","fa-brands fa-threads"];
      } else if (["x.com","www.x.com","twitter.com","www.twitter.com"].includes(host)) {
        found = /^\/([A-Za-z0-9_]{1,15})(?:\/status\/[0-9]{5,25})?\/?$/.exec(path);
        if (found && ["i","home","search","explore","intent","share","settings","messages"].includes(found[1].toLowerCase())) return null;
        [platform,key,iconName] = ["X (Twitter)","x","fa-brands fa-x-twitter"];
      } else if (["t.me","www.t.me"].includes(host)) {
        found = /^\/([A-Za-z][A-Za-z0-9_]{4,31})(?:\/[1-9][0-9]{0,18})?\/?$/.exec(path);
        if (found && ["share","joinchat","login","addstickers","proxy","socks","addemoji"].includes(found[1].toLowerCase())) return null;
        [platform,key,iconName] = ["Telegram","telegram","fa-brands fa-telegram"];
      } else if (facebookHost) {
        if (url.username || url.password || url.port || /^(?:\/(?:l\.php|flx\/warn|login(?:\.php)?|checkpoint)(?:\/|$))/i.test(path) || [...url.searchParams.keys()].some(key => /^(?:access_token|token|auth|auth_token|session|session_id|password|code|signed_request)$/i.test(key))) return null;
        found = /^\/groups\/([A-Za-z0-9][A-Za-z0-9._-]{0,79})(?:\/(?:posts|permalink)\/[^/]+)?\/?$/.exec(path);
        group = Boolean(found);
        if (!group) {
          found = /^\/([A-Za-z0-9.]{2,50})\/posts\/[A-Za-z0-9_-]{4,120}\/?$/.exec(path);
          if (!["facebook.com","www.facebook.com","m.facebook.com"].includes(host) || url.search || url.hash ||
              (found && ["share","groups","watch","reel","reels","events","marketplace","people","pages","profile.php","permalink.php","photo.php","story.php","login"].includes(found[1].toLowerCase()))) found = null;
        }
        [platform,key,iconName] = ["Facebook","facebook","fa-brands fa-facebook-f"];
        if (!found) return {platform,key,handle:null,url:url.href,icon:iconName,group:false};
      }
      return found ? {platform,key,handle:found[1],url:url.href,icon:iconName,group} : null;
    } catch { return null; }
  }
  function sourceInfo(item) {
    return socialSource(item.sourceUrl) || {
      platform: "GitHub", key: "github", handle: item.submittedBy || null,
      url: item.submittedBy ? "https://github.com/" + encodeURIComponent(item.submittedBy) : null,
      icon: "fa-brands fa-github"
    };
  }
  function createCard(item) {
    const status = STATUS[item.status] || STATUS.unverified;
    const exhausted = features.isReportedExhausted(item);
    const featured = item.featured === true && !exhausted;
    const ownerConfirmed = item.ownerConfirmed === true;
    const card = el("article", featured ? "code-card code-card-featured" : "code-card");
    card.dataset.code = item.code;
    if (exhausted) card.classList.add("code-card-exhausted");
    const head = el("div", "card-topline");
    const name = el("h3", "code-value");
    const codeLink = el("a", "code-link", item.code);
    codeLink.href = "./codes/" + encodeURIComponent(item.code) + "/";
    codeLink.setAttribute("aria-label", "Details for Muse invite code " + item.code);
    name.append(codeLink);
    const badge = el("span", "status-badge " +
      (ownerConfirmed ? "status-owner-verified" :
        featured ? "status-featured" : "status-" + item.status),
      ownerConfirmed ? "Verified Owner" : featured ? "Featured" : status.label);
    badge.title = ownerConfirmed
      ? "Owner-confirmed by ePlus.DEV. Muse redemption has not been independently confirmed."
      : status.description;
    if (ownerConfirmed) badge.prepend(icon("fa-solid fa-circle-check"));
    // Every card uses exactly the same hierarchy: status, code, source, facts, actions.
    // A verified owner is not proof that Muse accepts the invite.
    const statusRow = el("div", "card-status-row");
    const headActions = el("div", "card-head-actions");
    const saveButton = el("button", "card-save");
    saveButton.type = "button";
    saveButton.dataset.code = item.code;
    updateSaveButton(saveButton);
    saveButton.addEventListener("click", () => toggleSaved(item.code));
    headActions.append(saveButton);
    statusRow.append(badge, headActions);
    head.append(name);
    const contributor = el("div", "card-contributor");
    const source = sourceInfo(item);
    const sourceTag = el("span", "card-source" + (source.key === "github" ? "" : " card-source-" + source.key));
    sourceTag.append(icon(source.icon), document.createTextNode(" " + source.platform));
    contributor.append(sourceTag);
    if (source.url) {
      const author = el("a", "card-author", source.handle ? (source.group ? "Group: " : "@") + source.handle : "Source reference");
      author.href = source.url;
      author.rel = "noopener noreferrer";
      author.target = "_blank";
      author.setAttribute("aria-label", !source.handle ? "View source reference" : source.group
        ? "View Facebook group post in " + source.handle
        : "View " + source.platform + " profile of " + source.handle);
      author.title = !source.handle ? source.platform + " source reference" : source.group
        ? "Facebook group post: " + source.handle
        : source.platform + " source: " + source.handle;
      contributor.append(author);
    } else {
      contributor.append(el("span", "card-author", "Community contributor"));
    }
    const info = el("div", "card-facts");
    const remaining = reportedRemaining(item);
    const amount = el("p", "card-availability");
    const availability = exhausted ? "0 remaining · Exhausted (reported)" : remaining
      ? remaining.remaining.toLocaleString("en-US") +
          (remaining.total === null ? "" : " / " + remaining.total.toLocaleString("en-US")) +
          (remaining.basis==="default"
            ? " remaining · default (unconfirmed)"
            : remaining.basis==="reported-remaining"
              ? " remaining · reported (30 max)"
              : " remaining · reported")
      : "Not reported";
    amount.title = remaining
      ? remaining.basis==="default"
        ? "Policy default: 30/30 displayed, 0 used estimated. No owner report; actual availability is unknown."
        : "Community count reported " + remaining.date + "; " + remaining.used +
          (remaining.basis==="reported-remaining" ? " used estimated against 30 max." : " used reported.") +
          " Not live Muse availability."
      : "An incomplete or invalid report has not been published as a balance.";
    amount.setAttribute("aria-label", "Availability: " + availability +
      (remaining?.date ? ", as of " + remaining.date + ", not live" :
        ", not an owner-verified balance"));
    amount.append(icon("fa-solid fa-chart-simple"));
    amount.append(document.createTextNode(" Availability: " + availability));
    info.append(amount);
    if (remaining?.date && remaining.basis === "reported") {
      const meter = el("progress", "invite-meter");
      meter.max = remaining.total;
      meter.value = remaining.remaining;
      meter.setAttribute("aria-hidden", "true");
      info.append(meter);
    }
    const date = el("p", "card-date");
    date.append(icon("fa-regular fa-clock"));
    const line = el("span", "card-date-text");
    const listing = features.listingTime(item);
    function appendTime(label,value,compact=false) {
      const time=el("time");
      time.setAttribute("datetime",value);
      time.dataset.lifecycleTime="";
      if(compact)time.dataset.compact="true";
      const formatted=features.lifecycleTime(value,Date.now(),compact);
      time.dataset.lifecycleLabel=label+" ";
      time.textContent=time.dataset.lifecycleLabel+formatted.text;
      time.dataset.tooltip=formatted.title;
      time.tabIndex=0;
      time.setAttribute("aria-label",time.dataset.lifecycleLabel+formatted.text+" — "+formatted.title);
      line.append(time);
    }
    if(listing) {
      appendTime(" "+listing.label,listing.value);
      const updated=item.lifecycle?.updatedAt;
      if(features.validInstant(updated)&&updated>listing.value)appendTime(" · Updated",updated,true);
    } else {
      const listed=el("span");
      const listedDate=formatDate(item.addedAt);
      listed.textContent=" Listed: "+listedDate;
      listed.dataset.tooltip="Catalog listing date: "+listedDate+". Exact time unavailable.";
      listed.tabIndex=0;
      line.append(listed);
    }
    date.append(line);
    info.append(date);
    const actions = el("div", "card-actions");
    const copy = el("button", "card-copy");
    copy.type = "button";
    copy.dataset.tooltip = "Copy this code. Copying does not redeem it in Muse.";
    copy.setAttribute("aria-label", "Copy Muse invite code " + item.code);
    copy.append(icon("fa-regular fa-copy"), document.createTextNode(" Copy code"));
    if (!exhausted) copy.addEventListener("click", () => copyCode(item.code, copy));
    const openInvite = el("a", "card-open-invite");
    openInvite.href = features.museInviteUrl(item.code);
    openInvite.target = "_blank";
    openInvite.rel = "noopener noreferrer";
    openInvite.dataset.tooltip = "Open the code-specific Muse link. Only Muse can confirm redemption.";
    openInvite.setAttribute("aria-label", "Open Muse invite link for code " + item.code);
    openInvite.append(icon("fa-solid fa-arrow-up-right-from-square"), document.createTextNode(" Open invite"));
    const primaryActions = el("div", "card-primary-actions");
    if (exhausted) {
      openInvite.removeAttribute("href");
      openInvite.setAttribute("role", "link");
      openInvite.tabIndex = 0;
      for (const action of [copy, openInvite]) {
        action.setAttribute("aria-disabled", "true");
        action.dataset.tooltip = "Reported exhausted: zero invites remained at the last report. Not a live Muse balance.";
        action.title = action.dataset.tooltip;
      }
    }
    primaryActions.append(copy, openInvite);
    const subActions = el("div", "card-subactions");
    const details = el("a", "card-utility-link card-detail-link");
    details.dataset.tooltip = "See the source, report date and details for this code.";
    details.setAttribute("aria-label", "View details for Muse invite code " + item.code);
    details.href = "./codes/" + encodeURIComponent(item.code) + "/";
    details.append(icon("fa-solid fa-circle-info"));
    const report = el("a", "card-utility-link card-feedback-link");
    report.setAttribute("aria-label", "Give feedback on Muse invite code " + item.code);
    report.append(icon("fa-regular fa-comment-dots"));
    report.dataset.tooltip = "Comment on this code's existing GitHub Issue. New feedback reopens it for review.";
    report.href = feedbackIssue(item.code);
    report.addEventListener("click", event => prepareFeedback(event, item, "other"));
    report.target = "_blank";
    report.rel = "noopener noreferrer";
    subActions.append(details, report);
    if (item.submittedBy && !item.sourceUrl) {
      const countLink = el("a", "card-utility-link card-count-link");
      countLink.setAttribute("aria-label", "Update owner invite count for code " + item.code);
      countLink.append(icon("fa-solid fa-arrow-rotate-right"));
      // Show only documented, accepted quota revisions; not visits or click counts.
      // Documented pre-tracking revisions are in a trusted sidecar so the
      // public preview catalog remains compatible with main's schema.
      // Future approved revisions are counted separately in the record.
      const tracked = Number.isSafeInteger(item.quotaUpdateCount) &&
        item.quotaUpdateCount > 0 ? item.quotaUpdateCount : 0;
      const baseline = Number.isSafeInteger(quotaUpdateBaselines[item.code]) &&
        quotaUpdateBaselines[item.code] > 0 ? quotaUpdateBaselines[item.code] : 0;
      const updates = tracked + baseline;
      if (Number.isSafeInteger(updates) && updates > 0) {
        const counter = el("span", "card-count-updates", updates > 99 ? "99+" : String(updates));
        counter.setAttribute("aria-hidden", "true");
        countLink.append(counter);
        countLink.setAttribute("aria-label", "Update owner invite count for code " +
          item.code + " — " + updates + " recorded quota " +
          (updates === 1 ? "update" : "updates"));
      }
      countLink.href = feedbackIssue(item.code, "count");
      countLink.target = "_blank";
      countLink.rel = "noopener noreferrer";
      countLink.dataset.tooltip = "For the original GitHub owner: report a dated quota snapshot on the same Issue." +
        (Number.isSafeInteger(updates) && updates > 0
          ? " " + updates + " accepted quota " + (updates === 1 ? "update" : "updates") +
            " recorded since the first report."
          : " No accepted quota revisions are recorded yet.");
      countLink.addEventListener("click", event => prepareFeedback(event, item, "count"));
      subActions.append(countLink);
    }
    const quickFeedback = el("div", "card-feedback-actions");
    quickFeedback.setAttribute("role", "group");
    quickFeedback.setAttribute("aria-label", "Report invite code experience");
    for (const [outcome, text, iconName] of [
      ["worked", "Worked for me", "fa-regular fa-thumbs-up"],
      ["failed", "Didn't work", "fa-regular fa-thumbs-down"]
    ]) {
      const link = el("a", "card-quick-feedback card-quick-" + outcome);
      link.href = feedbackIssue(item.code, outcome);
      if (!exhausted) link.addEventListener("click", event => prepareFeedback(event, item, outcome));
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.dataset.tooltip = outcome === "worked" ?
        "Review a prepared success report, then copy and comment on the original Issue." :
        "Review a prepared failure report, then copy and comment on the original Issue.";
      link.setAttribute("aria-label", text + " — report Muse invite code " + item.code + " on GitHub");
      link.append(icon(iconName));
      const summary = feedbackCounts?.[item.code];
      const total = summary?.[outcome];
      if (Number.isSafeInteger(total) && total >= 0) {
        const counter = el("span", "card-feedback-count", total > 999 ? "999+" : String(total));
        counter.setAttribute("aria-hidden", "true");
        link.append(counter);
        link.classList.add("has-count");
        const description = total + " community " +
          (total === 1 ? "report" : "reports") + " of " +
          (outcome === "worked" ? "success" : "failure");
        link.dataset.tooltip += " " + description +
          " in the last published GitHub snapshot; not live or independently verified by Muse.";
        link.setAttribute("aria-label", text + " — " + description +
          " for Muse invite code " + item.code);
      }
      if (exhausted) {
        link.removeAttribute("href");
        link.setAttribute("role", "link");
        link.tabIndex = 0;
        link.setAttribute("aria-disabled", "true");
        link.dataset.tooltip = "This invite code is reported as exhausted. Use Give feedback to report a correction.";
        link.title = link.dataset.tooltip;
      }
      quickFeedback.append(link);
    }
    const utilityBar = el("div", "card-utility-bar");
    utilityBar.append(quickFeedback, subActions);
    actions.append(primaryActions, utilityBar);
    card.append(statusRow, head, contributor, info, actions);
    updateCopiedCard(card);
    return card;
  }
  // The ticket is an enhancement. Keep the original hero for errors and empty results.
  const hero = document.querySelector?.(".hero");
  const ticket = el("div", "invite-ticket");
  const face = el("div", "ticket-face");
  const serial = el("a", "ticket-code");
  const serialVisual = el("span", "ticket-code-visual");
  serialVisual.setAttribute("aria-hidden", "true");
  const serialGlyphs = Array.from({ length: 6 }, () => el("span", "ticket-code-glyph"));
  serialVisual.append(...serialGlyphs);
  serial.append(serialVisual);
  const caption = el("p", "ticket-caption");
  const stub = el("div", "ticket-stub");
  const ticketCopy = el("button", "ticket-copy");
  ticketCopy.type = "button";
  ticketCopy.append(icon("fa-regular fa-copy"), document.createTextNode(" Copy code"));
  const shuffle = el("button", "ticket-next", "Try another ");
  shuffle.type = "button";
  shuffle.setAttribute("aria-label", "Try another code");
  shuffle.append(icon("fa-solid fa-shuffle"));
  face.append(el("span", "ticket-brand", "✦  Muse  /  Community invite"), serial, caption);
  stub.append(el("span", "ticket-barcode", "Muse Invite Hub"), ticketCopy, shuffle);
  ticket.append(face, stub);
  ticket.hidden = true;
  hero?.append(ticket);
  let pool = [];
  let current = -1;
  let ticketCopyRevision = 0;
  let ticketCopyTimer = null;
  let ticketCopyHasFeedback = false;
  let displayedTicketCode = "";
  let ticketScrambling = false;
  let ticketScrambleTimer = null;
  // One tab's draw history survives reloads, but never changes invite status.
  const ticketHistoryKey = "muse.ticket.seen.v1";
  const seenTickets = new Set();
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(ticketHistoryKey));
    if (Array.isArray(stored)) {
      for (const code of stored) if (typeof code === "string" && /^[A-Z0-9]{6}$/.test(code)) seenTickets.add(code);
    }
  } catch { /* Session storage is optional. */ }

  function rememberTicket(code) {
    if (seenTickets.has(code)) return;
    seenTickets.add(code);
    try {
      window.sessionStorage.setItem(ticketHistoryKey, JSON.stringify([...seenTickets]));
    } catch { /* The in-memory draw history remains usable. */ }
  }

  function resetTicketCopy() {
    ticketCopyRevision++;
    if (ticketCopyTimer !== null) window.clearTimeout(ticketCopyTimer);
    ticketCopyTimer = null;
    if (ticketCopyHasFeedback) {
      ticketCopy.replaceChildren(icon("fa-regular fa-copy"), document.createTextNode(" Copy code"));
      ticketCopyHasFeedback = false;
    }
  }

  ticketCopy.addEventListener("click", async () => {
    const item = pool[current];
    if (!item || ticket.hidden || ticketScrambling) return;
    const revision = ++ticketCopyRevision;
    if (ticketCopyTimer !== null) window.clearTimeout(ticketCopyTimer);
    ticketCopyTimer = null;
    const isCurrent = () => ticketCopyRevision === revision && !ticket.hidden && !ticketScrambling && pool[current]?.code === item.code;
    await copyCode(item.code, ticketCopy, isCurrent);
    if (!isCurrent()) return;
    ticketCopyHasFeedback = true;
    ticketCopyTimer = window.setTimeout(() => {
      if (isCurrent()) resetTicketCopy();
    }, 2200);
  });

  function paintTicketCode(code) {
    for (let i = 0; i < serialGlyphs.length; i++) {
      const glyph = code[i] || "";
      if (serialGlyphs[i].textContent !== glyph) serialGlyphs[i].textContent = glyph;
    }
  }

  function finishTicketScramble() {
    if (ticketScrambleTimer !== null) window.clearTimeout(ticketScrambleTimer);
    ticketScrambleTimer = null;
    ticketScrambling = false;
    ticketCopy.disabled = false;
    shuffle.removeAttribute("aria-disabled");
    serial.removeAttribute("aria-disabled");
    serial.classList.remove("is-scrambling");
    face.removeAttribute("aria-busy");
  }

  function showTicket(index) {
    const item = pool[index];
    current = index;
    rememberTicket(item.code);
    const quota = reportedRemaining(item);
    const source = sourceInfo(item);
    // Only settled codes are accessible as real invitation links.
    if (displayedTicketCode !== item.code) resetTicketCopy();
    displayedTicketCode = item.code;
    paintTicketCode(item.code);
    serial.setAttribute("href", "./codes/" + encodeURIComponent(item.code) + "/");
    serial.setAttribute("aria-label", "Invite code " + item.code);
    const balance = quota?.date && quota.basis !== "default"
      ? quota.remaining + (quota.basis === "reported-remaining" ? "" : " of " + quota.total) +
        " left · Reported " + quota.date + " · Not live"
      : "Remaining invites unknown";
    const description = balance + (source.handle ? " · Shared by @" + source.handle : "");
    if (caption.textContent !== description) caption.textContent = description;
    shuffle.hidden = pool.length < 2;
  }

  shuffle.addEventListener("click", async () => {
    if (pool.length < 2 || ticketScrambling || shuffle.disabled) return;
    // Random draws need only the code list and the selected row's shard.
    const snapshot = directory;
    const token = snapshot && revision;
    if (snapshot && browse !== "pages") {
      if (grid.hasAttribute("aria-busy")) return;
      shuffle.disabled = true;
      try {
        // All-code membership serves Saved, not shard offsets. Old manifests
        // can share that list only when every record is eligible for a draw.
        const hash = snapshot.drawKeys ?? (snapshot.available === snapshot.total ? snapshot.membership : null);
        if (!hash) throw Error("Missing ticket pool");
        const keys = await readPart(hash);
        if (token !== revision || snapshot !== directory) return;
        if (keys.length !== snapshot.available || new Set(keys).size !== keys.length ||
            keys.some(code => typeof code !== "string" || !/^[A-Z0-9]{6}$/.test(code)) ||
            snapshot.rows.some((row,i) => row && row.code !== keys[i])) {
          throw Error("Invalid ticket pool");
        }
        const previous = pool[current]?.code;
        const previousIndex = keys.indexOf(previous);
        if (previousIndex < 0) throw Error("Missing current ticket");
        pool = keys.map((code,i) => snapshot.rows[i] ?? {code});
        current = previousIndex;
      } catch {
        await recover(snapshot);
        return;
      } finally { shuffle.disabled = false; }
    }
    const currentCode = pool[current]?.code;
    const alternatives = pool.map((item, index) => ({ item, index })).filter(({item}) => item.code !== currentCode);
    const unseen = alternatives.filter(({item}) => !seenTickets.has(item.code));
    // Only start another cycle when every eligible alternative was already shown.
    const restart = unseen.length === 0;
    const candidates = restart ? alternatives : unseen;
    if (!candidates.length) return;
    const next = candidates[Math.floor(Math.random() * candidates.length)].index;
    if (snapshot && browse !== "pages" && !snapshot.rows[next]) {
      shuffle.disabled = true;
      try {
        await loadRange(snapshot, next, next + 1);
        if (token !== revision || snapshot !== directory) return;
        if (snapshot.rows[next]?.code !== pool[next].code ||
            features.isReportedExhausted(snapshot.rows[next]) ||
            reportedRemaining(snapshot.rows[next])?.remaining === 0) {
          throw Error("Invalid ticket shard row");
        }
        pool[next] = snapshot.rows[next];
      } catch {
        await recover(snapshot);
        return;
      } finally { shuffle.disabled = false; }
    }
    const settle = () => {
      if (restart) {
        for (const item of pool) seenTickets.delete(item.code);
        if (currentCode) seenTickets.add(currentCode);
      }
      showTicket(next);
      finishTicketScramble();
      // An explicit live-region text change announces the settled code even
      // when the caption is identical. Decorative glyphs stay aria-hidden.
      announcer.textContent = "New invite code: " + pool[next].code.split("").join(" ");
    };
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) {
      settle();
      return;
    }
    // The temporary glyphs are decorative only: no URL, clipboard or live announcement.
    const target = pool[next].code;
    resetTicketCopy();
    ticketScrambling = true;
    ticketCopy.disabled = true;
    shuffle.setAttribute("aria-disabled", "true");
    face.setAttribute("aria-busy", "true");
    serial.removeAttribute("href");
    serial.setAttribute("aria-label", "Selecting another code");
    serial.setAttribute("aria-disabled", "true");
    serial.classList.add("is-scrambling");

    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    const frames = 10;
    let frame = 0;
    function tick() {
      if (frame >= frames) {
        settle();
        return;
      }
      const locked = Math.floor(frame * serialGlyphs.length / frames);
      let visual = "";
      for (let i = 0; i < serialGlyphs.length; i++) {
        const randomIndex = Math.floor(Math.random() * alphabet.length);
        // Unlocked positions should visibly differ from their final glyph.
        const randomGlyph = alphabet[randomIndex] === target[i]
          ? alphabet[(randomIndex + 1) % alphabet.length] : alphabet[randomIndex];
        visual += i < locked ? target[i] : randomGlyph;
      }
      paintTicketCode(visual);
      frame++;
      ticketScrambleTimer = window.setTimeout(tick, 60);
    }
    tick();
  });

  function updateTicket(visible, reset) {
    if (!hero) return;
    const previous = pool[current];
    // A filter, page or layout change cancels the unfinished visual draw.
    finishTicketScramble();
    pool = visible.filter(item => !features.isReportedExhausted(item) && reportedRemaining(item)?.remaining !== 0);
    ticket.hidden = !pool.length;
    hero.classList.toggle("has-ticket", !ticket.hidden);
    if (ticket.hidden) {
      resetTicketCopy();
      serial.removeAttribute("href");
      displayedTicketCode = "";
      current = -1;
      return;
    }
    const retained = previous ? pool.findIndex(item => item.code === previous.code) : -1;
    const unseen = pool.findIndex(item => !seenTickets.has(item.code));
    showTicket(!reset && retained >= 0 ? retained : unseen >= 0 ? unseen : Math.max(0, retained));
  }

  function useIndex(snapshot, rows) {
    const [notes, ...entries] = rows;
    if (!Array.isArray(notes) || entries.length !== snapshot.total) throw Error("Incomplete directory index");
    codes = prepareRows(entries.map(([code, addedAt, submittedBy, sourceUrl, noteId,
      feedbackIssueNumber, reviewed, extra]) => ({
      code, addedAt, submittedBy, sourceUrl, note:notes[noteId], feedbackIssueNumber,
      feedback:reviewed ? {worked:0, failed:0} : undefined, ...extra
    })));
    directory = null;
    pending.clear();
    syncSavedUi();
  }

  function render(resetLimit = false) {
    const token = ++revision;
    if (resetLimit) {
      displayLimit = pageSize;
      pageIndex = 0;
    }
    const q = searchInput.value.trim().toLowerCase();
    const paged = browse === "pages";
    const snapshot = directory;
    if (snapshot) {
      const start = paged ? pageIndex * pageSize : 0;
      const end = paged ? start + pageSize : displayLimit;
      const global = q || availabilityFilter !== "not-exhausted" ||
        sourceFilter !== "all" || sortValue !== "newest";
      const missing = snapshot.chunks.some(part =>
        part.end > start && part.start < end && !snapshot.rows[part.start]);
      if (global || missing) {
        observer?.disconnect();
        more.hidden = true;
        if (pager) pager.hidden = true;
        grid.setAttribute("aria-busy","true");
        const task = global ? readPart(snapshot.index) : loadRange(snapshot, start, end);
        task.then(rows => {
          if (revision !== token || directory !== snapshot) return;
          if (global) useIndex(snapshot, rows);
          render();
          if (paged && !resetLimit) focusPage();
        }).catch(() => { if (revision === token) void recover(snapshot); });
        return false;
      }
    }
    grid.removeAttribute?.("aria-busy");
    const visible = snapshot ? snapshot.rows : codes.filter(item =>
      (availabilityFilter === "reported"
        ? Boolean(item.usageReportedAt && reportedRemaining(item)?.remaining > 0)
        : features.matchesAvailability(item, availabilityFilter)) &&
      (sourceFilter === "all" ||
       (sourceFilter === "saved" ? savedCodes.has(item.code) :
        sourceInfo(item).key === sourceFilter)) &&
      (item.code.toLowerCase().includes(q) ||
       String(item.submittedBy || "").toLowerCase().includes(q) ||
       String(sourceInfo(item).handle || "").toLowerCase().includes(q) ||
       String(item.note || "").toLowerCase().includes(q))
    );
    if (!snapshot) visible.sort((a, b) => features.compareCodes(a, b, sortValue));
    matches = visible;
    pageIndex = Math.min(pageIndex, Math.max(0, Math.ceil(visible.length / pageSize) - 1));
    const start = paged ? pageIndex * pageSize : 0;
    const page = paged ? visible.slice(start, start + pageSize) : visible.slice(0, displayLimit);
    updateTicket(layout === "ticket" ? (paged || snapshot ? page : visible) : [], resetLimit);
    grid.replaceChildren(...page.map(createCard));
    const range = paged && page.length ? (start + 1) + "–" + (start + page.length)
      : page.length.toLocaleString("en-US");
    resultCount.textContent = "Showing " + range + " of " + visible.length.toLocaleString("en-US") + " codes";
    updateNavigation();
    empty.hidden = visible.length !== 0;
    grid.hidden = visible.length === 0;
    if (visible.length === 0) {
      const title = document.getElementById("empty-title");
      const description = document.getElementById("empty-description");
      title.textContent = loadFailed ? "Couldn't load invite codes." :
        (snapshot?.total ?? codes.length) === 0 ? "Be the first to share." :
        sourceFilter === "saved" && savedCodes.size === 0 ?
        "No saved codes yet." : "No matching codes.";
      description.textContent = loadFailed ?
        "Check your connection and refresh. You can still share codes through GitHub." :
        (snapshot?.total ?? codes.length) === 0 ? "No invite codes have been published yet." :
        sourceFilter === "saved" && savedCodes.size === 0 ?
        "Use the bookmark icon on a code to save it on this device." :
        "Try another search term, source or availability filter. Saved codes stay only in this browser.";
    }
  }
  async function initialize() {
    const block = document.getElementById("directory-v1");
    if (block) {
      try {
        const data = JSON.parse(block.textContent);
        if (data.version !== 1 || data.first.length > data.available ||
            data.available > data.total) throw Error("Invalid directory manifest");
        if (data.preview) {
          // Only previews need the maps overlaid by the trusted Pages publisher.
          const signal = AbortSignal.timeout(5000);
          await Promise.all([loadIssueMap(signal), loadFeedbackCounts(signal)]);
        }
        const rows = new Array(data.available);
        codes = prepareRows(data.first);
        codes.forEach((item,i) => { rows[i] = item; });
        directory = {...data, rows};
        updateStats();
        setStat("exhausted-count", String(data.total - data.available));
        syncSavedUi();
        render();
        document.documentElement.classList.remove("is-page-loading");
        return;
      } catch (error) {
        console.warn("Using compatibility catalog", error);
        directory = null;
      }
    }
    await initializeLegacy();
  }
  async function loadIssueMap(signal) {
    try {
      const mapResponse = await fetch("./data/code-issues.json",
        { cache: "no-store", signal });
      if (!mapResponse.ok) throw Error("Issue map HTTP " + mapResponse.status);
      const received = await mapResponse.json();
      if (received && typeof received === "object" && !Array.isArray(received)) {
        codeIssueMap = received;
        issueMapLoaded = true;
      }
    } catch (error) {
      // Use the repository Issue list, never an extra feedback Issue Form.
      console.warn("Canonical issue links unavailable:", error);
    }
  }
  async function loadFeedbackCounts(signal) {
    try {
      const feedbackResponse = await fetch("./data/feedback-counts.json",
        {cache:"no-store",signal});
      if (!feedbackResponse.ok) throw Error("Feedback totals unavailable");
      const snapshot = await feedbackResponse.json();
      if (snapshot?.source === "reviewed-github-feedback" && snapshot.codes &&
          !Array.isArray(snapshot.codes) && typeof snapshot.codes === "object" &&
          Number.isFinite(Date.parse(snapshot.generatedAt || ""))) {
        feedbackCounts = snapshot.codes;
      }
    } catch {
      // Missing/incomplete GitHub snapshots must not be rendered as fake zero votes.
      feedbackCounts = null;
    }
  }
  async function initializeLegacy() {
    const controller = new AbortController();
    const requestTimeout = window.setTimeout(() => controller.abort(), 7500);
    try {
      const response = await fetch("./data/invites.json", { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw Error("HTTP " + response.status);
      const list = await response.json();
      if (!Array.isArray(list)) throw Error("Invite catalog must be an array");
      codes = list.filter(item => item && typeof item.code === "string" &&
        typeof item.addedAt === "string" && Object.hasOwn(STATUS, item.status));
      // The raw catalog can contain a PR-supplied number even when Pages
      // intentionally omitted that code. Never route to it on hosted previews.
      if (isHostedPreview()) {
        for (const item of codes) delete item.feedbackIssueNumber;
      }
      if (!issueMapLoaded) await loadIssueMap(controller.signal);
      try {
        const baselineResponse = await fetch("./data/quota-update-baseline.json",
          {cache:"no-store",signal:controller.signal});
        if (!baselineResponse.ok) throw Error("Quota history unavailable");
        const baseline = await baselineResponse.json();
        if (baseline && !Array.isArray(baseline) && typeof baseline === "object") {
          quotaUpdateBaselines = baseline;
        }
      } catch {
        // Historical count missing: show only catalog-tracked updates.
        quotaUpdateBaselines = {};
      }
      if (feedbackCounts === null) await loadFeedbackCounts(controller.signal);
    } catch (error) {
      console.error("Could not load invite directory:", error);
      loadFailed = true;
      codes = [];
    } finally {
      window.clearTimeout(requestTimeout);
    }
    updateStats();
    setStat("exhausted-count", String(codes.filter(features.isReportedExhausted).length));
    syncSavedUi();
    render();
    document.documentElement.classList.remove("is-page-loading");
    // Optional metadata never delays loading the core directory.
    void loadLifecycle();
  }
  async function loadLifecycle() {
    try {
      const response=await fetch("./data/invite-lifecycle.json",{cache:"no-store",signal:AbortSignal.timeout(5000)});
      if(!response.ok)return;
      const snapshot=await response.json();
      if(snapshot?.source!=="github-lifecycle-v1"||!snapshot.codes||typeof snapshot.codes!=="object")return;
      let found=false;
      for(const item of codes){
        const entry=snapshot.codes[item.code];
        if(entry?.id!==item.id||entry.addedAt!==item.addedAt)continue;
        item.lifecycle=entry;
        found=true;
      }
      if(found)render();
    }catch { /* Keep date-only labels on older, local or preview builds. */ }
  }
  searchInput.addEventListener("input", () => render(true));
  for (const button of availabilityFilters) {
    button.addEventListener("click", () => {
      availabilityFilter = button.dataset.availability;
      for (const entry of availabilityFilters) {
        entry.setAttribute("aria-pressed", String(entry === button));
        entry.classList.toggle("is-active", entry === button);
      }
      render(true);
    });
  }
  for (const button of sourceFilters) {
    button.addEventListener("click", () => {
      sourceFilter = button.dataset.source;
      for (const entry of sourceFilters) {
        const selected = entry === button;
        entry.setAttribute("aria-pressed", String(selected));
        entry.classList.toggle("is-active", selected);
      }
      render(true);
    });
  }
  window.addEventListener("storage", event => {
    if (event.key === features.COPIED_STORAGE_KEY || event.key === null) {
      copiedCodes = new Set(features.parseCopied(event.key === null ? null : event.newValue));
      syncCopiedCards();
    }
    if (event.key === features.STORAGE_KEY || event.key === null) {
      savedCodes = new Set(features.parseSaved(event.key === null ? null : event.newValue));
      syncSavedUi();
      if (sourceFilter === "saved") render(true);
    }
  });
  function closeSortMenu(restoreFocus = false) {
    sortMenu.hidden = true;
    sortTrigger.setAttribute("aria-expanded", "false");
    if (restoreFocus) sortTrigger.focus();
  }
  function openSortMenu(index = sortOptions.findIndex(option => option.dataset.sort === sortValue)) {
    sortMenu.hidden = false;
    sortTrigger.setAttribute("aria-expanded", "true");
    sortOptions[Math.max(0, index)].focus();
  }
  sortTrigger.addEventListener("click", () => {
    if (sortMenu.hidden) openSortMenu();
    else closeSortMenu(true);
  });
  sortTrigger.addEventListener("keydown", event => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      openSortMenu(event.key === "ArrowDown" ? 0 : sortOptions.length - 1);
    }
  });
  sortMenu.addEventListener("click", event => {
    const option = event.target.closest(".sort-option");
    if (!option || !sortMenu.contains(option)) return;
    sortValue = option.dataset.sort;
    sortCurrent.textContent = option.textContent;
    sortTrigger.dataset.tooltip = option.dataset.sort === "updated" ?
      "Most recent recorded listing, usage report or catalog check. Not live availability." :
      "Sort the directory. Featured listings stay pinned at the top.";
    for (const entry of sortOptions) {
      entry.setAttribute("aria-checked", String(entry === option));
    }
    closeSortMenu(true);
    features.enableTooltips()?.hide();
    render(true);
  });
  sortMenu.addEventListener("keydown", event => {
    const index = sortOptions.indexOf(document.activeElement);
    let next = index;
    if (event.key === "ArrowDown") next = (index + 1) % sortOptions.length;
    else if (event.key === "ArrowUp") next = (index - 1 + sortOptions.length) % sortOptions.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = sortOptions.length - 1;
    else if (event.key === "Escape") {
      event.preventDefault();
      closeSortMenu(true);
      return;
    } else if (event.key === "Tab") {
      closeSortMenu();
      return;
    } else return;
    event.preventDefault();
    sortOptions[next].focus();
  });
  document.addEventListener("pointerdown", event => {
    if (!sortTrigger.parentElement.contains(event.target)) closeSortMenu();
  });
  const preferences = document.getElementById("view-dialog");
  const viewButton = document.getElementById("view-button");
  const pager = document.getElementById("directory-pages");
  const pageSelect = document.getElementById("directory-page");
  const previousPage = document.getElementById("previous-page");
  const nextPage = document.getElementById("next-page");
  const viewKey = "muse.directory.view.v1";
  let layout = "classic";
  let browse = "more";
  let pageIndex = 0;
  let matches = [];
  let observer;

  function applyLayout() {
    const directory = document.getElementById("codes");
    const overview = document.querySelector?.(".overview");
    if (!directory || !overview) return;
    directory.classList.toggle("ticket-layout", layout === "ticket");
    if (layout === "ticket") directory.after(overview);
    else directory.before(overview);
  }

  function setupPreferences() {
    if (!preferences?.showModal || !viewButton) return;
    try {
      const stored = JSON.parse(localStorage.getItem(viewKey));
      if (stored?.layout === "ticket") layout = "ticket";
      if (["auto", "pages"].includes(stored?.browse)) browse = stored.browse;
      pageSize = validPageSize(stored?.pageSize);
    } catch { /* Blocked or invalid storage: use defaults. */ }
    displayLimit = pageSize;
    const form = preferences.querySelector("form");
    const sizeInput = form.elements.pageSize;
    if (sizeInput) sizeInput.value = String(pageSize);
    form.elements.layout.value = layout;
    form.elements.browse.value = browse;
    applyLayout();
    viewButton.hidden = false;
    let openingLayout;
    viewButton.addEventListener("click", () => {
      openingLayout = layout;
      preferences.showModal();
    });
    preferences.addEventListener("close", () => {
      // The opener is always visible outside the navigation dropdown.
      viewButton.focus({ preventScroll: true });
      if (layout !== openingLayout) hero?.scrollIntoView({ block: "start" });
    });
    function applyView() {
      const nextSize = sizeInput ? validPageSize(sizeInput.value) : pageSize;
      const reset = browse !== form.elements.browse.value || pageSize !== nextSize;
      browse = form.elements.browse.value;
      layout = form.elements.layout.value;
      pageSize = nextSize;
      if (sizeInput) sizeInput.value = String(pageSize);
      applyLayout();
      render(reset);
    }
    form.addEventListener("muse:sync-view", applyView);
    form.addEventListener("change", event => {
      if (event.target.name === "theme" || event.target.name === "accent") return;
      applyView();
      try {
        localStorage.setItem(viewKey, JSON.stringify({ layout, browse, pageSize }));
      } catch { /* Session-only preferences still work. */ }
    });
  }

  function updateNavigation() {
    observer?.disconnect();
    observer = undefined;
    const pages = browse === "pages";
    const total = Math.ceil(matches.length / pageSize);
    more.hidden = pages || displayLimit >= matches.length;
    if (pager) pager.hidden = !pages || total < 2;
    if (pages) {
      if (total > 1) {
        pageSelect.replaceChildren(...Array.from({ length: total }, (_, i) => {
          const option = el("option", "", (i + 1) + " / " + total);
          option.value = String(i);
          return option;
        }));
        pageSelect.value = String(pageIndex);
        previousPage.disabled = pageIndex === 0;
        nextPage.disabled = pageIndex === total - 1;
      }
      return;
    }
    if (more.hidden) return;
    moreButton.firstChild.textContent =
      "Load " + Math.min(pageSize, matches.length - displayLimit) + " more ";
    // The button remains usable by keyboard and on browsers without observers.
    if (browse === "auto" && typeof IntersectionObserver === "function") {
      observer = new IntersectionObserver((entries, source) => {
        if (source === observer && entries.some(entry => entry.isIntersecting)) {
          appendCodes(false);
        }
      }, { rootMargin: "0px 0px 160px" });
      observer.observe(more);
    }
  }

  function appendCodes(manual) {
    if (more.hidden || browse === "pages" || grid.hasAttribute?.("aria-busy")) return;
    const start = displayLimit;
    const snapshot = directory;
    if (snapshot && snapshot.chunks.some(part => part.end > start &&
        part.start < start + pageSize && !snapshot.rows[part.start])) {
      const token = ++revision;
      observer?.disconnect();
      grid.setAttribute("aria-busy","true");
      loadRange(snapshot, start, start + pageSize).then(() => {
        if (token !== revision || directory !== snapshot) return;
        grid.removeAttribute?.("aria-busy");
        appendCodes(manual);
      }).catch(() => {
        if (token !== revision) return;
        displayLimit = start + pageSize;
        void recover(snapshot);
      });
      return;
    }
    const batch = matches.slice(start, start + pageSize);
    displayLimit += batch.length;
    grid.append(...batch.map(createCard));
    resultCount.textContent = "Showing " + grid.children.length.toLocaleString("en-US") +
      " of " + matches.length.toLocaleString("en-US") + " codes";
    updateNavigation();
    const first = grid.children[start];
    if (manual && first) {
      first.tabIndex = -1;
      first.focus({ preventScroll: true });
    }
    announcer.textContent = "Loaded " + batch.length + " more invite codes.";
  }

  function goToPage(index) {
    if (browse !== "pages" || !Number.isSafeInteger(index) || index < 0 || index * pageSize >= matches.length) return;
    pageIndex = index;
    if (render() !== false) focusPage();
  }

  function focusPage() {
    const first = grid.children[0];
    if (first) {
      first.tabIndex = -1;
      first.focus({ preventScroll: true });
      first.scrollIntoView({ block: "start" });
    }
    announcer.textContent = resultCount.textContent;
  }

  previousPage?.addEventListener("click", () => goToPage(pageIndex - 1));
  nextPage?.addEventListener("click", () => goToPage(pageIndex + 1));
  pageSelect?.addEventListener("change", () => goToPage(Number(pageSelect.value)));
  moreButton.addEventListener("click", () => appendCodes(true));
  setupPreferences();

  document.addEventListener("keydown", event => {
    if (!preferences?.open && event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey &&
      !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) {
      event.preventDefault();
      searchInput.focus();
    }
    if (event.key === "Escape" && document.activeElement === searchInput) searchInput.blur();
  });
  initialize();
  if(typeof window.setInterval==="function")window.setInterval(()=>features.refreshRelativeTimes(grid),60000);
})();
