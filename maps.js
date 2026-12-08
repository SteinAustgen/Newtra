"use strict";
/* Biyaheng Pampanga — Google Maps live traffic + ETA.
   Loads ONLY when GOOGLE_MAPS_API_KEY is set in config.js (keeps the page light for everyone else).
   Needs two APIs enabled on the key's Google Cloud project: "Maps JavaScript API" and "Routes API".
   Setup steps: docs/ADMIN_GUIDE.md, section "Live traffic and ETA". */
(function () {
  const cfg = window.BP_CONFIG || {};
  const KEY = String(cfg.GOOGLE_MAPS_API_KEY || "").trim();
  const COLORS = { yellow: "#d99a00", green: "#2e8b57", gray: "#5f6b73", checkered: "#222222" };
  const api = { enabled: !!KEY, ready: false, failed: false };
  let map, traffic, trafficOn = true, loading = null, AdvancedMarkerElement;
  let overlays = [], lastBounds = null;

  const $ = s => document.querySelector(s);

  function fail(error) {
    if (api.failed) return;
    api.failed = true; api.ready = false;
    console.warn("[Biyaheng] Google Maps unavailable, using the basic map instead:", error && error.message ? error.message : error);
    window.dispatchEvent(new Event("bp:maps-unavailable"));
  }

  api.load = function load() {
    if (!KEY || api.failed) return Promise.resolve(false);
    if (loading) return loading;
    loading = new Promise(resolve => {
      window.gm_authFailure = () => { fail(new Error("Google rejected the API key. Check the key's website restrictions and that Maps JavaScript API + Routes API are enabled.")); resolve(false); };
      window.__bpMapsReady = async () => {
        try {
          await google.maps.importLibrary("maps");
          await google.maps.importLibrary("routes");
          ({ AdvancedMarkerElement } = await google.maps.importLibrary("marker"));
          initMap(); api.ready = true; resolve(true);
        } catch (error) { fail(error); resolve(false); }
      };
      const script = document.createElement("script");
      script.async = true;
      script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(KEY)}&v=weekly&loading=async&callback=__bpMapsReady&language=en&region=PH`;
      script.onerror = () => { fail(new Error("Could not reach Google Maps (offline?).")); resolve(false); };
      document.head.append(script);
    });
    return loading;
  };

  function initMap() {
    const el = $("#gmap");
    const dark = document.body.classList.contains("dark");
    const options = {
      center: cfg.MAP_CENTER || { lat: 15.07, lng: 120.65 }, zoom: cfg.MAP_ZOOM || 10,
      mapId: cfg.GOOGLE_MAP_ID || "DEMO_MAP_ID", gestureHandling: "cooperative",
      mapTypeControl: false, streetViewControl: false, fullscreenControl: true
    };
    if (google.maps.ColorScheme) options.colorScheme = dark ? google.maps.ColorScheme.DARK : google.maps.ColorScheme.LIGHT;
    map = new google.maps.Map(el, options);
    traffic = new google.maps.TrafficLayer();
    setTraffic(true);
    const toggle = $("#traffic-toggle");
    if (toggle) toggle.addEventListener("click", () => setTraffic(!trafficOn));
  }

  function setTraffic(on) {
    trafficOn = !!on;
    if (traffic) traffic.setMap(trafficOn ? map : null);
    const toggle = $("#traffic-toggle");
    if (toggle) { toggle.setAttribute("aria-pressed", String(trafficOn)); toggle.classList.toggle("on", trafficOn); }
    const legend = $("#traffic-legend");
    if (legend) legend.hidden = !trafficOn;
  }
  api.setTraffic = setTraffic;

  function clear() { overlays.forEach(o => { if (o.setMap) o.setMap(null); else o.map = null; }); overlays = []; }
  function pin(position, text, className, title) {
    const content = document.createElement("div");
    content.className = `bp-pin ${className || ""}`; content.textContent = text || "";
    const marker = new AdvancedMarkerElement({ map, position, content, title: title || "" });
    overlays.push(marker); return marker;
  }
  function line(path, color, dashed) {
    const options = { map, path, strokeColor: color, strokeOpacity: dashed ? 0 : 0.9, strokeWeight: dashed ? 3 : 6, clickable: false };
    if (dashed) options.icons = [{ icon: { path: "M 0,-1 0,1", strokeOpacity: 1, strokeColor: color, scale: 3 }, offset: "0", repeat: "12px" }];
    const polyline = new google.maps.Polyline(options); overlays.push(polyline); return polyline;
  }
  function fit(points) {
    if (!points.length) return;
    const bounds = new google.maps.LatLngBounds();
    points.forEach(p => bounds.extend(p));
    lastBounds = bounds; map.fitBounds(bounds, 56);
  }

  /* Draws the whole journey: dashed walk, coloured ride segments, numbered boarding pins, a finish pin. */
  api.showJourney = function ({ journey, user, stopById, legPaths }) {
    if (!api.ready || !journey) return false;
    clear();
    const points = [];
    if (journey.walkStop && user) {
      const a = { lat: user.lat, lng: user.lng }, b = { lat: journey.walkStop.lat, lng: journey.walkStop.lng };
      line([a, b], "#2563eb", true); points.push(a, b);
    }
    if (user) { pin({ lat: user.lat, lng: user.lng }, "", "user", "You are here"); points.push({ lat: user.lat, lng: user.lng }); }
    journey.legs.forEach((leg, i) => {
      const from = stopById.get(leg.from_stop_id), to = stopById.get(leg.to_stop_id);
      const a = { lat: from.lat, lng: from.lng }, b = { lat: to.lat, lng: to.lng };
      const path = legPaths && legPaths[i] && legPaths[i].length ? legPaths[i] : [a, b];
      line(path, COLORS[leg.jeep_color] || "#1e6755");
      pin(a, String(i + 1), "board", `Ride ${i + 1}: board at ${from.name}`);
      points.push(a, b, ...path.filter((_, k) => k % 8 === 0));
      if (i === journey.legs.length - 1) pin(b, "★", "finish", `Drop off: ${to.name}`);
    });
    fit(points); return true;
  };

  api.showUser = function (user) {
    if (!api.ready || !user) return false;
    clear(); pin({ lat: user.lat, lng: user.lng }, "", "user", "You are here");
    map.setCenter({ lat: user.lat, lng: user.lng }); map.setZoom(14); lastBounds = null; return true;
  };

  api.refresh = function () {
    if (!api.ready) return false;
    google.maps.event.trigger(map, "resize");
    if (lastBounds) map.fitBounds(lastBounds, 56);
    return true;
  };

  /* One traffic-aware driving route per jeepney ride. Bills as a "Routes: Compute Routes Pro" request;
     the app caches each result for 5 minutes and caps requests per visit (see config.js). */
  api.legTraffic = async function (from, to) {
    if (!api.ready) throw new Error("Google Maps is not ready");
    const { Route } = google.maps.routes;
    const { routes } = await Route.computeRoutes({
      origin: { lat: from.lat, lng: from.lng }, destination: { lat: to.lat, lng: to.lng },
      travelMode: "DRIVING", routingPreference: "TRAFFIC_AWARE",
      fields: ["durationMillis", "staticDurationMillis", "distanceMeters", "path"]
    });
    const route = routes && routes[0];
    if (!route || !route.durationMillis) throw new Error("No route returned");
    return {
      liveMs: route.durationMillis, typicalMs: route.staticDurationMillis || route.durationMillis, distanceM: route.distanceMeters || 0,
      path: (route.path || []).map(p => ({ lat: p.lat, lng: p.lng }))
    };
  };

  window.BPMaps = api;
})();
