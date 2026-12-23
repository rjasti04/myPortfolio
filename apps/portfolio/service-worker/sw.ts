/**
 * The site's offline copy. It is served as /sw.js, as the live one is, so it
 * takes over from that one in every browser that has it.
 *
 * It also sees the pages the other apps serve on this origin. scripts/finish-build.mjs
 * fills in the two constants.
 */
declare const self: ServiceWorkerGlobalScope;
declare const CACHE_NAME: string;
/** What a first load asks for. */
declare const SHELL: string[];

const CACHE_PREFIX = "rj-portfolio-";
const STORED_AT = "sw-cached-time";
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** The API's answers belong to one session, and Quant is an app of its own (ADR-038). */
const isLeftAlone = (path: string) => /^\/(api\/|quant(\/|\.html$|$))/.test(path);

self.addEventListener("install", (event) => {
  event.waitUntil(precache());
});

/** File by file: `addAll` would give up on the whole shell for one that is missing. */
async function precache(): Promise<void> {
  const cache = await caches.open(CACHE_NAME);
  const results = await Promise.allSettled(SHELL.map((url) => cache.add(new Request(url, { cache: "reload" }))));
  const missing = SHELL.filter((_, index) => results[index]?.status === "rejected");
  if (missing.length) console.warn("SW: could not precache", missing);
}

// A new worker waits. The page asks it to take over when the visitor accepts the
// update: before that it would swap the files under a page that is running.
self.addEventListener("message", (event) => {
  if ((event.data as { type?: unknown } | null)?.type === "SKIP_WAITING") void self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(cleanUp().then(() => self.clients.claim()));
});

async function cleanUp(): Promise<void> {
  const names = await caches.keys();
  const old = names.filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME);
  await Promise.all(old.map((name) => caches.delete(name)));

  const cache = await caches.open(CACHE_NAME);
  for (const request of await cache.keys()) {
    const storedAt = (await cache.match(request))?.headers.get(STORED_AT);
    if (storedAt && Date.now() - Number(storedAt) > KEEP_MS) await cache.delete(request);
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  if (origin !== self.location.origin || request.method !== "GET" || isLeftAlone(pathname)) return;
  const isPage = request.mode === "navigate" || request.headers.get("accept")?.includes("text/html");
  event.respondWith(isPage ? networkFirst(request, origin + pathname) : cacheFirst(request));
});

/**
 * A page names the files of its own build, so an old copy is only for when there
 * is no network. It is kept by path alone: a mailed link can have a token in its
 * query, and that must not be stored.
 */
async function networkFirst(request: Request, key: string): Promise<Response> {
  try {
    const response = await fetch(request);
    if (response.status === 200) void store(key, response.clone());
    return response;
  } catch (error) {
    const stored = (await caches.match(key)) ?? (await caches.match("/index.html"));
    if (stored) return stored;
    throw error;
  }
}

/**
 * Everything else has its content in its name, or can be a visit behind. A newer
 * copy is fetched for the next time. It is kept by address: where the server says
 * `Vary: Origin`, a request the page makes would not match one from `precache`.
 */
async function cacheFirst(request: Request): Promise<Response> {
  const fresh = fetch(request).then(
    (response) => {
      if (response.status === 200) {
        const headers = new Headers(response.headers);
        headers.set(STORED_AT, String(Date.now()));
        void store(request.url, new Response(response.clone().body, { headers }));
      }
      return response;
    },
    () =>
      new Response("Offline — cached content unavailable.", {
        status: 503,
        statusText: "Service Unavailable",
        headers: { "Content-Type": "text/plain" },
      }),
  );
  return (await caches.match(request.url)) ?? fresh;
}

async function store(key: string, response: Response): Promise<void> {
  const cache = await caches.open(CACHE_NAME);
  await cache.put(key, response);
}
