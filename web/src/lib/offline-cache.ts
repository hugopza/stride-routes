/**
 * Private, per-user on-device cache used ONLY for offline fallback.
 * - Keys are scoped by user id: one account can never read another's data.
 * - The cache owner is tracked; switching account purges every cached entry.
 * - Reads are allowed only for connectivity failures and only for the user
 *   whose session is established locally.
 */
import { STORAGE_PREFIX, type KeyValueStore } from "./repo/storage";

export const CACHE_PREFIX = `${STORAGE_PREFIX}cache:`;
export const OWNER_KEY = `${CACHE_PREFIX}owner`;

export const cacheKey = (kind: "snapshot" | "plan" | "lastSync", userId: string) => `${CACHE_PREFIX}${kind}:${userId}`;

export function purgeCache(store: KeyValueStore) {
  for (const k of store.keys()) if (k.startsWith(CACHE_PREFIX)) store.remove(k);
}

/** Purge every cached entry if the cache belongs to a different user, then claim it. */
export function claimCache(store: KeyValueStore, userId: string) {
  const owner = store.get(OWNER_KEY);
  if (owner !== userId) {
    purgeCache(store);
    store.set(OWNER_KEY, userId);
  }
}

export function writeCached(store: KeyValueStore, kind: "snapshot" | "plan" | "lastSync", userId: string, value: string) {
  claimCache(store, userId);
  try {
    store.set(cacheKey(kind, userId), value);
  } catch {
    /* quota / private mode */
  }
}

export function readCached(store: KeyValueStore, kind: "snapshot" | "plan" | "lastSync", userId: string | null): string | null {
  if (!userId || store.get(OWNER_KEY) !== userId) return null;
  return store.get(cacheKey(kind, userId));
}

/** Only genuine connectivity failures may fall back to cached data. */
export function isConnectivityError(err: unknown, online: boolean): boolean {
  if (!online) return true;
  if (err instanceof TypeError) return /fetch|network|load failed/i.test(err.message);
  const msg = err instanceof Error ? err.message : String(err);
  return /Failed to fetch|NetworkError|Load failed|ERR_INTERNET_DISCONNECTED/i.test(msg);
}

export function isOnline(): boolean {
  return typeof navigator === "undefined" ? true : navigator.onLine !== false;
}
