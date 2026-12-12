/**
 * Candidate scoring and diverse selection.
 *
 * Ported from legacy OpenRouteServiceProvider: scoreCircularCandidate, scoreStartOnlyNonCircular,
 * scoreDirected (same weights), computePolygonAreaKm2-based loop-shape penalty,
 * surfacePreferencePenalty (now profile desirability), quality threshold (bestHard + 1.4) and the
 * "prefer fewer good routes over backfilling weak ones" rule from pickDiverse*Best.
 *
 * Fixes: the legacy pairwise "distance tie window" comparator was not transitive (order-dependent
 * ranking). We now sort by a total key: distance-error BUCKET, then hard score, then preference.
 * Diversity uses Jaccard similarity of route cells instead of comparing the middle vertex.
 * Elevation preference, loop repetition and the fit with the session (see fit.ts) are new terms.
 */
import { polygonAreaM2 } from "./geo";
import type { ProfileConfig } from "./profiles";
import type { ElevationPreference, RouteShape, RouteSummary } from "./types";

export const SCORING_RULES = {
  version: "scoring-3.0.0",
  distance: {
    normalizedWeight: { loop: 4.2, out_and_back: 4, point_to_point: 1.4 },
    perKmWeight: { loop: 0.65, out_and_back: 0.4, point_to_point: 0.18 },
    outlierToleranceRatio: { loop: 0.18, out_and_back: 0.2, point_to_point: 0.2 },
    outlierMinKm: 1,
    outlierWeight: { loop: 4, out_and_back: 4.5, point_to_point: 0 },
  },
  majorRoadWeight: {
    foot: { loop: 4.6, out_and_back: 5.2, point_to_point: 6.8 },
    bike: { loop: 1.9, out_and_back: 2.4, point_to_point: 2.8 },
  },
  closure: { perKm: 8, cap: 1.2, weight: 0.9 },
  loopShape: { areaDivisor: 18, weight: 0.8 },
  geometry: { minPoints: { loop: 30, out_and_back: 20, point_to_point: 20 }, penalty: 0.35 },
  repetitionWeight: 3,
  preferenceWeight: { loop: 0.24, out_and_back: 0.22, point_to_point: 0.18 },
  elevationWeight: 1,
  /** A stated flat / hilly preference must move the ranking, not only break ties. */
  elevationHardWeight: 0.5,
  elevationHardCap: 1.5,
  qualityThreshold: 1.4,
  /** Distance-error bucket width: max(150 m, 3 % of target). */
  tieBucketMinM: 150,
  tieBucketRatio: 0.03,
  /** With a purpose the fit matters more than a few hundred metres. */
  fitTieBucketRatio: 0.06,
} as const;

export interface ScoreInput {
  shape: RouteShape;
  profile: ProfileConfig;
  elevation: ElevationPreference;
  targetDistanceM: number | null;
  summary: RouteSummary;
  pointCount: number;
  closureGapM: number;
  repetition: number;
  geometryForArea: ReadonlyArray<{ lat: number; lng: number }>;
  skipLoopShape?: boolean;
  /** From `assessFit`: 0 good, 1 fair, 2 poor, plus its penalty. */
  fit?: { tier: number; penalty: number } | null;
}

export interface Score {
  hard: number;
  preference: number;
  total: number;
  /** |distance - target| in metres (0 without target). */
  distanceErrorM: number;
  /** Fit with the session: 0 good, 1 fair, 2 poor. Undefined without purpose. */
  fitTier?: number;
}

export function surfacePenalty(summary: RouteSummary, profile: ProfileConfig): number {
  const s = summary.surface;
  if (!s || s.knownRatio <= 0) return profile.unknownSurfacePenalty;
  const d = profile.surfaceDesirability;
  const known = s.knownRatio;
  const desirability = (s.ratios.paved * d.paved + s.ratios.compacted * d.compacted + s.ratios.unpaved * d.unpaved + s.ratios.other * d.other) / known;
  // Blend with the unknown penalty in proportion to unknown share.
  return (1 - desirability) * known + profile.unknownSurfacePenalty * (1 - known);
}

export function elevationPenalty(summary: RouteSummary, profile: ProfileConfig, pref: ElevationPreference): number {
  if (pref === "any" || summary.ascentM === null || summary.distanceM <= 0) return 0;
  const gainPerKm = summary.ascentM / (summary.distanceM / 1000);
  const { flatMaxGainPerKm, hillyMinGainPerKm } = profile.elevation;
  if (pref === "flat") return Math.max(0, (gainPerKm - flatMaxGainPerKm) / flatMaxGainPerKm);
  return Math.max(0, (hillyMinGainPerKm - gainPerKm) / hillyMinGainPerKm);
}

