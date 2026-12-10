/**
 * Provider-agnostic generation engine: `generateRoutes(request, deps)`.
 *
 * Algorithms ported from legacy OpenRouteServiceProvider (see README for the full map):
 * - loops: ORS round_trip seeds (buildRoundTripCandidates, getRoundTripPointOptions,
 *   clampRoundTripLengthMeters) + length-correction refinement (buildRoundTripRefinementCandidates),
 *   then geometric waypoint-pattern fallback (generateWaypointFallbackCandidates / createWaypointPattern).
 * - waypoints / point-to-point distance matching: detour anchors (buildWaypointDistanceCandidates,
 *   estimateDetourRadiusKm).
 * - out-and-back: endpoint ring + refinement (generateCandidateEndpoints, createRefinementEndpoints),
 *   now REALLY out-and-back (outbound leg mirrored) — legacy "non-circular" returned a one-way route.
 *
 * New: request budget, bounded concurrency with batch abort on fatal errors (429/auth/abort),
 * per-request timeout (provider), validation of every candidate in every mode, transitive
 * ranking, Jaccard diversity, typed outcomes (never an invented or invalid route).
 */
import { ROUTING_ATTRIBUTION } from "./attribution";
import {
  AbortedError,
  NoRouteError,
  NoValidRouteError,
  OffNetworkError,
  ProviderAuthError,
  ProviderUnavailableError,
  QuotaExceededError,
  RoutingError,
} from "./errors";
import { bearingDeg, createSeededRng, haversineM, midpoint, offsetPoint, polylineLengthM } from "./geo";
import { resolveProfile, type ProfileConfig, type ProfileOverrides } from "./profiles";
import type { DirectionsQuery, FetchLike, RouteProvider } from "./providers/RouteProvider";
import { OpenRouteServiceProvider } from "./providers/OpenRouteServiceProvider";
import { normalizeRouteRequest } from "./request";
import { compareScores, pickDiverse, scoreCandidate, type Score } from "./scoring";
import { scaleBreakdown, scaleWayCategories } from "./surface";
import { buildRouteSummary } from "./summary";
import type {
  CandidateStrategy,
  GeneratedRoute,
  GenerateRoutesResult,
  GeoPoint,
  LatLng,
  NormalizedRouteRequest,
  ProviderRoute,
  RouteRequest,
  RouteSummary,
  ValidationIssue,
} from "./types";
import { closureGapM, hasErrors, jaccard, repetitionRatio, routeCells, validateRoute, VALIDATION_RULES, type ValidationRules } from "./validation";
import { ROUTING_ENGINE_VERSION } from "./version";
import { routeFingerprint } from "./fingerprint";

export const GENERATION_RULES = {
  version: "generation-2.0.0",
  /** Hard cap of provider calls per generateRoutes() (ORS free plan: 2,000/day, 40/min). */
  defaultMaxRequests: 10,
  defaultConcurrency: 3,
  /** Abort after this many consecutive provider-down failures instead of burning the budget. */
  maxConsecutiveProviderFailures: 2,
  roundTripSeeds: [11, 23, 37, 53, 71, 89, 107, 131],
  roundTripRefineTop: 2,
  /** Snap radius for user-chosen points (ORS default) and for engine-generated anchors (m). */
  userSnapRadiusM: 350,
  generatedSnapRadiusM: 1_000,
  outAndBackBearings: 6,
  refineDeltaDeg: 14,
  detourMaxVariants: 5,
} as const;

export interface GenerateDeps {
  /** Inject a provider directly (tests, other providers)... */
  provider?: RouteProvider;
  /** ...or let the engine build the ORS provider from these (server-side only). */
  fetch?: FetchLike;
  apiKey?: string;
  baseUrl?: string;
  timeoutMs?: number;
  maxRequests?: number;
  concurrency?: number;
  signal?: AbortSignal;
  profiles?: ProfileOverrides;
  validationRules?: Partial<ValidationRules>;
  /** Observability hook. Events never contain coordinates or keys. */
  onEvent?: (event: { type: string; [k: string]: unknown }) => void;
}

type CoordRole = "start" | "end" | "waypoint" | "generated";

