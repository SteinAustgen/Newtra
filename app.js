"use strict";
/* Biyaheng Pampanga — main application.
   Site settings live in config.js. Admin instructions: docs/ADMIN_GUIDE.md */

const CFG = Object.assign({
  ADMIN_API_URL: "", STOPS_CSV_URL: "./stops.csv", ROUTES_CSV_URL: "./routes.csv",
  SETTINGS_CSV_URL: "./settings.csv", ADVISORIES_CSV_URL: "./advisories.csv",
  FORM_ENDPOINT: "", REPORT_EMAIL: "biyahengpampanga@example.com",
  GOOGLE_MAPS_API_KEY: "", GOOGLE_MAP_ID: "", ETA_AUTO_REFRESH_MINUTES: 5, MAX_LIVE_REQUESTS_PER_VISIT: 30,
  MAP_CENTER: { lat: 15.07, lng: 120.65 }, MAP_ZOOM: 10
}, window.BP_CONFIG || {});

/* Fallback values. Anything the admin sets in the "Fare Settings" sheet / settings.csv overrides these. */
const DEFAULT_SETTINGS = {
  base_km: 4, traditional_base_fare: 14, traditional_per_km: 2, modern_base_fare: 17, modern_per_km: 2.4,
  discount_percent: 20, discount_rounding: 0.25, km_rounding: "up", road_factor: 1.3,
  fare_effective_date: "2026-09-28", fare_source: "LTFRB fare guide for jeepneys",
  avg_speed_kmh: 25, dwell_factor: 1.25, transfer_minutes: 8, walk_speed_kmh: 4.5,
  rush_morning: "07:00-09:00", rush_evening: "16:30-19:30", rush_multiplier: 1.4, nearby_radius_km: 3
};

const GPS = "gps";                       // special origin value: the commuter's exact location
const CACHE_KEY = "bp-data-v2";
const state = {
  stops: [], routes: [], advisories: [], settings: { ...DEFAULT_SETTINGS },
  stopById: new Map(), routeById: new Map(), routesFrom: new Map(),
  user: null, destTouched: false,
  sort: { routes: "short", routesTouched: false, stops: "az", stopsTouched: false },
  journeys: [], lastPlanKey: "", selected: 0, selectToken: 0, liveRequests: 0, etaCache: new Map(), etaTimer: null, liveNote: ""
};

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const num = (value, fallback = 0) => (value !== "" && value != null && Number.isFinite(Number(value))) ? Number(value) : fallback;
const esc = (value = "") => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const peso = value => `₱${Number(value).toFixed(2)}`;
const sum = (list, pick) => list.reduce((total, item) => total + pick(item), 0);
const S = () => state.settings;
const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* storage full or blocked: ignore */ } },
  sget(key) { try { return sessionStorage.getItem(key); } catch { return null; } },
  sset(key, value) { try { sessionStorage.setItem(key, value); } catch { /* ignore */ } }
};

document.addEventListener("DOMContentLoaded", init);

async function init() {
  wireNavigation();
  wireControls();
  applySavedTheme();
  registerServiceWorker();
  watchConnection();
  await loadData();
  renderAll();
  $("#cor-date").value = todayISO(); $("#cor-date").max = todayISO();
  showView(location.hash.slice(1), { replace: true, noScroll: true });
  if (!$("#planner-status").textContent) $("#planner-status").textContent = `Loaded ${state.stops.length} stops and ${state.routes.length} route connections.`;
  startMaps();
  refreshIcons();
}

/* ------------------------------------------------------------------ navigation */
const VIEWS = ["planner", "directory", "fares", "contribute", "report"];
function showView(view, { replace = false, noScroll = false } = {}) {
  if (!VIEWS.includes(view)) view = "planner";
  $$(".view").forEach(el => el.classList.toggle("active", el.id === `view-${view}`));
  $$("[data-view-link]").forEach(el => el.classList.toggle("active", el.dataset.viewLink === view));
  try { history[replace ? "replaceState" : "pushState"](null, "", view === "planner" ? location.pathname + location.search : `#${view}`); } catch { /* file:// */ }
  if (view === "planner") setTimeout(() => window.BPMaps?.refresh?.() || renderIframeMap(), 80);
  if (view === "fares" && state.stops.length) { const o = $("#origin").value, d = $("#destination").value; if (o && d && o !== d && state.lastPlanKey !== `${o}>${d}`) planJourney(); }
  if (!noScroll) window.scrollTo({ top: 0, behavior: "smooth" });
}
function wireNavigation() {
  $$("[data-view-link]").forEach(button => button.addEventListener("click", event => { event.preventDefault(); showView(button.dataset.viewLink); }));
  window.addEventListener("popstate", () => showView(location.hash.slice(1), { replace: true, noScroll: true }));
}

function wireControls() {
  const plan = () => planJourney();
  $("#plan-btn").addEventListener("click", () => planJourney({ explicit: true }));
  $("#origin").addEventListener("change", () => { mirrorTripFields("origin"); plan(); });
  $("#destination").addEventListener("change", () => { state.destTouched = true; mirrorTripFields("destination"); plan(); });
  $("#passenger-type").addEventListener("change", () => { if (state.journeys.length) { renderJourneys(); renderTripFare(); paintAllEta(); } });
  $("#fare-from").addEventListener("change", () => { $("#origin").value = $("#fare-from").value; plan(); });
  $("#fare-to").addEventListener("change", () => { state.destTouched = true; $("#destination").value = $("#fare-to").value; plan(); });
  $("#swap-btn").addEventListener("click", () => {
    const origin = $("#origin"), destination = $("#destination");
    if (origin.value === GPS) { $("#planner-status").textContent = "Your location can only be a starting point. Choose another starting stop to swap."; return; }
    [origin.value, destination.value] = [destination.value, origin.value];
    mirrorTripFields("origin"); mirrorTripFields("destination"); plan();
  });
  $("#locate-btn").addEventListener("click", locateMe);
  $("#fare-trip-open").addEventListener("click", () => showView("planner"));
  $("#stop-search").addEventListener("input", renderDirectory);
  $("#municipality-filter").addEventListener("change", renderDirectory);
  $("#stop-sort").addEventListener("change", () => { state.sort.stops = $("#stop-sort").value; state.sort.stopsTouched = true; ensureLocationFor(state.sort.stops, "#stop-sort"); renderDirectory(); });
  $("#route-search").addEventListener("input", renderCatalog);
  $("#route-sort").addEventListener("change", () => { state.sort.routes = $("#route-sort").value; state.sort.routesTouched = true; ensureLocationFor(state.sort.routes, "#route-sort"); renderCatalog(); });
  $("#theme-toggle").addEventListener("click", toggleTheme);
  $("#contribution-form").addEventListener("submit", submitContribution);
  $("#correction-form").addEventListener("submit", submitCorrection);
  $("#cor-category").addEventListener("change", onCorrectionContextChange);
  $("#cor-item").addEventListener("change", onCorrectionContextChange);
  $("#cor-locate").addEventListener("click", captureCorrectionLocation);
  $("#my-reports-refresh").addEventListener("click", checkReportStatuses);
  $("#advisory-bar").addEventListener("click", onAdvisoryClick);
  $("#route-results").addEventListener("click", onResultsClick);
  document.body.addEventListener("click", onReportShortcut);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) scheduleAutoRefresh(); });
}

function renderAll() {
  populateSelects();
  populateMunicipalityFilter();
  populateReportItems();
  renderAdvisories();
  renderDirectory();
  renderCatalog();
  renderFareMatrix();
  renderTripFare();
  renderRecent();
  renderMyReports();
  onCorrectionContextChange();
  syncSortControls();
}

