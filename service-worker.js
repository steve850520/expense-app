const CACHE = "expense-shell-v5";
const SHELL = ["./", "index.html", "styles.css", "app.js", "manifest.webmanifest", "src/ledger.mjs"];
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  // Never cache API responses or anything carrying a token.
  if (event.request.method !== "GET" || url.origin !== self.location.origin || url.searchParams.has("token")) return;
  // Stale-while-revalidate: instant open from cache, fresh copy next time.
  event.respondWith(caches.open(CACHE).then(async (cache) => {
    const cached = await cache.match(event.request);
    const fresh = fetch(event.request)
      .then((res) => { if (res.ok) cache.put(event.request, res.clone()); return res; })
      .catch(() => cached);
    return cached || fresh;
  }));
});
