(() => {
  "use strict";
  // Other pages use the same Appearance dialog and save Home directory
  // preferences without applying directory-only DOM changes to this page.
  function setupOtherPageAppearance() {
    const dialog = document.getElementById("view-dialog");
    const button = document.getElementById("view-button");
    const form = dialog?.querySelector("form");
    if (!button || typeof dialog?.showModal !== "function" || !form?.elements?.layout ||
        !form.elements.browse || !form.elements.pageSize) return;
    const viewKey = "muse.directory.view.v1";
    function normalize(value) {
      return {
        layout: value?.layout === "ticket" ? "ticket" : "classic",
        browse: ["auto", "pages"].includes(value?.browse) ? value.browse : "more",
        pageSize: [12, 24, 48, 96].find(size => value?.pageSize === size || value?.pageSize === String(size)) ?? 12
      };
    }
    function readStored() {
      return normalize(JSON.parse(window.localStorage.getItem(viewKey)));
    }
    if (document.getElementById("code-grid")) {
      // Home already binds the dialog and applies layout changes in app.js.
      // Refresh its form on back-forward navigation or a change in another tab.
      const refreshHome = () => {
        let next;
        try { next = readStored(); } catch { return; }
        if (form.elements.layout.value === next.layout && form.elements.browse.value === next.browse &&
            form.elements.pageSize.value === String(next.pageSize)) return;
        form.elements.layout.value = next.layout;
        form.elements.browse.value = next.browse;
        form.elements.pageSize.value = String(next.pageSize);
        form.elements.pageSize.dispatchEvent(new Event("change", {bubbles:true}));
      };
      window.addEventListener("storage", event => {
        if (event.key === viewKey || event.key === null) refreshHome();
      });
      return;
    }
    let preference = normalize(null);
    function sync() {
      try { preference = readStored(); }
      catch { /* Blocked storage retains session-only settings. */ }
      form.elements.layout.value = preference.layout;
      form.elements.browse.value = preference.browse;
      form.elements.pageSize.value = String(preference.pageSize);
    }
    sync();
    button.addEventListener("click", () => {
      if (dialog.open) return;
      sync();
      dialog.showModal();
    });
    dialog.addEventListener("close", () => button.focus({ preventScroll: true }));
    form.addEventListener("change", event => {
      if (!["layout", "browse", "pageSize"].includes(event.target.name)) return;
      preference = normalize({layout:form.elements.layout.value,browse:form.elements.browse.value,pageSize:form.elements.pageSize.value});
      try { window.localStorage.setItem(viewKey, JSON.stringify(preference)); }
      catch { /* The current session still remembers the preference. */ }
    });
    window.addEventListener("storage", event => {
      if (event.key === viewKey || event.key === null) sync();
    });
    button.hidden = false;
  }

  setupOtherPageAppearance();
  // A restored document may have missed storage events while it was frozen.
  window.addEventListener("pageshow", event => {
    if (!event.persisted) return;
    try {
      for (const key of ["muse.theme.v1", "muse.accent.v1", "muse.directory.view.v1"]) {
        window.dispatchEvent(new StorageEvent("storage", {key,newValue:window.localStorage.getItem(key)}));
      }
    } catch { /* A blocked store does not override session-only choices. */ }
  });
})();
