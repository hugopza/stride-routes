import type { LatLng } from "@stride/routing";
import { STORAGE_PREFIX, type KeyValueStore } from "@/lib/repo/storage";

/**
 * Last start point, kept ONLY when the runner chooses so and only on this device.
 * The key has the Stride prefix: logging out or deleting local data removes it too.
 */
const KEY = `${STORAGE_PREFIX}route-start`;

export function readStart(store: KeyValueStore): LatLng | null {
  try {
    const v = JSON.parse(store.get(KEY) ?? "null") as LatLng | null;
    return v && Number.isFinite(v.lat) && Number.isFinite(v.lng) && Math.abs(v.lat) <= 90 && Math.abs(v.lng) <= 180 ? { lat: v.lat, lng: v.lng } : null;
  } catch {
    return null;
  }
}

/** False when the device refuses (private mode, full storage). */
export function saveStart(store: KeyValueStore, p: LatLng): boolean {
  try {
    const round = (n: number) => Math.round(n * 1e5) / 1e5; // about 1 m
    store.set(KEY, JSON.stringify({ lat: round(p.lat), lng: round(p.lng) }));
    return true;
  } catch {
    return false;
  }
}

export function forgetStart(store: KeyValueStore): void {
  try {
    store.remove(KEY);
  } catch {
    /* nothing stored */
  }
}
