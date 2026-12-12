/**
 * DEMO route provider: synthetic geometry, no network, no API key.
 *
 * Every demo route is generated around a fixed PUBLIC park (Parc de la
 * Ciutadella, Barcelona) and is clearly labelled "ruta de demostració". The
 * geometry is a smooth synthetic shape — it does NOT follow real streets and
 * makes no claim about the real network. It exists so the UI and the full
 * @stride/routing pipeline (validation, scoring, summary, GPX) are testable
 * without credentials. The user's own location is never used in demo mode.
 */
import {
  ROUTE_PROFILES,
  haversineM,
  offsetPoint,
  polylineLengthM,
  type DirectionsQuery,
  type GeoPoint,
  type LatLng,
  type ProviderRoute,
  type RouteProvider,
  type SurfaceBreakdown,
  type WayTypeBreakdown,
} from "@stride/routing";

/** Public park used as the synthetic anchor (centre of Parc de la Ciutadella). */
export const DEMO_PARK = { name: "Parc de la Ciutadella (Barcelona)", center: { lat: 41.3881, lng: 2.1873 } } as const;

export const DEMO_ATTRIBUTION = "Ruta de demostració sintètica (no segueix carrers reals)";

const STEP_M = 15;

function bearing(a: LatLng, b: LatLng): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const y = Math.sin(toRad(b.lng - a.lng)) * Math.cos(toRad(b.lat));
  const x =
    Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) -
    Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(toRad(b.lng - a.lng));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function withElevation(points: LatLng[], hilly: boolean, phase: number): GeoPoint[] {
  const amp = hilly ? 30 : 4;
  let d = 0;
  return points.map((p, i) => {
    if (i > 0) d += haversineM(points[i - 1], p);
    return { ...p, ele: Math.round((20 + amp * (1 + Math.sin(d / 700 + phase))) * 10) / 10 };
  });
}

function loopAround(start: LatLng, lengthM: number, seed: number): LatLng[] {
  const phase = (seed % 7) * 0.9;
  const dir = (seed * 53) % 360;
  const wobble = (t: number) => 1 + 0.12 * Math.sin(3 * t + phase);
  // Perimeter of r(t)=R·wobble(t) ≈ R·k; measure k numerically.
  const n = Math.min(3000, Math.max(80, Math.round(lengthM / STEP_M)));
  const unit: LatLng[] = [];
  const origin = { lat: 0, lng: 0 };
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * 2 * Math.PI;
    unit.push(offsetPoint(origin, 1000 * wobble(t), (t * 180) / Math.PI));
  }
  const k = polylineLengthM(unit) / 1000;
  const R = lengthM / k;
  // Centre placed so that t = π (angle 180° from centre) lands on the start point.
  const startOffsetR = R * wobble(Math.PI);
  const center = offsetPoint(start, startOffsetR, dir);
  const pts: LatLng[] = [];
  for (let i = 0; i <= n; i++) {
    const t = Math.PI + (i / n) * 2 * Math.PI;
    pts.push(offsetPoint(center, R * wobble(t), (dir + 180 + ((t - Math.PI) * 180) / Math.PI) % 360));
  }
  pts[pts.length - 1] = { ...pts[0] };
  return pts;
}

/** A gently winding path (long, shallow curves: no corners a runner would notice). */
function wigglyLeg(a: LatLng, b: LatLng, variant: number): LatLng[] {
  const len = haversineM(a, b);
  const br = bearing(a, b);
  const steps = Math.max(2, Math.round(len / STEP_M));
  const wavelength = 600 + variant * 60;
  const amp = Math.min(45 + variant * 6, len / 8);
  const out: LatLng[] = [];
  for (let i = 0; i <= steps; i++) {
    const s = (i / steps) * len;
    const base = offsetPoint(a, s, br);
    const env = Math.sin((Math.PI * s) / len); // zero at both ends
    const off = amp * env * Math.sin((2 * Math.PI * s) / wavelength);
    out.push(off === 0 ? base : offsetPoint(base, Math.abs(off), off > 0 ? br + 90 : br - 90));
  }
  return out;
}