interface Plan {
  coordinates: LatLng[];
  roles: CoordRole[];
  strategy: CandidateStrategy;
  mirror: boolean;
  roundTrip?: { lengthM: number; points: number; seed: number };
  alternatives?: number;
  meta: { bearingDeg?: number; radiusM?: number };
}

interface Candidate {
  plan: Plan;
  geometry: GeoPoint[];
  distanceM: number;
  summary: RouteSummary;
  issues: ValidationIssue[];
  score: Score;
  cells?: Set<string>;
}

interface Ctx {
  req: NormalizedRouteRequest;
  cfg: ProfileConfig;
  provider: RouteProvider;
  signal: AbortSignal | undefined;
  maxRequests: number;
  concurrency: number;
  used: number;
  consecutiveProviderFailures: number;
  rejected: Record<string, number>;
  providerErrors: RoutingError[];
  candidates: Candidate[];
  validationRules: Partial<ValidationRules> | undefined;
  onEvent: GenerateDeps["onEvent"];
}

const bump = (r: Record<string, number>, k: string, n = 1) => { r[k] = (r[k] ?? 0) + n; };
const remaining = (ctx: Ctx) => ctx.maxRequests - ctx.used;

// ---------------------------------------------------------------------------
// Candidate building
// ---------------------------------------------------------------------------

function mirrorRoute(pr: ProviderRoute): ProviderRoute {
  const back = pr.geometry.slice(0, -1).reverse();
  return {
    geometry: [...pr.geometry, ...back],
    distanceM: pr.distanceM === null ? null : pr.distanceM * 2,
    durationS: pr.durationS === null ? null : pr.durationS * 2,
    ascentM: pr.ascentM !== null && pr.descentM !== null ? pr.ascentM + pr.descentM : null,
    descentM: pr.ascentM !== null && pr.descentM !== null ? pr.ascentM + pr.descentM : null,
    surface: pr.surface ? scaleBreakdown(pr.surface, 2) : null,
    wayTypes: pr.wayTypes ? scaleBreakdown(pr.wayTypes, 2) : null,
    wayCategories: pr.wayCategories ? scaleWayCategories(pr.wayCategories, 2) : null,
  };
}

function buildCandidate(ctx: Ctx, raw: ProviderRoute, plan: Plan): Candidate {
  const pr = plan.mirror ? mirrorRoute(raw) : raw;
  const geometry = pr.geometry;
  const distanceM = polylineLengthM(geometry);
  const issues = validateRoute(
    { geometry, distanceM, providerDistanceM: pr.distanceM, wayTypes: pr.wayTypes, wayCategories: pr.wayCategories },
    {
      shape: ctx.req.shape,
      profile: ctx.cfg,
      start: ctx.req.start,
      end: ctx.req.end,
      targetDistanceM: ctx.req.targetDistanceM,
      tolerance: ctx.req.tolerance,
      ...(ctx.validationRules ? { rules: ctx.validationRules } : {}),
    },
  );
  const summary = buildRouteSummary({
    geometry,
    distanceM,
    providerDistanceM: pr.distanceM,
    providerDurationS: pr.durationS,
    providerAscentM: pr.ascentM,
    providerDescentM: pr.descentM,
    surface: pr.surface,
    wayTypes: pr.wayTypes,
    wayCategories: pr.wayCategories,
    targetDistanceM: ctx.req.targetDistanceM,
    paceSecPerKm: ctx.req.paceSecPerKm,
    issues,
    profile: ctx.cfg,
  });
  const score = scoreCandidate({
    shape: ctx.req.shape,
    profile: ctx.cfg,
    elevation: ctx.req.elevation,
    targetDistanceM: ctx.req.targetDistanceM,
    summary,
    pointCount: geometry.length,
    closureGapM: geometry.length >= 2 ? closureGapM(geometry) : 0,
    repetition: ctx.req.shape === "loop" && geometry.length >= 2 ? repetitionRatio(geometry) : 0,
    geometryForArea: geometry,
  });
  return { plan, geometry, distanceM, summary, issues, score };
}

// ---------------------------------------------------------------------------
// Execution with budget, concurrency and fatal-error abort
// ---------------------------------------------------------------------------