/* ------------------------------------------------------------------ CSV + data loading */
function parseCsv(text) {
  const rows = []; let row = [], cell = "", quoted = false;
  text = String(text).replace(/^\uFEFF/, "");
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c; }
    else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); cell = ""; rows.push(row); row = []; }
    else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(v => String(v).trim() !== ""));
}
function csvObjects(text, requiredHeaders) {
  const rows = parseCsv(text);
  const headerIndex = rows.findIndex(row => requiredHeaders.every(name => row.some(cell => String(cell).trim() === name)));
  if (headerIndex < 0) throw new Error(`CSV header not found: ${requiredHeaders.join(", ")}`);
  const headers = rows[headerIndex].map(cell => String(cell).trim());
  return rows.slice(headerIndex + 1).map(row => Object.fromEntries(headers.map((name, index) => [name, String(row[index] ?? "").trim()])));
}
async function fetchWithTimeout(url, ms, options = {}) {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), ms);
  try { return await fetch(url, { ...options, signal: controller.signal }); } finally { clearTimeout(timer); }
}
async function fetchRemote() {
  if (CFG.ADMIN_API_URL) {
    const url = CFG.ADMIN_API_URL + (CFG.ADMIN_API_URL.includes("?") ? "&" : "?") + "action=data";
    const response = await fetchWithTimeout(url, 10000, { cache: "no-store" });
    if (!response.ok) throw new Error(`Admin API responded ${response.status}`);
    const json = await response.json();
    if (!json || json.ok === false) throw new Error(json?.error || "Admin API returned an error");
    return { stops: json.stops || [], routes: json.routes || [], settings: json.settings || {}, advisories: json.advisories || [] };
  }
  const get = (url, optional) => !url ? Promise.resolve("") : fetchWithTimeout(url, 8000, { cache: "no-store" })
    .then(r => { if (!r.ok) throw new Error(`${url} (${r.status})`); return r.text(); }).catch(error => { if (optional) return ""; throw error; });
  const [stops, routes, settings, advisories] = await Promise.all([get(CFG.STOPS_CSV_URL), get(CFG.ROUTES_CSV_URL), get(CFG.SETTINGS_CSV_URL, true), get(CFG.ADVISORIES_CSV_URL, true)]);
  return {
    stops: csvObjects(stops, ["stop_id", "name", "municipality", "lat", "lng"]),
    routes: csvObjects(routes, ["route_id", "signboard", "from_stop_id", "to_stop_id"]),
    settings: settings ? csvObjects(settings, ["key", "value"]) : [],
    advisories: advisories ? csvObjects(advisories, ["advisory_id", "message"]) : []
  };
}
function readCache() { try { const c = JSON.parse(store.get(CACHE_KEY) || "null"); return c?.data?.stops?.length ? c : null; } catch { return null; } }
function writeCache(data) { store.set(CACHE_KEY, JSON.stringify({ ts: Date.now(), data })); }

async function loadData() {
  const cached = readCache();
  if (cached && CFG.ADMIN_API_URL) {               // slow cold-starting API: show saved data instantly, refresh quietly
    applyData(cached.data);
    refreshInBackground();
    return;
  }
  try {
    const data = await fetchRemote();
    writeCache(data); applyData(data);
  } catch (error) {
    console.warn("Live data unavailable; using saved or bundled data.", error);
    const fallback = cached?.data || window.BP_DATA;
    if (fallback) {
      applyData(fallback);
      $("#planner-status").textContent = cached ? "Showing your last saved routes; the latest data couldn't be loaded." : "Showing built-in routes; the latest data couldn't be loaded.";
    } else {
      $("#planner-status").textContent = "Routes couldn't be loaded. Check your connection and refresh.";
    }
  }
}
async function refreshInBackground() {
  try {
    const data = await fetchRemote();
    const before = store.get(CACHE_KEY);
    writeCache(data);
    if (before !== store.get(CACHE_KEY)) { applyData(data); renderAll(); if (state.journeys.length) planJourney(); refreshIcons(); }
  } catch (error) { console.warn("Background refresh failed; keeping saved data.", error); }
}

