/* Stride service worker — hand-written, no dependencies.
 * - Precaches the app shell (routes are client-rendered; HTML holds no user data).
 * - Navigations: network-first, fallback to cached shell, then /offline.
 * - /_next/static: cache-first (content-hashed, immutable).
 * - Never caches /api/*, auth routes or cross-origin requests (Supabase).
 * - "Last plan" lives in a private on-device store cleared at logout; the page
 *   can also post CLEAR_PRIVATE to wipe private caches.
 */
const VERSION = "v1";
const SHELL_CACHE = `stride-shell-${VERSION}`;
const STATIC_CACHE = `stride-static-${VERSION}`;
const PRIVATE_PREFIX = "stride-private";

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
      caches.keys().then((names) => Promise.all(names.filter((n) => n.startsWith(PRIVATE_PREFIX)).map((n) => caches.delete(n)))),
    );
  }
});

function isBypassed(url) {
  return url.pathname.startsWith("/api/") || url.pathname.startsWith("/auth/");
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || isBypassed(url)) return;

  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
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
          if (res.ok) {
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

  // Other same-origin GETs (RSC payloads, manifest): network-first, cache fallback.
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok && !req.headers.has("range")) {
          const copy = res.clone();
          caches.open(SHELL_CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || Response.error())),
  );
});