function roleOfOffNetwork(err: OffNetworkError, plan: Plan): CoordRole | null {
  if (err.coordinateIndex === null) return plan.roles.every((r) => r !== "generated") ? "start" : null;
  return plan.roles[err.coordinateIndex] ?? null;
}

async function runPlans(ctx: Ctx, plans: Plan[]): Promise<Candidate[]> {
  const produced: Candidate[] = [];
  let i = 0;
  while (i < plans.length && remaining(ctx) > 0) {
    if (ctx.signal?.aborted) throw new AbortedError();
    const batch = plans.slice(i, i + Math.min(ctx.concurrency, remaining(ctx)));
    i += batch.length;
    ctx.used += batch.length;

    const batchController = new AbortController();
    const onOuterAbort = () => batchController.abort();
    ctx.signal?.addEventListener("abort", onOuterAbort, { once: true });
    let fatal: RoutingError | null = null;

    const settled = await Promise.allSettled(
      batch.map(async (plan) => {
        const query: DirectionsQuery = {
          profile: ctx.req.profile,
          coordinates: plan.coordinates,
          elevation: ctx.req.elevation,
          snapRadiiM: plan.roles.map((r) => (r === "generated" ? GENERATION_RULES.generatedSnapRadiusM : GENERATION_RULES.userSnapRadiusM)),
          signal: batchController.signal,
          ...(plan.roundTrip ? { roundTrip: plan.roundTrip } : {}),
          ...(plan.alternatives ? { alternatives: plan.alternatives } : {}),
        };
        try {
          return await ctx.provider.directions(query);
        } catch (e) {
          const isFatal =
            e instanceof QuotaExceededError ||
            e instanceof ProviderAuthError ||
            (e instanceof OffNetworkError && roleOfOffNetwork(e, plan) !== null && roleOfOffNetwork(e, plan) !== "generated");
          if (isFatal && !fatal) {
            fatal = e as RoutingError;
            batchController.abort(); // stop sibling requests immediately (e.g. on 429)
          }
          throw e;
        }
      }),
    );
    ctx.signal?.removeEventListener("abort", onOuterAbort);

    if (ctx.signal?.aborted) throw new AbortedError();
    if (fatal) {
      const f = fatal as RoutingError;
      ctx.onEvent?.({ type: "fatal_provider_error", code: f.code });
      if (f instanceof OffNetworkError) {
        const plan = batch.find((_, k) => settled[k]?.status === "rejected" && (settled[k] as PromiseRejectedResult).reason === f)!;
        const role = roleOfOffNetwork(f, plan);
        throw new OffNetworkError(f.coordinateIndex, role === "start" || role === "end" || role === "waypoint" ? role : undefined);
      }
      throw f;
    }

    settled.forEach((s, k) => {
      const plan = batch[k]!;
      if (s.status === "fulfilled") {
        ctx.consecutiveProviderFailures = 0;
        if (s.value.length === 0) bump(ctx.rejected, "provider_empty");
        for (const pr of s.value) produced.push(buildCandidate(ctx, pr, plan));
        ctx.onEvent?.({ type: "plan_done", strategy: plan.strategy, routes: s.value.length });
        return;
      }
      const e = s.reason as unknown;
      const err = e instanceof RoutingError ? e : new ProviderUnavailableError("bad_response", undefined, e);
      ctx.providerErrors.push(err);
      ctx.onEvent?.({ type: "plan_failed", strategy: plan.strategy, code: err.code });
      if (err instanceof ProviderUnavailableError) {
        ctx.consecutiveProviderFailures += 1;
        bump(ctx.rejected, "provider_unavailable");
      } else {
        ctx.consecutiveProviderFailures = 0;
        bump(ctx.rejected, err instanceof OffNetworkError ? "provider_off_network_anchor" : "provider_no_route");
      }
    });
    if (ctx.consecutiveProviderFailures >= GENERATION_RULES.maxConsecutiveProviderFailures) {
      throw ctx.providerErrors[ctx.providerErrors.length - 1]!;
    }
  }
  ctx.candidates.push(...produced);
  return produced;
}