const bool = (value, fallback = true) => {
  const s = String(value ?? "").trim().toLowerCase();
  return s === "" ? fallback : !["false", "no", "0", "inactive", "suspended", "closed", "hidden", "off", "discontinued"].includes(s);
};
const safeUrl = value => {
  const u = String(value || "").trim();
  if (!u) return "";
  if (/^https?:\/\//i.test(u) || (/^[\w./%-]+$/.test(u) && !/^[a-z]+:/i.test(u))) return u;
  return "";
};
function normalizeColor(color) {
  const value = String(color || "gray").toLowerCase().trim();
  if (value.includes("check")) return "checkered";
  if (value.includes("yellow")) return "yellow";
  if (value.includes("green")) return "green";
  return "gray";
}
function normalizeType(type, color) {
  const t = String(type || "").toLowerCase(), c = String(color || "").toLowerCase();
  if (/mixed|both/.test(t)) return "mixed";
  if (t.includes("modern") && !t.includes("trad")) return "modern";
  if (t.includes("trad")) return "traditional";
  if (c.includes("e-jeep") || c.startsWith("green")) return "modern";
  if (c.includes("white modern")) return "mixed";
  return "traditional";
}
function normalizeStops(rows) {
  return rows.filter(r => r.stop_id && r.name).map(r => ({
    stop_id: String(r.stop_id).trim(), name: String(r.name).trim(), municipality: String(r.municipality || "Other").trim(),
    lat: num(r.lat, NaN), lng: num(r.lng, NaN), type: String(r.type || "Stop").trim() || "Stop",
    landmark: String(r.landmark || "").trim(), description: String(r.description || "").trim(),
    photo_url: safeUrl(r.photo_url), active: bool(r.status)
  })).filter(s => Number.isFinite(s.lat) && Number.isFinite(s.lng) && s.active);
}
function normalizeRoutes(rows) {
  return rows.filter(r => r.route_id && r.from_stop_id && r.to_stop_id).map(r => ({
    route_id: String(r.route_id).trim(), signboard: String(r.signboard || "Jeepney route").trim(),
    jeep_color: normalizeColor(r.jeep_color), jeep_color_label: String(r.jeep_color || "").trim(), jeep_type: normalizeType(r.jeep_type, r.jeep_color),
    from_stop_id: String(r.from_stop_id).trim(), to_stop_id: String(r.to_stop_id).trim(),
    distance_input: num(r.distance_km, 0), fare_override: num(r.fare_override, 0),
    suspended: !bool(r.status), notes: String(r.notes || "").trim()
  }));
}
function normalizeAdvisories(rows) {
  return (rows || []).filter(r => r.message || r.title).map(r => ({
    advisory_id: String(r.advisory_id || r.title).trim(), type: ["info", "delay", "holiday", "suspension"].includes(String(r.type).toLowerCase()) ? String(r.type).toLowerCase() : "info",
    title: String(r.title || "").trim(), message: String(r.message || "").trim(),
    start_date: String(r.start_date || "").slice(0, 10), end_date: String(r.end_date || "").slice(0, 10),
    route_id: String(r.route_id || "").trim(), active: bool(r.active)
  }));
}
function normalizeSettings(input) {
  const out = { ...DEFAULT_SETTINGS };
  const entries = Array.isArray(input) ? input.map(r => [String(r.key || "").trim(), r.value]) : Object.entries(input || {});
  for (const [key, raw] of entries) {
    if (!(key in DEFAULT_SETTINGS)) continue;
    const text = String(raw ?? "").trim();
    if (text === "") continue;
    if (typeof DEFAULT_SETTINGS[key] === "number") {
      const n = Number(text);
      if (Number.isFinite(n) && n >= 0) out[key] = n; else console.warn(`Setting "${key}" must be a number; using ${DEFAULT_SETTINGS[key]}.`);
    } else out[key] = text;
  }
  if (!["up", "nearest", "none"].includes(out.km_rounding)) out.km_rounding = "up";
  if (!(out.discount_rounding > 0)) out.discount_rounding = DEFAULT_SETTINGS.discount_rounding;
  if (out.discount_percent > 100) out.discount_percent = DEFAULT_SETTINGS.discount_percent;
  if (out.road_factor < 1) out.road_factor = 1;
  if (!(out.avg_speed_kmh > 0)) out.avg_speed_kmh = DEFAULT_SETTINGS.avg_speed_kmh;
  if (!(out.walk_speed_kmh > 0)) out.walk_speed_kmh = DEFAULT_SETTINGS.walk_speed_kmh;
  return out;
}
function applyData(raw) {
  state.settings = normalizeSettings(raw.settings);
  state.stops = normalizeStops(raw.stops || []);
  state.routes = normalizeRoutes(raw.routes || []);
  state.advisories = normalizeAdvisories(raw.advisories);
  prepareData();
}
function prepareData() {
  state.stopById = new Map(state.stops.map(s => [s.stop_id, s]));
  state.routes = state.routes.filter(r => {
    const ok = state.stopById.has(r.from_stop_id) && state.stopById.has(r.to_stop_id) && r.from_stop_id !== r.to_stop_id;
    if (!ok) console.warn(`Route ${r.route_id} skipped: unknown or identical stop IDs.`);
    return ok;
  });
  state.routeById = new Map(); state.routesFrom = new Map(); state.etaCache.clear();
  for (const r of state.routes) {
    const a = state.stopById.get(r.from_stop_id), b = state.stopById.get(r.to_stop_id);
    r.distance_estimated = !(r.distance_input > 0);
    r.distance_km = r.distance_estimated ? Math.max(0.3, haversineKm(a.lat, a.lng, b.lat, b.lng) * S().road_factor) : r.distance_input;
    r.fare = legFare(r);
    state.routeById.set(r.route_id, r);
    if (!r.suspended) { if (!state.routesFrom.has(r.from_stop_id)) state.routesFrom.set(r.from_stop_id, []); state.routesFrom.get(r.from_stop_id).push(r); }
  }
}

/* ------------------------------------------------------------------ fare engine (LTFRB distance matrix) */
const cents = v => Math.round(v * 100) / 100;
const roundTo = (v, step) => step > 0 ? Math.round(v / step + 1e-9) * step : v;
function billableKm(km) {
  const mode = S().km_rounding;
  if (mode === "none") return km;
  if (mode === "nearest") return Math.round(km);
  return Math.ceil(km - 1e-9);
}
function fareFor(km, type) {
  const s = S(), modern = type === "modern";
  const base = modern ? s.modern_base_fare : s.traditional_base_fare, perKm = modern ? s.modern_per_km : s.traditional_per_km;
  return cents(base + Math.max(0, billableKm(km) - s.base_km) * perKm);
}
const discountedFare = regular => cents(roundTo(regular * (1 - S().discount_percent / 100), S().discount_rounding));
function legFare(route) {
  const km = route.distance_km;
  if (route.fare_override > 0) { const regular = cents(route.fare_override); return { regular, discounted: discountedFare(regular), override: true }; }
  const fare = { regular: fareFor(km, route.jeep_type === "modern" ? "modern" : "traditional") };
  fare.discounted = discountedFare(fare.regular);
  if (route.jeep_type === "mixed") { fare.modernRegular = fareFor(km, "modern"); fare.modernDiscounted = discountedFare(fare.modernRegular); }
  return fare;
}
const isDiscounted = () => $("#passenger-type").value === "discounted";
const legAmount = leg => isDiscounted() ? leg.fare.discounted : leg.fare.regular;
const journeyAmount = j => isDiscounted() ? j.discounted : j.regular;

/* ------------------------------------------------------------------ journeys */
function haversineKm(lat1, lon1, lat2, lon2) {
  const rad = v => v * Math.PI / 180, dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
const formatDistance = km => km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`;
const fmtMin = m => m < 60 ? `${Math.max(1, Math.round(m))} min` : `${Math.floor(m / 60)} h ${Math.round(m % 60)} min`;
const distanceFromUser = stop => state.user ? haversineKm(state.user.lat, state.user.lng, stop.lat, stop.lng) : null;
function nearestStops(point, count = 5) {
  return state.stops.map(stop => ({ stop, km: haversineKm(point.lat, point.lng, stop.lat, stop.lng) })).sort((a, b) => a.km - b.km).slice(0, count);
}

/* Breadth-first search one ride at a time; stops after the first level that reaches the destination,
   so it returns every path with the fewest rides. */
function findPaths(originId, destinationId) {
  if (originId === destinationId) return [];
  const reached = new Map([[originId, 0]]), found = [];
  let frontier = [{ stopId: originId, legs: [] }], depth = 0;
  while (frontier.length && !found.length && depth < 25) {
    depth++;
    const next = [];
    for (const current of frontier) {
      for (const route of state.routesFrom.get(current.stopId) || []) {
        const seen = reached.get(route.to_stop_id);
        if (seen !== undefined && seen < depth) continue;
        if (route.to_stop_id === originId || current.legs.some(l => l.from_stop_id === route.to_stop_id)) continue;
        const path = { stopId: route.to_stop_id, legs: [...current.legs, route] };
        if (route.to_stop_id === destinationId) found.push(path); else { reached.set(route.to_stop_id, depth); next.push(path); }
      }
    }
    frontier = next.length > 4000 ? next.slice(0, 4000) : next;
  }
  return found.map(p => p.legs);
}
function buildJourney(legs, extra = {}) {
  const j = { legs, ...extra };
  j.distanceKm = sum(legs, l => l.distance_km);
  j.regular = cents(sum(legs, l => l.fare.regular));
  j.discounted = cents(sum(legs, l => l.fare.discounted));
  if (legs.some(l => l.fare.modernRegular)) {
    j.modernRegular = cents(sum(legs, l => l.fare.modernRegular ?? l.fare.regular));
    j.modernDiscounted = cents(sum(legs, l => l.fare.modernDiscounted ?? l.fare.discounted));
  }
  if (extra.walkStop) { j.walkKm = extra.walkKm * S().road_factor; j.walkMin = j.walkKm / S().walk_speed_kmh * 60; }
  return j;
}
function computeJourneys(originValue, destinationId) {
  let list = [];
  if (originValue === GPS) {
    if (!state.user) return [];
    for (const candidate of nearestStops(state.user, 5)) {
      if (candidate.stop.stop_id === destinationId) continue;
      findPaths(candidate.stop.stop_id, destinationId).forEach(legs => list.push(buildJourney(legs, { walkStop: candidate.stop, walkKm: candidate.km })));
    }
    /* Rank by "effort": 12 minutes per ride (boarding and waiting) plus walking time, then by fare. */
    const effort = j => j.legs.length * 12 + j.walkMin;
    list.sort((a, b) => effort(a) - effort(b) || journeyAmount(a) - journeyAmount(b));
  } else {
    list = findPaths(originValue, destinationId).map(legs => buildJourney(legs));
    list.sort((a, b) => a.legs.length - b.legs.length || journeyAmount(a) - journeyAmount(b) || a.distanceKm - b.distanceKm);
  }
  return list;
}

/* ------------------------------------------------------------------ selects + planner */
function stopOptions(allowGps) {
  const groups = new Map();
  state.stops.forEach(stop => { if (!groups.has(stop.municipality)) groups.set(stop.municipality, []); groups.get(stop.municipality).push(stop); });
  const gps = allowGps && state.user ? `<option value="${GPS}">📍 My exact location${state.user.accuracy ? ` (±${Math.round(state.user.accuracy)} m)` : ""}</option>` : "";
  return `<option value="">Choose a stop…</option>${gps}` + [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([municipality, stops]) => `<optgroup label="${esc(municipality)}">${stops.map(s => `<option value="${esc(s.stop_id)}">${esc(s.name)}</option>`).join("")}</optgroup>`).join("");
}
function populateSelects() {
  const keep = { origin: $("#origin").value, destination: $("#destination").value };
  $("#origin").innerHTML = stopOptions(true); $("#destination").innerHTML = stopOptions(false);
  $("#fare-from").innerHTML = stopOptions(true); $("#fare-to").innerHTML = stopOptions(false);
  const has = (id, value) => !!value && (value === GPS ? !!state.user : state.stopById.has(value));
  if (has("origin", keep.origin)) $("#origin").value = keep.origin;
  if (has("destination", keep.destination)) $("#destination").value = keep.destination;
  if (!$("#origin").value && !$("#destination").value && state.stops.length > 1) { $("#origin").value = state.stops[0].stop_id; $("#destination").value = state.stops[1].stop_id; }
  mirrorTripFields("origin"); mirrorTripFields("destination");
}
function mirrorTripFields(which) {
  if (which === "origin") $("#fare-from").value = $("#origin").value;
  else $("#fare-to").value = $("#destination").value;
}
function populateMunicipalityFilter() {
  const select = $("#municipality-filter"), keep = select.value;
  select.innerHTML = '<option value="">All municipalities</option>' + [...new Set(state.stops.map(s => s.municipality))].sort().map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join("");
  select.value = keep;
}

function planJourney({ explicit = false } = {}) {
  const originValue = $("#origin").value, destinationId = $("#destination").value, status = $("#planner-status"), results = $("#route-results");
  clearTimeout(state.etaTimer); state.selectToken++;
  results.innerHTML = ""; state.journeys = []; state.selected = 0;
  if (!originValue || !destinationId) { status.textContent = originValue === GPS ? "Your location is set. Now choose where you're going." : "Choose both a starting point and a destination."; renderTripFare(); return; }
  if (originValue === destinationId) { status.textContent = "Choose two different stops."; renderTripFare(); return; }
  if (originValue === GPS && !state.user) { status.textContent = "Tap “Near me” to share your location first."; renderTripFare(); return; }
  state.journeys = computeJourneys(originValue, destinationId);
  state.lastPlanKey = `${originValue}>${destinationId}`;
  if (!state.journeys.length) {
    const nearest = originValue === GPS ? nearestStops(state.user, 1)[0] : null;
    status.textContent = originValue === GPS && nearest?.stop.stop_id === destinationId
      ? `You're only ${formatDistance(nearest.km)} from ${nearest.stop.name}. No jeepney ride is needed.`
      : "No route found in the available stop and route data. You can report a missing route under Contribute.";
    renderTripFare(); renderIframeMap(); return;
  }
  const best = state.journeys[0];
  status.textContent = `Found ${state.journeys.length} option${state.journeys.length === 1 ? "" : "s"} using the fewest rides. Recommended fare: ${peso(best.regular)} regular · ${peso(best.discounted)} student/senior/PWD.`;
  renderJourneys(); renderTripFare();
  if (originValue !== GPS) rememberTrip(originValue, destinationId);
  selectJourney(0);
  if (explicit && window.innerWidth <= 850) results.scrollIntoView({ behavior: "smooth", block: "start" });
  refreshIcons();
}

