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
  InvalidConfigError,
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
import { addBreakdowns, addWayCategories, scaleBreakdown, scaleWayCategories } from "./surface";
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
import { closureGapM, corridorShare, hasErrors, jaccard, routeCells, validateRouteDetailed, VALIDATION_RULES, type ValidationRules } from "./validation";
import type { Frame } from "./geo";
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
  /**
   * Families whose out-and-back return leg is ROUTED by the provider (end -> start) instead of
   * reversing the outbound geometry: cyclists must respect one-way streets. ORS foot profiles
   * ignore one-way restrictions, so reversal is legal for foot and saves quota.
   */
  routedReturnFamilies: ["bike"] as ReadonlyArray<"foot" | "bike">,
  /** Engine-side safety margin on top of the provider timeout per provider call (ms). */
  planDeadlineMarginMs: 2_000,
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
  /** Out-and-back: reverse the outbound geometry for the return (foot). */
  mirror: boolean;
  /** Out-and-back: route the return leg with a second provider call (bike). Costs 2 requests. */
  routedReturn?: boolean;
  roundTrip?: { lengthM: number; points: number; seed: number };
  alternatives?: number;
  meta: { bearingDeg?: number; radiusM?: number };
}

const planCost = (p: Plan): number => (p.routedReturn ? 2 : 1);

interface PlanOutput {
  route: ProviderRoute;
  extraIssues: ValidationIssue[];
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
  planDeadlineMs: number;
  used: number;
  consecutiveProviderFailures: number;
  breakerOpen: boolean;
  rejected: Record<string, number>;
  providerErrors: RoutingError[];
  candidates: Candidate[];
  validationRules: Partial<ValidationRules> | undefined;
  frame: Frame;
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
    networkEvidence: pr.networkEvidence,
  };
}

/** Concatenate two routed legs; metrics come from both legs (null if either leg lacks them). */
export function joinLegs(out: ProviderRoute, back: ProviderRoute): ProviderRoute {
  const add = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);
  return {
    geometry: [...out.geometry, ...back.geometry.slice(1)],
    distanceM: add(out.distanceM, back.distanceM),
    durationS: add(out.durationS, back.durationS),
    ascentM: add(out.ascentM, back.ascentM),
    descentM: add(out.descentM, back.descentM),
    surface: addBreakdowns(out.surface, back.surface),
    wayTypes: addBreakdowns(out.wayTypes, back.wayTypes),
    wayCategories: addWayCategories(out.wayCategories, back.wayCategories),
    networkEvidence: out.networkEvidence === "routed" && back.networkEvidence === "routed" ? "routed" : "unknown",
  };
}

function buildCandidate(ctx: Ctx, out: PlanOutput, plan: Plan): Candidate {
  const pr = plan.mirror ? mirrorRoute(out.route) : out.route;
  const geometry = pr.geometry;
  const distanceM = polylineLengthM(geometry);
  const { issues: vIssues, metrics } = validateRouteDetailed(
    { geometry, distanceM, providerDistanceM: pr.distanceM, wayTypes: pr.wayTypes, wayCategories: pr.wayCategories, networkEvidence: pr.networkEvidence },
    {
      shape: ctx.req.shape,
      profile: ctx.cfg,
      start: ctx.req.start,
      end: ctx.req.end,
      waypoints: ctx.req.waypoints,
      targetDistanceM: ctx.req.targetDistanceM,
      tolerance: ctx.req.tolerance,
      ...(ctx.validationRules ? { rules: ctx.validationRules } : {}),
    },
  );
  const issues = [...vIssues, ...out.extraIssues];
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
  // Reuse validation measurements; never re-run heavy geometry work for scoring.
  const score = scoreCandidate({
    shape: ctx.req.shape,
    profile: ctx.cfg,
    elevation: ctx.req.elevation,
    targetDistanceM: ctx.req.targetDistanceM,
    summary,
    pointCount: geometry.length,
    closureGapM: metrics.closureGapM ?? (geometry.length >= 2 ? closureGapM(geometry) : 0),
    repetition: metrics.repetition ?? 0,
    geometryForArea: metrics.aborted ? [] : geometry,
  });
  return { plan, geometry, distanceM, summary, issues, score };
}

// ---------------------------------------------------------------------------
// Execution with budget, concurrency and fatal-error abort
// ---------------------------------------------------------------------------