// ---------------------------------------------------------------------------
// Plan builders (ported algorithms)
// ---------------------------------------------------------------------------

/** legacy getRoundTripPointOptions */
function roundTripPointOptions(targetKm: number, cfg: ProfileConfig): [number, number] {
  if (cfg.family === "bike") return targetKm <= 30 ? [4, 5] : targetKm <= 60 ? [5, 6] : [6, 7];
  return targetKm <= 8 ? [3, 4] : targetKm <= 14 ? [4, 5] : [5, 6];
}

/** legacy clampRoundTripLengthMeters, plus the hosted provider cap. */
function clampRoundTripLength(lengthM: number, targetM: number, cfg: ProfileConfig, providerCapM: number): number {
  const targetKm = targetM / 1000;
  const min = cfg.family === "bike" ? Math.max(1000, targetKm * 700) : Math.max(600, targetKm * 550);
  const max = cfg.family === "bike" ? Math.max(min + 1000, targetKm * 1600) : Math.max(min + 400, targetKm * 1450);
  return Math.round(Math.min(providerCapM, Math.max(min, Math.min(max, lengthM))));
}

function roundTripPlans(ctx: Ctx, count: number): Plan[] {
  const target = ctx.req.targetDistanceM!;
  const [minP, maxP] = roundTripPointOptions(target / 1000, ctx.cfg);
  const length = clampRoundTripLength(target, target, ctx.cfg, ctx.provider.capabilities.maxRoundTripM);
  return GENERATION_RULES.roundTripSeeds.slice(0, count).map((seed, index) => ({
    coordinates: [ctx.req.start],
    roles: ["start"],
    strategy: "round_trip",
    mirror: false,
    roundTrip: { lengthM: length, points: index % 2 === 0 ? minP : maxP, seed: seed + ctx.req.seed + index * 29 },
    meta: {},
  }));
}

function roundTripRefinementPlans(ctx: Ctx, from: Candidate[]): Plan[] {
  const target = ctx.req.targetDistanceM!;
  return from
    .filter((c) => c.plan.roundTrip && c.distanceM > 0 && Math.abs(c.distanceM - target) / target > ctx.req.tolerance / 2)
    .sort((a, b) => Math.abs(a.distanceM - target) - Math.abs(b.distanceM - target))
    .slice(0, GENERATION_RULES.roundTripRefineTop)
    .map((c) => {
      const rt = c.plan.roundTrip!;
      const corrected = rt.lengthM * (target / Math.max(250, c.distanceM));
      return {
        ...c.plan,
        roundTrip: { ...rt, lengthM: clampRoundTripLength(corrected, target, ctx.cfg, ctx.provider.capabilities.maxRoundTripM) },
      };
    });
}

type Pattern = "triangle" | "box" | "skewed" | "elongated";