function advisoriesForRoute(routeId) { return liveAdvisories().filter(a => a.route_id && a.route_id === routeId); }
function legMarkup(leg, i) {
  const from = state.stopById.get(leg.from_stop_id), to = state.stopById.get(leg.to_stop_id), adv = advisoriesForRoute(leg.route_id);
  const alt = leg.fare.modernRegular ? ` · modern jeepney ${peso(isDiscounted() ? leg.fare.modernDiscounted : leg.fare.modernRegular)}` : "";
  return `<div class="trip-leg"><span class="jeep-badge ${leg.jeep_color}">${i + 1}</span><div><strong>${esc(leg.signboard)}</strong>
    <p>Board: ${esc(from.name)} → Drop off: ${esc(to.name)}</p>
    <p class="leg-fare"><b>${peso(legAmount(leg))}</b> · ${formatDistance(leg.distance_km)}${leg.distance_estimated ? " (est.)" : ""}${alt}</p>
    ${adv.map(a => `<p class="leg-advisory"><i data-lucide="triangle-alert"></i> ${esc(a.title || a.message)}</p>`).join("")}</div></div>${leg.notes ? `<p class="notes">${esc(leg.notes)}</p>` : ""}`;
}
function walkMarkup(j) {
  const walkUrl = `https://www.google.com/maps/dir/?api=1&origin=${state.user.lat},${state.user.lng}&destination=${j.walkStop.lat},${j.walkStop.lng}&travelmode=walking`;
  return `<div class="trip-leg walk-leg"><span class="jeep-badge walk"><i data-lucide="footprints"></i></span><div><strong>Walk to ${esc(j.walkStop.name)}</strong>
    <p>About ${formatDistance(j.walkKm)} · ${fmtMin(j.walkMin)} on foot · <a href="${walkUrl}" target="_blank" rel="noopener">Walking directions</a></p></div></div>`;
}
function renderJourneys() {
  const results = $("#route-results"), disc = isDiscounted(), s = S();
  results.innerHTML = state.journeys.slice(0, 5).map((j, i) => `<article class="route-card${i === 0 ? " best" : ""}${i === state.selected ? " selected" : ""}" data-index="${i}">
    <div class="route-card-head"><strong>${i === 0 ? "Recommended · " : ""}${j.legs.length} ride${j.legs.length === 1 ? "" : "s"}</strong><span class="fare-pill">${peso(journeyAmount(j))}</span></div>
    <div class="fare-box" aria-label="Fare for this trip"><div class="${disc ? "" : "on"}"><small>Regular</small><b>${peso(j.regular)}</b></div><div class="${disc ? "on" : ""}"><small>Student · Senior · PWD</small><b>${peso(j.discounted)}</b></div></div>
    ${j.modernRegular ? `<p class="fare-alt">If the jeepney is a modern unit: ${peso(j.modernRegular)} regular · ${peso(j.modernDiscounted)} discounted.</p>` : ""}
    <div class="eta-row" data-eta="${i}"></div>
    ${j.walkStop ? walkMarkup(j) : ""}${j.legs.map(legMarkup).join("")}
    <div class="card-actions"><button type="button" class="text-button show-map" data-index="${i}"><i data-lucide="map"></i> Show on map</button>
      <a class="maps-link" target="_blank" rel="noopener" href="${googleMapsUrl(j)}"><i data-lucide="external-link"></i> Open directions in Google Maps</a></div></article>`).join("")
    + `<p class="fine-print fare-note">Fares follow the LTFRB distance matrix${s.fare_effective_date ? ` effective ${formatDate(s.fare_effective_date)}` : ""}: traditional ${peso(s.traditional_base_fare)} for the first ${s.base_km} km + ${peso(s.traditional_per_km)}/km, modern ${peso(s.modern_base_fare)} + ${peso(s.modern_per_km)}/km; ${s.discount_percent}% off for students, seniors and PWD. Distances marked “est.” are estimates, so confirm the final fare with the driver.</p>`;
  paintAllEta();
}
function onResultsClick(event) {
  if (event.target.closest("a")) return;
  const refresh = event.target.closest(".refresh-eta");
  const card = event.target.closest(".route-card");
  if (!card) return;
  const index = Number(card.dataset.index);
  if (refresh) { selectJourney(index, { force: true }); return; }
  const showMap = event.target.closest(".show-map");
  if (index !== state.selected || showMap) selectJourney(index);
  if (showMap && window.innerWidth <= 850) $("#map-panel").scrollIntoView({ behavior: "smooth", block: "start" });
}
function googleMapsUrl(journey) {
  const first = journey.legs[0], from = journey.walkStop ? state.user : state.stopById.get(first.from_stop_id), to = state.stopById.get(journey.legs.at(-1).to_stop_id);
  const params = new URLSearchParams({ api: "1", origin: `${from.lat},${from.lng}`, destination: `${to.lat},${to.lng}`, travelmode: "driving" });
  const waypoints = [...(journey.walkStop ? [journey.walkStop] : []), ...journey.legs.slice(0, -1).map(l => state.stopById.get(l.to_stop_id))].filter(Boolean).map(s => `${s.lat},${s.lng}`).join("|");
  if (waypoints) params.set("waypoints", waypoints);
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

/* ------------------------------------------------------------------ recent trips (kept on this device) */
function rememberTrip(from, to) {
  let list = []; try { list = JSON.parse(store.get("bp-recent") || "[]"); } catch { list = []; }
  list = [{ from, to }, ...list.filter(t => !(t.from === from && t.to === to))].slice(0, 5);
  store.set("bp-recent", JSON.stringify(list)); renderRecent();
}
function renderRecent() {
  const box = $("#recent-trips"); let list = []; try { list = JSON.parse(store.get("bp-recent") || "[]"); } catch { list = []; }
  list = list.filter(t => state.stopById.has(t.from) && state.stopById.has(t.to));
  box.hidden = !list.length;
  box.innerHTML = list.length ? `<small>Recent trips</small>${list.map(t => `<button type="button" class="chip" data-from="${esc(t.from)}" data-to="${esc(t.to)}">${esc(state.stopById.get(t.from).name)} → ${esc(state.stopById.get(t.to).name)}</button>`).join("")}` : "";
  box.onclick = event => { const chip = event.target.closest(".chip"); if (!chip) return; $("#origin").value = chip.dataset.from; $("#destination").value = chip.dataset.to; state.destTouched = true; mirrorTripFields("origin"); mirrorTripFields("destination"); planJourney({ explicit: true }); };
}

/* ------------------------------------------------------------------ Near me (exact location) */
function getPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject({ code: 0, message: "unsupported" });
    if (window.isSecureContext === false) return reject({ code: 0, message: "insecure" });
    const ask = (high, timeout, retry) => navigator.geolocation.getCurrentPosition(resolve, error => {
      if (retry && error.code !== 1) ask(false, 9000, false); else reject(error);
    }, { enableHighAccuracy: high, timeout, maximumAge: 30000 });
    ask(true, 10000, true);
  });
}
function locationErrorText(error) {
  if (error?.message === "unsupported") return "This browser can't share your location. Choose your starting stop from the list.";
  if (error?.message === "insecure") return "Location needs a secure (https) connection. Choose your starting stop from the list.";
  if (error?.code === 1) return "Location permission was denied. Allow location for this site in your browser settings, or choose your starting stop from the list.";
  if (error?.code === 3) return "Finding your location took too long. Move to an open area and try again, or choose a stop manually.";
  return "Couldn't determine your location. Turn on GPS or choose a stop manually.";
}
async function requestLocation() {
  const position = await getPosition();
  state.user = { lat: position.coords.latitude, lng: position.coords.longitude, accuracy: position.coords.accuracy, at: Date.now() };
  return state.user;
}
async function locateMe() {
  const status = $("#planner-status"), button = $("#locate-btn");
  status.textContent = "Finding your exact location…"; button.disabled = true; button.setAttribute("aria-busy", "true");
  try { await requestLocation(); }
  catch (error) { status.textContent = locationErrorText(error); button.disabled = false; button.removeAttribute("aria-busy"); return; }
  button.disabled = false; button.removeAttribute("aria-busy");
  const hadDestination = state.destTouched && $("#destination").value;
  populateSelects();
  $("#origin").value = GPS; mirrorTripFields("origin");
  if (!hadDestination) { $("#destination").value = ""; mirrorTripFields("destination"); }
  applyAutoSorts(); renderNearBox(); renderDirectory(); renderCatalog(); syncSortControls();
  window.BPMaps?.showUser?.(state.user) || renderIframeMap();
  const nearest = nearestStops(state.user, 1)[0], rough = state.user.accuracy > 1500;
  status.textContent = `Your location is now your starting point${rough ? ` (approximate, ±${formatDistance(state.user.accuracy / 1000)}; a phone with GPS will be more exact)` : ` (±${Math.round(state.user.accuracy)} m)`}. Closest stop: ${nearest.stop.name}, ${formatDistance(nearest.km)} away. ${hadDestination ? "" : "Now choose where you're going."}`;
  if (hadDestination) planJourney({ explicit: true }); else { $("#destination").focus(); renderTripFare(); }
  refreshIcons();
}
function renderNearBox() {
  const box = $("#near-box");
  if (!state.user) { box.hidden = true; return; }
  const radius = S().nearby_radius_km, all = nearestStops(state.user, 12), within = all.filter(n => n.km <= radius).slice(0, 3);
  const list = within.length ? within : all.slice(0, 1);
  const count = id => state.routes.filter(r => !r.suspended && (r.from_stop_id === id)).length;
  box.hidden = false;
  box.innerHTML = `<div class="near-head"><strong><i data-lucide="locate-fixed"></i> Closest to you</strong><small>${within.length ? `Within ${radius} km` : `Nothing within ${radius} km; nearest listed stop`}</small></div>` +
    list.map(n => `<div class="near-item"><div><strong>${esc(n.stop.name)}</strong><small>${formatDistance(n.km)} away · ${esc(n.stop.municipality)} · ${count(n.stop.stop_id)} route${count(n.stop.stop_id) === 1 ? "" : "s"} from here</small></div>
      <button type="button" class="text-button board-here" data-stop-id="${esc(n.stop.stop_id)}">Board here</button></div>`).join("");
  box.onclick = event => {
    const b = event.target.closest(".board-here"); if (!b) return;
    $("#origin").value = b.dataset.stopId; mirrorTripFields("origin"); planJourney({ explicit: true });
  };
}
function ensureLocationFor(mode, selector) {
  if (mode !== "near" || state.user) return;
  const select = $(selector);
  $("#planner-status").textContent = "Finding your location to sort by distance…";
  requestLocation().then(() => { populateSelects(); applyAutoSorts(); renderNearBox(); renderDirectory(); renderCatalog(); syncSortControls(); refreshIcons(); })
    .catch(error => { select.value = selector === "#route-sort" ? "short" : "az"; if (selector === "#route-sort") state.sort.routes = "short"; else state.sort.stops = "az"; $("#planner-status").textContent = locationErrorText(error); renderDirectory(); renderCatalog(); });
}
function applyAutoSorts() {
  if (state.user && !state.sort.routesTouched) state.sort.routes = "near";
  if (state.user && !state.sort.stopsTouched) state.sort.stops = "near";
}
function syncSortControls() {
  $("#route-sort").value = state.sort.routes; $("#stop-sort").value = state.sort.stops;
}

