/**
 * Pure route validation (new; legacy only had soft score penalties and a distance guard for
 * start-only loops). Applies to EVERY mode: round trip, waypoint, fixed endpoint, out-and-back.
 * A route with any `error` issue is never returned. We never invent / patch geometry.
 *
 * Work is bounded: geometry above MAX_GEOMETRY_POINTS is rejected, resampling is capped, and the
 * expensive overlap/shape checks are skipped once a hard geometric failure is found.
 */
import {
  frameOf,
  haversineM,
  makeProjector,
  maxDeviationFromChordM,
  polygonAreaM2,
  polylineLengthM,
  pointToSegmentM,
  resample,
  type Frame,
} from "./geo";
import type { ProfileConfig } from "./profiles";
import type { GeoPoint, LatLng, RouteShape, ValidationIssue, WayCategoryMetres, WayTypeBreakdown } from "./types";

export const VALIDATION_RULES = {
  version: "validation-1.1.0",
  /** Geometry larger than this is rejected without further processing. */
  maxGeometryPoints: 50_000,
  /** Any single vertex gap above this is an error even with provider evidence (m). */
  hardMaxSegmentM: 20_000,
  /** Max gap between end and start of a loop / out-and-back (m). */
  loopClosureM: 200,
  /** Start further than this from the requested point -> warning (ORS snaps up to ~350 m). */
  snapWarnM: 250,
  /** Start further than this from the requested point -> error (also covers round trips, where ORS ignores radiuses). */
  maxStartGapM: 500,
  /** Point-to-point end further than this from the requested end -> error. */
  endMismatchErrorM: 600,
  /** Required waypoint further than this from the route (in order) -> error. */
  waypointMaxGapM: 400,
  /** Resampling step / grid cell for overlap & similarity (m). */
  sampleStepM: 10,
  cellM: 25,
  maxSamples: 20_000,
  /** Samples closer than this along the route are "adjacent", not a revisit (m). */
  revisitMinGapM: 150,
  /** Retraced share (0..0.5) above which a loop is rejected / warned. */
  loopRepetitionError: 0.3,
  loopRepetitionWarn: 0.12,
  /** Isoperimetric compactness 4πA/P² below which a loop is degenerate (circle = 1). */
  minLoopCompactness: 0.02,
  minLoopLengthM: 400,
  /** Collinear vertices within this many metres of the chord => straight line. */
  straightLineToleranceM: 5,
  straightLineMinLengthM: 300,
  /** Provider distance vs measured geometry difference that raises a data-quality warning. */
  providerDistanceMismatch: 0.1,
  /** Jaccard similarity of route cells at/above which two alternatives are duplicates. */
  duplicateJaccard: 0.7,
  /** Out-and-back: share of the routed return leg that must lie within the outbound corridor. */
  minReturnCorridorShare: 0.5,
  /** Corridor half-width (m) used for that check (tolerates dual carriageways / one-way pairs). */
  returnCorridorM: 100,
} as const;

export type ValidationRules = { -readonly [K in keyof typeof VALIDATION_RULES]: (typeof VALIDATION_RULES)[K] extends string ? string : number };

export interface RouteForValidation {
  geometry: readonly GeoPoint[];
  /** Measured geometry length (m). */
  distanceM: number;
  providerDistanceM: number | null;
  wayTypes: WayTypeBreakdown | null;
  wayCategories: WayCategoryMetres | null;
  /** Provider evidence that the geometry follows the graph (default "unknown"). */
  networkEvidence?: "routed" | "unknown";
}

export interface ValidationContext {
  shape: RouteShape;
  profile: ProfileConfig;
  start: LatLng;
  end: LatLng | null;
  /** User-required via points, in order (excluding start / end). */
  waypoints?: readonly LatLng[];
  targetDistanceM: number | null;
  tolerance: number;
  rules?: Partial<ValidationRules>;
}

export interface ValidationMetrics {
  closureGapM: number | null;
  repetition: number | null;
  compactness: number | null;
  /** True when hard geometric failures stopped further processing. */
  aborted: boolean;
}

// ---------------------------------------------------------------------------
// Primitive checks (exported for unit tests and reuse)
// ---------------------------------------------------------------------------