function record<K extends string>(keys: readonly K[], total: number, shares: Partial<Record<K, number>>): Record<K, number> {
  const r = Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;
  for (const [k, v] of Object.entries(shares) as [K, number][]) r[k] = Math.round(total * v);
  return r;
}

const SURFACE_KEYS = ["paved", "compacted", "unpaved", "other", "unknown"] as const;
const WAYTYPE_KEYS = ["state_road", "road", "street", "path", "track", "cycleway", "footway", "steps", "ferry", "construction", "unknown"] as const;

function toProviderRoute(points: LatLng[], query: DirectionsQuery, phase: number): ProviderRoute {
  const geometry = withElevation(points, query.elevation === "hilly", phase);
  const length = polylineLengthM(geometry);
  const surface: SurfaceBreakdown = record(SURFACE_KEYS, length, { paved: 0.55, compacted: 0.3, unpaved: 0.1, unknown: 0.05 });
  const wayTypes: WayTypeBreakdown = record(WAYTYPE_KEYS, length, { street: 0.45, path: 0.3, footway: 0.2, unknown: 0.05 });
  return {
    geometry,
    distanceM: Math.round(length),
    durationS: Math.round(length / 1.4),
    ascentM: null,
    descentM: null,
    surface,
    wayTypes,
    wayCategories: { highway: 0, tollways: 0, steps: 0, ferry: 0, ford: 0, classifiedM: Math.round(length) },
    networkEvidence: "routed",
  };
}

export class DemoRouteProvider implements RouteProvider {
  readonly name = "demo";
  readonly attribution = DEMO_ATTRIBUTION;
  readonly capabilities = {
    roundTrip: true,
    alternatives: true,
    maxAlternatives: 3,
    maxRoundTripM: 100_000,
    maxCoordinates: 50,
    profiles: ROUTE_PROFILES,
  };

  async directions(query: DirectionsQuery): Promise<ProviderRoute[]> {
    if (query.roundTrip && query.coordinates.length === 1) {
      const pts = loopAround(query.coordinates[0], query.roundTrip.lengthM, query.roundTrip.seed);
      return [toProviderRoute(pts, query, query.roundTrip.seed)];
    }
    const count = query.coordinates.length === 2 ? Math.max(1, Math.min(3, query.alternatives ?? 1)) : 1;
    const routes: ProviderRoute[] = [];
    for (let v = 0; v < count; v++) {
      const pts: LatLng[] = [];
      for (let i = 1; i < query.coordinates.length; i++) {
        const leg = wigglyLeg(query.coordinates[i - 1], query.coordinates[i], v);
        pts.push(...(i === 1 ? leg : leg.slice(1)));
      }
      routes.push(toProviderRoute(pts, query, v));
    }
    return routes;
  }
}

/**
 * Move every user point by the same offset so the request's start lands on the
 * demo park. Relative geometry (distance to end/waypoints) is preserved; the
 * user's real location never reaches the provider or the response.
 */
export function relocateToDemoPark<T extends { start?: unknown; end?: unknown; waypoints?: unknown }>(body: T): T {
  const isLatLng = (p: unknown): p is LatLng =>
    !!p && typeof p === "object" && Number.isFinite((p as LatLng).lat) && Number.isFinite((p as LatLng).lng);
  if (!isLatLng(body.start)) return { ...body, start: DEMO_PARK.center };
  const dLat = DEMO_PARK.center.lat - body.start.lat;
  const dLng = DEMO_PARK.center.lng - body.start.lng;
  const move = (p: unknown) => (isLatLng(p) ? { lat: p.lat + dLat, lng: p.lng + dLng } : p);
  return {
    ...body,
    start: DEMO_PARK.center,
    ...(body.end !== undefined ? { end: move(body.end) } : {}),
    ...(Array.isArray(body.waypoints) ? { waypoints: body.waypoints.map(move) } : {}),
  };
}
