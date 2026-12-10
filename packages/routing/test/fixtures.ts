/**
 * Synthetic fixtures only (fictional coordinates in open countryside, no real user data).
 */
import { haversineM, offsetPoint } from "../src/geo";
import type { FetchLike } from "../src/providers/RouteProvider";
import type { GeoPoint, LatLng } from "../src/types";

export const ORIGIN: LatLng = { lat: 47.0, lng: 8.0 };

/** Closed circle passing through `start` (start is the southernmost point). */
export function circleLoop(start: LatLng, perimeterM: number, opts: { n?: number; eleAmplitude?: number } = {}): GeoPoint[] {
  const r = perimeterM / (2 * Math.PI);
  const center = offsetPoint(start, r, 0);
  const n = opts.n ?? Math.max(40, Math.round(perimeterM / 50));
  const pts: GeoPoint[] = [];
  for (let i = 0; i <= n; i += 1) {
    const angle = 180 + (360 * i) / n; // start at south
    const p = i === 0 || i === n ? { ...start } : offsetPoint(center, r, angle);
    pts.push(opts.eleAmplitude !== undefined ? { ...p, ele: 400 + opts.eleAmplitude * Math.sin((2 * Math.PI * i) / n) } : p);
  }
  return pts;
}

/** Staircase path (alternating N/S and E/W steps of <= stepM) from a to b: never collinear, no long segments. */
export function staircase(a: LatLng, b: LatLng, stepM = 80): GeoPoint[] {
  const pts: GeoPoint[] = [{ ...a }];
  let cur = { ...a };
  let guard = 0;
  while (haversineM(cur, b) > stepM && guard < 100_000) {
    guard += 1;
    const dLatM = (b.lat - cur.lat) * 111_320;
    const dLngM = (b.lng - cur.lng) * 111_320 * Math.cos((cur.lat * Math.PI) / 180);
    if (guard % 2 === 0 && Math.abs(dLatM) > 1) cur = offsetPoint(cur, Math.min(stepM, Math.abs(dLatM)), dLatM > 0 ? 0 : 180);
    else if (Math.abs(dLngM) > 1) cur = offsetPoint(cur, Math.min(stepM, Math.abs(dLngM)), dLngM > 0 ? 90 : 270);
    else cur = offsetPoint(cur, Math.min(stepM, Math.abs(dLatM)), dLatM > 0 ? 0 : 180);
    pts.push(cur);
  }
  pts.push({ ...b });
  return pts;
}

/** Direction-symmetric staircase: B->A follows the same "roads" as A->B (like a real two-way street). */
export function symmetricStaircase(a: LatLng, b: LatLng, stepM = 80): GeoPoint[] {
  const swap = a.lat > b.lat || (a.lat === b.lat && a.lng > b.lng);
  if (!swap) return staircase(a, b, stepM);
  const g = staircase(b, a, stepM).reverse();
  g[0] = { ...a };
  g[g.length - 1] = { ...b };
  return g;
}

export function through(points: LatLng[], stepM = 80): GeoPoint[] {
  const out: GeoPoint[] = [];
  for (let i = 1; i < points.length; i += 1) {
    const seg = symmetricStaircase(points[i - 1]!, points[i]!, stepM);
    out.push(...(i === 1 ? seg : seg.slice(1)));
  }
  return out;
}

export function mirrored(path: GeoPoint[]): GeoPoint[] {
  return [...path, ...path.slice(0, -1).reverse()];
}

export interface FeatureOpts {
  distance?: number | null;
  duration?: number;
  ascent?: number;
  descent?: number;
  surface?: Array<{ value: number; distance?: number; amount?: number }>;
  waytype?: Array<{ value: number; distance?: number; amount?: number }>;
  waycategory?: Array<{ value: number; distance?: number; amount?: number }>;
}