export function findLongSegments(geometry: readonly LatLng[], maxSegmentM: number): Array<{ index: number; lengthM: number }> {
  const out: Array<{ index: number; lengthM: number }> = [];
  for (let i = 1; i < geometry.length; i += 1) {
    const d = haversineM(geometry[i - 1]!, geometry[i]!);
    if (d > maxSegmentM) out.push({ index: i - 1, lengthM: d });
  }
  return out;
}

/** True when the geometry is just a straight chord (2 points, or all vertices collinear). */
export function isStraightLineOnly(geometry: readonly LatLng[], toleranceM: number, minLengthM: number): boolean {
  if (geometry.length < 2) return false;
  const length = polylineLengthM(geometry);
  if (length < minLengthM) return false;
  if (geometry.length === 2) return true;
  const closed = haversineM(geometry[0]!, geometry[geometry.length - 1]!) < toleranceM;
  if (closed) {
    // A closed polyline is straight-line-only if it is a line drawn there and back.
    let idx = 0;
    let best = -1;
    geometry.forEach((p, i) => {
      const d = haversineM(geometry[0]!, p);
      if (d > best) { best = d; idx = i; }
    });
    return maxDeviationFromChordM(geometry.slice(0, idx + 1)) < toleranceM && maxDeviationFromChordM(geometry.slice(idx)) < toleranceM;
  }
  return maxDeviationFromChordM(geometry) < toleranceM;
}

/** Signed relative deviation (actual - target) / target. */
export function distanceDeviation(actualM: number, targetM: number): number {
  return (actualM - targetM) / targetM;
}

export function closureGapM(geometry: readonly LatLng[]): number {
  if (geometry.length < 2) return Infinity;
  return haversineM(geometry[0]!, geometry[geometry.length - 1]!);
}

function cellKey(p: { x: number; y: number }, cellM: number): string {
  return `${Math.floor(p.x / cellM)}:${Math.floor(p.y / cellM)}`;
}

function assertPositive(name: string, v: number): void {
  if (!(v > 0) || !Number.isFinite(v)) throw new RangeError(`${name} must be a positive finite number`);
}

/**
 * Share of the route's length that retraces an earlier part (0 = no overlap,
 * ~0.5 = pure out-and-back, since the return half retraces the outbound half).
 */
export function repetitionRatio(
  geometry: readonly LatLng[],
  opts: { stepM?: number; cellM?: number; minGapM?: number; maxSamples?: number } = {},
): number {
  const stepM = opts.stepM ?? VALIDATION_RULES.sampleStepM;
  const cellM = opts.cellM ?? VALIDATION_RULES.cellM;
  assertPositive("stepM", stepM);
  assertPositive("cellM", cellM);
  const samples = resample(geometry, stepM, opts.maxSamples ?? VALIDATION_RULES.maxSamples);
  if (samples.length < 3) return 0;
  // Effective step may have been widened by the sample cap.
  const effStep = polylineLengthM(geometry) / Math.max(1, samples.length - 1);
  const minGap = Math.ceil((opts.minGapM ?? VALIDATION_RULES.revisitMinGapM) / Math.max(effStep, 1e-9));
  const f = frameOf(samples);
  const project = makeProjector(f.refLat, f.refLng);
  const firstSeen = new Map<string, number>();
  let repeated = 0;
  samples.forEach((s, i) => {
    const key = cellKey(project(s), cellM);
    const seen = firstSeen.get(key);
    if (seen === undefined) firstSeen.set(key, i);
    else if (i - seen > minGap) repeated += 1;
  });
  return repeated / samples.length;
}

/** Isoperimetric compactness 4πA/P² of a closed route (1 = circle, 0 = line). Dateline-safe. */
export function loopCompactness(geometry: readonly LatLng[]): number {
  const perimeter = polylineLengthM(geometry);
  if (perimeter <= 0) return 0;
  return Math.min(1, (4 * Math.PI * polygonAreaM2(geometry)) / (perimeter * perimeter));
}

/**
 * Grid cells visited by a route. Pass the SAME `frame` for all routes being compared (the engine
 * uses the request start); defaults to the route's first point.
 */
