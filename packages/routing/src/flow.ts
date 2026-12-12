/**
 * How a route "runs": turns, climb along the way and the best continuous stretch for hard work.
 * Measured on the geometry only, so it does not depend on the provider's instructions.
 * There is NO data about traffic lights or crossings here: callers must not claim otherwise.
 */
import { climbSeries } from "./elevation";
import { haversineM, makeProjector, resample } from "./geo";
import type { GeoPoint, LatLng, RouteStretch, WayTypeSpan } from "./types";

export const FLOW_RULES = {
  version: "flow-1.0.0",
  stepM: 5,
  /** Heading is compared over this many metres before and after each sample. */
  headingWindowM: 20,
  turnDeg: 45,
  /** Two turns closer than this count as one corner. */
  minTurnGapM: 25,
  stretchStepM: 25,
  /** Cost of 1 m/km of climb relative to 1 turn/km when choosing the best stretch. */
  climbCost: 0.4,
} as const;

/** Positions (m from the start) of direction changes of 45 degrees or more. */
export function turnPositions(geometry: readonly LatLng[]): number[] {
  const R = FLOW_RULES;
  const first = geometry[0];
  if (!first || geometry.length < 3) return [];
  const project = makeProjector(first.lat, first.lng);
  const pts = resample(geometry, R.stepM).map(project);
  const w = Math.round(R.headingWindowM / R.stepM);
  const heading = (a: { x: number; y: number }, b: { x: number; y: number }) => (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
  const out: number[] = [];
  // Follow each run of samples above the threshold and keep its sharpest point.
  let peak = 0;
  let peakAt = -1;
  const flush = () => {
    const at = peakAt * R.stepM;
    if (peakAt >= 0 && (out.length === 0 || at - out[out.length - 1]! >= R.minTurnGapM)) out.push(at);
    peak = 0;
    peakAt = -1;
  };
  for (let i = w; i < pts.length - w; i += 1) {
    let d = Math.abs(heading(pts[i - w]!, pts[i]!) - heading(pts[i]!, pts[i + w]!));
    if (d > 180) d = 360 - d;
    if (d >= R.turnDeg) {
      if (d > peak) { peak = d; peakAt = i; }
    } else if (peakAt >= 0) flush();
  }
  flush();
  return out;
}

/** Metre ranges of the given way types (from provider spans). Null when the provider gave none. */
export function spanRanges(geometry: readonly LatLng[], spans: readonly WayTypeSpan[] | null | undefined, types: readonly WayTypeSpan["type"][]): Array<[number, number]> | null {
  if (!spans) return null;
  const wanted = spans.filter((s) => types.includes(s.type));
  if (wanted.length === 0) return [];
  const cum = [0];
  for (let i = 1; i < geometry.length; i += 1) cum.push(cum[i - 1]! + haversineM(geometry[i - 1]!, geometry[i]!));
  return wanted.map((s) => [cum[Math.min(s.from, cum.length - 1)]!, cum[Math.min(s.to, cum.length - 1)]!]);
}

/**
 * The window of `lengthM` with fewest turns and least climb, starting at or after `notBeforeM`.
 * Windows crossing a blocked range (steps, state roads) are skipped. Null when none is left.
 */
export function bestStretch(
  geometry: readonly GeoPoint[],
  opts: { lengthM: number; notBeforeM?: number; blocked?: ReadonlyArray<readonly [number, number]> | null; turns?: readonly number[] },
): RouteStretch | null {
  let total = 0;
  for (let i = 1; i < geometry.length; i += 1) total += haversineM(geometry[i - 1]!, geometry[i]!);
  const len = opts.lengthM;
  if (!(len > 0) || len > total) return null;
  const turns = opts.turns ?? turnPositions(geometry);
  const climb = climbSeries(geometry);
  const at = (xs: readonly number[], m: number) => xs[Math.min(xs.length - 1, Math.max(0, Math.round(m / climb!.stepM)))]!;
  let best: RouteStretch | null = null;
  let bestCost = Infinity;
  const firstFrom = Math.min(Math.max(0, opts.notBeforeM ?? 0), total - len);
  let lo = 0;
  let hi = 0;
  for (let from = firstFrom; from <= total - len + 0.5; from += FLOW_RULES.stretchStepM) {
    const to = from + len;
    while (lo < turns.length && turns[lo]! < from) lo += 1;
    while (hi < turns.length && turns[hi]! <= to) hi += 1;
    if (opts.blocked?.some(([a, b]) => a < to && b > from)) continue;
    const km = len / 1000;
    const turnsPerKm = Math.max(0, hi - lo) / km;
    // Both directions count: the work may be run up and down the same stretch.
    const climbPerKm = climb ? Math.max(at(climb.up, to) - at(climb.up, from), at(climb.down, to) - at(climb.down, from)) / km : null;
    const cost = turnsPerKm + (climbPerKm ?? 0) * FLOW_RULES.climbCost;
    if (cost < bestCost - 1e-9) {
      bestCost = cost;
      best = { fromM: Math.round(from), toM: Math.round(to), turnsPerKm: round1(turnsPerKm), climbPerKm: climbPerKm === null ? null : round1(climbPerKm) };
    }
  }
  return best;
}

/** Point at `distanceM` along the route (clamped to its ends). */
export function pointAt(geometry: readonly GeoPoint[], distanceM: number): GeoPoint | null {
  let walked = 0;
  for (let i = 1; i < geometry.length; i += 1) {
    const a = geometry[i - 1]!;
    const b = geometry[i]!;
    const seg = haversineM(a, b);
    if (seg > 0 && walked + seg >= distanceM) {
      const f = Math.max(0, (distanceM - walked) / seg);
      return { lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f };
    }
    walked += seg;
  }
  return geometry[geometry.length - 1] ?? null;
}

/** Part of the route between two distances, for drawing it. */
export function sliceRoute(geometry: readonly GeoPoint[], fromM: number, toM: number): GeoPoint[] {
  const start = pointAt(geometry, fromM);
  const end = pointAt(geometry, toM);
  if (!start || !end || !(toM > fromM)) return [];
  const out: GeoPoint[] = [start];
  let walked = 0;
  for (let i = 1; i < geometry.length; i += 1) {
    walked += haversineM(geometry[i - 1]!, geometry[i]!);
    if (walked > fromM && walked < toM) out.push(geometry[i]!);
  }
  out.push(end);
  return out;
}

const round1 = (v: number) => Math.round(v * 10) / 10;

/**
 * Remove dead-end spurs: places where the path goes out and comes straight back over the same
 * vertices. Only drops vertices of the routed path, never adds any. Returns the kept indices.
 */
export function trimSpurs(geometry: readonly LatLng[], toleranceM = 1): number[] {
  const kept: number[] = [];
  for (let i = 0; i < geometry.length; i += 1) {
    const p = geometry[i]!;
    const top = kept.length;
    if (top >= 1 && haversineM(geometry[kept[top - 1]!]!, p) <= 0.01) continue; // duplicate vertex
    if (top >= 2 && haversineM(geometry[kept[top - 2]!]!, p) <= toleranceM) kept.pop();
    else kept.push(i);
  }
  return kept;
}
