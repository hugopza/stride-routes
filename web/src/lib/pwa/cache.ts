import { STORAGE_PREFIX } from "../repo/storage";

/** Every Cache Storage bucket created by Stride's service worker. */
export const STRIDE_CACHE_PREFIX = "stride-";

/**
 * Remove every private trace from the device: Stride localStorage keys
 * (cached plan/snapshot, last sync, cache owner, demo store) and every Stride
 * Cache Storage bucket.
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
    // Remove ALL Stride buckets (shell included); the worker re-populates the public shell.
    await Promise.all(names.filter((n) => n.startsWith(STRIDE_CACHE_PREFIX)).map((n) => caches.delete(n)));
  }
  navigator.serviceWorker?.controller?.postMessage({ type: "CLEAR_PRIVATE" });
}
