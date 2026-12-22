/* Browser-only directory helpers. No server account or Muse API access. */
(function (root, factory) {
  "use strict";
  const helpers = factory();
  if (typeof module === "object" && module.exports) module.exports = helpers;
  if (root) root.MuseDirectoryFeatures = helpers;
})(typeof window === "object" ? window : null, function () {
  "use strict";
  const STORAGE_KEY = "muse-invite-hub:saved-codes:v1";
  // Copy history is independent from Saved Codes and never indicates redemption.
  const COPIED_STORAGE_KEY = "muse-invite-hub:copied-codes:v1";
  const REPO = "https://github.com/ePlus-DEV/muse-invite-hub";
  const CODE_PATTERN = /^[A-Z0-9]{6}$/;
  const MAX_SAVED = 200;
  // Must match MAX_INVITES_PER_CODE in scripts/invite-quota-policy.mjs.
  const MAX_INVITES_PER_CODE = 30;

  // Deep links are navigation shortcuts, not proof of code redemption.
  function museInviteUrl(code) {
    if (typeof code !== "string" || !CODE_PATTERN.test(code)) {
      throw Error("Invalid Muse invite code");
    }
    return "https://muse.ai/invite/" + encodeURIComponent(code);
  }

  // One billion tokens per qualifying new-user redemption per Muse's
  // September 2026 announcement. Keep the amount in billions for safe display.
  // This is potential based on dated owner/community remaining-use reports,
  // not live available tokens and not a tally of completed redemptions.
  function tokenPotential(records) {
    const list = Array.isArray(records) ? records : [];
    let reportedCodes = 0;
    let remainingUses = 0;
    for (const item of list) {
      if (!item || typeof item.usageReportedAt !== "string" ||
          !/^\d{4}-\d{2}-\d{2}$/.test(item.usageReportedAt)) continue;
      let remaining = null;
      if (Number.isSafeInteger(item.reportedRemaining) &&
          item.reportedRemaining >= 0 && item.reportedRemaining <= MAX_INVITES_PER_CODE) {
        remaining = item.reportedRemaining;
      } else if (Number.isSafeInteger(item.reportedCapacity) &&
          Number.isSafeInteger(item.reportedUses) &&
          item.reportedCapacity > 0 && item.reportedCapacity <= MAX_INVITES_PER_CODE &&
          item.reportedUses >= 0 && item.reportedUses <= item.reportedCapacity) {
        remaining = item.reportedCapacity - item.reportedUses;
      }
      if (remaining === null) continue;
      reportedCodes++;
      remainingUses += remaining;
    }
    return {
      reportedCodes,
      unknownCodes: list.length - reportedCodes,
      remainingUses,
      potentialBillions: remainingUses
    };
  }

  function parseSaved(raw) {
    try {
      const values = JSON.parse(raw);
      if (!Array.isArray(values)) return [];
      return [...new Set(values.filter(value =>
        typeof value === "string" && CODE_PATTERN.test(value)))].slice(0, MAX_SAVED);
    } catch {
      return [];
    }
  }

  function parseCopied(raw) {
    return parseSaved(raw);
  }

  function rememberCopiedCode(storage, code) {
    if (typeof code !== "string" || !CODE_PATTERN.test(code)) return null;
    try {
      const previouslyCopied = parseCopied(storage.getItem(COPIED_STORAGE_KEY));
      const next = [code, ...previouslyCopied.filter(value => value !== code)].slice(0, MAX_SAVED);
      storage.setItem(COPIED_STORAGE_KEY, JSON.stringify(next));
      return next;
    } catch {
      // Clipboard success must still update UI even if browser storage is blocked.
      return null;
    }
  }

  // Date-only records retain their known precision. Never infer midnight.
  function validInstant(value) {
    if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value))return false;
    const ms=Date.parse(value);
    return Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,19)===value.slice(0,19);
  }
  function lifecycleTime(value, now=Date.now(), compact=false) {
    if(!validInstant(value))return null;
    const ms=Date.parse(value), elapsed=Math.max(0,now-ms);
    const absolute=new Intl.DateTimeFormat("en-US",{dateStyle:"medium",timeStyle:"medium"}).format(ms);
    if(ms>now+60000)return {text:absolute,title:absolute+" (local time)"};
    if(elapsed<60000)return {text:"Just now",title:absolute+" (local time)"};
    const units=[[604800000,"week","w"],[86400000,"day","d"],[3600000,"hour","h"],[60000,"minute","m"]];
    if(elapsed>=30*86400000)return {text:new Intl.DateTimeFormat("en-US",{month:"short",day:"numeric",year:"numeric"}).format(ms),title:absolute+" (local time)"};
    const [size,unit,short]=units.find(([size])=>elapsed>=size);
    const count=Math.floor(elapsed/size);
    return {text:compact?count+short+" ago":new Intl.RelativeTimeFormat("en",{numeric:"always"}).format(-count,unit),title:absolute+" (local time)"};
  }
  function refreshRelativeTimes(root,now=Date.now()) {
    for(const node of root?.querySelectorAll?.("time[data-lifecycle-time]")||[]){
      const formatted=lifecycleTime(node.getAttribute("datetime"),now,node.dataset.compact==="true");
      if(!formatted)continue;
      const text=(node.dataset.lifecycleLabel||"")+formatted.text;
      node.textContent=text;
      node.removeAttribute("title");
      node.dataset.tooltip=formatted.title;
      node.tabIndex=0;
      node.setAttribute("aria-label",text+" — "+formatted.title);
    }
  }
  function listingTime(item) {
    const life=item?.lifecycle;
    if(validInstant(life?.mergedAt))return {label:"Merged",value:life.mergedAt};
    if(validInstant(life?.integratedAt))return {label:"Added",value:life.integratedAt};
    if(validInstant(life?.submittedAt))return {label:"Submitted",value:life.submittedAt};
    return null;
  }
  function listingSortDate(item) {
    const submitted=item?.lifecycle?.submittedAt;
    return validInstant(submitted)&&submitted.slice(0,10)===item?.addedAt?submitted:item?.addedAt||"";
  }
  function activityDate(item) {
    // These are dated catalog records, never live redemption signals.
    const dates = [item?.addedAt, item?.usageReportedAt, item?.checkedAt, validInstant(item?.lifecycle?.updatedAt)?item.lifecycle.updatedAt:null]
      .filter(value => typeof value === "string" && (/^\d{4}-\d{2}-\d{2}$/.test(value)||validInstant(value)));
    return dates.sort().at(-1) || "";
  }

  // A policy default or incomplete report is never evidence of exhaustion.
  function isReportedExhausted(item) {
    if (!item || typeof item.usageReportedAt !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(item.usageReportedAt)) return false;
    const date = new Date(item.usageReportedAt + "T00:00:00Z");
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== item.usageReportedAt) return false;
    if (item.reportedRemaining !== undefined) {
      return item.reportedRemaining === 0 &&
        item.reportedCapacity === undefined && item.reportedUses === undefined;
    }
    return Number.isSafeInteger(item.reportedCapacity) &&
      item.reportedCapacity >= 1 && item.reportedCapacity <= MAX_INVITES_PER_CODE &&
      item.reportedUses === item.reportedCapacity;
  }

  function matchesAvailability(item, filter) {
    const exhausted = isReportedExhausted(item);
    return filter === "all" || (filter === "exhausted" ? exhausted : !exhausted);
  }

  function compareCodes(a, b, sort) {
    const exhaustedA=isReportedExhausted(a), exhaustedB=isReportedExhausted(b);
    if (exhaustedA !== exhaustedB) return exhaustedA ? 1 : -1;
    if (!exhaustedA && Boolean(a.featured) !== Boolean(b.featured)) return a.featured ? -1 : 1;
    if (sort === "code") return a.code.localeCompare(b.code);
    const aDate = sort === "updated" ? activityDate(a) : listingSortDate(a);
    const bDate = sort === "updated" ? activityDate(b) : listingSortDate(b);
    const first = sort === "oldest" ? aDate.localeCompare(bDate) : bDate.localeCompare(aDate);
    return first || (b.addedAt || "").localeCompare(a.addedAt || "") ||
      a.code.localeCompare(b.code);
  }

  const FEEDBACK_CHOICES = {
    worked: "Muse accepted my code",
    failed: "Muse rejected or could not redeem my code",
    other: "Other feedback",
    count: "Owner-reported invite count"
  };

  function feedbackComment(code, outcome) {
    if (!CODE_PATTERN.test(code)) throw Error("Invalid public invite code");
    if (!Object.hasOwn(FEEDBACK_CHOICES, outcome)) throw Error("Invalid feedback option");
    if (outcome === "count") {
      return "Code: " + code + "\nUpdate type: Owner count" +
        "\nRemaining invites: [enter actual number or leave blank]";
    }
    return "Code: " + code + "\nResult: " + FEEDBACK_CHOICES[outcome] +
      "\nWhen I tried: [add date]\nDetails: [add non-sensitive context]";
  }

  function quickFeedbackUrl(code, outcome, issueNumber) {
    if (!CODE_PATTERN.test(code)) throw Error("Invalid public invite code");
    if (!Object.hasOwn(FEEDBACK_CHOICES, outcome)) throw Error("Invalid feedback option");
    // GitHub does not support prefilled comments on existing issues.
    // Never fall back to a new Issue: it would fragment the per-code thread.
    return Number.isSafeInteger(issueNumber) && issueNumber > 0 ?
      REPO + "/issues/" + issueNumber + "#issuecomment-new" : REPO + "/issues";
  }

  function issueNumberFor(map, code) {
    if (!CODE_PATTERN.test(code)) return null;
    const value = map?.[code];
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }


  // Validate the owner report before copying. A template with only placeholder
  // values is not a quota report and must not be mistaken for a submission.
  function prepareOwnerCountComment(text, confirmScreen = false) {
    const fields = {
      "Remaining invites": null,
      "Total invites": null,
      "Used invites": null
    };
    const seen = new Set();
    for (const line of text.split(/\r?\n/)) {
      const hit = /^(Remaining invites|Total invites|Used invites):\s*(.*)$/.exec(line.trim());
      if (!hit) continue;
      const [, name, rawValue] = hit;
      if (seen.has(name)) return {error: "Each invite count should appear only once."};
      seen.add(name);
      const value = rawValue.trim();
      if (!value || /^\[(?:optional|enter actual number or leave blank)\]$/.test(value)) continue;
      if (!/^\d{1,2}$/.test(value) || Number(value) > MAX_INVITES_PER_CODE) {
        return {error: "Use actual whole-number invite counts between 0 and 30."};
      }
      fields[name] = Number(value);
    }
    const remaining = fields["Remaining invites"];
    const total = fields["Total invites"];
    const used = fields["Used invites"];
    if (remaining === null && (total === null || used === null)) {
      return {error: "Enter the remaining invites shown in Muse (0–30)."};
    }
    if (remaining !== null && used !== null && total === null &&
        (remaining + used < 1 || remaining + used > MAX_INVITES_PER_CODE)) {
      return {error: "Remaining + used must be between 1 and 30 invites."};
    }
    // Older manually edited comments can still include a total; do not
    // discard or reinterpret that explicit third value.
    if ((total !== null && total < 1) ||
        (total !== null && used !== null && used > total) ||
        (remaining !== null && total !== null && remaining > total) ||
        (remaining !== null && total !== null && used !== null && remaining !== total - used)) {
      return {error: "The counts must be consistent: remaining = total − used."};
    }
    let prepared = text.replace(/\[enter actual number or leave blank\]|\[optional\]/g, "")
      .replace(/^Owner confirmation: \[confirm this report below\]\s*$/m, "").trim();
    if (!confirmScreen) {
      prepared = prepared.replace(/^Owner confirmation: I confirm these figures came from my own Muse invite screen\.\s*$/m, "").trim();
    }
    if (confirmScreen && !/^Owner confirmation:/m.test(prepared)) {
      prepared += "\nOwner confirmation: I confirm these figures came from my own Muse invite screen.";
    }
    return {text: prepared};
  }

  // The form generates the canonical text; visitors never need to edit code or
  // placeholder labels just to report their remaining slots.
  function ownerCountComment(code, remaining = "") {
    return feedbackComment(code, "count")
      .replace("[enter actual number or leave blank]", String(remaining).trim());
  }

  // Existing GitHub Issues cannot prefill comments through a URL. Instead this
  // browser-only dialog prepares an editable comment, lets the visitor copy it,
  // and opens the ONE linked Issue. Never submit or reopen on mere page clicks.
  let feedbackDialogApi = null;
  function feedbackDialog() {
    if (feedbackDialogApi) return feedbackDialogApi;
    if (typeof document === "undefined" || typeof HTMLDialogElement === "undefined") return null;
    const dialog = document.createElement("dialog");
    dialog.className = "feedback-dialog";
    dialog.setAttribute("aria-labelledby", "feedback-dialog-title");
    dialog.setAttribute("aria-describedby", "feedback-dialog-help");
    const surface = document.createElement("div");
    surface.className = "feedback-dialog-body";
    const heading = document.createElement("h2");
    heading.id = "feedback-dialog-title";
    const help = document.createElement("p");
    help.id = "feedback-dialog-help";
    help.textContent = "Review and copy your prepared comment, then open the existing GitHub Issue and paste it. GitHub cannot prefill comments in an existing Issue.";
    const label = document.createElement("label");
    label.setAttribute("for", "feedback-comment-text");
    label.textContent = "Your comment (editable)";
    const textarea = document.createElement("textarea");
    textarea.id = "feedback-comment-text";
    textarea.rows = 7;
    textarea.maxLength = 3000;
    const countFields = document.createElement("div");
    countFields.className = "feedback-count-fields";
    const remainingLabel = document.createElement("label");
    remainingLabel.setAttribute("for", "feedback-count-remaining");
    remainingLabel.textContent = "Remaining invites";
    const remainingHint = document.createElement("p");
    remainingHint.className = "feedback-count-hint";
    remainingHint.textContent = "Enter the remaining invites shown in Muse (0–30). This is a report, not a live balance.";
    const remainingInput = document.createElement("input");
    remainingInput.id = "feedback-count-remaining";
    remainingInput.type = "text";
    remainingInput.inputMode = "numeric";
    remainingInput.pattern = "[0-9]*";
    remainingInput.maxLength = 2;
    remainingInput.autocomplete = "off";
    remainingInput.placeholder = "e.g. 3";
    remainingInput.setAttribute("aria-describedby", "feedback-count-hint");
    remainingHint.id = "feedback-count-hint";
    countFields.append(remainingLabel, remainingHint, remainingInput);
    countFields.hidden = true;

    const commentEditor = document.createElement("details");
    commentEditor.className = "feedback-comment-editor";
    const commentSummary = document.createElement("summary");
    commentSummary.textContent = "Preview or edit the GitHub comment (optional)";
    commentEditor.append(commentSummary, label, textarea);
    function refreshOwnerComment() {
      if (activeOutcome !== "count") return;
      textarea.value = ownerCountComment(activeCode, remainingInput.value);
      feedbackStatus.textContent = "";
    }
    remainingInput.addEventListener("input", refreshOwnerComment);
    const ownerConfirm = document.createElement("label");
    ownerConfirm.className = "feedback-dialog-consent";
    const ownerCheckbox = document.createElement("input");
    ownerCheckbox.type = "checkbox";
    ownerConfirm.append(ownerCheckbox,
      document.createTextNode(" I confirm these figures come from my own Muse invite screen (optional)."));
    ownerConfirm.hidden = true;
    let activeOutcome = "other";
    let activeCode = "";
    const note = document.createElement("p");
    note.className = "feedback-dialog-note";
    note.textContent = "Posting a comment on a closed Issue triggers a review/reopen workflow. A report never verifies Muse redemption automatically.";
    const feedbackStatus = document.createElement("p");
    feedbackStatus.className = "feedback-dialog-status";
    feedbackStatus.setAttribute("role", "status");
    feedbackStatus.setAttribute("aria-live", "polite");
    const controls = document.createElement("div");
    controls.className = "feedback-dialog-actions";
    const copy = document.createElement("button");
    copy.className = "button button-primary";
    copy.type = "button";
    copy.textContent = "Copy comment";
    const open = document.createElement("a");
    open.className = "button button-outlined";
    open.target = "_blank";
    open.rel = "noopener noreferrer";
    open.textContent = "Open original Issue";
    const close = document.createElement("button");
    close.className = "button button-outlined";
    close.type = "button";
    close.textContent = "Close";
    controls.append(copy, open, close);
    surface.append(heading, help, countFields, ownerConfirm, commentEditor, note, feedbackStatus, controls);
    dialog.append(surface);
    document.body.append(dialog);
    let trigger = null;

    copy.addEventListener("click", async () => {
      let text = textarea.value.trim();
      if (activeOutcome === "count") {
        const structured = ownerCountComment(activeCode, remainingInput.value);
        const numbers = prepareOwnerCountComment(structured);
        if (numbers.error) {
          feedbackStatus.textContent = numbers.error;
          remainingInput.focus();
          return;
        }
        // Edited preview is allowed, but must still be a valid owner-count report.
        const prepared = prepareOwnerCountComment(text, ownerCheckbox.checked);
        if (prepared.error) {
          feedbackStatus.textContent = prepared.error;
          commentEditor.open = true;
          textarea.focus();
          return;
        }
        text = prepared.text;
        textarea.value = text;
      }
      if (!text) {
        feedbackStatus.textContent = "Enter a comment before copying.";
        textarea.focus();
        return;
      }
      let copied = false;
      try {
        if (navigator.clipboard && window.isSecureContext) {
          await navigator.clipboard.writeText(text);
          copied = true;
        }
      } catch {
        // iOS Safari and embedded browsers can reject the async Clipboard API.
      }
      if (!copied) {
        commentEditor.open = true;
        // Legacy selection-copy works on some Safari versions where writeText fails.
        // Never report success unless the browser confirms the fallback succeeded.
        textarea.focus();
        textarea.select();
        textarea.setSelectionRange(0, textarea.value.length);
        try {
          copied = typeof document.execCommand === "function" &&
            document.execCommand("copy") === true;
        } catch {
          copied = false;
        }
      }
      feedbackStatus.textContent = copied ?
        "Copied. Open the linked Issue, paste and submit the comment." :
        "Automatic copy was blocked. Long-press the selected comment and choose Copy, then open the Issue.";
    });
    close.addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => {
      if (trigger?.isConnected) trigger.focus();
      trigger = null;
    });
    dialog.addEventListener("click", event => {
      if (event.target === dialog) dialog.close();
    });
    feedbackDialogApi = {
      open(code, outcome, issueNumber, opener) {
        if (!CODE_PATTERN.test(code) || !Object.hasOwn(FEEDBACK_CHOICES, outcome) ||
            !Number.isSafeInteger(issueNumber) || issueNumber <= 0) return false;
        const isCount = outcome === "count";
        heading.textContent = isCount ?
          "Update invites · " + code : "Report code " + code;
        activeOutcome = outcome;
        activeCode = code;
        ownerCheckbox.checked = false;
        ownerConfirm.hidden = !isCount;
        countFields.hidden = !isCount;
        remainingInput.value = "";
        commentEditor.open = !isCount;
        copy.textContent = isCount ? "Copy report" : "Copy comment";
        label.textContent = isCount ? "Prepared GitHub comment (editable)" : "Your comment (editable)";
        help.textContent = isCount ?
          "Enter the remaining invites shown in your Muse account (0–30). We will prepare the comment for you." :
          "Review and copy your prepared comment, then open the existing GitHub Issue and paste it. GitHub cannot prefill comments in an existing Issue.";
        note.textContent = isCount ?
          "Copying does not submit your update. After copying, open GitHub, paste and post the comment. Only the listed GitHub owner can request an update." :
          "Posting a comment on a closed Issue triggers a review/reopen workflow. A report never verifies Muse redemption automatically.";
        const date = new Date();
        // Local date is only a convenient editable starting point.
        const localDate = [date.getFullYear(),
          String(date.getMonth() + 1).padStart(2, "0"),
          String(date.getDate()).padStart(2, "0")].join("-");
        textarea.value = isCount ? ownerCountComment(code) :
          feedbackComment(code, outcome).replace("[add date]", localDate);
        open.href = quickFeedbackUrl(code, outcome, issueNumber);
        open.textContent = "Open Issue #" + issueNumber;
        feedbackStatus.textContent = isCount ? "" :
          "No comment has been submitted. Copy the text before opening GitHub.";
        trigger = opener || document.activeElement;
        if (dialog.open) dialog.close();
        dialog.showModal();
        if (isCount) remainingInput.focus();
        else textarea.focus();
        return true;
      }
    };
    return feedbackDialogApi;
  }
  function openFeedbackDialog(code, outcome, issueNumber, opener) {
    return feedbackDialog()?.open(code, outcome, issueNumber, opener) === true;
  }

  // A single viewport-positioned tooltip avoids clipping inside card/panel overflow
  // and allows mouse, keyboard and touch users to discover the action.
  let tooltipApi = null;
  function enableTooltips() {
    if (tooltipApi) return tooltipApi;
    if (typeof document === "undefined") return null;
    const tip = document.createElement("div");
    tip.id = "muse-action-tooltip";
    tip.setAttribute("role", "tooltip");
    tip.hidden = true;
    document.body.append(tip);
    let active = null;
    let oldDescription = null;
    let dismissTimer = null;
    let lastPointerWasTouch = false;

    function stopTimer() {
      if (dismissTimer !== null) window.clearTimeout(dismissTimer);
      dismissTimer = null;
    }
    function hide() {
      stopTimer();
      if (active) {
        if (oldDescription === null) active.removeAttribute("aria-describedby");
        else active.setAttribute("aria-describedby", oldDescription);
      }
      active = null;
      oldDescription = null;
      tip.hidden = true;
    }
    function show(target) {
      if (!target || !target.isConnected || !target.dataset.tooltip) return hide();
      stopTimer();
      if (active !== target) {
        hide();
        active = target;
        oldDescription = target.getAttribute("aria-describedby");
        target.setAttribute("aria-describedby",
          (oldDescription ? oldDescription + " " : "") + tip.id);
      }
      tip.textContent = target.dataset.tooltip;
      tip.hidden = false;
      const rect = target.getBoundingClientRect();
      const bounds = tip.getBoundingClientRect();
      const viewportWidth = document.documentElement.clientWidth;
      const viewportHeight = document.documentElement.clientHeight;
      const left = Math.max(10, Math.min(rect.left + rect.width / 2 - bounds.width / 2,
        viewportWidth - bounds.width - 10));
      let top = rect.top - bounds.height - 10;
      if (top < 8) top = rect.bottom + 10;
      if (top + bounds.height > viewportHeight - 8) {
        top = Math.max(8, rect.top - bounds.height - 10);
      }
      tip.style.left = Math.round(left) + "px";
      tip.style.top = Math.round(top) + "px";
    }
    function getTarget(event) {
      return event.target instanceof Element ? event.target.closest("[data-tooltip]") : null;
    }
    document.addEventListener("pointerover", event => {
      if (event.pointerType !== "touch") {
        lastPointerWasTouch = false;
        const target = getTarget(event);
        if (target) show(target);
      }
    });
    document.addEventListener("pointerout", event => {
      if (event.pointerType !== "touch" && active && !active.contains(event.relatedTarget)
        && !active.contains(document.activeElement)) hide();
    });
    document.addEventListener("focusin", event => {
      const target = getTarget(event);
      if (target) {
        show(target);
        if (lastPointerWasTouch) dismissTimer = window.setTimeout(hide, 2400);
      }
    });
    document.addEventListener("focusout", event => {
      if (active === event.target) hide();
    });
    document.addEventListener("pointerdown", event => {
      lastPointerWasTouch = event.pointerType === "touch";
      if (!lastPointerWasTouch) return;
      const target = getTarget(event);
      if (!target) return hide();
      show(target);
      dismissTimer = window.setTimeout(hide, 2400);
    });
    document.addEventListener("click", event => {
      if (getTarget(event)?.tagName === "A") hide();
    });
    document.addEventListener("keydown", event => {
      lastPointerWasTouch = false;
      if (event.key === "Escape") hide();
    });
    window.addEventListener("scroll", hide, { passive: true, capture: true });
    window.addEventListener("resize", hide, { passive: true });
    tooltipApi = { show, hide, refresh() {
      if (active && active.isConnected) {
        show(active);
        if (lastPointerWasTouch) dismissTimer = window.setTimeout(hide, 2400);
      } else hide();
    } };
    return tooltipApi;
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", enableTooltips, { once: true });
    } else {
      enableTooltips();
    }
  }

  return { STORAGE_KEY, COPIED_STORAGE_KEY, MAX_SAVED, tokenPotential, parseSaved, parseCopied,
    rememberCopiedCode, museInviteUrl, activityDate, compareCodes, validInstant, lifecycleTime, refreshRelativeTimes, listingTime, isReportedExhausted, matchesAvailability, quickFeedbackUrl,
    feedbackComment, ownerCountComment, prepareOwnerCountComment, issueNumberFor, openFeedbackDialog, enableTooltips };
});