/* ------------------------------------------------------------------ terminals / directory */
function renderDirectory() {
  const query = $("#stop-search").value.toLowerCase().trim(), municipality = $("#municipality-filter").value;
  let visible = state.stops.filter(s => (!municipality || s.municipality === municipality) && `${s.name} ${s.municipality} ${s.landmark} ${s.description}`.toLowerCase().includes(query));
  if (state.sort.stops === "near" && state.user) visible.sort((a, b) => distanceFromUser(a) - distanceFromUser(b));
  else visible.sort((a, b) => a.name.localeCompare(b.name));
  $("#stops-grid").innerHTML = visible.length ? visible.map(stop => {
    const count = state.routes.filter(r => r.from_stop_id === stop.stop_id || r.to_stop_id === stop.stop_id).length, km = distanceFromUser(stop);
    return `<article class="stop-card">${stop.photo_url ? `<img class="stop-photo" src="${esc(stop.photo_url)}" alt="Photo of ${esc(stop.name)}" loading="lazy" decoding="async">` : ""}
      <h3>${esc(stop.name)}${stop.type.toLowerCase() === "terminal" && !/terminal/i.test(stop.name) ? ' <span class="tag">Terminal</span>' : ""}</h3><p>${esc(stop.municipality)}</p>
      ${stop.landmark ? `<p class="landmark"><i data-lucide="landmark"></i> ${esc(stop.landmark)}</p>` : ""}${stop.description ? `<p class="stop-desc">${esc(stop.description)}</p>` : ""}
      <div class="stop-meta"><span>${count} route connection${count === 1 ? "" : "s"}</span><span>${km != null ? `${formatDistance(km)} away` : `${stop.lat.toFixed(4)}, ${stop.lng.toFixed(4)}`}</span></div>
      <div class="card-actions tight"><button class="text-button set-origin" data-stop-id="${esc(stop.stop_id)}"><i data-lucide="corner-up-left"></i> Set as origin</button>
      <a class="text-button" target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=${stop.lat},${stop.lng}"><i data-lucide="map-pin"></i> View on map</a>
      <button class="text-button report-item" data-type="stop" data-id="${esc(stop.stop_id)}"><i data-lucide="flag"></i> Report</button></div></article>`;
  }).join("") : '<p class="empty-state">No stops match that search.</p>';
  $$(".set-origin").forEach(button => button.addEventListener("click", () => { $("#origin").value = button.dataset.stopId; mirrorTripFields("origin"); showView("planner"); planJourney(); }));
  refreshIcons();
}

/* ------------------------------------------------------------------ route catalog (all routes) with sorting */
function routeDistanceFromUser(route) { return distanceFromUser(state.stopById.get(route.from_stop_id)); }
function renderCatalog() {
  const query = $("#route-search").value.toLowerCase().trim(), mode = state.sort.routes;
  const rows = state.routes.filter(route => {
    const from = state.stopById.get(route.from_stop_id), to = state.stopById.get(route.to_stop_id);
    return `${route.signboard} ${route.notes} ${from.name} ${to.name} ${from.municipality} ${to.municipality} ${from.landmark} ${to.landmark}`.toLowerCase().includes(query);
  });
  const key = { short: (a, b) => a.distance_km - b.distance_km, long: (a, b) => b.distance_km - a.distance_km, fare: (a, b) => a.fare.regular - b.fare.regular || a.distance_km - b.distance_km, az: (a, b) => a.signboard.localeCompare(b.signboard) };
  if (mode === "near" && state.user) rows.sort((a, b) => routeDistanceFromUser(a) - routeDistanceFromUser(b) || a.distance_km - b.distance_km);
  else rows.sort(key[mode] || key.short);
  $("#route-count").textContent = `${rows.length} route${rows.length === 1 ? "" : "s"}`;
  $("#routes-list").innerHTML = rows.length ? rows.map(route => {
    const from = state.stopById.get(route.from_stop_id), to = state.stopById.get(route.to_stop_id), km = state.user ? routeDistanceFromUser(route) : null, adv = advisoriesForRoute(route.route_id);
    const modern = route.fare.modernRegular ? ` (modern ${peso(route.fare.modernRegular)})` : "";
    return `<div class="catalog-route${route.suspended ? " suspended" : ""}"><span class="jeep-badge ${route.jeep_color}">J</span>
      <div><strong>${esc(route.signboard)}</strong>${route.suspended ? ' <span class="tag warn">Suspended</span>' : ""}${adv.length ? ` <span class="tag warn" title="${esc(adv[0].message)}">Advisory</span>` : ""}
      <small>${esc(from.name)} → ${esc(to.name)}</small>
      <small class="route-meta">${formatDistance(route.distance_km)}${route.distance_estimated ? " est." : ""} · <b>${peso(route.fare.regular)}</b>${modern} · student/senior/PWD ${peso(route.fare.discounted)}${km != null ? ` · <span class="away">${formatDistance(km)} away</span>` : ""}</small></div>
      <button class="icon-link report-item" data-type="route" data-id="${esc(route.route_id)}" aria-label="Report a correction for ${esc(route.signboard)}" title="Report a correction"><i data-lucide="flag"></i></button></div>`;
  }).join("") : '<p class="empty-state">No routes match that search.</p>';
  refreshIcons();
}

