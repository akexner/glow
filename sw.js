// Network first (fresh data when online), cache as offline fallback.
const CACHE = "app-43d473dce1";
const FILES = [
  "./",
  "index.html",
  "styles.css",
  "app.js",
  "data.bin",
  "manifest.webmanifest",
  "icon-180.png",
  "icon-512.png",
];

self.addEventListener("install", (e) => {
  // The second data file is optional: keep it for offline use, but never fail without it.
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES).then(() => c.add("extra.bin").catch(() => {}))));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 2500));
  e.respondWith(
    Promise.race([fetch(req, { cache: "no-cache" }), timeout])
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || (req.mode === "navigate" ? caches.match("index.html") : Response.error())))
  );
});
