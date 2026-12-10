/**
 * Pure geodesy helpers (metres). Ported from legacy OpenRouteServiceProvider
 * (haversineKm, offsetCoordinate, bearingBetween, midpointCoordinate,
 * computePolygonAreaKm2, kmPerLonDegree, createNonceRng) and converted to metres.
 */
import type { LatLng } from "./types";

export const EARTH_RADIUS_M = 6_371_000;
const M_PER_LAT_DEGREE = 111_320;
const toRad = (deg: number): number => (deg * Math.PI) / 180;

export function mPerLonDegree(lat: number): number {
  return M_PER_LAT_DEGREE * Math.cos(toRad(lat));
}

export function haversineM(a: LatLng, b: LatLng): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const raw = Math.sin(dLat / 2) ** 2 + Math.sin(dLng / 2) ** 2 * Math.cos(lat1) * Math.cos(lat2);
  // Clamp: floating-point roundoff can push h slightly outside [0, 1] for antipodal points (-> NaN).
  const h = Math.min(1, Math.max(0, raw));
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/** Shortest signed longitude difference b - a in [-180, 180). */
export function deltaLng(a: number, b: number): number {
  return normalizeLng(b - a);
}

/** Point at `distanceM` from `origin` along `bearingDeg` (local flat approximation, fine < 50 km). */
export function offsetPoint(origin: LatLng, distanceM: number, bearingDeg: number): LatLng {
  const b = toRad(bearingDeg);
  // Guard against division by ~0 near the poles (requests beyond MAX_ABS_LAT are rejected anyway).
  const kx = Math.max(mPerLonDegree(origin.lat), 1_000);
  return {
    lat: Math.max(-90, Math.min(90, origin.lat + (Math.cos(b) * distanceM) / M_PER_LAT_DEGREE)),
    lng: normalizeLng(origin.lng + (Math.sin(b) * distanceM) / kx),
  };
}

export function bearingDeg(a: LatLng, b: LatLng): number {
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const dLng = toRad(b.lng - a.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Wrap a longitude into [-180, 180). */
export function normalizeLng(lng: number): number {
  return ((((lng + 180) % 360) + 360) % 360) - 180;
}

/** Midpoint (short way round, antimeridian-safe; fine for the < 100 km legs used here). */
export function midpoint(a: LatLng, b: LatLng): LatLng {
  let dLng = b.lng - a.lng;
  if (dLng > 180) dLng -= 360;
  if (dLng < -180) dLng += 360;
  return { lat: (a.lat + b.lat) / 2, lng: normalizeLng(a.lng + dLng / 2) };
}

export function polylineLengthM(points: readonly LatLng[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) total += haversineM(points[i - 1]!, points[i]!);
  return total;
}

export interface XY {
  x: number;
  y: number;
}

/** A local planar frame (reference point). Use the SAME frame for routes that are compared. */
export interface Frame {
  refLat: number;
  refLng: number;
}

/**
 * Equirectangular projection around a reference point, in metres. Longitudes are unwrapped
 * relative to `refLng` along the shortest arc, so dateline-crossing geometry stays continuous.
 */
export function makeProjector(refLat: number, refLng = 0): (p: LatLng) => XY {
  const kx = mPerLonDegree(refLat);
  return (p) => ({ x: deltaLng(refLng, p.lng) * kx, y: (p.lat - refLat) * M_PER_LAT_DEGREE });
}

export function frameOf(points: readonly LatLng[]): Frame {
  if (points.length === 0) return { refLat: 0, refLng: 0 };
  return { refLat: meanLat(points), refLng: points[0]!.lng };
}

export function meanLat(points: readonly LatLng[]): number {
  if (points.length === 0) return 0;
  return points.reduce((s, p) => s + p.lat, 0) / points.length;
}

/** Shoelace area of the (implicitly closed) ring, m². Dateline-safe. */
export function polygonAreaM2(points: readonly LatLng[]): number {
  if (points.length < 3) return 0;
  const f = frameOf(points);
  const project = makeProjector(f.refLat, f.refLng);
  const xy = points.map(project);
  let sum = 0;
  for (let i = 0; i < xy.length; i += 1) {
    const c = xy[i]!;
    const n = xy[(i + 1) % xy.length]!;
    sum += c.x * n.y - n.x * c.y;
  }
  return Math.abs(sum) / 2;
}

/** Default cap on resampled points (bounded work for hostile / absurd geometries). */
export const MAX_RESAMPLE_POINTS = 20_000;

/**
 * Resample a polyline every `stepM` metres (always includes first and last point).
 * The step is widened if the result would exceed `maxPoints`. Throws on a non-positive step.
 * Interpolation follows the shortest longitude arc (dateline-safe).
 */
export function resample(points: readonly LatLng[], stepM: number, maxPoints: number = MAX_RESAMPLE_POINTS): LatLng[] {
  if (!(stepM > 0) || !Number.isFinite(stepM)) throw new RangeError("resample: stepM must be a positive finite number");
  if (!(maxPoints >= 2)) throw new RangeError("resample: maxPoints must be >= 2");
  if (points.length === 0) return [];
  const total = polylineLengthM(points);
  const step = Math.max(stepM, total / (maxPoints - 2));
  const out: LatLng[] = [{ lat: points[0]!.lat, lng: points[0]!.lng }];
  let carried = 0;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const seg = haversineM(a, b);
    if (seg === 0) continue;
    const dl = deltaLng(a.lng, b.lng);
    let d = step - carried;
    while (d <= seg && out.length < maxPoints - 1) {
      const t = d / seg;
      out.push({ lat: a.lat + (b.lat - a.lat) * t, lng: normalizeLng(a.lng + dl * t) });
      d += step;
    }
    carried = seg - (d - step);
  }
  const last = points[points.length - 1]!;
  const tail = out[out.length - 1]!;
  if (tail.lat !== last.lat || tail.lng !== last.lng) out.push({ lat: last.lat, lng: last.lng });
  return out;
}

/** Max perpendicular distance (m) of intermediate vertices to the first->last chord. */
export function maxDeviationFromChordM(points: readonly LatLng[]): number {
  if (points.length < 3) return 0;
  const f = frameOf(points);
  const project = makeProjector(f.refLat, f.refLng);
  const a = project(points[0]!);
  const b = project(points[points.length - 1]!);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  let max = 0;
  for (let i = 1; i < points.length - 1; i += 1) {
    const p = project(points[i]!);
    const d = len === 0 ? Math.hypot(p.x - a.x, p.y - a.y) : Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / len;
    if (d > max) max = d;
  }
  return max;
}

/** Distance (m) from p to segment ab in a local frame centred on p. */
export function pointToSegmentM(p: LatLng, a: LatLng, b: LatLng): number {
  const project = makeProjector(p.lat, p.lng);
  const A = project(a);
  const B = project(b);
  const dx = B.x - A.x;
  const dy = B.y - A.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(A.x * dx + A.y * dy) / len2));
  return Math.hypot(A.x + t * dx, A.y + t * dy);
}

/** Deterministic PRNG seeded by a string (FNV-1a + xorshift, ported from legacy createNonceRng). */
export function createSeededRng(seed: string): () => number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return () => {
    hash += hash << 13;
    hash ^= hash >>> 7;
    hash += hash << 3;
    hash ^= hash >>> 17;
    hash += hash << 5;
    return ((hash >>> 0) % 1_000_000) / 1_000_000;
  };
}

export function isFiniteLatLng(p: unknown): p is LatLng {
  if (typeof p !== "object" || p === null) return false;
  const { lat, lng } = p as Record<string, unknown>;
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}