export function routeCells(
  geometry: readonly LatLng[],
  cellM: number = VALIDATION_RULES.cellM,
  stepM: number = VALIDATION_RULES.sampleStepM,
  frame?: Frame,
  maxSamples: number = VALIDATION_RULES.maxSamples,
): Set<string> {
  assertPositive("cellM", cellM);
  assertPositive("stepM", stepM);
  const samples = resample(geometry, stepM, maxSamples);
  const f = frame ?? (samples[0] ? { refLat: samples[0].lat, refLng: samples[0].lng } : { refLat: 0, refLng: 0 });
  const project = makeProjector(f.refLat, f.refLng);
  return new Set(samples.map((s) => cellKey(project(s), cellM)));
}

export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let inter = 0;
  for (const k of a) if (b.has(k)) inter += 1;
  return inter / (a.size + b.size - inter);
}

/** Similarity of two routes in a shared frame (default: a's first point). */
export function routeSimilarity(a: readonly LatLng[], b: readonly LatLng[], frame?: Frame): number {
  const f = frame ?? (a[0] ? { refLat: a[0].lat, refLng: a[0].lng } : undefined);
  return jaccard(routeCells(a, undefined, undefined, f), routeCells(b, undefined, undefined, f));
}

/** Pairs (i<j) of alternatives that are near-duplicates (shared frame). */
export function findDuplicateAlternatives(
  routes: ReadonlyArray<readonly LatLng[]>,
  threshold: number = VALIDATION_RULES.duplicateJaccard,
  frame?: Frame,
): Array<{ a: number; b: number; similarity: number }> {
  const first = routes.find((r) => r.length > 0)?.[0];
  const f = frame ?? (first ? { refLat: first.lat, refLng: first.lng } : undefined);
  const cells = routes.map((r) => routeCells(r, undefined, undefined, f));
  const out: Array<{ a: number; b: number; similarity: number }> = [];
  for (let i = 0; i < cells.length; i += 1) {
    for (let j = i + 1; j < cells.length; j += 1) {
      const s = jaccard(cells[i]!, cells[j]!);
      if (s >= threshold) out.push({ a: i, b: j, similarity: s });
    }
  }
  return out;
}

/**
 * Share (0..1) of `path` samples lying within ~`corridorM` of `reference` (grid buffer of
 * corridorM cells incl. neighbours, i.e. between corridorM and ~2.8×corridorM). Bounded work.
 */
export function corridorShare(path: readonly LatLng[], reference: readonly LatLng[], corridorM: number, frame: Frame, stepM = 25): number {
  assertPositive("corridorM", corridorM);
  assertPositive("stepM", stepM);
  const project = makeProjector(frame.refLat, frame.refLng);
  const ref = new Set(resample(reference, Math.min(stepM, corridorM / 2), VALIDATION_RULES.maxSamples).map((p) => cellKey(project(p), corridorM)));
  const samples = resample(path, stepM, VALIDATION_RULES.maxSamples);
  if (samples.length === 0) return 0;
  let inside = 0;
  for (const s of samples) {
    const q = project(s);
    const cx = Math.floor(q.x / corridorM);
    const cy = Math.floor(q.y / corridorM);
    let hit = false;
    for (let dx = -1; dx <= 1 && !hit; dx += 1) for (let dy = -1; dy <= 1 && !hit; dy += 1) hit = ref.has(`${cx + dx}:${cy + dy}`);
    if (hit) inside += 1;
  }
  return inside / samples.length;
}

/**
 * Verify required points are visited IN ORDER: each must lie within `maxGapM` of a segment at or
 * after the previous match. Returns the index of the first missed point, or -1.
 */
export function firstMissedWaypoint(geometry: readonly LatLng[], points: readonly LatLng[], maxGapM: number): number {
  let from = 0;
  for (let w = 0; w < points.length; w += 1) {
    const p = points[w]!;
    let found = -1;
    for (let i = Math.max(1, from); i < geometry.length; i += 1) {
      // Cheap reject: both vertices far away (segment can't be closer than |d1-d2|/... skip via bound).
      const a = geometry[i - 1]!;
      const b = geometry[i]!;
      const seg = haversineM(a, b);
      if (haversineM(p, a) - seg > maxGapM) continue;
      if (pointToSegmentM(p, a, b) <= maxGapM) { found = i; break; }
    }
    if (found < 0) return w;
    from = found;
  }
  return -1;
}

