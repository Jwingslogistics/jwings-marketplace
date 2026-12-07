// JWings service worker. Keeps the app installable and shows a friendly page when offline.
// It NEVER touches Supabase, Paystack or any other site: only this site's own files.
const VERSION = "jw-v1";
const CORE = ["/offline.html", "/shared/mobile.css", "/assets/icons/icon-192.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;       // never touch Supabase / Paystack / fonts
  if (url.pathname === "/sw.js") return;

  // Pages, scripts and styles: always try the network first so updates show immediately.
  if (req.mode === "navigate" || /\.(html|js|css)$/.test(url.pathname)) {
    e.respondWith(
      fetch(req).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
        return res;
      }).catch(async () => (await caches.match(req)) || (req.mode === "navigate" ? caches.match("/offline.html") : Response.error()))
    );
    return;
  }

  // Images and icons: cache first (they rarely change).
  e.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
      return res;
    }))
  );
});