/** legacy createWaypointPattern + generateWaypointFallbackCandidates (metres). */
function patternPlans(ctx: Ctx, count: number): Plan[] {
  const { start, seed } = ctx.req;
  const target = ctx.req.targetDistanceM!;
  const rng = createSeededRng(`fallback-${seed}-${start.lat.toFixed(5)}-${start.lng.toFixed(5)}-${Math.round(target)}`);
  // Perimeter of the anchor polygon ≈ target / detourFactor.
  const baseRadius =
    ctx.cfg.family === "bike" ? Math.max(2500, Math.min(34_000, target / 3.2)) : Math.max(250, Math.min(7500, target / 3.6));
  const rotation = rng() * 360;
  const plans: Array<{ pattern: Pattern; bearing: number; scale: number }> = [
    { pattern: "triangle", bearing: 0, scale: 0.92 },
    { pattern: "box", bearing: 45, scale: 0.95 },
    { pattern: "triangle", bearing: 140, scale: 1.0 },
    { pattern: "skewed", bearing: 20, scale: 0.96 },
    { pattern: "box", bearing: 170, scale: 1.03 },
    { pattern: "elongated", bearing: 95, scale: 0.98 },
    { pattern: "triangle", bearing: 260, scale: 1.08 },
    { pattern: "skewed", bearing: 205, scale: 1.04 },
    { pattern: "box", bearing: 300, scale: 0.9 },
    { pattern: "elongated", bearing: 275, scale: 1.05 },
  ];
  const shapes: Record<Pattern, [number[], number[]]> = {
    triangle: [[0, 118, 232], [1.02, 0.9, 1.08]],
    box: [[0, 80, 170, 258], [1.0, 0.94, 1.02, 0.9]],
    skewed: [[-15, 72, 166, 248], [0.95, 1.07, 0.9, 1.03]],
    elongated: [[0, 56, 176, 232], [1.2, 0.84, 1.14, 0.8]],
  };
  return plans.slice(0, count).map((p) => {
    const radius = Math.max(200, baseRadius * p.scale * (0.86 + rng() * 0.3));
    const base = rotation + p.bearing + (rng() - 0.5) * 18;
    const asym = 0.14 + rng() * 0.2;
    const jitter = 8 + rng() * 8;
    const [offsets, scales] = shapes[p.pattern];
    const anchors = offsets.map((o, k) =>
      offsetPoint(start, Math.max(150, radius * scales[k]! * (1 + (rng() - 0.5) * asym)), base + o + (rng() - 0.5) * jitter),
    );
    return {
      coordinates: [start, ...anchors, start],
      roles: ["start", ...anchors.map(() => "generated" as const), "start"],
      strategy: "waypoint_pattern",
      mirror: false,
      meta: { bearingDeg: base, radiusM: radius },
    };
  });
}

/** legacy estimateDetourRadiusKm (metres). */
function detourRadius(legM: number, extraM: number): number {
  if (legM <= 0 || extraM <= 0) return 0;
  const half = legM / 2;
  const targetHalf = (legM + extraM) / 2;
  const r = Math.sqrt(Math.max(0, targetHalf * targetHalf - half * half));
  return Math.max(120, Math.min(Math.max(legM * 1.1, 350), r));
}

/**
 * legacy buildWaypointDistanceCandidates: insert detour anchors perpendicular to the longest legs
 * so the route through required points approaches the target distance. Excludes the base plan.
 */
function detourPlans(ctx: Ctx, required: LatLng[], roles: CoordRole[], targetM: number, mirror: boolean): Plan[] {
  if (required.length < 2 || targetM <= 0) return [];
  const legs = required
    .slice(0, -1)
    .map((p, index) => {
      const next = required[index + 1]!;
      return { index, distanceM: haversineM(p, next), mid: midpoint(p, next), bearing: bearingDeg(p, next) };
    })
    .filter((l) => l.distanceM >= 200)
    .sort((a, b) => b.distanceM - a.distanceM);
  if (legs.length === 0) return [];
  const requiredRoadM = legs.reduce((s, l) => s + l.distanceM, 0) * ctx.cfg.detourFactor;
  const extra = Math.max(0, targetM - requiredRoadM) / ctx.cfg.detourFactor;
  if (extra <= Math.max(350, targetM * 0.06)) return [];
  const rng = createSeededRng(
    `waypoint-distance-${ctx.req.seed}-${required.map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join("|")}-${Math.round(targetM)}`,
  );
  const top = legs.slice(0, 3);
  const side = rng() > 0.5 ? 1 : -1;
  const patterns = [
    [{ leg: top[0]!, side, weight: 1 }],
    [{ leg: top[0]!, side: -side, weight: 1 }],
    top.slice(0, 2).map((leg, k) => ({ leg, side: k % 2 === 0 ? side : -side, weight: 0.58 })),
    top.slice(0, 2).map((leg, k) => ({ leg, side: k % 2 === 0 ? -side : side, weight: 0.58 })),
    top.map((leg, k) => ({ leg, side: k % 2 === 0 ? side : -side, weight: 0.38 })),
  ];
  const seen = new Set<string>();
  const out: Plan[] = [];
  for (const pattern of patterns) {
    const key = pattern.map((s) => `${s.leg.index}:${s.side}:${s.weight}`).join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    const anchors = new Map<number, LatLng>();
    for (const seg of pattern) {
      const r = detourRadius(seg.leg.distanceM, extra * seg.weight);
      anchors.set(seg.leg.index, offsetPoint(seg.leg.mid, r * (0.92 + rng() * 0.18), seg.leg.bearing + seg.side * (90 + (rng() - 0.5) * 18)));
    }
    const coords: LatLng[] = [];
    const rs: CoordRole[] = [];
    required.forEach((p, k) => {
      coords.push(p);
      rs.push(roles[k]!);
      const a = anchors.get(k);
      if (a) { coords.push(a); rs.push("generated"); }
    });
    out.push({ coordinates: coords, roles: rs, strategy: "detour", mirror, meta: {} });
    if (out.length >= GENERATION_RULES.detourMaxVariants) break;
  }
  return out;
}

