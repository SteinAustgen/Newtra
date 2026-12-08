/* Biyaheng Pampanga — offline cache.
   Same-origin files use "network first, fall back to the saved copy" so commuters always get fresh
   fares when online and still get the site on weak or no signal. Bump VERSION on every deployment. */
const VERSION = "bp-2026-12-02-v2";
const SHELL = ["./", "./index.html", "./style.css", "./config.js", "./data.js", "./maps.js", "./app.js", "./stops.csv", "./routes.csv", "./settings.csv", "./advisories.csv"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(VERSION).then(cache => Promise.all(SHELL.map(url => cache.add(url).catch(() => null)))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

function networkFirst(request, timeoutMs) {
  return caches.open(VERSION).then(cache => {
    const fetched = fetch(request).then(response => { if (response && response.ok) cache.put(request, response.clone()); return response; });
    const timeout = new Promise(resolve => setTimeout(resolve, timeoutMs, null));
    return Promise.race([fetched, timeout]).then(first => first || cache.match(request, { ignoreSearch: true }).then(saved => saved || fetched))
      .catch(() => cache.match(request, { ignoreSearch: true }).then(saved => saved || (request.mode === "navigate" ? cache.match("./index.html") : Response.error())));
  });
}
function staleWhileRevalidate(request) {
  return caches.open(VERSION).then(cache => cache.match(request).then(saved => {
    const fetched = fetch(request).then(response => { if (response && (response.ok || response.type === "opaque")) cache.put(request, response.clone()); return response; }).catch(() => saved || Response.error());
    return saved || fetched;
  }));
}
self.addEventListener("fetch", event => {
  const request = event.request, url = new URL(request.url);
  if (request.method !== "GET") return;
  if (url.origin === self.location.origin) { event.respondWith(networkFirst(request, 3500)); return; }
  if (url.hostname === "unpkg.com") event.respondWith(staleWhileRevalidate(request));   // icon library
  /* Everything else (Google Maps, the Admin API) is left alone: the app has its own saved-data fallback. */
});
