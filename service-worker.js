const CACHE = "expense-shell-v4";
const SHELL = ["./", "index.html", "styles.css", "app.js", "manifest.webmanifest", "src/ledger.mjs"];
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
});
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  // Never cache API responses or anything carrying a token.
  if (event.request.method !== "GET" || url.searchParams.has("token") || url.hostname.includes("script.google")) return;
  event.respondWith(fetch(event.request).catch(() => caches.match(event.request)));
});
