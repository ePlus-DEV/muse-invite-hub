/* Muse Invite Hub country map: world boundaries are bundled from Natural Earth (public domain).
 * Blue highlights represent verified rollout markets, including the UK from 24 Nov.
 * A rollout is not an individual account eligibility check. Unknown regions
 * are NEVER labelled unavailable. No analytics or external map SDK. */
(() => {
  "use strict";
  const svg = document.getElementById("availability-map");
  const countriesLayer = document.getElementById("map-countries");
  const markerLayer = document.getElementById("map-markers");
  const gridLayer = document.getElementById("map-graticule");
  const status = document.getElementById("map-loading");
  const confirmedCards = [...document.querySelectorAll(".country-card:not(.reported-card)[data-code]")];
  const reportedCards = [...document.querySelectorAll(".reported-card[data-code]")];
  const cards = [...confirmedCards, ...reportedCards];
  if (!svg || !countriesLayer || !markerLayer || !status || !confirmedCards.length) return;

  const NS = "http://www.w3.org/2000/svg";
  const confirmedMarkets = new Map(confirmedCards.map(card => [card.dataset.code, card]));
  const euMembers = new Set((confirmedMarkets.get("EU")?.dataset.members || "").split(/\s+/).filter(Boolean));
  const reportedMarkets = new Map(reportedCards.map(card => [card.dataset.code, card]));
  const markets = new Map([...confirmedMarkets, ...reportedMarkets]);
  // Label placement only, NOT evidence of rollout. Rollout data stays in the
  // source-linked HTML list shared with the homepage editorial checks.
  const markers = {
    US: { longitude: -99, latitude: 38, label: "United States", dx: 15, dy: -10 },
    CA: { longitude: -108, latitude: 57, label: "Canada", dx: 15, dy: -10 },
    JP: { longitude: 138, latitude: 36, label: "Japan", dx: -17, dy: -10, anchor: "end" },
    KR: { longitude: 127.8, latitude: 36.5, label: "South Korea", dx: -16, dy: -14, anchor: "end" },
    NZ: { longitude: 173, latitude: -41, label: "New Zealand", dx: -16, dy: 18, anchor: "end" },
    HK: { longitude: 114.17, latitude: 22.32, label: "Hong Kong", dx: -16, dy: -12, anchor: "end" },
    TW: { longitude: 120.95, latitude: 23.7, label: "Taiwan", dx: 14, dy: 18 },
    SG: { longitude: 103.82, latitude: 1.35, label: "Singapore", dx: 15, dy: -10 },
    MX: { longitude: -102, latitude: 24, label: "Mexico", dx: 15, dy: 20 },
    AU: { longitude: 134, latitude: -25, label: "Australia", dx: -15, dy: 20, anchor: "end" },
    BR: { longitude: -52, latitude: -12, label: "Brazil", dx: 15, dy: -10 },
    GB: { longitude: -2.5, latitude: 54, label: "United Kingdom", dx: -12, dy: -10, anchor: "end" },
    CH: { longitude: 8.2, latitude: 46.8, label: "Switzerland", dx: -15, dy: 22, anchor: "end" },
    NO: { longitude: 10.5, latitude: 62, label: "Norway", dx: 10, dy: -12 },
    IS: { longitude: -19, latitude: 65, label: "Iceland", dx: -12, dy: -10, anchor: "end" },
    LI: { longitude: 9.55, latitude: 47.16, label: "Liechtenstein", dx: 15, dy: -22 },
    AE: { longitude: 54.4, latitude: 24.4, label: "United Arab Emirates", dx: 15, dy: 18 },
    SA: { longitude: 45, latitude: 24, label: "Saudi Arabia", dx: -18, dy: 18, anchor: "end" },
    QA: { longitude: 51.2, latitude: 25.3, label: "Qatar", dx: 10, dy: -26 },
    KW: { longitude: 47.5, latitude: 29.3, label: "Kuwait", dx: -12, dy: -12, anchor: "end" },
    OM: { longitude: 57, latitude: 20, label: "Oman", dx: 17, dy: 14 },
    BH: { longitude: 50.55, latitude: 26, label: "Bahrain", dx: 13, dy: -12 },
    IL: { longitude: 35, latitude: 31.5, label: "Israel", dx: -12, dy: -8, anchor: "end" },
    IN: { longitude: 79, latitude: 22, label: "India", dx: 12, dy: 12 },
    EU: { longitude: 16, latitude: 49, label: "European Union", dx: 15, dy: 15 }
  };
  const views = {
    world: "0 0 1000 500",
    americas: "0 45 500 400",
    europe: "405 42 250 260",
    "middle-east": "552 125 148 100",
    asia: "525 40 470 410",
    oceania: "770 240 230 200"
  };
  let selected = "US";
  let viewport = [0, 0, 1000, 500];
  const zoomControls = document.getElementById("map-controls");
  const mapInstruction = document.getElementById("map-instruction");
  const searchControls = document.getElementById("market-search-controls");
  const search = document.getElementById("market-search");
  const searchCount = document.getElementById("market-search-count");
  const searchEmpty = document.getElementById("market-search-empty");
  const euSection = document.getElementById("market-eu")?.closest("section");
  let dragging = null, dragged = false;
  const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
  function setViewport([x, y, w, h]) {
    w = clamp(w, 70, 1000);
    h = clamp(h, 35, 500);
    viewport = [clamp(x, 0, 1000 - w), clamp(y, 0, 500 - h), w, h];
    svg.setAttribute("viewBox", viewport.map(n => n.toFixed(2)).join(" "));
    svg.classList.toggle("is-zoomed", w < 500);
    const zoomIn = zoomControls?.querySelector('[data-map-zoom="in"]');
    const zoomOut = zoomControls?.querySelector('[data-map-zoom="out"]');
    if (zoomIn) zoomIn.disabled = w <= 70 || h <= 35;
    if (zoomOut) zoomOut.disabled = w >= 1000 && h >= 500;
  }
  function zoomBy(factor) {
    const [x, y, w, h] = viewport;
    const nextW = clamp(w * factor, 70, 1000), nextH = clamp(h * factor, 35, 500);
    setViewport([x + (w - nextW) / 2, y + (h - nextH) / 2, nextW, nextH]);
  }
  function updateInspector(code) {
    const card = markets.get(code);
    if (!card) return;
    const name = card.querySelector(".country-copy strong")?.textContent || code;
    const date = card.querySelector("time")?.textContent || "Not dated";
    const flag = card.querySelector(".country-flag img")?.getAttribute("src");
    const source = card.querySelector("a.country-source");
    const detail = card.querySelector(".country-reported-detail")?.textContent;
    const set = (id, text) => {const node = document.getElementById(id); if (node) node.textContent = text;};
    set("inspector-code", code);
    set("inspector-name", name);
    set("inspector-date", date);
    set("inspector-status-text", reportedMarkets.has(code) ? "Press-reported rollout" : "Verified rollout");
    set("inspector-detail", detail || "Source-linked rollout evidence. Individual account eligibility may vary.");
    const badge = document.getElementById("inspector-status");
    badge?.classList.toggle("is-reported", reportedMarkets.has(code));
    const image = document.getElementById("inspector-flag");
    if (image) {image.hidden = !flag; if (flag) image.setAttribute("src", flag);}
    const sourceLink = document.getElementById("inspector-source");
    if (sourceLink) {sourceLink.hidden = !source; if (source) sourceLink.href = source.href;}
    const listLink = document.getElementById("inspector-list-link");
    if (listLink) listLink.href = "#" + card.id;
  }
  const normalize = value => value.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const members = [...document.querySelectorAll("[data-member]")];
  const index = [...cards, ...members].map(node => ({
    node,
    code: (node.dataset.member || node.dataset.code).toLowerCase(),
    name: normalize(node.dataset.member ? node.textContent.trim().slice(2) :
      node.querySelector(".country-copy strong")?.textContent || ""),
    parent: node.dataset.member ? "EU" : node.dataset.code
  }));
  function filterMarkets() {
    const q = normalize(search?.value || "");
    const exact = index.some(item => item.code === q);
    const matches = index.filter(item => exact ? item.code === q : item.name.includes(q));
    const visible = new Set(matches.map(item => item.parent));
    const wholeEU = matches.some(item => item.code === "eu");
    const matchedNodes = new Set(matches.map(item => item.node));
    for (const node of members) node.hidden = !wholeEU && !matchedNodes.has(node);
    for (const card of cards) card.hidden = !visible.has(card.dataset.code);
    if (euSection) euSection.hidden = !visible.has("EU");
    const count = visible.size - Number(visible.has("EU")) + members.filter(node => !node.hidden).length;
    if (searchCount) searchCount.textContent = count + (count === 1 ? " market" : " markets") +
      (visible.has("EU") ? " · Includes EU regional coverage" : "");
    if (searchEmpty) searchEmpty.hidden = visible.size !== 0;
    return visible.size;
  }
  const project = ([longitude, latitude]) => [
    ((longitude + 180) / 360) * 1000,
    ((90 - latitude) / 180) * 500
  ];
  function el(tag, attributes = {}, parent) {
    const node = document.createElementNS(NS, tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
    if (parent) parent.append(node);
    return node;
  }
  function makeRing(points) {
    return points.map((point, i) => {
      const [x, y] = project(point);
      return (i === 0 ? "M" : "L") + x.toFixed(2) + " " + y.toFixed(2);
    }).join(" ") + " Z";
  }
  function geometryPath(geometry) {
    if (geometry.type === "Polygon") return geometry.coordinates.map(makeRing).join(" ");
    if (geometry.type === "MultiPolygon") {
      return geometry.coordinates.flatMap(polygon => polygon.map(makeRing)).join(" ");
    }
    return "";
  }
  function setRegion(region) {
    if (!Object.hasOwn(views, region)) return;
    setViewport(views[region].split(" ").map(Number));
    for (const button of document.querySelectorAll("[data-region]")) {
      const active = button.dataset.region === region;
      button.classList.toggle("is-current", active);
      button.setAttribute("aria-pressed", String(active));
    }
  }
  function setSelected(code, adjustRegion = false) {
    if (!markets.has(code)) return;
    selected = code;
    for (const card of cards) {
      const active = card.dataset.code === code;
      card.classList.toggle("is-selected", active);
      card.querySelector("[data-select]")?.setAttribute("aria-pressed", String(active));
    }
    for (const path of countriesLayer.querySelectorAll("[data-market]")) {
      path.classList.toggle("is-focused", path.dataset.market === code);
    }
    for (const marker of markerLayer.querySelectorAll("[data-marker]")) {
      const active = marker.dataset.marker === code;
      marker.classList.toggle("is-selected", active);
      marker.setAttribute("aria-pressed", String(active));
    }
    updateInspector(code);
    if (adjustRegion) setRegion(["GB", "CH", "EU", "NO", "IS", "LI"].includes(code) ? "europe" :
      ["US", "CA", "MX", "BR"].includes(code) ? "americas" :
      ["AE", "SA", "QA", "KW", "OM", "BH", "IL"].includes(code) ? "middle-east" :
      ["AU", "NZ"].includes(code) ? "oceania" : "asia");
  }
  function buildGraticule() {
    for (const x of [125, 250, 375, 500, 625, 750, 875]) {
      el("line", { x1: x, y1: 0, x2: x, y2: 500, class: "map-gridline" }, gridLayer);
    }
    for (const y of [83.33, 166.67, 250, 333.33, 416.67]) {
      el("line", { x1: 0, y1: y, x2: 1000, y2: y, class: "map-gridline" }, gridLayer);
    }
  }
  function buildMarkers() {
    for (const [code, marker] of Object.entries(markers)) {
      if (!markets.has(code)) continue;
      const [x, y] = project([marker.longitude, marker.latitude]);
      const group = el("g", {
        class: reportedMarkets.has(code) ? "map-marker map-marker-reported" : "map-marker",
        "data-marker": code, tabindex: "0", role: "button",
        "aria-label": "Select " + marker.label +
          (reportedMarkets.has(code) ? " — Press-reported rollout" : " — Verified rollout"),
        "aria-pressed": "false"
      }, markerLayer);
      el("circle", { cx: x, cy: y, r: 11, class: "map-marker-halo" }, group);
      el("circle", { cx: x, cy: y, r: 5.5, class: "map-marker-pin" }, group);
      const label = el("text", {
        x: x + marker.dx, y: y + marker.dy,
        "text-anchor": marker.anchor || "start", class: "map-marker-text"
      }, group);
      label.textContent = marker.label;
      el("title", {}, group).textContent = marker.label + (reportedMarkets.has(code)
        ? " — Press-reported rollout" : " — Verified rollout");
      group.addEventListener("click", () => setSelected(code, false));
      group.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          setSelected(code, false);
        }
      });
    }
  }
  for (const card of cards) {
    card.querySelector("[data-select]")?.addEventListener("click", () => setSelected(card.dataset.code, true));
  }
  for (const button of document.querySelectorAll("[data-region]")) {
    button.addEventListener("click", () => setRegion(button.dataset.region));
  }
  // Mouse/pen drag is opt-in by interaction. Touch scrolling remains native;
  // region and zoom buttons also work on touch and keyboard.
  svg.addEventListener("pointerdown", event => {
    dragged = false;
    if (event.button !== 0 || event.pointerType === "touch") return;
    const matrix = svg.getScreenCTM();
    if (!matrix) return;
    dragging = {id:event.pointerId, x:event.clientX, y:event.clientY, start:viewport.slice(),
      inverse:matrix.inverse()};
  });
  svg.addEventListener("pointermove", event => {
    if (!dragging || dragging.id !== event.pointerId) return;
    const dx = event.clientX - dragging.x, dy = event.clientY - dragging.y;
    if (!dragged && Math.hypot(dx, dy) < 5) return;
    if (!dragged) {
      dragged = true;
      svg.setPointerCapture(event.pointerId);
      svg.classList.add("is-dragging");
    }
    const m = dragging.inverse;
    const [x,y,w,h] = dragging.start;
    setViewport([x - (dx*m.a + dy*m.c), y - (dx*m.b + dy*m.d), w, h]);
  });
  function stopDrag() {
    dragging = null;
    svg.classList.remove("is-dragging");
  }
  svg.addEventListener("pointerup", stopDrag);
  svg.addEventListener("pointercancel", stopDrag);
  svg.addEventListener("lostpointercapture", stopDrag);
  svg.addEventListener("pointerleave", () => {if (!dragged) stopDrag();});
  svg.addEventListener("click", event => {
    if (dragged) {event.preventDefault(); event.stopPropagation(); dragged = false;}
  }, true);
  zoomControls?.addEventListener("click", event => {
    const action = event.target.closest("[data-map-zoom]")?.dataset.mapZoom;
    if (action === "in") zoomBy(.75);
    if (action === "out") zoomBy(1 / .75);
    if (action === "reset") setRegion("world");
  });
  search?.addEventListener("input", filterMarkets);
  search?.addEventListener("keydown", event => {
    if (event.key === "Escape") {search.value = ""; filterMarkets();}
    if (event.key === "Enter" && filterMarkets() === 1) {
      const card = cards.find(card => !card.hidden);
      if (card) setSelected(card.dataset.code, true);
    }
  });
  document.getElementById("market-search-clear")?.addEventListener("click", () => {
    if (!search) return;
    search.value = ""; filterMarkets(); search.focus();
  });
  if (searchControls && search) {searchControls.hidden = false; filterMarkets();}
  updateInspector(selected);
  async function renderMap() {
    try {
      const response = await fetch("../data/world-countries.json", { cache: "force-cache" });
      if (!response.ok) throw new Error("Map boundaries unavailable");
      const data = await response.json();
      if (data.type !== "FeatureCollection" || !Array.isArray(data.features) || data.features.length < 100) {
        throw new Error("Invalid map boundaries");
      }
      const fragment = document.createDocumentFragment();
      for (const country of data.features) {
        if (!country.geometry) continue;
        const d = geometryPath(country.geometry);
        if (!d) continue;
        const code = euMembers.has(country.code) ? "EU" : country.code;
        const confirmed = confirmedMarkets.has(code);
        const reported = reportedMarkets.has(code);
        const path = el("path", {
          d, "fill-rule": "evenodd",
          class: confirmed ? "map-land map-land-confirmed" :
            reported ? "map-land map-land-reported" : "map-land",
          ...(confirmed || reported ? { "data-market": code } : {})
        }, fragment);
        if (confirmed || reported) {
          path.addEventListener("click", () => setSelected(code, false));
          el("title", {}, path).textContent =
            (code === "EU" ? (country.name || country.code) + " — EU regional scope" : markets.get(code).querySelector(".country-copy strong").textContent) +
            (reported ? " — Press-reported rollout" : " — Verified rollout");
        }
      }
      countriesLayer.append(fragment);
      buildMarkers();
      setSelected(selected);
      status.hidden = true;
      if (zoomControls) zoomControls.hidden = false;
      if (mapInstruction) mapInstruction.hidden = false;
      setViewport(viewport);
    } catch {
      status.textContent = "The map could not load. The country listings and sources are still listed below.";
    }
  }
  buildGraticule();
  renderMap();
})();
