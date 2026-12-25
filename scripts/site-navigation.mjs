/**
 * Canonical navigation shared by home, country map and generated code details.
 * Static home/map headers are checked against this source in site-navigation.test.mjs.
 * Use relative URLs so GitHub Pages PR previews resolve links under their own base.
 */
export function renderSiteHeader({prefix = "./", current = "home"} = {}) {
  if (!["./", "../", "../../"].includes(prefix) ||
      !["home", "countries", "detail", "contributors"].includes(current)) {
    throw Error("Unexpected navigation context");
  }
  const home = prefix;
  const countries = current === "countries" ? "./" : prefix + "countries/";
  const share = "https://github.com/ePlus-DEV/muse-invite-hub/issues/new?template=share-code.yml";
  const active = page => current === page ? ' aria-current="page"' : "";
  const navLink = (href, page, icon, label) =>
    `        <a href="${href}"${active(page)}><i class="${icon}" aria-hidden="true"></i> ${label}</a>`;
  return `  <header class="site-header">
    <div class="container nav-shell">
      <a class="brand" href="${home}" aria-label="Muse Invite Hub homepage">
        <span class="brand-icon" aria-hidden="true"><img src="${prefix}assets/favicon.svg" width="42" height="42" alt=""></span>
        <span class="brand-type"><strong>Muse Invite Hub</strong><small>COMMUNITY</small></span>
      </a>
      <nav class="nav-links" id="site-nav" aria-label="Main navigation">
${navLink(home, "home", "fa-solid fa-house", "Home")}
${navLink(countries, "countries", "fa-solid fa-earth-americas", "Country map")}
${navLink(current === "home" ? "#about" : prefix + "#about", "about", "fa-regular fa-circle-question", "About")}
        <a href="https://github.com/ePlus-DEV/muse-invite-hub" target="_blank" rel="noopener noreferrer"><i class="fa-brands fa-github" aria-hidden="true"></i> GitHub</a>
        <a href="https://t.me/muse_invite_hub" target="_blank" rel="noopener noreferrer"><i class="fa-brands fa-telegram" aria-hidden="true"></i> Telegram</a>
        <a class="nav-mobile-share" href="${share}" data-contribute-trigger aria-haspopup="dialog"><i class="fa-solid fa-plus" aria-hidden="true"></i> Share code</a>
      </nav>
      <a class="button button-primary nav-share" href="${share}" data-contribute-trigger aria-haspopup="dialog"><i class="fa-solid fa-plus" aria-hidden="true"></i> Share code</a>
      <button class="view-button" id="view-button" type="button" aria-label="Appearance" title="Appearance" aria-haspopup="dialog" aria-controls="view-dialog" data-nav-dialog-trigger hidden><i class="fa-solid fa-sliders" aria-hidden="true"></i></button>
      <button class="nav-toggle" type="button" aria-label="Open navigation menu" aria-expanded="false" aria-controls="site-nav"><i class="fa-solid fa-bars" aria-hidden="true"></i></button>
    </div>
  </header>`;
}

/** Canonical appearance settings, used on every public page. */
export function renderAppearanceDialog() {
  return `  <dialog class="view-dialog" id="view-dialog" aria-labelledby="view-title">
    <form method="dialog">
      <div class="view-heading">
        <h2 id="view-title">Appearance</h2>
        <button type="submit" aria-label="Close">×</button>
      </div>
      <div class="view-tabs" role="tablist" aria-label="Appearance settings" hidden>
        <button id="view-tab-style" type="button" role="tab" aria-controls="view-panel-style" aria-selected="true" tabindex="0"><i class="fa-solid fa-palette" aria-hidden="true"></i> Style</button>
        <button id="view-tab-browse" type="button" role="tab" aria-controls="view-panel-browse" aria-selected="false" tabindex="-1"><i class="fa-solid fa-list-ul" aria-hidden="true"></i> Browse</button>
      </div>
      <div class="view-body">
        <div id="view-panel-style" role="tabpanel" aria-labelledby="view-tab-style">
          <fieldset>
            <legend>Theme</legend>
            <div class="theme-options">
              <label><input type="radio" name="theme" value="light" checked><i class="fa-solid fa-sun" aria-hidden="true"></i> Light</label>
              <label><input type="radio" name="theme" value="dark"><i class="fa-solid fa-moon" aria-hidden="true"></i> Dark</label>
              <label><input type="radio" name="theme" value="system"><i class="fa-solid fa-display" aria-hidden="true"></i> System</label>
            </div>
          </fieldset>
          <fieldset>
            <legend>Accent color</legend>
            <div class="accent-options">
              <label><input type="radio" name="accent" value="blue" checked><span class="accent-swatch" data-color="blue" aria-hidden="true"></span>Blue</label>
              <label><input type="radio" name="accent" value="violet"><span class="accent-swatch" data-color="violet" aria-hidden="true"></span>Violet</label>
              <label><input type="radio" name="accent" value="teal"><span class="accent-swatch" data-color="teal" aria-hidden="true"></span>Teal</label>
              <label><input type="radio" name="accent" value="rose"><span class="accent-swatch" data-color="rose" aria-hidden="true"></span>Rose</label>
              <label><input type="radio" name="accent" value="orange"><span class="accent-swatch" data-color="orange" aria-hidden="true"></span>Orange</label>
              <label><input type="radio" name="accent" value="indigo"><span class="accent-swatch" data-color="indigo" aria-hidden="true"></span>Indigo</label>
            </div>
          </fieldset>
          <fieldset>
            <legend>Layout</legend>
            <div class="view-options">
              <label><span class="view-thumbnail classic-thumb" aria-hidden="true"></span>
                <input type="radio" name="layout" value="classic" checked> Classic</label>
              <label><span class="view-thumbnail ticket-thumb" aria-hidden="true"></span>
                <input type="radio" name="layout" value="ticket"> Ticket</label>
            </div>
          </fieldset>
        </div>
        <div id="view-panel-browse" role="tabpanel" aria-labelledby="view-tab-browse">
          <fieldset>
            <legend>Browse codes</legend>
            <div class="browse-options">
              <label><input type="radio" name="browse" value="more" checked><i class="fa-solid fa-list-ul" aria-hidden="true"></i><span>Load more</span></label>
              <label><input type="radio" name="browse" value="pages"><i class="fa-solid fa-book-open" aria-hidden="true"></i><span>Pagination</span></label>
              <label><input type="radio" name="browse" value="auto"><i class="fa-solid fa-infinity" aria-hidden="true"></i><span>Auto-scroll</span></label>
            </div>
            <label class="view-page-size" for="view-page-size">Codes at a time
              <select id="view-page-size" name="pageSize">
                <option value="12" selected>12</option>
                <option value="24">24</option>
                <option value="48">48</option>
                <option value="96">96</option>
              </select>
            </label>
          </fieldset>
        </div>
      </div>
      <div class="view-heading view-actions">
        <button type="submit" class="button button-primary">Done</button>
      </div>
    </form>
  </dialog>`;
}
