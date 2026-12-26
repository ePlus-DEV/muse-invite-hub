/* Shared navigation and accessibility enhancements for all site pages. */
(() => {
  "use strict";

  const normalize = value => value.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f'’]/g, "");

  function setupMarketSearch(panel) {
    const field = panel.querySelector(".market-search input");
    if (!field) return;
    const result = panel.querySelector(".market-results");
    const members = panel.querySelector("[data-members]")?.dataset.members || "";
    const markets = Array.from(panel.querySelectorAll("li[data-country]"), row => {
      const code = row.dataset.country;
      const aliases = { EU: members, GB: "UK Britain", US: "USA America", AE: "UAE", KR: "Korea" };
      return { row, code: code.toLowerCase(), name: normalize(row.querySelector(".availability-market").textContent + " " + (aliases[code] || "")) };
    });
    const toggle = panel.querySelector(".market-list-toggle");
    const mobile = toggle && window.matchMedia?.("(max-width: 620px)");
    const compactLimit = 6;
    let expanded = false;
    function filter() {
      const query = normalize(field.value);
      const exactCode = markets.some(market => market.code === query);
      const canCompact = Boolean(mobile?.matches && markets.length > compactLimit);
      let count = 0;
      for (const market of markets) {
        const matches = exactCode ? market.code === query : market.name.includes(query);
        if (matches) count++;
        market.row.hidden = !matches || (canCompact && !query && !expanded && count > compactLimit);
      }
      result.textContent = !query ? "" : count ? count + " of " + markets.length : "No matches";
      if (toggle) {
        toggle.hidden = !canCompact || Boolean(query);
        toggle.setAttribute("aria-expanded", String(expanded));
        toggle.textContent = expanded ? "Show fewer markets" : "Show all " + markets.length + " markets";
      }
    }
    if (toggle && mobile) {
      toggle.addEventListener("click", () => {
        expanded = !expanded;
        filter();
        if (!expanded) toggle.scrollIntoView?.({block: "nearest"});
      });
      if (mobile.addEventListener) mobile.addEventListener("change", filter);
      else mobile.addListener?.(filter);
    }
    field.addEventListener("input", filter);
    field.addEventListener("keydown", event => {
      if (event.key === "Escape") { field.value = ""; filter(); }
    });
    field.closest("label").hidden = false;
    filter();
  }

  // IANA zone.tab, grouped by territory. A device time zone is only a hint.
  const zones = {
    AD: "Europe/Andorra",
    AE: "Asia/Dubai",
    AF: "Asia/Kabul",
    AG: "America/Antigua",
    AI: "America/Anguilla",
    AL: "Europe/Tirane",
    AM: "Asia/Yerevan",
    AO: "Africa/Luanda",
    AQ: "Antarctica/McMurdo Antarctica/Casey Antarctica/Davis Antarctica/DumontDUrville Antarctica/Mawson Antarctica/Palmer Antarctica/Rothera Antarctica/Syowa Antarctica/Troll Antarctica/Vostok Antarctica/South_Pole",
    AR: "America/Argentina/Buenos_Aires America/Argentina/Cordoba America/Argentina/Salta America/Argentina/Jujuy America/Argentina/Tucuman America/Argentina/Catamarca America/Argentina/La_Rioja America/Argentina/San_Juan America/Argentina/Mendoza America/Argentina/San_Luis America/Argentina/Rio_Gallegos America/Argentina/Ushuaia America/Buenos_Aires America/Catamarca America/Cordoba America/Jujuy America/Mendoza America/Argentina/ComodRivadavia America/Rosario",
    AS: "Pacific/Pago_Pago US/Samoa Pacific/Samoa",
    AT: "Europe/Vienna",
    AU: "Australia/Lord_Howe Antarctica/Macquarie Australia/Hobart Australia/Melbourne Australia/Sydney Australia/Broken_Hill Australia/Brisbane Australia/Lindeman Australia/Adelaide Australia/Darwin Australia/Perth Australia/Eucla Australia/ACT Australia/LHI Australia/NSW Australia/North Australia/Queensland Australia/South Australia/Tasmania Australia/Victoria Australia/West Australia/Yancowinna Australia/Canberra Australia/Currie",
    AW: "America/Aruba",
    AX: "Europe/Mariehamn",
    AZ: "Asia/Baku",
    BA: "Europe/Sarajevo",
    BB: "America/Barbados",
    BD: "Asia/Dhaka Asia/Dacca",
    BE: "Europe/Brussels",
    BF: "Africa/Ouagadougou",
    BG: "Europe/Sofia",
    BH: "Asia/Bahrain",
    BI: "Africa/Bujumbura",
    BJ: "Africa/Porto-Novo",
    BL: "America/St_Barthelemy",
    BM: "Atlantic/Bermuda",
    BN: "Asia/Brunei",
    BO: "America/La_Paz",
    BQ: "America/Kralendijk",
    BR: "America/Noronha America/Belem America/Fortaleza America/Recife America/Araguaina America/Maceio America/Bahia America/Sao_Paulo America/Campo_Grande America/Cuiaba America/Santarem America/Porto_Velho America/Boa_Vista America/Manaus America/Eirunepe America/Rio_Branco Brazil/Acre Brazil/DeNoronha Brazil/East Brazil/West America/Porto_Acre",
    BS: "America/Nassau",
    BT: "Asia/Thimphu Asia/Thimbu",
    BW: "Africa/Gaborone",
    BY: "Europe/Minsk",
    BZ: "America/Belize",
    CA: "America/St_Johns America/Halifax America/Glace_Bay America/Moncton America/Goose_Bay America/Blanc-Sablon America/Toronto America/Iqaluit America/Atikokan America/Winnipeg America/Resolute America/Rankin_Inlet America/Regina America/Swift_Current America/Edmonton America/Cambridge_Bay America/Inuvik America/Vancouver America/Creston America/Dawson_Creek America/Fort_Nelson America/Whitehorse America/Dawson Canada/Atlantic Canada/Central Canada/Eastern Canada/Mountain Canada/Newfoundland Canada/Pacific Canada/Saskatchewan Canada/Yukon America/Montreal America/Nipigon America/Pangnirtung America/Rainy_River America/Thunder_Bay America/Yellowknife America/Coral_Harbour",
    CC: "Indian/Cocos",
    CD: "Africa/Kinshasa Africa/Lubumbashi",
    CF: "Africa/Bangui",
    CG: "Africa/Brazzaville",
    CH: "Europe/Zurich Europe/Busingen",
    CI: "Africa/Abidjan",
    CK: "Pacific/Rarotonga",
    CL: "America/Santiago America/Coyhaique America/Punta_Arenas Pacific/Easter Chile/Continental Chile/EasterIsland",
    CM: "Africa/Douala",
    CN: "Asia/Shanghai Asia/Urumqi Asia/Chongqing Asia/Harbin Asia/Kashgar Asia/Chungking",
    CO: "America/Bogota",
    CR: "America/Costa_Rica",
    CU: "America/Havana",
    CV: "Atlantic/Cape_Verde",
    CW: "America/Curacao America/Kralendijk America/Lower_Princes",
    CX: "Indian/Christmas",
    CY: "Asia/Nicosia Asia/Famagusta Europe/Nicosia",
    CZ: "Europe/Prague Europe/Bratislava",
    DE: "Europe/Berlin Europe/Busingen",
    DJ: "Africa/Djibouti",
    DK: "Europe/Copenhagen",
    DM: "America/Dominica",
    DO: "America/Santo_Domingo",
    DZ: "Africa/Algiers",
    EC: "America/Guayaquil Pacific/Galapagos",
    EE: "Europe/Tallinn",
    EG: "Africa/Cairo",
    EH: "Africa/El_Aaiun",
    ER: "Africa/Asmara Africa/Asmera",
    ES: "Europe/Madrid Africa/Ceuta Atlantic/Canary",
    ET: "Africa/Addis_Ababa",
    FI: "Europe/Helsinki Europe/Mariehamn",
    FJ: "Pacific/Fiji",
    FK: "Atlantic/Stanley",
    FM: "Pacific/Chuuk Pacific/Pohnpei Pacific/Kosrae Pacific/Truk Pacific/Yap Pacific/Ponape",
    FO: "Atlantic/Faroe Atlantic/Faeroe",
    FR: "Europe/Paris",
    GA: "Africa/Libreville",
    GB: "Europe/London Europe/Belfast",
    GD: "America/Grenada",
    GE: "Asia/Tbilisi",
    GF: "America/Cayenne",
    GG: "Europe/Guernsey",
    GH: "Africa/Accra",
    GI: "Europe/Gibraltar",
    GL: "America/Nuuk America/Danmarkshavn America/Scoresbysund America/Thule America/Godthab",
    GM: "Africa/Banjul",
    GN: "Africa/Conakry",
    GP: "America/Guadeloupe",
    GQ: "Africa/Malabo",
    GR: "Europe/Athens",
    GS: "Atlantic/South_Georgia",
    GT: "America/Guatemala",
    GU: "Pacific/Guam",
    GW: "Africa/Bissau",
    GY: "America/Guyana",
    HK: "Asia/Hong_Kong",
    HN: "America/Tegucigalpa",
    HR: "Europe/Zagreb",
    HT: "America/Port-au-Prince",
    HU: "Europe/Budapest",
    ID: "Asia/Jakarta Asia/Pontianak Asia/Makassar Asia/Jayapura Asia/Ujung_Pandang",
    IE: "Europe/Dublin",
    IL: "Asia/Jerusalem Asia/Tel_Aviv",
    IM: "Europe/Isle_of_Man",
    IN: "Asia/Kolkata Asia/Calcutta",
    IO: "Indian/Chagos",
    IQ: "Asia/Baghdad",
    IR: "Asia/Tehran",
    IS: "Atlantic/Reykjavik",
    IT: "Europe/Rome Europe/San_Marino Europe/Vatican",
    JE: "Europe/Jersey",
    JM: "America/Jamaica",
    JO: "Asia/Amman",
    JP: "Asia/Tokyo",
    KE: "Africa/Nairobi",
    KG: "Asia/Bishkek",
    KH: "Asia/Phnom_Penh",
    KI: "Pacific/Tarawa Pacific/Kanton Pacific/Kiritimati Pacific/Enderbury",
    KM: "Indian/Comoro",
    KN: "America/St_Kitts",
    KP: "Asia/Pyongyang",
    KR: "Asia/Seoul",
    KW: "Asia/Kuwait",
    KY: "America/Cayman",
    KZ: "Asia/Almaty Asia/Qyzylorda Asia/Qostanay Asia/Aqtobe Asia/Aqtau Asia/Atyrau Asia/Oral",
    LA: "Asia/Vientiane",
    LB: "Asia/Beirut",
    LC: "America/St_Lucia",
    LI: "Europe/Vaduz",
    LK: "Asia/Colombo",
    LR: "Africa/Monrovia",
    LS: "Africa/Maseru",
    LT: "Europe/Vilnius",
    LU: "Europe/Luxembourg",
    LV: "Europe/Riga",
    LY: "Africa/Tripoli",
    MA: "Africa/Casablanca",
    MC: "Europe/Monaco",
    MD: "Europe/Chisinau Europe/Tiraspol",
    ME: "Europe/Podgorica",
    MF: "America/Marigot",
    MG: "Indian/Antananarivo",
    MH: "Pacific/Majuro Pacific/Kwajalein",
    MK: "Europe/Skopje",
    ML: "Africa/Bamako Africa/Timbuktu",
    MM: "Asia/Yangon Asia/Rangoon",
    MN: "Asia/Ulaanbaatar Asia/Hovd Asia/Choibalsan Asia/Ulan_Bator",
    MO: "Asia/Macau Asia/Macao",
    MP: "Pacific/Saipan",
    MQ: "America/Martinique",
    MR: "Africa/Nouakchott",
    MS: "America/Montserrat",
    MT: "Europe/Malta",
    MU: "Indian/Mauritius",
    MV: "Indian/Maldives",
    MW: "Africa/Blantyre",
    MX: "America/Mexico_City America/Cancun America/Merida America/Monterrey America/Matamoros America/Chihuahua America/Ciudad_Juarez America/Ojinaga America/Mazatlan America/Bahia_Banderas America/Hermosillo America/Tijuana Mexico/BajaNorte Mexico/BajaSur Mexico/General America/Ensenada America/Santa_Isabel",
    MY: "Asia/Kuala_Lumpur Asia/Kuching",
    MZ: "Africa/Maputo",
    NA: "Africa/Windhoek",
    NC: "Pacific/Noumea",
    NE: "Africa/Niamey",
    NF: "Pacific/Norfolk",
    NG: "Africa/Lagos",
    NI: "America/Managua",
    NL: "Europe/Amsterdam",
    NO: "Europe/Oslo Arctic/Longyearbyen Atlantic/Jan_Mayen",
    NP: "Asia/Kathmandu Asia/Katmandu",
    NR: "Pacific/Nauru",
    NU: "Pacific/Niue",
    NZ: "Pacific/Auckland Pacific/Chatham",
    OM: "Asia/Muscat",
    PA: "America/Panama",
    PE: "America/Lima",
    PF: "Pacific/Tahiti Pacific/Marquesas Pacific/Gambier",
    PG: "Pacific/Port_Moresby Pacific/Bougainville",
    PH: "Asia/Manila",
    PK: "Asia/Karachi",
    PL: "Europe/Warsaw",
    PM: "America/Miquelon",
    PN: "Pacific/Pitcairn",
    PR: "America/Puerto_Rico",
    PS: "Asia/Gaza Asia/Hebron",
    PT: "Europe/Lisbon Atlantic/Madeira Atlantic/Azores",
    PW: "Pacific/Palau",
    PY: "America/Asuncion",
    QA: "Asia/Qatar",
    RE: "Indian/Reunion",
    RO: "Europe/Bucharest",
    RS: "Europe/Belgrade Europe/Podgorica",
    RU: "Europe/Kaliningrad Europe/Moscow Europe/Kirov Europe/Volgograd Europe/Astrakhan Europe/Saratov Europe/Ulyanovsk Europe/Samara Asia/Yekaterinburg Asia/Omsk Asia/Novosibirsk Asia/Barnaul Asia/Tomsk Asia/Novokuznetsk Asia/Krasnoyarsk Asia/Irkutsk Asia/Chita Asia/Yakutsk Asia/Khandyga Asia/Vladivostok Asia/Ust-Nera Asia/Magadan Asia/Sakhalin Asia/Srednekolymsk Asia/Kamchatka Asia/Anadyr",
    UA: "Europe/Simferopol Europe/Kyiv Europe/Uzhgorod Europe/Zaporozhye Europe/Kiev",
    RW: "Africa/Kigali",
    SA: "Asia/Riyadh",
    SB: "Pacific/Guadalcanal",
    SC: "Indian/Mahe",
    SD: "Africa/Khartoum",
    SE: "Europe/Stockholm",
    SG: "Asia/Singapore",
    SH: "Atlantic/St_Helena",
    SI: "Europe/Ljubljana",
    SJ: "Arctic/Longyearbyen",
    SK: "Europe/Bratislava",
    SL: "Africa/Freetown",
    SM: "Europe/San_Marino",
    SN: "Africa/Dakar",
    SO: "Africa/Mogadishu",
    SR: "America/Paramaribo",
    SS: "Africa/Juba",
    ST: "Africa/Sao_Tome",
    SV: "America/El_Salvador",
    SX: "America/Lower_Princes",
    SY: "Asia/Damascus",
    SZ: "Africa/Mbabane",
    TC: "America/Grand_Turk",
    TD: "Africa/Ndjamena",
    TF: "Indian/Kerguelen",
    TG: "Africa/Lome",
    TH: "Asia/Bangkok",
    TJ: "Asia/Dushanbe",
    TK: "Pacific/Fakaofo",
    TL: "Asia/Dili",
    TM: "Asia/Ashgabat Asia/Ashkhabad",
    TN: "Africa/Tunis",
    TO: "Pacific/Tongatapu",
    TR: "Europe/Istanbul Asia/Istanbul",
    TT: "America/Port_of_Spain America/Marigot America/St_Barthelemy",
    TV: "Pacific/Funafuti",
    TW: "Asia/Taipei",
    TZ: "Africa/Dar_es_Salaam",
    UG: "Africa/Kampala",
    UM: "Pacific/Midway Pacific/Wake",
    US: "America/New_York America/Detroit America/Kentucky/Louisville America/Kentucky/Monticello America/Indiana/Indianapolis America/Indiana/Vincennes America/Indiana/Winamac America/Indiana/Marengo America/Indiana/Petersburg America/Indiana/Vevay America/Chicago America/Indiana/Tell_City America/Indiana/Knox America/Menominee America/North_Dakota/Center America/North_Dakota/New_Salem America/North_Dakota/Beulah America/Denver America/Boise America/Phoenix America/Los_Angeles America/Anchorage America/Juneau America/Sitka America/Metlakatla America/Yakutat America/Nome America/Adak Pacific/Honolulu US/Alaska US/Aleutian US/Arizona US/Central US/East-Indiana US/Eastern US/Hawaii US/Indiana-Starke US/Michigan US/Mountain US/Pacific America/Indianapolis America/Knox_IN America/Louisville America/Atka America/Fort_Wayne America/Shiprock Pacific/Johnston",
    UY: "America/Montevideo",
    UZ: "Asia/Samarkand Asia/Tashkent",
    VA: "Europe/Vatican",
    VC: "America/St_Vincent",
    VE: "America/Caracas",
    VG: "America/Tortola",
    VI: "America/St_Thomas America/Virgin",
    VN: "Asia/Ho_Chi_Minh Asia/Saigon",
    VU: "Pacific/Efate",
    WF: "Pacific/Wallis",
    WS: "Pacific/Apia",
    YE: "Asia/Aden",
    YT: "Indian/Mayotte",
    ZA: "Africa/Johannesburg",
    ZM: "Africa/Lusaka",
    ZW: "Africa/Harare",
  };

  function setupVisitorCountry() {
    const intro = document.querySelector(".hero-intro, .detail-page-intro, .countries-lead");
    if (!intro || !Intl.DisplayNames) return;
    const markets = new Set(Array.from(document.querySelectorAll(
      "li[data-country], .country-card:not(.reported-card)[data-code]"
    ), row => row.dataset.country || row.dataset.code));
    if (!markets.size) return;
    const eu = new Set("AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE".split(" "));
    const names = new Intl.DisplayNames(["en"], { type: "region" });
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "visitor-country";
    trigger.setAttribute("aria-haspopup", "dialog");
    const panel = document.createElement("dialog");
    if (!panel.showModal) return;
    panel.className = "market-picker";
    panel.setAttribute("aria-labelledby", "market-picker-title");
    panel.innerHTML = `
      <header><strong id="market-picker-title">Muse availability</strong>
        <button type="button" aria-label="Close">×</button></header>
      <small></small>
      <p role="status"></p>
      <input type="search" aria-label="Search countries or regions" placeholder="Search countries or regions" autocomplete="off">
      <div class="market-options" role="group" aria-label="Countries and regions"></div>
      <p class="market-empty" role="status" hidden>No countries found.</p>`;
    const search = panel.querySelector("input");
    const list = panel.querySelector(".market-options");
    const result = panel.querySelector("[role=status]");
    const caption = panel.querySelector("small");
    const empty = panel.querySelector(".market-empty");
    const codes = [...Object.keys(zones), "BV", "HM", "XK"];
    codes.sort((a, b) => names.of(a).localeCompare(names.of(b), "en"));
    const flag = code => String.fromCodePoint(...Array.from(code, c => 127397 + c.charCodeAt(0)));
    const detailHint = document.createElement("small");
    detailHint.className = "market-eligibility";
    let selected = "";
    let manual = false;

    function show(code, source) {
      selected = code;
      const regional = markets.has("EU") && eu.has(code);
      const listed = regional || markets.has(code);
      detailHint.textContent = !code ? "" : listed
        ? "Account eligibility may vary." : "An invite can’t bypass regional restrictions.";
      const name = code && names.of(code);
      const status = regional ? "EU rollout · 18+" : listed ? "Rollout announced" : "Not listed";
      trigger.textContent = code ? flag(code) + " " + name + " · " + status : "Check availability";
      trigger.setAttribute("aria-label", trigger.textContent + ". Choose country or region");
      caption.textContent = code ? source + " · " + name : "Choose a country or region";
      result.textContent = !code ? "" : listed
        ? (regional ? "EU rollout announced for adults (18+)." : "Muse rollout announced.") + " Account eligibility may vary."
        : "No verified Muse launch announcement for " + name + ". An invite can’t bypass regional restrictions.";
    }

    function filter() {
      const query = normalize(search.value);
      let count = 0;
      for (const option of list.children) {
        option.hidden = !normalize(option.textContent).includes(query) && option.value.toLowerCase() !== query;
        if (!option.hidden) count++;
      }
      list.scrollTop = 0;
      empty.hidden = count > 0;
      list.hidden = count === 0;
    }
    search.addEventListener("input", filter);
    list.addEventListener("click", event => {
      const option = event.target.closest("button");
      if (!option) return;
      manual = true;
      show(option.value, "Selected country or region");
      panel.close();
    });
    panel.querySelector("button").addEventListener("click", () => panel.close());
    panel.addEventListener("click", event => {
      if (event.target !== panel) return;
      const r = panel.getBoundingClientRect();
      if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) panel.close();
    });
    const desktop = matchMedia("(min-width: 641px)");
    function positionPicker() {
      if (!desktop.matches) return;
      const rect = trigger.getBoundingClientRect();
      panel.style.left = Math.max(12, Math.min(rect.left, innerWidth - panel.offsetWidth - 12)) + "px";
      panel.style.top = Math.max(12, Math.min(rect.bottom + 6, innerHeight - panel.offsetHeight - 12)) + "px";
    }
    panel.addEventListener("close", () => window.removeEventListener("resize", positionPicker));
    trigger.addEventListener("click", () => {
      search.value = "";
      list.replaceChildren();
      const ordered = selected ? [selected, ...codes.filter(code => code !== selected)] : codes;
      for (const code of ordered) {
        const option = document.createElement("button");
        option.type = "button";
        option.value = code;
        option.textContent = flag(code) + "  " + names.of(code);
        option.setAttribute("aria-pressed", String(code === selected));
        list.append(option);
      }
      filter();
      panel.showModal();
      positionPicker();
      window.addEventListener("resize", positionPicker);
      if (desktop.matches) search.focus();
    });

    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    // A territory's own zone takes precedence over aliases in neighboring entries.
    const guess = zone && (codes.find(code => zones[code]?.split(" ")[0] === zone) ||
      codes.find(code => zones[code]?.split(" ").includes(zone)));
    show(guess || "", guess ? "Estimated from time zone" : "Check Muse availability");
    document.body.append(panel);
    const eyebrow = document.querySelector(".hero-content .eyebrow");
    if (eyebrow) {
      const row = document.createElement("div");
      row.className = "hero-market";
      eyebrow.before(row);
      row.append(eyebrow, trigger);
    } else if (intro.matches(".detail-page-intro")) {
      intro.append(trigger, detailHint);
    } else {
      intro.after(trigger);
    }

    // Only the custom domain may expose Cloudflare's same-origin trace.
    if (location.hostname !== "muse.eplus.dev" || !globalThis.AbortSignal?.timeout) return;
    fetch("/cdn-cgi/trace", {
      credentials: "omit", cache: "no-store", redirect: "error",
      referrerPolicy: "no-referrer", signal: AbortSignal.timeout(2500)
    }).then(response => response.ok ? response.text() : "").then(body => {
      const country = /^loc=([A-Z]{2})$/m.exec(body)?.[1];
      if (!manual && !panel.open && codes.includes(country)) {
        show(country, "Estimated from IP");
      }
    }).catch(() => { /* Keep the local estimate or manual picker. */ });
  }

  // Theme is global to the origin; directory layout and browsing remain independent.
  function setupTheme() {
    const root = document.documentElement;
    if (!root?.setAttribute) return;
    const key = "muse.theme.v1";
    const system = window.matchMedia?.("(prefers-color-scheme: dark)");
    const valid = value => ["light", "dark", "system"].includes(value) ? value : "light";
    const read = () => {
      try { return valid(window.localStorage.getItem(key)); }
      catch { return "light"; }
    };
    const choices = Array.from(document.querySelectorAll?.('input[name="theme"]') || []);
    const accentKey = "muse.accent.v1";
    const validAccent = value => ["blue", "violet", "teal", "rose", "orange", "indigo"].includes(value) ? value : "blue";
    const readAccent = () => {
      try { return validAccent(window.localStorage.getItem(accentKey)); }
      catch { return "blue"; }
    };
    const accents = Array.from(document.querySelectorAll?.('input[name="accent"]') || []);
    let accent = readAccent();
    let preference = read();
    function apply() {
      const resolved = preference === "system" ? (system?.matches ? "dark" : "light") : preference;
      root.setAttribute("data-theme", resolved);
      document.querySelector('meta[name="theme-color"]')?.setAttribute("content",
        resolved === "dark" ? "#101827" : "#f4f6f9");
      root.setAttribute("data-accent", accent);
      for (const choice of choices) choice.checked = choice.value === preference;
      for (const choice of accents) choice.checked = choice.value === accent;
    }
    for (const choice of choices) choice.addEventListener("change", () => {
      if (!choice.checked) return;
      preference = valid(choice.value);
      try { window.localStorage.setItem(key, preference); } catch { /* Session-only setting. */ }
      apply();
    });
    for (const choice of accents) choice.addEventListener("change", () => {
      if (!choice.checked) return;
      accent = validAccent(choice.value);
      try { window.localStorage.setItem(accentKey, accent); } catch { /* Session-only setting. */ }
      apply();
    });
    const systemChanged = () => { if (preference === "system") apply(); };
    if (system?.addEventListener) system.addEventListener("change", systemChanged);
    else system?.addListener?.(systemChanged);
    window.addEventListener("storage", event => {
      if (event.key !== key && event.key !== accentKey && event.key !== null) return;
      if (event.key === null || event.key === key) preference = event.key === null ? read() : valid(event.newValue);
      if (event.key === null || event.key === accentKey) accent = event.key === null ? readAccent() : validAccent(event.newValue);
      apply();
    });
    apply();
  }

  // Keep the tab rail outside the scroll region. Progressive enhancement:
  // if the tab controls are unavailable, both settings groups remain visible.
  function setupAppearanceTabs() {
    const dialog = document.getElementById("view-dialog");
    const list = dialog?.querySelector(".view-tabs");
    const body = dialog?.querySelector(".view-body");
    if (!list || !body) return;
    const tabs = Array.from(list.querySelectorAll('[role="tab"]'));
    const panels = tabs.map(tab => document.getElementById(tab.getAttribute("aria-controls")));
    if (tabs.length < 2 || panels.some(panel => !panel || !body.contains(panel))) return;

    function activate(index, focus = false) {
      tabs.forEach((tab, i) => {
        const selected = i === index;
        tab.setAttribute("aria-selected", String(selected));
        tab.tabIndex = selected ? 0 : -1;
        panels[i].hidden = !selected;
      });
      body.scrollTop = 0;
      if (focus) tabs[index].focus({ preventScroll: true });
    }

    tabs.forEach((tab, index) => {
      tab.addEventListener("click", () => activate(index));
      tab.addEventListener("keydown", event => {
        let next;
        if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
        else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = tabs.length - 1;
        else return;
        event.preventDefault();
        activate(next, true);
      });
    });
    dialog.addEventListener("close", () => activate(0));
    activate(0);
    list.hidden = false;
  }

  function initialize() {
    setupTheme();
    setupAppearanceTabs();
    try { setupVisitorCountry(); } catch { /* Keep navigation usable on older browsers. */ }
    document.querySelectorAll?.(".availability-content").forEach(setupMarketSearch);
    const about = document.getElementById("about");
    const aboutDisclosure = about?.querySelector("details.help-disclosure");
    const topButton = document.getElementById("back-to-top");
    const prefersReducedMotion = () =>
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const behavior = () => prefersReducedMotion() ? "auto" : "smooth";

    // All page types share the same header, links, and accessible mobile menu.
    // Keep static links usable when JavaScript is unavailable.
    const header = document.querySelector(".site-header");
    const nav = header?.querySelector(".nav-links");
    const toggle = header?.querySelector(".nav-toggle");
    if (header && nav && toggle) {
      const closeMenu = (focusToggle = false) => {
        nav.classList.remove("is-open");
        toggle.setAttribute("aria-expanded", "false");
        toggle.setAttribute("aria-label", "Open navigation menu");
        if (focusToggle) toggle.focus();
      };
      toggle.addEventListener("click", () => {
        const opening = !nav.classList.contains("is-open");
        nav.classList.toggle("is-open", opening);
        toggle.setAttribute("aria-expanded", String(opening));
        toggle.setAttribute("aria-label", opening ? "Close navigation menu" : "Open navigation menu");
      });
      nav.addEventListener("click", event => {
        if (event.target.closest("a")) closeMenu();
      });
      header.querySelector("[data-nav-dialog-trigger]")?.addEventListener("click", () => closeMenu());
      document.addEventListener("pointerdown", event => {
        if (!header.contains(event.target)) closeMenu();
      });
      document.addEventListener("keydown", event => {
        if (event.key === "Escape" && nav.classList.contains("is-open")) closeMenu(true);
      });
      window.addEventListener("resize", () => {
        if (window.innerWidth > 800) closeMenu();
      });
      header.classList.add("nav-enhanced");
    }


    // Preserve the new site UI. Trusted-main detail previews may lack the
    // static contribution dialog; create the same safe, static HTML there.
    const shareLinks = document.querySelectorAll?.("[data-contribute-trigger], .nav-share, .nav-mobile-share") || [];
    let shareDialog = document.getElementById("contribute");
    if (!shareDialog && shareLinks.length && document.createElement && document.body) {
      const path = window.location.pathname || "";
      const prefix = path.includes("/codes/") ? "../../" :
        path.includes("/countries/") ? "../" : "./";
      const github = "https://github.com/ePlus-DEV/muse-invite-hub/issues/new?template=share-code.yml";
      const telegram = "https://t.me/muse_invite_hub_bot";
      const template = document.createElement("template");
      template.innerHTML = `  <dialog id="contribute" class="contribute-dialog" aria-labelledby="contribute-title" aria-describedby="contribute-intro">
    <div class="contribute-dialog-head">
      <div><p class="section-kicker">SHARE WITH THE COMMUNITY</p><h2 id="contribute-title">Choose how to contribute</h2></div>
      <button class="contribute-dialog-close" type="button" data-contribute-close aria-label="Close contribution choices"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
    </div>
    <p id="contribute-intro" class="contribute-dialog-intro">No coding needed. Choose a way to share a public code or help check an existing one.</p>
    <div class="contribute-dialog-body">
      <div class="contribute-dialog-options">
        <a class="contribute-option contribute-option-telegram" href="${telegram}" target="_blank" rel="noopener noreferrer">
          <i class="fa-brands fa-telegram" aria-hidden="true"></i>
          <span><strong>Telegram <small>Mobile-friendly</small></strong><span>Open the Muse Invite Hub bot directly to submit a public code or report feedback. No GitHub sign-in.</span><em>Open Telegram</em></span>
          <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
        </a>
        <a class="contribute-option" href="${github}" target="_blank" rel="noopener noreferrer">
          <i class="fa-brands fa-github" aria-hidden="true"></i>
          <span><strong>GitHub form</strong><span>Share your own public code or a public Threads, X or Facebook source. GitHub sign-in required.</span><em>Open form</em></span>
          <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
        </a>
        <a class="contribute-option" data-contribute-feedback href="${prefix}#codes">
          <i class="fa-regular fa-comment-dots" aria-hidden="true"></i>
          <span><strong>Give code feedback</strong><span>Choose a listed code; posting on its GitHub Issue requires sign-in, or use the Telegram bot.</span><em>Find a code</em></span>
          <i class="fa-solid fa-arrow-right" aria-hidden="true"></i>
        </a>
      </div>
      <div class="contribute-dialog-qr">
        <img src="${prefix}assets/contribute-qr.svg" width="154" height="154" alt="QR code to open the contribution choices on muse.eplus.dev" loading="lazy">
        <strong>Scan with your phone</strong>
        <p>Opens this choice menu on your phone. Select Telegram to chat with our bot.</p>
      </div>
    </div>
    <p class="contribute-dialog-safety"><i class="fa-solid fa-shield-halved" aria-hidden="true"></i> Telegram requires your consent before publishing your public @username. Submissions require review; invite code validity is not guaranteed.</p>
    <p class="contribute-dialog-channel"><i class="fa-brands fa-telegram" aria-hidden="true"></i> Just want new-code alerts? <a href="https://t.me/muse_invite_hub" target="_blank" rel="noopener noreferrer">Join @muse_invite_hub on Telegram</a>.</p>
  </dialog>`;
      shareDialog = template.content?.firstElementChild || null;
      if (shareDialog) document.body.append(shareDialog);
    }
    if (shareDialog && typeof shareDialog.showModal === "function") {
      const openShare = () => { if (!shareDialog.open) shareDialog.showModal(); };
      shareLinks.forEach(link => link.addEventListener("click", event => {
        event.preventDefault();
        openShare();
      }));
      shareDialog.querySelector("[data-contribute-close]")?.addEventListener("click", () => shareDialog.close());
      shareDialog.querySelector("[data-contribute-feedback]")?.addEventListener("click", () => shareDialog.close());
      shareDialog.addEventListener("click", event => {
        if (event.target === shareDialog) shareDialog.close();
      });
      const openSharedQr = () => { if (window.location.hash === "#contribute") openShare(); };
      window.addEventListener("hashchange", openSharedQr);
      openSharedQr();
    }

    // About is an actual disclosure. Opening its contents *before* scrolling
    // fixes both repeated clicks and deep links arriving from code detail pages.
    if (about && aboutDisclosure) {
      let loadingObserver = null;

      function revealAbout() {
        aboutDisclosure.open = true;
        if (document.documentElement.classList.contains("is-page-loading")) {
          if (!loadingObserver) {
            loadingObserver = new MutationObserver(() => {
              if (!document.documentElement.classList.contains("is-page-loading")) {
                loadingObserver.disconnect();
                loadingObserver = null;
                if (window.location.hash === "#about") revealAbout();
              }
            });
            loadingObserver.observe(document.documentElement, {
              attributes: true, attributeFilter: ["class"]
            });
          }
          return;
        }
        window.requestAnimationFrame(() => {
          if (window.location.hash === "#about") {
            about.scrollIntoView({ behavior: behavior(), block: "start" });
          }
        });
      }

      document.querySelectorAll('a[href="#about"]').forEach(link => {
        link.addEventListener("click", revealAbout);
      });
      window.addEventListener("hashchange", () => {
        if (window.location.hash === "#about") revealAbout();
      });
      if (window.location.hash === "#about") revealAbout();
    }

    // After-copy channel prompt: shown once per session after a successful
    // copy (app.js/detail.js dispatch muse:code-copied), never on page load
    // and never gating the copy. Dismissing (or joining) persists locally.
    if (document.body && typeof document.createElement === "function" &&
        typeof window.addEventListener === "function") {
      const promptKey = "muse.channelPrompt.dismissed.v1";
      let promptShown = false;
      const promptDismissed = () => {
        try { return window.localStorage?.getItem(promptKey) === "1"; }
        catch { return false; }
      };
      window.addEventListener("muse:code-copied", () => {
        if (promptShown || promptDismissed()) return;
        promptShown = true;
        const toast = document.createElement("div");
        toast.className = "channel-toast";
        toast.setAttribute("role", "status");
        const icon = document.createElement("i");
        icon.className = "fa-brands fa-telegram";
        icon.setAttribute("aria-hidden", "true");
        const text = document.createElement("p");
        const strong = document.createElement("strong");
        strong.textContent = "Code copied!";
        const span = document.createElement("span");
        span.textContent = "Get new codes on Telegram.";
        text.append(strong, span);
        const join = document.createElement("a");
        join.className = "button button-primary channel-toast-join";
        join.href = "https://t.me/muse_invite_hub";
        join.target = "_blank";
        join.rel = "noopener noreferrer";
        const joinIcon = document.createElement("i");
        joinIcon.className = "fa-brands fa-telegram";
        joinIcon.setAttribute("aria-hidden", "true");
        join.append(joinIcon, document.createTextNode("Join channel"));
        const close = document.createElement("button");
        close.type = "button";
        close.className = "channel-toast-close";
        close.setAttribute("aria-label", "Dismiss Telegram channel prompt");
        close.textContent = "×";
        const dismiss = persist => {
          if (persist) {
            try { window.localStorage?.setItem(promptKey, "1"); } catch {}
          }
          toast.remove();
        };
        close.addEventListener("click", () => dismiss(true));
        join.addEventListener("click", () => dismiss(true));
        toast.append(icon, text, join, close);
        document.body.append(toast);
        window.setTimeout?.(() => dismiss(false), 14000);
      });
    }

    if (topButton) {
      let footerVisible = false;
      const updateButton = () => {
        topButton.hidden = window.scrollY < 400 || footerVisible;
      };
      // Keep the floating button clear of the footer's navigation and legal text.
      const footer = document.querySelector(".site-footer");
      if (footer && typeof IntersectionObserver === "function") {
        const footerObserver = new IntersectionObserver(entries => {
          footerVisible = entries.some(entry => entry.isIntersecting);
          updateButton();
        }, { threshold: 0 });
        footerObserver.observe(footer);
      }
      let queued = false;
      window.addEventListener("scroll", () => {
        if (queued) return;
        queued = true;
        window.requestAnimationFrame(() => {
          queued = false;
          updateButton();
        });
      }, { passive: true });
      window.addEventListener("resize", updateButton, { passive: true });
      topButton.addEventListener("click", () => {
        window.scrollTo({ top: 0, behavior: behavior() });
      });
      updateButton();
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initialize, { once: true });
  } else {
    initialize();
  }
})();