/* ------------------------------------------------------------------ fares tab */
function formatDate(iso) {
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-PH", { day: "numeric", month: "short", year: "numeric" });
}
function renderFareMatrix() {
  const s = S(), rows = [];
  for (let km = s.base_km; km <= 30; km++) {
    const label = km === s.base_km ? `Up to ${s.base_km} km` : `${km} km`;
    const t = fareFor(km, "traditional"), m = fareFor(km, "modern");
    rows.push(`<tr><th scope="row">${label}</th><td>${peso(t)}</td><td>${peso(discountedFare(t))}</td><td>${peso(m)}</td><td>${peso(discountedFare(m))}</td></tr>`);
  }
  $("#fare-matrix").innerHTML = `<table class="matrix"><thead><tr><th scope="col">Distance</th><th scope="col">Traditional<br><small>Regular</small></th><th scope="col">Traditional<br><small>Student/Senior/PWD</small></th><th scope="col">Modern<br><small>Regular</small></th><th scope="col">Modern<br><small>Student/Senior/PWD</small></th></tr></thead><tbody>${rows.join("")}</tbody></table>`;
  $("#matrix-meta").textContent = `${s.fare_source}${s.fare_effective_date ? ` · effective ${formatDate(s.fare_effective_date)}` : ""} · ${s.discount_percent}% discount${s.discount_rounding >= 0.05 ? `, rounded to the nearest ${peso(s.discount_rounding)}` : ""}`;
}
function renderTripFare() {
  const box = $("#fare-trip-result"), open = $("#fare-trip-open"), j = state.journeys[0];
  open.hidden = !j;
  if (!j) {
    const o = $("#origin").value, d = $("#destination").value;
    const searched = o && d && o !== d && state.lastPlanKey === `${o}>${d}`;
    box.innerHTML = `<p class="empty-state">${searched ? "No jeepney connection between these two stops in our directory yet." : "Choose where you're starting and where you're going. The fare appears here automatically."}</p>`; return;
  }
  box.innerHTML = `<div class="fare-totals"><div class="${isDiscounted() ? "" : "on"}"><small>Regular</small><b>${peso(j.regular)}</b></div><div class="${isDiscounted() ? "on" : ""}"><small>Student · Senior · PWD</small><b>${peso(j.discounted)}</b></div></div>
    <ul class="fare-legs">${j.walkStop ? `<li><span>Walk to ${esc(j.walkStop.name)}</span><span>${formatDistance(j.walkKm)}</span></li>` : ""}${j.legs.map((l, i) => `<li><span>${i + 1}. ${esc(l.signboard)}<small>${formatDistance(l.distance_km)}${l.distance_estimated ? " est." : ""}</small></span><span>${peso(l.fare.regular)} / ${peso(l.fare.discounted)}</span></li>`).join("")}</ul>
    <p class="fine-print">${j.legs.length} ride${j.legs.length === 1 ? "" : "s"}, ${formatDistance(j.distanceKm)} in total${state.journeys.length > 1 ? ` · ${state.journeys.length - 1} other option${state.journeys.length === 2 ? "" : "s"} in the route planner` : ""}.${j.modernRegular ? ` Modern jeepney: ${peso(j.modernRegular)} / ${peso(j.modernDiscounted)}.` : ""}</p>`;
}

/* ------------------------------------------------------------------ ETA + live traffic */
function minutesOfDay(date) { return date.getHours() * 60 + date.getMinutes(); }
function inWindow(date, spec) {
  const m = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(String(spec || "")); if (!m) return false;
  const now = minutesOfDay(date); return now >= (+m[1] * 60 + +m[2]) && now < (+m[3] * 60 + +m[4]);
}
function rushNow(date = new Date()) { return inWindow(date, S().rush_morning) || inWindow(date, S().rush_evening); }
function typicalEta(j) {
  const s = S(), rush = rushNow(), mult = rush ? s.rush_multiplier : 1;
  const rides = j.legs.map(l => ({ min: l.distance_km / s.avg_speed_kmh * 60 * mult * s.dwell_factor, level: rush ? "moderate" : "light" }));
  const walk = j.walkMin || 0, transfers = Math.max(0, j.legs.length - 1) * s.transfer_minutes;
  return { totalMin: walk + sum(rides, r => r.min) + transfers, walkMin: walk, rides, level: rush ? "moderate" : "light", live: false, label: rush ? "Rush hour: busier than usual" : "Light traffic expected", source: "Typical for this time of day", at: Date.now() };
}
const levelFromRatio = ratio => ratio < 1.15 ? "light" : ratio < 1.4 ? "moderate" : "heavy";
const levelText = { light: "Light traffic", moderate: "Moderate traffic", heavy: "Heavy traffic" };

async function liveEta(j, force) {
  const maps = window.BPMaps; if (!maps?.ready) return null;
  const s = S();
  const results = await Promise.all(j.legs.map(async leg => {
    const from = state.stopById.get(leg.from_stop_id), to = state.stopById.get(leg.to_stop_id), key = `${leg.from_stop_id}>${leg.to_stop_id}`;
    const hit = state.etaCache.get(key);
    if (hit && !force && Date.now() - hit.at < 5 * 60 * 1000) return hit.data;
    if (state.liveRequests >= CFG.MAX_LIVE_REQUESTS_PER_VISIT) { state.liveNote = "Live traffic is paused to stay within usage limits. Refresh the page to resume."; return null; }
    state.liveRequests++;
    try { const data = await maps.legTraffic(from, to); state.etaCache.set(key, { at: Date.now(), data }); return data; }
    catch (error) { console.warn("Live traffic request failed:", error); state.liveNote = "Live traffic is temporarily unavailable. Showing typical times."; return null; }
  }));
  if (!results.some(Boolean)) return null;
  const typical = typicalEta(j);
  const rides = j.legs.map((leg, i) => results[i]
    ? { min: results[i].liveMs / 60000 * s.dwell_factor, typicalMin: results[i].typicalMs / 60000 * s.dwell_factor, path: results[i].path, live: true }
    : { min: typical.rides[i].min, typicalMin: typical.rides[i].min, live: false });
  const liveRides = rides.filter(r => r.live), ratio = sum(liveRides, r => r.min) / Math.max(1, sum(liveRides, r => r.typicalMin));
  const level = levelFromRatio(ratio), walk = j.walkMin || 0, transfers = Math.max(0, j.legs.length - 1) * s.transfer_minutes;
  if (results.every(Boolean)) state.liveNote = "";
  return { totalMin: walk + sum(rides, r => r.min) + transfers, walkMin: walk, rides, level, live: true, label: levelText[level], source: "Live traffic", at: Date.now() };
}
function paintEta(index, eta, icons = true) {
  const el = document.querySelector(`.eta-row[data-eta="${index}"]`); if (!el) return;
  const time = new Date(eta.at).toLocaleTimeString("en-PH", { hour: "numeric", minute: "2-digit" });
  el.innerHTML = `<i data-lucide="clock-3"></i><span class="eta-main"><strong>≈ ${fmtMin(eta.totalMin)}</strong> trip time</span>
    <span class="traffic ${eta.level}"><span class="dot"></span>${esc(eta.label)}</span>
    <small>${esc(eta.source)}${eta.live ? ` · updated ${time}` : ""}</small>
    ${index === state.selected && window.BPMaps?.ready ? `<button type="button" class="icon-text refresh-eta" aria-label="Refresh live traffic and ETA"><i data-lucide="refresh-cw"></i> Refresh</button>` : ""}
    ${index === state.selected && state.liveNote ? `<small class="eta-note">${esc(state.liveNote)}</small>` : ""}`;
  if (icons) refreshIcons();
}
function paintAllEta() { state.journeys.slice(0, 5).forEach((j, i) => paintEta(i, i === state.selected && j.eta ? j.eta : typicalEta(j), false)); refreshIcons(); }

async function selectJourney(index, { force = false } = {}) {
  const j = state.journeys[index]; if (!j) return;
  state.selected = index; const token = ++state.selectToken;
  $$(".route-card").forEach(card => card.classList.toggle("selected", Number(card.dataset.index) === index));
  j.eta = j.eta || typicalEta(j);
  paintAllEta();
  showOnMap(j, null);
  if (window.BPMaps?.ready) {
    const eta = await liveEta(j, force);
    if (token !== state.selectToken) return;
    if (eta) j.eta = eta; else j.eta = typicalEta(j);
    paintAllEta(); showOnMap(j, eta);
  }
  scheduleAutoRefresh();
}
function scheduleAutoRefresh() {
  clearTimeout(state.etaTimer);
  const minutes = Number(CFG.ETA_AUTO_REFRESH_MINUTES);
  if (!(minutes > 0) || !window.BPMaps?.ready || !state.journeys.length) return;
  state.etaTimer = setTimeout(() => { if (!document.hidden && $("#view-planner").classList.contains("active")) selectJourney(state.selected, { force: true }); else scheduleAutoRefresh(); }, minutes * 60 * 1000);
}

