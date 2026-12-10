/**
 * Pure route validation (new; legacy only had soft score penalties and a distance guard for
 * start-only loops). Applies to EVERY mode: round trip, waypoint, fixed endpoint, out-and-back.
 * A route with any `error` issue is never returned. We never invent / patch geometry.
 */
import {
  haversineM,
  makeProjector,
  maxDeviationFromChordM,
  meanLat,
  polygonAreaM2,
  polylineLengthM,
  resample,
} from "./geo";
import type { ProfileConfig } from "./profiles";
import type { GeoPoint, LatLng, RouteShape, ValidationIssue, WayCategoryMetres, WayTypeBreakdown } from "./types";

export const VALIDATION_RULES = {
  version: "validation-1.0.0",
  /** Max gap between end and start of a loop / out-and-back (m). */
  loopClosureM: 200,
  /** Start/end further than this from the requested point -> warning (ORS snaps up to ~350 m). */
  snapWarnM: 250,
  /** Point-to-point end further than this from the requested end -> error. */
  endMismatchErrorM: 600,
  /** Resampling step / grid cell for overlap & similarity (m). */
  sampleStepM: 10,
  cellM: 25,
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
} as const;

export type ValidationRules = typeof VALIDATION_RULES;

export interface RouteForValidation {
  geometry: readonly GeoPoint[];
  /** Measured geometry length (m). */
  distanceM: number;
  providerDistanceM: number | null;
  wayTypes: WayTypeBreakdown | null;
  wayCategories: WayCategoryMetres | null;
}

