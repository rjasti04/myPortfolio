/**
 * Keeps one app page for a visit without a network. Each page registers this
 * file for its own address, so the portfolio's worker and its cache stay out of
 * it, and a visitor to one app keeps that app alone.
 *
 * scripts/finish-build.mjs fills in the two names below: each page's files, and
 * a version made from what is in them.
 */
/* global __PAGES__, __VERSION__ */
const PAGES = __PAGES__;
const VERSION = __VERSION__;

const page = new URL(self.registration.scope).pathname.replace(/\/$/, "");
const files = PAGES[page] ?? [];
// No address holds an @, so one app's caches are never taken for another's.
const PREFIX = `rj-shelf-${page.slice(1)}@`;
const CACHE = PREFIX + VERSION;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll([page, ...files].map((url) => new Request(url, { cache: "no-cache" }))))
      // Safe at once: a page that is open has already loaded all it needs.
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names.filter((name) => name.startsWith(PREFIX) && name !== CACHE).map((name) => caches.delete(name)),
        ),
      )
      // The page is asked for while this worker is still starting.
      .then(() => self.registration.navigationPreload?.enable())
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    // The network first, so that a new release is seen at once.
    if (url.pathname === page) {
      event.respondWith(
        Promise.resolve(event.preloadResponse)
          .then((early) => early ?? fetch(request))
          .catch(() => fromCache(page)),
      );
    }
  } else if (files.includes(url.pathname)) {
    event.respondWith(fromCache(url.pathname).then((hit) => (hit.type === "error" ? fetch(request) : hit)));
  }
});

const fromCache = (path) =>
  caches
    .open(CACHE)
    .then((cache) => cache.match(path))
    .then((hit) => hit ?? Response.error());