export function orsFeature(geometry: GeoPoint[], opts: FeatureOpts = {}): Record<string, unknown> {
  let len = 0;
  for (let i = 1; i < geometry.length; i += 1) len += haversineM(geometry[i - 1]!, geometry[i]!);
  const distance = opts.distance === undefined ? len : opts.distance;
  const extras: Record<string, unknown> = {};
  if (opts.surface) extras.surface = { summary: opts.surface };
  if (opts.waytype) extras.waytype = { summary: opts.waytype };
  if (opts.waycategory) extras.waycategory = { summary: opts.waycategory };
  return {
    type: "Feature",
    geometry: { type: "LineString", coordinates: geometry.map((p) => (p.ele === undefined ? [p.lng, p.lat] : [p.lng, p.lat, p.ele])) },
    properties: {
      ...(opts.ascent !== undefined ? { ascent: opts.ascent } : {}),
      ...(opts.descent !== undefined ? { descent: opts.descent } : {}),
      summary: { ...(distance !== null ? { distance } : {}), duration: opts.duration ?? len / 1.4 },
      extras,
    },
  };
}

export const fc = (...features: Record<string, unknown>[]) => ({ type: "FeatureCollection", features });

/** Default extras: all asphalt street, no highway. */
export function defaultExtras(len: number): FeatureOpts {
  return {
    surface: [{ value: 3, distance: len, amount: 100 }],
    waytype: [{ value: 3, distance: len, amount: 100 }],
    waycategory: [{ value: 0, distance: len, amount: 100 }],
  };
}

export interface RecordedCall {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

type Responder = (body: Record<string, unknown>, call: number) => { status: number; json?: unknown; text?: string; headers?: Record<string, string> } | "hang";

/** Mock fetch recording every call. */
export function mockFetch(responder: Responder): { fetch: FetchLike; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetch: FetchLike = async (url, init) => {
    const body = JSON.parse(init.body) as Record<string, unknown>;
    calls.push({ url, headers: init.headers, body });
    const r = responder(body, calls.length);
    if (r === "hang") {
      return new Promise((_, reject) => {
        init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      });
    }
    const text = r.text ?? JSON.stringify(r.json ?? {});
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      headers: { get: (n: string) => r.headers?.[n.toLowerCase()] ?? null },
      text: async () => text,
    };
  };
  return { fetch, calls };
}

const coordsOf = (body: Record<string, unknown>): LatLng[] =>
  (body.coordinates as number[][]).map(([lng, lat]) => ({ lat: lat!, lng: lng! }));

/**
 * A plausible fake ORS: round trips return a circle of `length * roundTripFactor`, directions return
 * staircase paths through the coordinates. Extras: asphalt street.
 */
export function fakeOrs(opts: { roundTripFactor?: number | ((seed: number) => number); extras?: (len: number) => FeatureOpts } = {}): Responder {
  return (body) => {
    const coords = coordsOf(body);
    const options = (body.options ?? {}) as { round_trip?: { length: number; seed: number } };
    let geometry: GeoPoint[];
    if (options.round_trip) {
      const f = typeof opts.roundTripFactor === "function" ? opts.roundTripFactor(options.round_trip.seed) : (opts.roundTripFactor ?? 1);
      geometry = circleLoop(coords[0]!, options.round_trip.length * f);
    } else {
      geometry = through(coords);
    }
    let len = 0;
    for (let i = 1; i < geometry.length; i += 1) len += haversineM(geometry[i - 1]!, geometry[i]!);
    const extras = (opts.extras ?? defaultExtras)(len);
    const features = [orsFeature(geometry, extras)];
    const alts = body.alternative_routes as { target_count: number } | undefined;
    if (alts && coords.length === 2) {
      // Alternatives: detour north / south of the direct line.
      const [a, b] = coords as [LatLng, LatLng];
      for (let k = 1; k < alts.target_count; k += 1) {
        const mid = offsetPoint({ lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 }, 600 * k, k % 2 ? 0 : 180);
        const g = through([a, mid, b]);
        let l = 0;
        for (let i = 1; i < g.length; i += 1) l += haversineM(g[i - 1]!, g[i]!);
        features.push(orsFeature(g, (opts.extras ?? defaultExtras)(l)));
      }
    }
    return { status: 200, json: fc(...features) };
  };
}

export const orsError = (status: number, code: number | null, message: string, headers?: Record<string, string>) => ({
  status,
  json: code === null ? { error: message } : { error: { code, message }, info: {} },
  ...(headers ? { headers } : {}),
});