/** Coordinate roles of the provider query that produced an error (return legs differ from the plan). */
const errorRoles = new WeakMap<object, CoordRole[]>();

function roleOfOffNetwork(err: OffNetworkError, roles: CoordRole[]): CoordRole | null {
  if (err.coordinateIndex === null) return roles.every((r) => r !== "generated") ? "start" : null;
  return roles[err.coordinateIndex] ?? null;
}

function isFatalError(e: unknown, roles: CoordRole[]): boolean {
  if (e instanceof QuotaExceededError || e instanceof ProviderAuthError) return true;
  if (e instanceof OffNetworkError) {
    const role = roleOfOffNetwork(e, roles);
    return role !== null && role !== "generated";
  }
  return false;
}

async function callProvider(ctx: Ctx, coordinates: LatLng[], roles: CoordRole[], plan: Plan, signal: AbortSignal, withExtras: boolean): Promise<ProviderRoute[]> {
  const query: DirectionsQuery = {
    profile: ctx.req.profile,
    coordinates,
    elevation: ctx.req.elevation,
    snapRadiiM: roles.map((r) => (r === "generated" ? GENERATION_RULES.generatedSnapRadiusM : GENERATION_RULES.userSnapRadiusM)),
    signal,
    ...(withExtras && plan.roundTrip ? { roundTrip: plan.roundTrip } : {}),
    ...(withExtras && plan.alternatives ? { alternatives: plan.alternatives } : {}),
  };
  try {
    return await ctx.provider.directions(query);
  } catch (e) {
    if (e && typeof e === "object") errorRoles.set(e, roles);
    throw e;
  }
}

/** Execute one plan (1 or 2 provider calls). */
async function executePlan(ctx: Ctx, plan: Plan, signal: AbortSignal): Promise<PlanOutput[]> {
  const first = await callProvider(ctx, plan.coordinates, plan.roles, plan, signal, true);
  if (!plan.routedReturn) return first.map((route) => ({ route, extraIssues: [] }));
  const outbound = first[0];
  if (!outbound) return [];
  const turnaround = outbound.geometry[outbound.geometry.length - 1]!;
  const backRoutes = await callProvider(ctx, [turnaround, ctx.req.start], ["generated", "start"], plan, signal, false);
  const back = backRoutes[0];
  if (!back) return [];
  const rules = { ...VALIDATION_RULES, ...(ctx.validationRules ?? {}) };
  const share = corridorShare(back.geometry, outbound.geometry, rules.returnCorridorM, ctx.frame);
  const extraIssues: ValidationIssue[] =
    share < rules.minReturnCorridorShare
      ? [{ code: "return_leg_diverges", severity: "error", message: "The legal return leg does not follow the outbound route.", value: share, threshold: rules.minReturnCorridorShare }]
      : [];
  return [{ route: joinLegs(outbound, back), extraIssues }];
}

/** Rejects when `signal` aborts or after `ms`, so a provider that never settles cannot hold a batch. */
function guard<T>(p: Promise<T>, signal: AbortSignal, ms: number): Promise<T> {
  p.catch(() => undefined); // observe late rejections
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ProviderUnavailableError("timeout")), ms);
    const onAbort = () => { clearTimeout(timer); reject(new AbortedError()); };
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => { clearTimeout(timer); signal.removeEventListener("abort", onAbort); resolve(v); },
      (e: unknown) => { clearTimeout(timer); signal.removeEventListener("abort", onAbort); reject(e); },
    );
  });
}