/** legacy generateCandidateEndpoints (ring of endpoints), for the outbound leg of an out-and-back. */
function outAndBackPlans(ctx: Ctx, count: number): Plan[] {
  const legTarget = ctx.req.targetDistanceM! / 2;
  const radius = Math.max(300, legTarget / ctx.cfg.detourFactor);
  const rotation = createSeededRng(`oab-${ctx.req.seed}`)() * 360;
  return Array.from({ length: count }, (_, k) => {
    const bearing = (rotation + (360 / count) * k) % 360;
    return {
      coordinates: [ctx.req.start, offsetPoint(ctx.req.start, radius, bearing)],
      roles: ["start", "generated"] as CoordRole[],
      strategy: "out_and_back" as const,
      mirror: true,
      meta: { bearingDeg: bearing, radiusM: radius },
    };
  });
}

/** legacy createRefinementEndpoints: ±14° around the best bearings with ratio-corrected radius. */
function outAndBackRefinementPlans(ctx: Ctx, from: Candidate[]): Plan[] {
  const target = ctx.req.targetDistanceM!;
  const out: Plan[] = [];
  for (const c of [...from].sort((a, b) => compareScores(a.score, b.score, target)).slice(0, 2)) {
    if (c.plan.meta.bearingDeg === undefined || c.plan.meta.radiusM === undefined) continue;
    if (Math.abs(c.distanceM - target) / target <= ctx.req.tolerance / 2) continue;
    const ratio = Math.min(1.35, Math.max(0.7, target / Math.max(200, c.distanceM)));
    const r = c.plan.meta.radiusM * ratio;
    for (const [d, s] of [[-GENERATION_RULES.refineDeltaDeg, 0.95], [GENERATION_RULES.refineDeltaDeg, 1.05]] as const) {
      const bearing = c.plan.meta.bearingDeg + d;
      out.push({
        coordinates: [ctx.req.start, offsetPoint(ctx.req.start, r * s, bearing)],
        roles: ["start", "generated"],
        strategy: "out_and_back",
        mirror: true,
        meta: { bearingDeg: bearing, radiusM: r * s },
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

const isValid = (c: Candidate) => !hasErrors(c.issues);

function cellsOf(c: Candidate): Set<string> {
  c.cells ??= routeCells(c.geometry);
  return c.cells;
}

function distinctValidCount(ctx: Ctx, threshold: number): number {
  const valid = ctx.candidates.filter(isValid);
  return pickDiverse(valid, ctx.req.alternatives, (c) => c.score, (a, b) => jaccard(cellsOf(a), cellsOf(b)), {
    targetDistanceM: ctx.req.targetDistanceM,
    duplicateThreshold: threshold,
  }).picked.length;
}

async function generateLoop(ctx: Ctx, dupThreshold: number): Promise<void> {
  const { req } = ctx;
  if (req.waypoints.length > 0) {
    const required = [req.start, ...req.waypoints, req.start];
    const roles: CoordRole[] = ["start", ...req.waypoints.map(() => "waypoint" as const), "start"];
    await runPlans(ctx, [{ coordinates: required, roles, strategy: "directions", mirror: false, meta: {} }, ...detourPlans(ctx, required, roles, req.targetDistanceM!, false)]);
    return;
  }
  if (ctx.provider.capabilities.roundTrip) {
    const initial = Math.min(Math.max(3, req.alternatives + 2), Math.max(1, remaining(ctx) - 2));
    const first = await runPlans(ctx, roundTripPlans(ctx, initial));
    if (distinctValidCount(ctx, dupThreshold) < req.alternatives && remaining(ctx) > 0) {
      await runPlans(ctx, roundTripRefinementPlans(ctx, first));
    }
  }
  const missing = req.alternatives - distinctValidCount(ctx, dupThreshold);
  if (missing > 0 && remaining(ctx) > 0) {
    await runPlans(ctx, patternPlans(ctx, Math.min(remaining(ctx), missing + 2)));
  }
}

async function generateOutAndBack(ctx: Ctx): Promise<void> {
  const { req } = ctx;
  if (req.waypoints.length > 0) {
    const required = [req.start, ...req.waypoints];
    const roles: CoordRole[] = ["start", ...req.waypoints.map(() => "waypoint" as const)];
    await runPlans(ctx, [{ coordinates: required, roles, strategy: "out_and_back", mirror: true, meta: {} }, ...detourPlans(ctx, required, roles, req.targetDistanceM! / 2, true)]);
    return;
  }
  const n = Math.min(GENERATION_RULES.outAndBackBearings, Math.max(1, remaining(ctx) - 2));
  const first = await runPlans(ctx, outAndBackPlans(ctx, n));
  if (remaining(ctx) > 0) await runPlans(ctx, outAndBackRefinementPlans(ctx, first));
}

async function generatePointToPoint(ctx: Ctx): Promise<void> {
  const { req } = ctx;
  const end = req.end!;
  const required = [req.start, ...req.waypoints, end];
  const roles: CoordRole[] = ["start", ...req.waypoints.map(() => "waypoint" as const), "end"];
  const caps = ctx.provider.capabilities;
  const directM = polylineLengthM(required) * ctx.cfg.detourFactor;
  const alternatives =
    req.waypoints.length === 0 && caps.alternatives && directM <= caps.maxRoundTripM ? Math.min(req.alternatives, caps.maxAlternatives) : 1;
  const base = await runPlans(ctx, [{ coordinates: required, roles, strategy: "directions", mirror: false, alternatives, meta: {} }]);
  const target = req.targetDistanceM;
  if (target === null || base.length === 0 || remaining(ctx) <= 0) return;
  const shortest = Math.min(...base.map((c) => c.distanceM));
  if (shortest < target * (1 - req.tolerance)) {
    await runPlans(ctx, detourPlans(ctx, required, roles, target, false));
  }
}

function toGeneratedRoute(c: Candidate, rank: number, req: NormalizedRouteRequest, attribution: string): GeneratedRoute {
  return {
    id: routeFingerprint(req.profile, c.geometry),
    rank,
    profile: req.profile,
    shape: req.shape,
    geometry: c.geometry,
    summary: c.summary,
    warnings: c.issues.filter((i) => i.severity === "warning"),
    score: Math.round(c.score.total * 1000) / 1000,
    strategy: c.plan.strategy,
    attribution,
    engineVersion: ROUTING_ENGINE_VERSION,
  };
}

function failureFromCandidates(ctx: Ctx): RoutingError {
  const { req } = ctx;
  if (ctx.candidates.length === 0) {
    const unavailable = ctx.providerErrors.find((e) => e instanceof ProviderUnavailableError);
    if (unavailable) return unavailable;
    const limit = ctx.providerErrors.find((e) => e instanceof NoRouteError && e.reason === "limit_exceeded");
    if (limit) return limit;
    return new NoRouteError("not_found");
  }
  const target = req.targetDistanceM;
  const closest = target === null ? null : ctx.candidates.reduce((best, c) => (Math.abs(c.distanceM - target) < Math.abs(best - target) ? c.distanceM : best), Infinity);
  const errorCounts: Record<string, number> = {};
  for (const c of ctx.candidates) for (const code of new Set(c.issues.filter((i) => i.severity === "error").map((i) => i.code))) bump(errorCounts, code);
  const dominant = Object.entries(errorCounts).sort((a, b) => b[1] - a[1])[0]?.[0];
  let message = "No valid route could be generated for this request.";
  if (dominant === "distance_deviation" && target !== null && closest !== null) {
    message = `No route within ±${Math.round(req.tolerance * 100)} % of ${(target / 1000).toFixed(1)} km was found (closest: ${(closest / 1000).toFixed(1)} km). Try another start point or distance.`;
  } else if (dominant === "forbidden_way") {
    message = "Every candidate route used ways that are not allowed for this activity.";
  } else if (dominant === "unrouted_segment" || dominant === "straight_line_only") {
    message = "The road/path network around this point is too sparse for this route.";
  } else if (dominant === "loop_mostly_repeated" || dominant === "degenerate_loop") {
    message = "Only back-and-forth routes were found here, not a real loop. Try out-and-back or another start point.";
  }
  return new NoValidRouteError(message, { candidateErrors: errorCounts, closestDistanceM: closest === null ? null : Math.round(closest), dominant });
}

/**
 * Generate up to `request.alternatives` validated, distinct routes.
 *
 * SERVER-SIDE ONLY: pass `deps.apiKey` from server env (or an already-built provider).
 * Throws a RoutingError subclass on failure (use `err.httpStatus` + `err.toJSON()`).
 */
export async function generateRoutes(request: RouteRequest | unknown, deps: GenerateDeps): Promise<GenerateRoutesResult> {
  const req = normalizeRouteRequest(request, deps.profiles);
  const cfg = resolveProfile(req.profile, deps.profiles);
  const provider =
    deps.provider ??
    new OpenRouteServiceProvider({
      apiKey: deps.apiKey ?? "",
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      ...(deps.baseUrl ? { baseUrl: deps.baseUrl } : {}),
      ...(deps.timeoutMs ? { timeoutMs: deps.timeoutMs } : {}),
      ...(deps.profiles ? { profiles: deps.profiles } : {}),
    });

  const ctx: Ctx = {
    req,
    cfg,
    provider,
    signal: deps.signal,
    maxRequests: Math.max(1, Math.min(50, deps.maxRequests ?? GENERATION_RULES.defaultMaxRequests)),
    concurrency: Math.max(1, Math.min(6, deps.concurrency ?? GENERATION_RULES.defaultConcurrency)),
    used: 0,
    consecutiveProviderFailures: 0,
    rejected: {},
    providerErrors: [],
    candidates: [],
    validationRules: deps.validationRules,
    onEvent: deps.onEvent,
  };
  const dupThreshold = deps.validationRules?.duplicateJaccard ?? VALIDATION_RULES.duplicateJaccard;

  if (req.shape === "loop") await generateLoop(ctx, dupThreshold);
  else if (req.shape === "out_and_back") await generateOutAndBack(ctx);
  else await generatePointToPoint(ctx);

  // Count validation rejections (each code once per candidate).
  for (const c of ctx.candidates) {
    for (const code of new Set(c.issues.filter((i) => i.severity === "error").map((i) => i.code))) bump(ctx.rejected, code);
  }
  const valid = ctx.candidates.filter(isValid);
  const { picked, duplicates, belowQuality } = pickDiverse(valid, req.alternatives, (c) => c.score, (a, b) => jaccard(cellsOf(a), cellsOf(b)), {
    targetDistanceM: req.targetDistanceM,
    duplicateThreshold: dupThreshold,
  });
  if (duplicates) bump(ctx.rejected, "duplicate_alternative", duplicates);
  if (belowQuality) bump(ctx.rejected, "below_quality", belowQuality);

  if (picked.length === 0) throw failureFromCandidates(ctx);

  const notes: string[] = [];
  if (picked.length < req.alternatives) {
    notes.push(`Only ${picked.length} of ${req.alternatives} distinct alternatives met the quality bar.`);
  }
  if (req.distanceSource === "duration_pace") notes.push("Target distance derived from duration and pace.");

  return {
    routes: picked.map((c, i) => toGeneratedRoute(c, i + 1, req, provider.attribution ?? ROUTING_ATTRIBUTION)),
    requestedAlternatives: req.alternatives,
    providerRequests: ctx.used,
    rejected: ctx.rejected,
    notes,
    request: req,
    attribution: provider.attribution ?? ROUTING_ATTRIBUTION,
    engineVersion: ROUTING_ENGINE_VERSION,
  };
}
