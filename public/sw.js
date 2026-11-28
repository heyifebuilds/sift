/* Sift service worker: makes "your data never leaves your browser" literally
 * demonstrable by working offline. Same-origin only; analytics and Supabase
 * requests pass straight through untouched.
 *
 * Strategy:
 *  - navigations: network first (a deploy wins), cached shell as the offline fallback
 *  - hashed /assets/: cache first (immutable by construction)
 *  - other same-origin GETs (icons, content pages): stale-while-revalidate
 */
const VERSION = "sift-sw-v3";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(VERSION).then((cache) => cache.addAll(["/", "/app/"])).then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // never intercept third-party

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          // Cache each page under its own URL, never clobber the "/" shell, so
          // a later offline load of one page can't serve a different one.
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(req, copy));
          return res;
        })
        .catch(() => caches.match(req).then((hit) => hit || caches.match(url.pathname.startsWith("/app") ? "/app/" : "/"))),
    );
    return;
  }

  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            const copy = res.clone();
            caches.open(VERSION).then((c) => c.put(req, copy));
            return res;
          }),
      ),
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((hit) => {
      const refresh = fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(req, copy));
          return res;
        })
        .catch(() => hit);
      return hit || refresh;
    }),
  );
});