export interface ValidationContext {
  shape: RouteShape;
  profile: ProfileConfig;
  start: LatLng;
  end: LatLng | null;
  targetDistanceM: number | null;
  tolerance: number;
  rules?: Partial<ValidationRules>;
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
    const far = geometry.reduce((best, p) => (haversineM(geometry[0]!, p) > haversineM(geometry[0]!, best) ? p : best), geometry[0]!);
    const idx = geometry.indexOf(far);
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

/**
 * Share of the route's length that retraces an earlier part (0 = no overlap,
 * ~0.5 = pure out-and-back, since the return half retraces the outbound half).
 */
export function repetitionRatio(
  geometry: readonly LatLng[],
  opts: { stepM?: number; cellM?: number; minGapM?: number } = {},
): number {
  const stepM = opts.stepM ?? VALIDATION_RULES.sampleStepM;
  const cellM = opts.cellM ?? VALIDATION_RULES.cellM;
  const minGap = Math.ceil((opts.minGapM ?? VALIDATION_RULES.revisitMinGapM) / stepM);
  const samples = resample(geometry, stepM);
  if (samples.length < 3) return 0;
  const project = makeProjector(meanLat(samples));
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

/** Isoperimetric compactness 4πA/P² of a closed route (1 = circle, 0 = line). */
export function loopCompactness(geometry: readonly LatLng[]): number {
  const perimeter = polylineLengthM(geometry);
  if (perimeter <= 0) return 0;
  return (4 * Math.PI * polygonAreaM2(geometry)) / (perimeter * perimeter);
}

export function routeCells(geometry: readonly LatLng[], cellM: number = VALIDATION_RULES.cellM, stepM: number = VALIDATION_RULES.sampleStepM): Set<string> {
  const samples = resample(geometry, stepM);
  // Fixed projection reference so cells are comparable across routes.
  const project = makeProjector(samples.length ? Math.round(samples[0]!.lat) : 0);
  return new Set(samples.map((s) => cellKey(project(s), cellM)));
}

export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let inter = 0;
  for (const k of a) if (b.has(k)) inter += 1;
  return inter / (a.size + b.size - inter);
}

export function routeSimilarity(a: readonly LatLng[], b: readonly LatLng[]): number {
  return jaccard(routeCells(a), routeCells(b));
}

/** Pairs (i<j) of alternatives that are near-duplicates. */
export function findDuplicateAlternatives(
  routes: ReadonlyArray<readonly LatLng[]>,
  threshold: number = VALIDATION_RULES.duplicateJaccard,
): Array<{ a: number; b: number; similarity: number }> {
  const cells = routes.map((r) => routeCells(r));
  const out: Array<{ a: number; b: number; similarity: number }> = [];
  for (let i = 0; i < cells.length; i += 1) {
    for (let j = i + 1; j < cells.length; j += 1) {
      const s = jaccard(cells[i]!, cells[j]!);
      if (s >= threshold) out.push({ a: i, b: j, similarity: s });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Full validation
// ---------------------------------------------------------------------------

export function validateRoute(route: RouteForValidation, ctx: ValidationContext): ValidationIssue[] {
  const rules = { ...VALIDATION_RULES, ...(ctx.rules ?? {}) };
  const issues: ValidationIssue[] = [];
  const g = route.geometry;
  const err = (i: Omit<ValidationIssue, "severity">) => issues.push({ ...i, severity: "error" });
  const warn = (i: Omit<ValidationIssue, "severity">) => issues.push({ ...i, severity: "warning" });

  if (g.length < 2 || !(route.distanceM > 0)) {
    err({ code: "empty_geometry", message: "Provider returned no usable geometry." });
    return issues;
  }

  if (isStraightLineOnly(g, rules.straightLineToleranceM, rules.straightLineMinLengthM)) {
    err({ code: "straight_line_only", message: "Route is a straight line, not a path on the network." });
  }
  const longSegs = findLongSegments(g, ctx.profile.maxStraightSegmentM);
  if (longSegs.length > 0) {
    const worst = Math.max(...longSegs.map((s) => s.lengthM));
    err({
      code: "unrouted_segment",
      message: `Route contains a ${Math.round(worst)} m straight segment without network support.`,
      value: Math.round(worst),
      threshold: ctx.profile.maxStraightSegmentM,
    });
  }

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

  const startGap = haversineM(ctx.start, g[0]!);
  if (startGap > rules.snapWarnM) {
    warn({ code: "start_snapped_far", message: `Route starts ${Math.round(startGap)} m from the chosen point.`, value: startGap, threshold: rules.snapWarnM });
  }

  if (ctx.shape === "loop" || ctx.shape === "out_and_back") {
    const gap = closureGapM(g);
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

  if (ctx.shape === "loop") {
    const rep = repetitionRatio(g, { stepM: rules.sampleStepM, cellM: rules.cellM, minGapM: rules.revisitMinGapM });
    if (rep > rules.loopRepetitionError) {
      err({ code: "loop_mostly_repeated", message: "Loop mostly retraces itself (out-and-back disguised as a loop).", value: rep, threshold: rules.loopRepetitionError });
    } else if (rep > rules.loopRepetitionWarn) {
      warn({ code: "repeated_segments", message: "Part of the loop is run twice.", value: rep, threshold: rules.loopRepetitionWarn });
    }
    const compact = loopCompactness(g);
    if (route.distanceM < rules.minLoopLengthM || compact < rules.minLoopCompactness) {
      err({ code: "degenerate_loop", message: "Loop encloses almost no area (degenerate shape).", value: compact, threshold: rules.minLoopCompactness });
    }
  }

  // Way types reported by the provider.
  if (route.wayTypes) {
    for (const [type, limit] of Object.entries(ctx.profile.forbiddenWayTypes)) {
      const m = route.wayTypes[type as keyof WayTypeBreakdown] ?? 0;
      if (limit && m > limit.maxM) {
        err({ code: "forbidden_way", message: `Route uses ${Math.round(m)} m of ${type.replace("_", " ")}, not allowed for ${ctx.profile.label}.`, value: m, threshold: limit.maxM });
      }
    }
    for (const [type, limit] of Object.entries(ctx.profile.discouragedWayTypes)) {
      const m = route.wayTypes[type as keyof WayTypeBreakdown] ?? 0;
      if (limit && m / route.distanceM > limit.ratio) {
        warn({ code: "discouraged_way", message: `${Math.round((m / route.distanceM) * 100)} % of the route is ${type.replace("_", " ")}.`, value: m / route.distanceM, threshold: limit.ratio });
      }
    }
  }
  if (route.wayCategories) {
    const ferry = route.wayCategories.ferry;
    const ferryLimit = ctx.profile.forbiddenWayTypes.ferry;
    if (ferryLimit && ferry > ferryLimit.maxM && !issues.some((i) => i.code === "forbidden_way" && i.message.includes("ferry"))) {
      err({ code: "forbidden_way", message: `Route uses ${Math.round(ferry)} m of ferry.`, value: ferry, threshold: ferryLimit.maxM });
    }
  }

  return issues;
}

export function hasErrors(issues: readonly ValidationIssue[]): boolean {
  return issues.some((i) => i.severity === "error");
}
