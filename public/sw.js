/* Sift service worker: makes "your data never leaves your browser" literally
 * demonstrable by working offline. Same-origin only; analytics and Supabase
 * requests pass straight through untouched.
 *
 * Strategy:
 *  - navigations: network first (a deploy wins), cached shell as the offline fallback
 *  - hashed /assets/: cache first (immutable by construction)
 *  - site scripts and styles (/site.js, /home.css): network first, so a page
 *    never runs against an older copy of its own script
 *  - other same-origin GETs (icons, content pages): stale-while-revalidate
 */
const VERSION = "sift-sw-v5";

// Only a good, same-origin response is kept, under the page's path alone: an
// error page is never cached as the page, and a query string (a campaign tag,
// say) is never written to the cache.
const keep = (req, res) => {
  if (!res || !res.ok || res.type !== "basic") return;
  const url = new URL(req.url);
  const copy = res.clone();
  caches.open(VERSION).then((c) => c.put(url.origin + url.pathname, copy));
};
const cached = (req) => {
  const url = new URL(req.url);
  return caches.match(url.origin + url.pathname);
};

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
          // Cache each page under its own path, never clobber the "/" shell, so
          // a later offline load of one page can't serve a different one.
          keep(req, res);
          return res;
        })
        .catch(() => cached(req).then((hit) => hit || caches.match(url.pathname.startsWith("/app") ? "/app/" : "/"))),
    );
    return;
  }

  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      cached(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            keep(req, res);
            return res;
          }),
      ),
    );
    return;
  }

  if (/\.(js|css)$/.test(url.pathname)) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          keep(req, res);
          return res;
        })
        .catch(() => cached(req).then((hit) => hit || Response.error())),
    );
    return;
  }

  event.respondWith(
    cached(req).then((hit) => {
      const refresh = fetch(req)
        .then((res) => {
          keep(req, res);
          return res;
        })
        .catch(() => hit);
      return hit || refresh;
    }),
  );
});