export function scoreCandidate(input: ScoreInput): Score {
  const R = SCORING_RULES;
  const { shape, summary } = input;
  let hard = 0;
  let distanceErrorM = 0;

  if (input.targetDistanceM !== null) {
    const targetKm = input.targetDistanceM / 1000;
    const diffKm = Math.abs(summary.distanceM / 1000 - targetKm);
    distanceErrorM = diffKm * 1000;
    const normalized = diffKm / Math.max(0.5, targetKm);
    const tolKm = Math.max(R.distance.outlierMinKm, targetKm * R.distance.outlierToleranceRatio[shape]);
    const outlier = diffKm > tolKm ? ((diffKm - tolKm) / Math.max(0.5, tolKm)) * R.distance.outlierWeight[shape] : 0;
    hard += normalized * R.distance.normalizedWeight[shape] + diffKm * R.distance.perKmWeight[shape] + outlier;
  }

  // Unknown major-road share contributes nothing here but is flagged in data quality.
  hard += (summary.majorRoadRatio ?? 0) * R.majorRoadWeight[input.profile.family][shape];
  hard += input.pointCount >= R.geometry.minPoints[shape] ? 0 : R.geometry.penalty;

  if (shape === "loop") {
    hard += Math.min(R.closure.cap, (input.closureGapM / 1000) * R.closure.perKm) * R.closure.weight;
    const areaKm2 = input.skipLoopShape ? Infinity : polygonAreaM2(input.geometryForArea) / 1e6;
    const targetKm = (input.targetDistanceM ?? summary.distanceM) / 1000;
    const expected = Math.max(0.02, (targetKm * targetKm) / R.loopShape.areaDivisor);
    hard += (areaKm2 >= expected ? 0 : (expected - areaKm2) / expected) * R.loopShape.weight;
    hard += input.repetition * R.repetitionWeight;
  }

  const climb = elevationPenalty(summary, input.profile, input.elevation);
  hard += Math.min(R.elevationHardCap, climb * R.elevationHardWeight);
  if (input.fit) hard += input.fit.penalty;
  const preference = surfacePenalty(summary, input.profile) + climb * R.elevationWeight;
  return { hard, preference, total: hard + preference * R.preferenceWeight[shape], distanceErrorM, ...(input.fit ? { fitTier: input.fit.tier } : {}) };
}

/** Total-order sort key (transitive): [fit tier, distance bucket, hard, preference]. */
export function rankKey(score: Score, targetDistanceM: number | null): [number, number, number, number] {
  const bucketM = targetDistanceM === null ? Infinity : Math.max(SCORING_RULES.tieBucketMinM, targetDistanceM * (score.fitTier === undefined ? SCORING_RULES.tieBucketRatio : SCORING_RULES.fitTieBucketRatio));
  const bucket = Number.isFinite(bucketM) ? Math.floor(score.distanceErrorM / bucketM) : 0;
  return [score.fitTier ?? 0, bucket, score.hard, score.preference];
}

export function compareScores(a: Score, b: Score, targetDistanceM: number | null): number {
  const ka = rankKey(a, targetDistanceM);
  const kb = rankKey(b, targetDistanceM);
  for (let i = 0; i < 4; i += 1) {
    const d = ka[i]! - kb[i]!;
    if (Math.abs(d) > 1e-9) return d;
  }
  return 0;
}

/**
 * Pick up to `count` candidates: drop those worse than bestHard + threshold, then greedily add in
 * rank order while skipping near-duplicates. Never backfills with weak or duplicate routes.
 */
export function pickDiverse<T>(
  items: readonly T[],
  count: number,
  getScore: (t: T) => Score,
  similarity: (a: T, b: T) => number,
  opts: { targetDistanceM: number | null; duplicateThreshold: number; qualityThreshold?: number },
): { picked: T[]; duplicates: number; belowQuality: number } {
  if (items.length === 0) return { picked: [], duplicates: 0, belowQuality: 0 };
  const sorted = [...items].sort((a, b) => compareScores(getScore(a), getScore(b), opts.targetDistanceM));
  const bestHard = Math.min(...sorted.map((t) => getScore(t).hard));
  const limit = bestHard + (opts.qualityThreshold ?? SCORING_RULES.qualityThreshold);
  const qualified = sorted.filter((t) => getScore(t).hard <= limit);
  const picked: T[] = [];
  let duplicates = 0;
  for (const t of qualified) {
    if (picked.length >= count) break;
    if (picked.some((p) => similarity(p, t) >= opts.duplicateThreshold)) { duplicates += 1; continue; }
    picked.push(t);
  }
  return { picked, duplicates, belowQuality: sorted.length - qualified.length };
}
