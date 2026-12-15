// TripSplit offline cache.
//
// The app is self-contained โ€” React is inlined in index.html and the data
// lives in localStorage โ€” so caching the shell is enough to make it open on a
// plane. Everything cross-origin (Google Fonts, the FX rate APIs, the sync
// Worker) is deliberately left alone: those already degrade on their own when
// the network is gone, and caching them would only serve stale money figures.
//
// CACHE is rewritten by make-drop.ps1 with a hash of index.html + sync.js on
// every deploy, so a shipped change always lands in a fresh cache. Editing it
// here by hand is not needed.
const CACHE = "tripsplit-5c5531ce20bcea01";
const SHELL = ["./", "./index.html", "./sync.js", "./manifest.json", "./icon-192.png", "./icon-512.png", "./icon-maskable-512.png", "./apple-touch-icon.png"];

self.addEventListener("install", e => {
  // cache.addAll rejects the whole install if any one file 404s, which would
  // leave the app with no offline copy at all; take them one at a time.
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(SHELL.map(u => c.add(u).catch(() => {})))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  let url;
  try {
    url = new URL(req.url);
  } catch (_) {
    return;
  }
  if (url.origin !== self.location.origin) return; // fonts, rates, sync API

  // Opening the app: try the network first so a new deploy is picked up as
  // soon as there is signal, and fall back to the cached page when there isn't.
  if (req.mode === "navigate") {
    e.respondWith(fetch(req).then(r => {
      if (r && r.ok) {
        const copy = r.clone();
        caches.open(CACHE).then(c => c.put("./index.html", copy));
      }
      return r;
    }).catch(() => caches.match("./index.html").then(r => r || caches.match("./"))));
    return;
  }

  // Other same-origin files: serve the cached copy straight away, then quietly
  // refresh it for next time.
  e.respondWith(caches.match(req).then(hit => {
    const net = fetch(req).then(r => {
      if (r && r.ok) {
        const copy = r.clone();
        caches.open(CACHE).then(c => c.put(req, copy));
      }
      return r;
    }).catch(() => hit);
    return hit || net;
  }));
});
