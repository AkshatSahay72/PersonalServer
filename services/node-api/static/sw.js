const CACHE_NAME = "ps-shell-v1";
const SHELL_ASSETS = [
  "/static/style.css",
  "/static/manifest.json"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Never cache API, storage data, uploads, or auth endpoints
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/storage/") || url.pathname.startsWith("/share/")) {
    return;
  }
  event.respondWith(
    fetch(req).catch(() => caches.match(req))
  );
});
