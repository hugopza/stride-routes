import { STORAGE_PREFIX } from "../repo/storage";

/** Names of Cache Storage buckets that may hold private (per-user) responses. */
export const PRIVATE_CACHE_PREFIX = "stride-private";

/**
 * Remove every private trace from the device: Stride localStorage keys
 * (cached plan, last sync, demo store) and private Cache Storage buckets.
 * Called on logout and on "delete local data".
 */
export async function clearPrivateCaches(): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    const ls = window.localStorage;
    const keys = Array.from({ length: ls.length }, (_, i) => ls.key(i)).filter(
      (k): k is string => k != null && k.startsWith(STORAGE_PREFIX),
    );
    keys.forEach((k) => ls.removeItem(k));
  } catch {
    /* storage unavailable (private mode) */
  }
  if ("caches" in window) {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n.startsWith(PRIVATE_CACHE_PREFIX)).map((n) => caches.delete(n)));
  }
  navigator.serviceWorker?.controller?.postMessage({ type: "CLEAR_PRIVATE" });
}
