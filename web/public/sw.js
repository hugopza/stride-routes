/* Stride service worker — hand-written, no dependencies.
 * - Precaches the app shell (routes are client-rendered; HTML holds no user data).
 * - Navigations: network-first, fallback to cached shell, then /offline.
 * - /_next/static: cache-first (content-hashed, immutable).
 * - Never caches /api/*, auth routes, cross-origin requests (Supabase), RSC
 *   payloads, or any response marked private/no-store or setting cookies.
 * - Only allowlisted public shell routes are stored.
 * - "Last plan" lives in a per-user on-device store cleared at logout; the page
 *   can also post CLEAR_PRIVATE to wipe Stride caches.
 */
const VERSION = "v2"; // bump evicts older (less strict) caches on activate
const SHELL_CACHE = `stride-shell-${VERSION}`;
const STATIC_CACHE = `stride-static-${VERSION}`;
const SHELL_PATHS = new Set([
  "/", "/pla", "/activitats", "/rendiment", "/mes", "/cursa", "/rutes",
  "/configuracio", "/instal-lar", "/offline", "/manifest.webmanifest",
]);

/** Store only public, credential-free responses. */
function cacheable(res) {
  if (!res || !res.ok || res.type !== "basic") return false;
  const cc = (res.headers.get("cache-control") || "").toLowerCase();
  if (cc.includes("no-store") || cc.includes("private")) return false;
  if (res.headers.has("set-cookie")) return false;
  return true;
}

const SHELL_URLS = [
  "/",
  "/pla",
  "/activitats",
  "/rendiment",
  "/mes",
  "/cursa",
  "/rutes",
  "/configuracio",
  "/instal-lar",
  "/offline",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon.svg",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => Promise.allSettled(SHELL_URLS.map((u) => cache.add(new Request(u, { cache: "reload" })))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((n) => n.startsWith("stride-") && n !== SHELL_CACHE && n !== STATIC_CACHE)
            .map((n) => caches.delete(n)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "CLEAR_PRIVATE") {
    event.waitUntil(
      caches.keys().then((names) => Promise.all(names.filter((n) => n.startsWith("stride-")).map((n) => caches.delete(n)))),
    );
  }
});

function isBypassed(url, req) {
  return (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/auth/") ||
    url.searchParams.has("_rsc") ||
    req.headers.get("RSC") === "1"
  );
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || isBypassed(url, req)) return;

  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (cacheable(res)) {
              const copy = res.clone();
              caches.open(STATIC_CACHE).then((c) => c.put(req, copy));
            }
            return res;
          }),
      ),
    );
    return;
  }

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (SHELL_PATHS.has(url.pathname) && cacheable(res)) {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((c) => c.put(url.pathname, copy));
          }
          return res;
        })
        .catch(async () => {
          const cache = await caches.open(SHELL_CACHE);
          return (
            (await cache.match(url.pathname)) ||
            (await cache.match("/")) ||
            (await cache.match("/offline")) ||
            new Response("Offline", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } })
          );
        }),
    );
    return;
  }

  // Other same-origin GETs: network-first; only allowlisted public paths are stored.
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (SHELL_PATHS.has(url.pathname) && cacheable(res) && !req.headers.has("range")) {
          const copy = res.clone();
          caches.open(SHELL_CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || Response.error())),
  );
});
