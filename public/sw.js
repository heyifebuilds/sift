/* Sift once had a browser app that installed a service worker here. That app
 * is gone. This worker replaces the old one for anyone who still has it: it
 * deletes the caches the old one kept, unregisters itself, and reloads open
 * pages so they come from the network. Nothing registers it any more.
 */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
      .then(() => self.registration.unregister())
      .then(() => self.clients.matchAll({ type: "window" }))
      .then((clients) => clients.forEach((c) => c.navigate(c.url))),
  );
});