/* ------------------------------------------------------------------ map (interactive when a Google key is set, embed otherwise) */
function startMaps() {
  if (!window.BPMaps?.enabled) { setTrafficLink(); return; }
  const begin = () => window.BPMaps.load().then(ok => {
    if (!ok) { onMapsUnavailable(); return; }
    $("#map-panel").classList.add("js-map");
    if (state.user) window.BPMaps.showUser(state.user);
    const j = state.journeys[state.selected]; if (j) showOnMap(j, j.eta?.live ? j.eta : null);
    scheduleAutoRefresh();
  });
  if (document.readyState === "complete") setTimeout(begin, 200); else window.addEventListener("load", () => setTimeout(begin, 200), { once: true });
  window.addEventListener("bp:maps-unavailable", onMapsUnavailable);
}
function onMapsUnavailable() { $("#map-panel").classList.remove("js-map"); renderIframeMap(); setTrafficLink(); }
function setTrafficLink() {
  const c = state.user || CFG.MAP_CENTER, link = $("#traffic-link");
  link.href = `https://www.google.com/maps/@${c.lat.toFixed(5)},${c.lng.toFixed(5)},12z/data=!5m1!1e1`;
}
function showOnMap(journey, eta) {
  if (window.BPMaps?.ready) window.BPMaps.showJourney({ journey, user: state.user, stopById: state.stopById, legPaths: eta?.rides?.map(r => r.path) });
  else renderIframeMap(journey);
}
/* Google's public embed (no key needed) shows the area; the full route opens through the link on each card. */
function renderIframeMap(journey = null) {
  const frame = $("#map"); if (!frame) return;
  let query = "Pampanga Philippines";
  if (journey?.legs?.length) {
    const from = journey.walkStop ? state.user : state.stopById.get(journey.legs[0].from_stop_id), to = state.stopById.get(journey.legs.at(-1).to_stop_id);
    if (from && to) query = `${from.lat},${from.lng} to ${to.lat},${to.lng}`;
  } else if (state.user) query = `${state.user.lat},${state.user.lng}`;
  const src = `https://www.google.com/maps?q=${encodeURIComponent(query)}&output=embed`;
  if (frame.dataset.src !== src) { frame.dataset.src = src; frame.src = src; }
  setTrafficLink();
}

/* ------------------------------------------------------------------ advisories */
function todayISO() { const d = new Date(), p = n => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; }
function liveAdvisories() {
  const today = todayISO();
  return state.advisories.filter(a => a.active && (!a.start_date || a.start_date <= today) && (!a.end_date || a.end_date >= today));
}
let advisoryExpanded = false;
function renderAdvisories() {
  const bar = $("#advisory-bar"), dismissed = new Set(JSON.parse(store.sget("bp-adv-dismissed") || "[]"));
  const list = liveAdvisories().filter(a => !dismissed.has(a.advisory_id));
  bar.hidden = !list.length; if (!list.length) { bar.innerHTML = ""; return; }
  const icon = { info: "info", delay: "clock-3", holiday: "calendar-days", suspension: "octagon-alert" };
  const shown = advisoryExpanded ? list : list.slice(0, 1);
  bar.innerHTML = shown.map(a => `<div class="advisory ${a.type}" role="status"><i data-lucide="${icon[a.type]}"></i><div><strong>${esc(a.title || "Service advisory")}</strong> ${esc(a.message)}${a.route_id && state.routeById.get(a.route_id) ? ` <small>Route: ${esc(state.routeById.get(a.route_id).signboard)}</small>` : ""}</div>
    <button type="button" class="adv-close" data-id="${esc(a.advisory_id)}" aria-label="Dismiss announcement"><i data-lucide="x"></i></button></div>`).join("")
    + (list.length > 1 ? `<button type="button" class="adv-more">${advisoryExpanded ? "Show less" : `Show ${list.length - 1} more announcement${list.length === 2 ? "" : "s"}`}</button>` : "");
  refreshIcons();
}
function onAdvisoryClick(event) {
  if (event.target.closest(".adv-more")) { advisoryExpanded = !advisoryExpanded; renderAdvisories(); return; }
  const close = event.target.closest(".adv-close"); if (!close) return;
  const list = JSON.parse(store.sget("bp-adv-dismissed") || "[]"); list.push(close.dataset.id); store.sset("bp-adv-dismissed", JSON.stringify(list)); renderAdvisories();
}

/* ------------------------------------------------------------------ reports: corrections + contributions */
const deviceId = (() => { let id = store.get("bp-device"); if (!id) { id = Math.random().toString(36).slice(2, 10) + Date.now().toString(36); store.set("bp-device", id); } return id; })();
const pageOpened = Date.now();
function newReportId() { const d = new Date(), p = n => String(n).padStart(2, "0"); return `BP-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`; }

function populateReportItems(preselect) {
  const select = $("#cor-item");
  select.innerHTML = '<option value="">Choose what needs correcting…</option>'
    + `<optgroup label="Routes">${[...state.routes].sort((a, b) => a.signboard.localeCompare(b.signboard)).map(r => `<option value="route:${esc(r.route_id)}">${esc(r.signboard)} (${esc(state.stopById.get(r.from_stop_id).name)} → ${esc(state.stopById.get(r.to_stop_id).name)})</option>`).join("")}</optgroup>`
    + `<optgroup label="Stops and terminals">${[...state.stops].sort((a, b) => a.name.localeCompare(b.name)).map(s => `<option value="stop:${esc(s.stop_id)}">${esc(s.name)} (${esc(s.municipality)})</option>`).join("")}</optgroup>`
    + '<optgroup label="Not listed"><option value="other:">Something not on this list</option></optgroup>';
  if (preselect) select.value = preselect;
}
function selectedItem() {
  const [type, id] = ($("#cor-item").value || ":").split(":");
  if (type === "route") { const r = state.routeById.get(id); return r ? { type, id, label: `${r.signboard} (${state.stopById.get(r.from_stop_id).name} → ${state.stopById.get(r.to_stop_id).name})`, current: currentValue(type, id) } : null; }
  if (type === "stop") { const s = state.stopById.get(id); return s ? { type, id, label: s.name, current: currentValue(type, id) } : null; }
  if (type === "other") return { type, id: "", label: "Not listed", current: "" };
  return null;
}
function currentValue(type, id) {
  if (type === "route") {
    const r = state.routeById.get(id), f = r.fare;
    return `${r.signboard} · ${r.jeep_color_label || r.jeep_color} · ${formatDistance(r.distance_km)}${r.distance_estimated ? " (estimated)" : ""} · fare ${peso(f.regular)} regular / ${peso(f.discounted)} discounted${r.suspended ? " · marked suspended" : ""}${r.notes ? ` · note: ${r.notes}` : ""}`;
  }
  const s = state.stopById.get(id);
  return `${s.name} · ${s.municipality} · ${s.lat.toFixed(5)}, ${s.lng.toFixed(5)}${s.landmark ? ` · landmark: ${s.landmark}` : ""}`;
}
const CATEGORY_HELP = {
  fare: "Write the fare you paid or saw posted, and for which passenger type.",
  route: "Describe the right path, stops, or where the jeepney turns.",
  terminal: "Describe where the terminal or stop really is (street, corner, landmark).",
  suspended: "Say what you saw and since when, for example “No jeepneys since Monday because of road repair.”",
  schedule: "Share first and last trips and how often jeepneys leave.",
  landmark: "Name the landmarks that help a first-time commuter find the stop.",
  other: "Tell us what is wrong and what it should say."
};
function onCorrectionContextChange() {
  const category = $("#cor-category").value, item = selectedItem(), isOther = $("#cor-item").value.startsWith("other:");
  $("#cor-other-wrap").hidden = !isOther; $("#cor-other").required = isOther;
  $("#cor-fare-group").hidden = category !== "fare";
  $("#cor-loc-group").hidden = !["terminal", "landmark"].includes(category) || ($("#cor-item").value && !$("#cor-item").value.startsWith("stop:") && !isOther);
  $("#cor-current").textContent = item?.current || (item ? "This item isn't listed on the site." : "Choose an item to see what the site currently shows.");
  $("#cor-help").textContent = CATEGORY_HELP[category] || CATEGORY_HELP.other;
  $("#cor-correct").placeholder = category === "fare" ? "e.g. I paid ₱24 regular from Angeles to Mabalacat on a traditional jeepney." : "What should it say?";
}
let corLocation = null;
function captureCorrectionLocation() {
  const out = $("#cor-loc-status"); out.textContent = "Finding your exact location…";
  getPosition().then(p => { corLocation = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }; out.textContent = `Saved ${corLocation.lat.toFixed(5)}, ${corLocation.lng.toFixed(5)} (±${Math.round(corLocation.accuracy)} m). Only do this while standing at the correct spot.`; })
    .catch(error => { corLocation = null; out.textContent = locationErrorText(error); });
}
function openReport(type, id) {
  showView("report"); populateReportItems(`${type}:${id}`);
  $("#cor-category").value = type === "stop" ? "terminal" : "fare"; onCorrectionContextChange(); $("#cor-category").focus({ preventScroll: true });
}
function onReportShortcut(event) {
  const button = event.target.closest(".report-item"); if (!button) return;
  openReport(button.dataset.type, button.dataset.id);
}

