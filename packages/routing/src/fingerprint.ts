/**
 * Route identity.
 *
 * Legacy `getRouteFingerprint` (src/lib/route-fingerprint.ts) hashed provider, distance, duration
 * and ascent together with the polyline, so an unchanged geometry got a new id when an estimate
 * changed, and its 3 "independent" FNV suffixes derived from one 32-bit state.
 *
 * v2 identity: versioned, geometry + profile only (5-decimal rounding ≈ 1 m), 128-bit from four
 * independently seeded 32-bit hashes. Direction matters (a reversed loop is a different route);
 * the loop start point is part of the geometry. `legacyFnv1a32` is kept for legacy lookups.
 */
import type { LatLng, RouteProfile } from "./types";

export const FINGERPRINT_VERSION = "fp2";

/** Legacy fnv1a32, unchanged (for matching imported legacy rows). */
export function legacyFnv1a32(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** cyrb128-style hash: four independent 32-bit lanes. */
export function hash128(str: string): string {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < str.length; i += 1) {
    const k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  return [h1, h2, h3, h4].map((h) => (h >>> 0).toString(16).padStart(8, "0")).join("");
}

export function routeFingerprint(profile: RouteProfile, geometry: readonly LatLng[]): string {
  const key = geometry.map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join("|");
  return `${FINGERPRINT_VERSION}_${hash128(`${profile}::${key}`)}`;
}