async function runPlans(ctx: Ctx, plans: Plan[]): Promise<Candidate[]> {
  const produced: Candidate[] = [];
  let i = 0;
  while (i < plans.length && remaining(ctx) > 0 && !ctx.breakerOpen) {
    if (ctx.signal?.aborted) throw new AbortedError();
    // Fill a batch up to `concurrency` plans without exceeding the remaining request budget.
    const batch: Plan[] = [];
    let cost = 0;
    while (i < plans.length && batch.length < ctx.concurrency && cost + planCost(plans[i]!) <= remaining(ctx)) {
      cost += planCost(plans[i]!);
      batch.push(plans[i]!);
      i += 1;
    }
    if (batch.length === 0) break; // next plan does not fit the budget
    ctx.used += cost;

    const batchController = new AbortController();
    const onOuterAbort = () => batchController.abort();
    ctx.signal?.addEventListener("abort", onOuterAbort, { once: true });
    let fatal: { error: RoutingError; roles: CoordRole[] } | null = null;

    const settled = await Promise.allSettled(
      batch.map(async (plan) => {
        try {
          return await guard(executePlan(ctx, plan, batchController.signal), batchController.signal, ctx.planDeadlineMs * planCost(plan));
        } catch (e) {
          const roles: CoordRole[] = (e !== null && typeof e === "object" ? errorRoles.get(e) : undefined) ?? plan.roles;
          if (!fatal && isFatalError(e, roles)) {
            fatal = { error: e as RoutingError, roles };
            batchController.abort(); // stop sibling requests immediately (e.g. on 429)
          }
          throw e;
        }
      }),
    );
    ctx.signal?.removeEventListener("abort", onOuterAbort);

    if (ctx.signal?.aborted) throw new AbortedError();
    if (fatal) {
      const { error: f, roles } = fatal as { error: RoutingError; roles: CoordRole[] };
      ctx.onEvent?.({ type: "fatal_provider_error", code: f.code });
      if (f instanceof OffNetworkError) {
        const role = roleOfOffNetwork(f, roles);
        throw new OffNetworkError(f.coordinateIndex, role === "start" || role === "end" || role === "waypoint" ? role : undefined);
      }
      throw f;
    }

    let anySuccess = false;
    let unavailable = 0;
    settled.forEach((s, k) => {
      const plan = batch[k]!;
      if (s.status === "fulfilled") {
        anySuccess = true;
        if (s.value.length === 0) bump(ctx.rejected, "provider_empty");
        for (const out of s.value) produced.push(buildCandidate(ctx, out, plan));
        ctx.onEvent?.({ type: "plan_done", strategy: plan.strategy, routes: s.value.length });
        return;
      }
      const e = s.reason as unknown;
      const err = e instanceof RoutingError ? e : new ProviderUnavailableError("bad_response"); // raw errors dropped
      ctx.providerErrors.push(err);
      ctx.onEvent?.({ type: "plan_failed", strategy: plan.strategy, code: err.code });
      if (err instanceof ProviderUnavailableError) {
        unavailable += 1;
        bump(ctx.rejected, "provider_unavailable");
      } else {
        bump(ctx.rejected, err instanceof OffNetworkError ? "provider_off_network_anchor" : "provider_no_route");
      }
    });
    // Circuit breaker, order-independent within a batch: any success resets it; otherwise
    // provider-down failures accumulate. Once open, no further work is scheduled, but candidates
    // already produced are kept (the caller decides whether that is enough).
    ctx.consecutiveProviderFailures = anySuccess ? 0 : ctx.consecutiveProviderFailures + unavailable;
    if (ctx.consecutiveProviderFailures >= GENERATION_RULES.maxConsecutiveProviderFailures) {
      ctx.breakerOpen = true;
      ctx.onEvent?.({ type: "breaker_open" });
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
function detourPlans(ctx: Ctx, required: LatLng[], roles: CoordRole[], targetM: number, mode: Pick<Plan, "mirror" | "routedReturn">): Plan[] {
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
    out.push({ coordinates: coords, roles: rs, strategy: "detour", ...mode, meta: {} });
    if (out.length >= GENERATION_RULES.detourMaxVariants) break;
  }
  return out;
}

/** legacy generateCandidateEndpoints (ring of endpoints), for the outbound leg of an out-and-back. */
const returnMode = (ctx: Ctx): Pick<Plan, "mirror" | "routedReturn"> =>
  GENERATION_RULES.routedReturnFamilies.includes(ctx.cfg.family) ? { mirror: false, routedReturn: true } : { mirror: true };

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
      ...returnMode(ctx),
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
        ...returnMode(ctx),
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

/** Cells in the request-wide shared frame (so all candidates are comparable). */
function cellsOf(ctx: Ctx, c: Candidate): Set<string> {
  c.cells ??= routeCells(c.geometry, undefined, undefined, ctx.frame);
  return c.cells;
}

function distinctValidCount(ctx: Ctx, threshold: number): number {
  const valid = ctx.candidates.filter(isValid);
  return pickDiverse(valid, ctx.req.alternatives, (c) => c.score, (a, b) => jaccard(cellsOf(ctx, a), cellsOf(ctx, b)), {
    targetDistanceM: ctx.req.targetDistanceM,
    duplicateThreshold: threshold,
  }).picked.length;
}

async function generateLoop(ctx: Ctx, dupThreshold: number): Promise<void> {
  const { req } = ctx;
  if (req.waypoints.length > 0) {
    const required = [req.start, ...req.waypoints, req.start];
    const roles: CoordRole[] = ["start", ...req.waypoints.map(() => "waypoint" as const), "start"];
    await runPlans(ctx, [{ coordinates: required, roles, strategy: "directions", mirror: false, meta: {} }, ...detourPlans(ctx, required, roles, req.targetDistanceM!, { mirror: false })]);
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
    await runPlans(ctx, [
      { coordinates: required, roles, strategy: "out_and_back", ...returnMode(ctx), meta: {} },
      ...detourPlans(ctx, required, roles, req.targetDistanceM! / 2, returnMode(ctx)),
    ]);
    return;
  }
  const perPlan = returnMode(ctx).routedReturn ? 2 : 1;
  const n = Math.min(GENERATION_RULES.outAndBackBearings, Math.max(1, Math.floor((remaining(ctx) - 2 * perPlan) / perPlan)));
  const first = await runPlans(ctx, outAndBackPlans(ctx, n));
  if (remaining(ctx) > 0) await runPlans(ctx, outAndBackRefinementPlans(ctx, first));
}

async function generatePointToPoint(ctx: Ctx): Promise<void> {
  const { req } = ctx;
  const end = req.end!;
  const required = [req.start, ...req.waypoints, end];
  const roles: CoordRole[] = ["start", ...req.waypoints.map(() => "waypoint" as const), "end"];
  const caps = ctx.provider.capabilities;
  // ORS checks its alternatives limit on the input legs (straight-line sum), not on a detour estimate.
  const inputLegsM = polylineLengthM(required);
  const alternatives =
    req.waypoints.length === 0 && caps.alternatives && inputLegsM <= caps.maxRoundTripM ? Math.min(req.alternatives, caps.maxAlternatives) : 1;
  const base = await runPlans(ctx, [{ coordinates: required, roles, strategy: "directions", mirror: false, ...(alternatives > 1 ? { alternatives } : {}), meta: {} }]);
  const target = req.targetDistanceM;
  if (target === null || remaining(ctx) <= 0) return;
  // Detour when the direct routes are too short, or when the base query produced nothing (non-fatal).
  const shortest = base.length > 0 ? Math.min(...base.map((c) => c.distanceM)) : null;
  if (shortest === null || shortest < target * (1 - req.tolerance)) {
    await runPlans(ctx, detourPlans(ctx, required, roles, target, { mirror: false }));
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
function intOption(name: string, v: number | undefined, def: number, min: number, max: number): number {
  if (v === undefined) return def;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new InvalidConfigError(name, `must be an integer between ${min} and ${max}`);
  return v;
}

export async function generateRoutes(request: RouteRequest | unknown, deps: GenerateDeps): Promise<GenerateRoutesResult> {
  // Execution options are validated BEFORE any provider is built or called.
  const maxRequests = intOption("maxRequests", deps.maxRequests, GENERATION_RULES.defaultMaxRequests, 1, 50);
  const concurrency = intOption("concurrency", deps.concurrency, GENERATION_RULES.defaultConcurrency, 1, 6);
  if (deps.timeoutMs !== undefined && !(typeof deps.timeoutMs === "number" && Number.isFinite(deps.timeoutMs) && deps.timeoutMs > 0)) {
    throw new InvalidConfigError("timeoutMs", "must be a positive finite number");
  }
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
    maxRequests,
    concurrency,
    planDeadlineMs: (deps.timeoutMs ?? 12_000) + GENERATION_RULES.planDeadlineMarginMs,
    used: 0,
    consecutiveProviderFailures: 0,
    breakerOpen: false,
    frame: { refLat: req.start.lat, refLng: req.start.lng },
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
  const { picked, duplicates, belowQuality } = pickDiverse(valid, req.alternatives, (c) => c.score, (a, b) => jaccard(cellsOf(ctx, a), cellsOf(ctx, b)), {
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