async function postJson(url, payload) {
  return fetchWithTimeout(url, 15000, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(payload), redirect: "follow" });
}
async function sendReport(payload) {
  if (CFG.ADMIN_API_URL) {
    let result;
    try { const response = await postJson(CFG.ADMIN_API_URL, payload); result = await response.json(); }
    catch (error) { console.warn("Admin API unreachable; trying the next option.", error); }
    if (result) { if (result.ok) return { ok: true, via: "admin", id: result.id || payload.report_id }; throw new Error(result.error || "The report was not accepted."); }
  }
  if (CFG.FORM_ENDPOINT) {
    try { const r = await fetchWithTimeout(CFG.FORM_ENDPOINT, 15000, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(payload) }); if (r.ok) return { ok: true, via: "form", id: payload.report_id }; }
    catch (error) { console.warn("Form endpoint failed; opening email instead.", error); }
  }
  openMailto(payload);
  return { ok: true, via: "mailto", id: payload.report_id };
}
function openMailto(p) {
  const lines = [`Reference: ${p.report_id}`, `Type: ${p.kind} — ${p.category_label || p.category}`, `Item: ${p.item_label || "—"}`, p.current_value ? `Site currently shows: ${p.current_value}` : "", `Details: ${p.correct_value}`,
    p.fare_paid ? `Fare paid: ₱${p.fare_paid} (${p.passenger || "regular"}, ${p.jeep_type || "jeepney type not stated"})` : "", p.lat ? `Location: ${p.lat}, ${p.lng}` : "", p.source ? `How I know: ${p.source}` : "", p.link ? `Link: ${p.link}` : "", p.observed_date ? `Noticed on: ${p.observed_date}` : "", `Contact: ${p.contact || "Not provided"}`].filter(Boolean);
  window.location.href = `mailto:${CFG.REPORT_EMAIL}?subject=${encodeURIComponent(`Biyaheng Pampanga: ${p.kind} ${p.report_id}`)}&body=${encodeURIComponent(lines.join("\n").slice(0, 1800))}`;
}
function saveMyReport(entry) {
  let list = []; try { list = JSON.parse(store.get("bp-reports") || "[]"); } catch { list = []; }
  store.set("bp-reports", JSON.stringify([entry, ...list].slice(0, 20))); renderMyReports();
}
function renderMyReports() {
  let list = []; try { list = JSON.parse(store.get("bp-reports") || "[]"); } catch { list = []; }
  $("#my-reports").innerHTML = list.length ? list.map(r => `<li><div><strong>${esc(r.label || r.category)}</strong><small>${esc(r.id)} · ${new Date(r.ts).toLocaleDateString("en-PH", { day: "numeric", month: "short" })}</small>${r.note ? `<small class="note">${esc(r.note)}</small>` : ""}</div><span class="status-pill ${esc(String(r.status || "sent").toLowerCase().replace(/\s+/g, "-"))}">${esc(r.status || "Sent")}</span></li>`).join("") : '<li class="empty-state">Reports you send from this device will be listed here.</li>';
  $("#my-reports-refresh").hidden = !(CFG.ADMIN_API_URL && list.length);
}
async function checkReportStatuses() {
  let list = []; try { list = JSON.parse(store.get("bp-reports") || "[]"); } catch { list = []; }
  const ids = list.filter(r => r.via === "admin").map(r => r.id).slice(0, 20); if (!ids.length) return;
  const button = $("#my-reports-refresh"); button.disabled = true;
  try {
    const response = await fetchWithTimeout(`${CFG.ADMIN_API_URL}${CFG.ADMIN_API_URL.includes("?") ? "&" : "?"}action=status&ids=${encodeURIComponent(ids.join(","))}`, 12000, { cache: "no-store" });
    const json = await response.json();
    if (json.ok) { list.forEach(r => { const s = json.statuses?.[r.id]; if (s) { r.status = s.status; r.note = s.note || ""; } }); store.set("bp-reports", JSON.stringify(list)); renderMyReports(); }
  } catch (error) { console.warn("Status check failed", error); }
  button.disabled = false;
}
function setBusy(form, busy) { const b = form.querySelector('button[type="submit"]'); b.disabled = busy; b.setAttribute("aria-busy", busy ? "true" : "false"); }
function showReportResult(box, result, label) {
  const via = { admin: "Our moderators will verify it before anything on the site changes.", form: "It was sent to our inbox for verification.", mailto: "Your email app should open with the report ready. Press send to finish." }[result.via];
  box.innerHTML = `<strong>${result.via === "mailto" ? "Almost done." : "Thank you!"}</strong> ${esc(via)} <span class="ref">Reference: ${esc(result.id)}</span>`;
  box.hidden = false; box.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function submitCorrection(event) {
  event.preventDefault();
  const form = event.target, status = $("#cor-status"), item = selectedItem();
  if (!item) { status.textContent = "Choose what needs correcting."; $("#cor-item").focus(); return; }
  const other = $("#cor-other").value.trim();
  if (item.type === "other" && !other) { status.textContent = "Describe the route or place."; $("#cor-other").focus(); return; }
  const category = $("#cor-category").value;
  const payload = {
    report_id: newReportId(), kind: "Correction", category, category_label: $("#cor-category").selectedOptions[0].textContent,
    item_type: item.type, item_id: item.id, item_label: item.type === "other" ? other : item.label, current_value: item.current,
    correct_value: $("#cor-correct").value.trim(), fare_paid: category === "fare" ? $("#cor-fare-paid").value : "",
    passenger: category === "fare" ? $("#cor-fare-pax").value : "", jeep_type: category === "fare" ? $("#cor-fare-type").value : "",
    lat: corLocation && !$("#cor-loc-group").hidden ? corLocation.lat.toFixed(6) : "", lng: corLocation && !$("#cor-loc-group").hidden ? corLocation.lng.toFixed(6) : "",
    source: $("#cor-source").value, link: $("#cor-link").value.trim(), observed_date: $("#cor-date").value, contact: $("#cor-email").value.trim(),
    device_id: deviceId, elapsed_ms: Date.now() - pageOpened, website: $("#cor-website").value
  };
  setBusy(form, true); status.textContent = "Sending…";
  try {
    const result = await sendReport(payload);
    saveMyReport({ id: result.id, ts: Date.now(), via: result.via, label: payload.item_label, category: payload.category_label, status: result.via === "admin" ? "Pending" : "Sent" });
    showReportResult($("#cor-result"), result, payload.item_label); status.textContent = "";
    form.reset(); corLocation = null; $("#cor-loc-status").textContent = ""; $("#cor-date").value = todayISO(); onCorrectionContextChange();
  } catch (error) { status.textContent = `Couldn't send: ${error.message}`; }
  setBusy(form, false);
}
async function submitContribution(event) {
  event.preventDefault();
  const form = event.target, status = $("#form-status");
  const payload = {
    report_id: newReportId(), kind: "Contribution", category: $("#report-type").value, category_label: $("#report-type").value,
    item_type: "other", item_id: "", item_label: $("#report-location").value.trim(), current_value: "", correct_value: $("#report-details").value.trim(),
    contact: $("#report-contact").value.trim(), observed_date: todayISO(), device_id: deviceId, elapsed_ms: Date.now() - pageOpened, website: $("#contrib-website").value
  };
  setBusy(form, true); status.textContent = "Sending…";
  try {
    const result = await sendReport(payload);
    saveMyReport({ id: result.id, ts: Date.now(), via: result.via, label: payload.item_label, category: payload.category, status: result.via === "admin" ? "Pending" : "Sent" });
    showReportResult($("#contrib-result"), result, payload.item_label); status.textContent = ""; form.reset();
  } catch (error) { status.textContent = `Couldn't send: ${error.message}`; }
  setBusy(form, false);
}

/* ------------------------------------------------------------------ theme, connection, service worker, icons */
function toggleTheme() { document.body.classList.toggle("dark"); store.set("bp-dark", document.body.classList.contains("dark") ? "1" : "0"); paintThemeIcon(); refreshIcons(); }
function applySavedTheme() { if (store.get("bp-dark") === "1") document.body.classList.add("dark"); paintThemeIcon(); }
function paintThemeIcon() { $("#theme-toggle").innerHTML = `<i data-lucide="${document.body.classList.contains("dark") ? "sun" : "moon"}"></i>`; }
function watchConnection() {
  const chip = $("#offline-chip"), update = () => { chip.hidden = navigator.onLine; };
  window.addEventListener("online", update); window.addEventListener("offline", update); update();
}
function registerServiceWorker() {
  if (!("serviceWorker" in navigator) || !(location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) return;
  navigator.serviceWorker.register("./sw.js").catch(error => console.warn("Offline cache not available:", error));
}
function refreshIcons() { if (window.lucide) lucide.createIcons(); }