/** Max of the two provider sources (waytype vs waycategory) for a forbidden category, no double count. */
function forbiddenMetres(type: string, wt: WayTypeBreakdown | null, wc: WayCategoryMetres | null): number | null {
  const fromWt = wt ? (wt[type as keyof WayTypeBreakdown] ?? 0) : null;
  const fromWc = wc && (type === "ferry" || type === "steps") ? wc[type] : null;
  if (fromWt === null && fromWc === null) return null;
  return Math.max(fromWt ?? 0, fromWc ?? 0);
}

// ---------------------------------------------------------------------------
// Full validation
// ---------------------------------------------------------------------------

export function validateRouteDetailed(route: RouteForValidation, ctx: ValidationContext): { issues: ValidationIssue[]; metrics: ValidationMetrics } {
  const rules = { ...VALIDATION_RULES, ...(ctx.rules ?? {}) } as ValidationRules;
  const issues: ValidationIssue[] = [];
  const metrics: ValidationMetrics = { closureGapM: null, repetition: null, compactness: null, aborted: false };
  const g = route.geometry;
  const err = (i: Omit<ValidationIssue, "severity">) => issues.push({ ...i, severity: "error" });
  const warn = (i: Omit<ValidationIssue, "severity">) => issues.push({ ...i, severity: "warning" });
  const stop = () => { metrics.aborted = true; return { issues, metrics }; };

  // --- Hard geometric failures: stop before any resampling-heavy work. ---
  if (g.length < 2 || !(route.distanceM > 0)) {
    err({ code: "empty_geometry", message: "Provider returned no usable geometry." });
    return stop();
  }
  if (g.length > rules.maxGeometryPoints) {
    err({ code: "geometry_too_large", message: "Route geometry is too large to process.", value: g.length, threshold: rules.maxGeometryPoints });
    return stop();
  }
  const startGap = haversineM(ctx.start, g[0]!);
  if (startGap > rules.maxStartGapM) {
    err({ code: "start_too_far", message: `Route starts ${Math.round(startGap)} m from the chosen point.`, value: startGap, threshold: rules.maxStartGapM });
    return stop();
  }
  if (startGap > rules.snapWarnM) {
    warn({ code: "start_snapped_far", message: `Route starts ${Math.round(startGap)} m from the chosen point.`, value: startGap, threshold: rules.snapWarnM });
  }
  const absurd = findLongSegments(g, rules.hardMaxSegmentM);
  if (absurd.length > 0) {
    err({ code: "unrouted_segment", message: "Route contains a jump without network support.", value: Math.round(Math.max(...absurd.map((s) => s.lengthM))), threshold: rules.hardMaxSegmentM });
    return stop();
  }

  // --- Straightness: hard failure only without provider evidence that the leg is routed. ---
  const routed = route.networkEvidence === "routed";
  const report = routed ? warn : err;
  let geometricFailure = false;
  if (isStraightLineOnly(g, rules.straightLineToleranceM, rules.straightLineMinLengthM)) {
    report({ code: "straight_line_only", message: routed ? "Route is a straight line (provider reports it as routed)." : "Route is a straight line, not a path on the network." });
    geometricFailure ||= !routed;
  }
  const longSegs = findLongSegments(g, ctx.profile.maxStraightSegmentM);
  if (longSegs.length > 0) {
    const worst = Math.max(...longSegs.map((s) => s.lengthM));
    report({
      code: "unrouted_segment",
      message: `Route contains a ${Math.round(worst)} m straight segment${routed ? " (provider reports it as routed)" : " without network support"}.`,
      value: Math.round(worst),
      threshold: ctx.profile.maxStraightSegmentM,
    });
    geometricFailure ||= !routed;
  }

  // --- Cheap scalar checks. ---
  if (ctx.targetDistanceM !== null) {
    const dev = distanceDeviation(route.distanceM, ctx.targetDistanceM);
    if (Math.abs(dev) > ctx.tolerance) {
      err({
        code: "distance_deviation",
        message: `Route is ${(route.distanceM / 1000).toFixed(2)} km for a ${(ctx.targetDistanceM / 1000).toFixed(2)} km target (${dev > 0 ? "+" : ""}${(dev * 100).toFixed(0)} %).`,
        value: dev,
        threshold: ctx.tolerance,
      });
    }
  }
  if (route.providerDistanceM !== null && route.providerDistanceM > 0) {
    const mismatch = Math.abs(route.providerDistanceM - route.distanceM) / route.providerDistanceM;
    if (mismatch > rules.providerDistanceMismatch) {
      warn({ code: "distance_mismatch_provider", message: "Provider distance differs from the measured geometry.", value: mismatch, threshold: rules.providerDistanceMismatch });
    }
  }
  if (ctx.shape === "loop" || ctx.shape === "out_and_back") {
    const gap = closureGapM(g);
    metrics.closureGapM = gap;
    if (gap > rules.loopClosureM) {
      err({ code: "loop_not_closed", message: `Route ends ${Math.round(gap)} m from where it starts.`, value: gap, threshold: rules.loopClosureM });
    }
  }
  if (ctx.shape === "point_to_point" && ctx.end) {
    const endGap = haversineM(ctx.end, g[g.length - 1]!);
    if (endGap > rules.endMismatchErrorM) {
      err({ code: "end_snapped_far", message: `Route ends ${Math.round(endGap)} m from the destination.`, value: endGap, threshold: rules.endMismatchErrorM });
    } else if (endGap > rules.snapWarnM) {
      warn({ code: "end_snapped_far", message: `Route ends ${Math.round(endGap)} m from the destination.`, value: endGap, threshold: rules.snapWarnM });
    }
  }

  // --- Forbidden / discouraged ways (both provider sources; larger amount wins). ---
  for (const [type, limit] of Object.entries(ctx.profile.forbiddenWayTypes)) {
    const m = forbiddenMetres(type, route.wayTypes, route.wayCategories);
    if (limit && m !== null && m > limit.maxM) {
      err({ code: "forbidden_way", message: `Route uses ${Math.round(m)} m of ${type.replace("_", " ")}, not allowed for ${ctx.profile.label}.`, value: m, threshold: limit.maxM });
    }
  }
  if (route.wayTypes) {
    for (const [type, limit] of Object.entries(ctx.profile.discouragedWayTypes)) {
      const m = route.wayTypes[type as keyof WayTypeBreakdown] ?? 0;
      if (limit && m / route.distanceM > limit.ratio) {
        warn({ code: "discouraged_way", message: `${Math.round((m / route.distanceM) * 100)} % of the route is ${type.replace("_", " ")}.`, value: m / route.distanceM, threshold: limit.ratio });
      }
    }
  }

  if (geometricFailure) return stop();

  // --- Required waypoints, in order. ---
  if (ctx.waypoints && ctx.waypoints.length > 0) {
    const missed = firstMissedWaypoint(g, ctx.waypoints, rules.waypointMaxGapM);
    if (missed >= 0) {
      err({ code: "waypoint_missed", message: `Route does not pass waypoint ${missed + 1}.`, value: missed, threshold: rules.waypointMaxGapM });
    }
  }

  // --- Loop shape (resampling-heavy; bounded by maxSamples). ---
  if (ctx.shape === "loop") {
    const rep = repetitionRatio(g, { stepM: rules.sampleStepM, cellM: rules.cellM, minGapM: rules.revisitMinGapM, maxSamples: rules.maxSamples });
    metrics.repetition = rep;
    if (rep > rules.loopRepetitionError) {
      err({ code: "loop_mostly_repeated", message: "Loop mostly retraces itself (out-and-back disguised as a loop).", value: rep, threshold: rules.loopRepetitionError });
    } else if (rep > rules.loopRepetitionWarn) {
      warn({ code: "repeated_segments", message: "Part of the loop is run twice.", value: rep, threshold: rules.loopRepetitionWarn });
    }
    const compact = loopCompactness(g);
    metrics.compactness = compact;
    if (route.distanceM < rules.minLoopLengthM || compact < rules.minLoopCompactness) {
      err({ code: "degenerate_loop", message: "Loop encloses almost no area (degenerate shape).", value: compact, threshold: rules.minLoopCompactness });
    }
  }

  return { issues, metrics };
}

export function validateRoute(route: RouteForValidation, ctx: ValidationContext): ValidationIssue[] {
  return validateRouteDetailed(route, ctx).issues;
}

export function hasErrors(issues: readonly ValidationIssue[]): boolean {
  return issues.some((i) => i.severity === "error");
}
