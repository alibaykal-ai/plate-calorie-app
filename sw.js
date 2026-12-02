// Caches the app shell so it opens instantly and works offline (analysis still needs internet).
const CACHE = "calorie-counter-v2.12";
const SHELL = ["./", "index.html", "style.css", "app.js", "store.js", "history.js", "sync.js", "manifest.webmanifest", "vendor/anthropic-sdk.js", "icon-180.png", "icon-192.png", "icon-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

// Network first for app files so updates show up; fall back to cache offline.
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  if (url.searchParams.has("check")) return; // update checks go straight to the network, never cached
  e.respondWith(
    // GitHub Pages lets browsers cache files for 10 minutes; "no-cache" asks the server every time,
    // so a new version shows up on the next launch instead of up to 10 minutes later.
    fetch(e.request.url, { cache: "no-cache" })
      .then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return res; })
      .catch(() => caches.match(e.request))
  );
});
