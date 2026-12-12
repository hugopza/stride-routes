/**
 * openrouteservice (HeiGIT) adapter.
 *
 * Adapted from legacy src/lib/route-providers/OpenRouteServiceProvider.ts:
 * requestDirectionsWithCoordinates / requestCircularRoundTrip / requestCircularWaypointLoop
 * (request body: coordinates [lon,lat], elevation, extra_info, round_trip, alternative_routes,
 * avoid_features) and mapFeatureToCandidateRoute / toPolyline / getSurfaceProfile (response mapping).
 *
 * Changes:
 * - Host: api.openrouteservice.org was removed on 2026-11-24; default base is
 *   https://api.heigit.org/openrouteservice (configurable `baseUrl`).
 * - fetch, apiKey, baseUrl, timeout injected; no env/Expo import; key only in the Authorization
 *   header, never in errors or logs; no debug logging of coordinates.
 * - Per-request timeout + external AbortSignal.
 * - HTTP/ORS error codes mapped to typed errors (429 quota, 401/403 auth, 2010 off-network,
 *   2009 no route, 2004 limits, 5xx/network/timeout/bad JSON provider-down).
 * - Response validated: missing distance stays null (legacy turned it into 0).
 * - Profile -> ORS profile/options from profiles.ts (explicit mapping).
 */
import {
  AbortedError,
  NoRouteError,
  OffNetworkError,
  ProviderAuthError,
  ProviderUnavailableError,
  QuotaExceededError,
} from "../errors";
import { ROUTING_ATTRIBUTION } from "../attribution";
import { resolveProfile, type ProfileOverrides } from "../profiles";
import { classifyWayTypeCode, surfaceBreakdownFromSummary, wayCategoriesFromSummary, wayTypeBreakdownFromSummary } from "../surface";
import { polylineLengthM } from "../geo";
import { type WayTypeSpan, ROUTE_PROFILES, type GeoPoint, type ProviderRoute } from "../types";
import type { DirectionsQuery, FetchLike, ProviderCapabilities, RouteProvider } from "./RouteProvider";

export const ORS_DEFAULT_BASE_URL = "https://api.heigit.org/openrouteservice";
/** Retired 2026-11-24; kept only so tests can assert we never call it. */
export const ORS_RETIRED_HOST = "api.openrouteservice.org";
export const ORS_DEFAULT_TIMEOUT_MS = 12_000;
export const ORS_EXTRA_INFO = ["surface", "waytype", "waycategory"] as const;

/** Hosted API restrictions (giscience.github.io/openrouteservice/hosted-api-restrictions, 2026-12-10). */
export const ORS_HOSTED_LIMITS = {
  maxRoundTripOrAlternativesM: 100_000,
  maxAlternatives: 3,
  maxWaypoints: 50,
} as const;

export interface OpenRouteServiceOptions {
  apiKey: string;
  fetch?: FetchLike;
  baseUrl?: string;
  timeoutMs?: number;
  profiles?: ProfileOverrides;
  /** Clock for Retry-After / x-ratelimit-reset parsing (tests). */
  now?: () => number;
}

interface OrsFeature {
  geometry?: { coordinates?: unknown };
  properties?: {
    ascent?: unknown;
    descent?: unknown;
    summary?: { distance?: unknown; duration?: unknown };
    extras?: unknown;
  };
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Build the JSON body for one query (exported for mapping tests). */
export function buildOrsRequestBody(query: DirectionsQuery, profiles?: ProfileOverrides): Record<string, unknown> {
  const cfg = resolveProfile(query.profile, profiles);
  const options: Record<string, unknown> = {};
  if (cfg.ors.avoidFeatures.length > 0) options.avoid_features = [...cfg.ors.avoidFeatures];
  const weightings: Record<string, number> = {};
  const steep = cfg.ors.steepnessDifficulty?.[query.elevation];
  if (cfg.family === "bike" && steep !== undefined) weightings.steepness_difficulty = steep;
  if (cfg.family === "foot" && cfg.ors.footWeightings) {
    if (cfg.ors.footWeightings.green !== undefined) weightings.green = cfg.ors.footWeightings.green;
    if (cfg.ors.footWeightings.quiet !== undefined) weightings.quiet = cfg.ors.footWeightings.quiet;
  }
  if (Object.keys(weightings).length > 0) options.profile_params = { weightings };
  if (query.roundTrip) {
    options.round_trip = {
      length: Math.round(Math.min(query.roundTrip.lengthM, ORS_HOSTED_LIMITS.maxRoundTripOrAlternativesM)),
      points: query.roundTrip.points,
      seed: query.roundTrip.seed,
    };
  }
  const body: Record<string, unknown> = {
    coordinates: query.coordinates.map((p) => [p.lng, p.lat]),
    elevation: true,
    instructions: false,
    extra_info: [...ORS_EXTRA_INFO],
    options,
  };
  // ORS forwards `radiuses` only for linear routing, not for native round trips: there snapping is
  // provider-controlled and the engine enforces the start gap on the returned geometry instead.
  if (!query.roundTrip && query.snapRadiiM && query.snapRadiiM.length === query.coordinates.length) body.radiuses = [...query.snapRadiiM];
  const alts = Math.min(query.alternatives ?? 1, ORS_HOSTED_LIMITS.maxAlternatives);
  if (alts > 1 && query.coordinates.length === 2 && !query.roundTrip) {
    body.alternative_routes = { target_count: alts, share_factor: 0.6, weight_factor: 1.4 };
  }
  return body;
}

/** Retry delay from `Retry-After` (seconds or HTTP-date) or `x-ratelimit-reset` (epoch seconds). */
export function parseRetryAfterS(headers: { get(name: string): string | null }, nowMs: number): number | null {
  const ra = headers.get("retry-after")?.trim();
  if (ra) {
    if (/^\d+$/.test(ra)) return Number(ra);
    const t = Date.parse(ra);
    if (Number.isFinite(t)) return Math.max(0, Math.ceil((t - nowMs) / 1000));
  }
  const reset = headers.get("x-ratelimit-reset")?.trim();
  if (reset && /^\d+$/.test(reset)) {
    const s = Number(reset) - Math.floor(nowMs / 1000);
    if (s >= 0 && s <= 48 * 3600) return s;
  }
  return null;
}

const NO_HEADERS = { get: () => null };

/**
 * Map an HTTP error response to a typed error. Upstream text is inspected but NEVER copied into
 * the error (it can contain coordinates); only status / numeric ORS code / coordinate index survive.
 *
 * ORS: 429 = per-minute rate limit; 403 with "quota" = daily quota exhausted (ORS quota FAQ);
 * other 401/403 = credentials.
 */
export function mapOrsError(
  status: number,
  bodyText: string,
  headers: { get(name: string): string | null } = NO_HEADERS,
  nowMs: number = Date.now(),
): Error {
  let code: number | null = null;
  let message = "";
  try {
    const parsed = JSON.parse(bodyText) as { error?: unknown; message?: unknown };
    if (typeof parsed.error === "string") message = parsed.error;
    else if (parsed.error && typeof parsed.error === "object") {
      const e = parsed.error as { code?: unknown; message?: unknown };
      code = num(e.code);
      message = typeof e.message === "string" ? e.message : "";
    } else if (typeof parsed.message === "string") message = parsed.message;
  } catch {
    message = bodyText.slice(0, 200);
  }
  const quotaText = /quota/i.test(message);
  if (status === 429) return new QuotaExceededError(quotaText ? "daily_quota" : "rate_limit", parseRetryAfterS(headers, nowMs));
  if (status === 403 && quotaText) return new QuotaExceededError("daily_quota", parseRetryAfterS(headers, nowMs));
  if (status === 401 || status === 403) return new ProviderAuthError(status);
  if (code === 2010) {
    const m = /coordinate\s+(\d+)/i.exec(message);
    return new OffNetworkError(m ? Number(m[1]) : null);
  }
  if (code === 2009) return new NoRouteError("not_found", code, status);
  if (code === 2004) return new NoRouteError("limit_exceeded", code, status);
  if (status >= 500) return new ProviderUnavailableError("http_5xx", status);
  if (status === 404) return new NoRouteError("not_found", code, status);
  return new NoRouteError("rejected", code, status);
}

/** Max vertices accepted per feature (bounded work downstream). */
export const ORS_MAX_GEOMETRY_POINTS = 50_000;

function parseGeometry(raw: unknown): GeoPoint[] | null {
  if (!Array.isArray(raw) || raw.length > ORS_MAX_GEOMETRY_POINTS) return null;
  const out: GeoPoint[] = [];
  for (const c of raw) {
    if (!Array.isArray(c) || c.length < 2) return null;
    const lng = num(c[0]);
    const lat = num(c[1]);
    if (lng === null || lat === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    const ele = num(c[2]);
    out.push(ele === null ? { lat, lng } : { lat, lng, ele });
  }
  return out;
}

function safeExtra<T>(fn: () => T): T | null {
  try {
    return fn();
  } catch {
    return null; // malformed optional extra -> treated as missing
  }
}

/** `values` of the waytype extra: [from vertex, to vertex, code]. Null when absent or malformed. */
function wayTypeSpans(extra: unknown, vertexCount: number): WayTypeSpan[] | null {
  const values = extra && typeof extra === "object" ? (extra as { values?: unknown }).values : undefined;
  if (!Array.isArray(values)) return null;
  const out: WayTypeSpan[] = [];
  for (const v of values) {
    if (!Array.isArray(v) || !Number.isInteger(v[0]) || !Number.isInteger(v[1]) || v[0] < 0 || v[1] < v[0] || v[1] >= vertexCount) return null;
    out.push({ from: v[0], to: v[1], type: classifyWayTypeCode(v[2]) });
  }
  return out;
}

/**
 * Map an ORS GeoJSON FeatureCollection to ProviderRoutes. Malformed optional extras are treated as
 * missing (geometry is kept). If features were supplied but none has usable geometry, or the
 * envelope is malformed, throws ProviderUnavailableError("bad_response").
 */
export function parseOrsResponse(data: unknown): ProviderRoute[] {
  if (!data || typeof data !== "object" || !Array.isArray((data as { features?: unknown }).features)) {
    throw new ProviderUnavailableError("bad_response");
  }
  const features = (data as { features: unknown[] }).features;
  const routes: ProviderRoute[] = [];
  for (const raw of features) {
    if (!raw || typeof raw !== "object") continue;
    const f = raw as OrsFeature;
    const geometry = parseGeometry(f.geometry?.coordinates);
    if (!geometry || geometry.length < 2) continue;
    const props = f.properties && typeof f.properties === "object" ? f.properties : {};
    const summary = props.summary && typeof props.summary === "object" ? props.summary : {};
    const distanceM = num(summary.distance);
    const lengthForExtras = distanceM !== null && distanceM > 0 ? distanceM : polylineLengthM(geometry);
    const extras = (props.extras && typeof props.extras === "object" ? props.extras : {}) as Record<string, unknown>;
    const summ = (k: string): unknown => {
      const e = extras[k];
      return e && typeof e === "object" ? (e as { summary?: unknown }).summary : undefined;
    };
    const surface = safeExtra(() => surfaceBreakdownFromSummary(summ("surface"), lengthForExtras));
    const wayTypes = safeExtra(() => wayTypeBreakdownFromSummary(summ("waytype") ?? summ("waytypes"), lengthForExtras));
    const wayCategories = safeExtra(() => wayCategoriesFromSummary(summ("waycategory") ?? summ("waycategories"), lengthForExtras));
    const coverage = (b: Record<string, number> | null) => (b ? 1 - (b.unknown ?? 0) / lengthForExtras : 0);
    const routed = Math.max(coverage(surface), coverage(wayTypes)) >= 0.5 || (wayCategories?.classifiedM ?? 0) >= 0.5 * lengthForExtras;
    routes.push({
      geometry,
      distanceM,
      durationS: num(summary.duration),
      ascentM: num(props.ascent),
      descentM: num(props.descent),
      surface,
      wayTypes,
      wayCategories,
      wayTypeSpans: safeExtra(() => wayTypeSpans(extras.waytype ?? extras.waytypes, geometry.length)),
      networkEvidence: routed ? "routed" : "unknown",
    });
  }
  if (features.length > 0 && routes.length === 0) throw new ProviderUnavailableError("bad_response");
  return routes;
}

export class OpenRouteServiceProvider implements RouteProvider {
  readonly name = "openrouteservice";
  readonly attribution = ROUTING_ATTRIBUTION;
  readonly capabilities: ProviderCapabilities = {
    roundTrip: true,
    alternatives: true,
    maxAlternatives: ORS_HOSTED_LIMITS.maxAlternatives,
    maxRoundTripM: ORS_HOSTED_LIMITS.maxRoundTripOrAlternativesM,
    maxCoordinates: ORS_HOSTED_LIMITS.maxWaypoints,
    profiles: ROUTE_PROFILES,
  };

  readonly #apiKey: string;
  readonly #fetch: FetchLike;
  readonly #baseUrl: string;
  readonly #timeoutMs: number;
  readonly #profiles: ProfileOverrides | undefined;
  readonly #now: () => number;

  constructor(opts: OpenRouteServiceOptions) {
    if (!opts.apiKey || typeof opts.apiKey !== "string") throw new ProviderAuthError(null);
    const f = opts.fetch ?? (globalThis.fetch as unknown as FetchLike | undefined);
    if (!f) throw new Error("No fetch implementation available; inject one via options.fetch.");
    this.#apiKey = opts.apiKey;
    this.#fetch = f;
    this.#baseUrl = (opts.baseUrl ?? ORS_DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.#timeoutMs = opts.timeoutMs ?? ORS_DEFAULT_TIMEOUT_MS;
    this.#profiles = opts.profiles;
    this.#now = opts.now ?? Date.now;
  }

  endpointFor(profile: DirectionsQuery["profile"]): string {
    return `${this.#baseUrl}/v2/directions/${resolveProfile(profile, this.#profiles).ors.profile}/geojson`;
  }

  async directions(query: DirectionsQuery): Promise<ProviderRoute[]> {
    if (query.signal?.aborted) throw new AbortedError();
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    // The deadline settles the exposed promise even if the injected transport ignores its signal.
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new ProviderUnavailableError("timeout"));
      }, this.#timeoutMs);
      onAbort = () => {
        controller.abort();
        reject(new AbortedError());
      };
      query.signal?.addEventListener("abort", onAbort, { once: true });
    });
    deadline.catch(() => undefined);

    const work = (async () => {
      let res: Awaited<ReturnType<FetchLike>>;
      try {
        res = await this.#fetch(this.endpointFor(query.profile), {
          method: "POST",
          headers: {
            Authorization: this.#apiKey,
            "Content-Type": "application/json; charset=utf-8",
            Accept: "application/geo+json, application/json",
          },
          body: JSON.stringify(buildOrsRequestBody(query, this.#profiles)),
          signal: controller.signal,
        });
      } catch {
        // Raw transport errors are dropped: they may echo URL, headers or body.
        throw new ProviderUnavailableError("network");
      }
      let text: string;
      try {
        text = await res.text();
      } catch {
        throw new ProviderUnavailableError("network", res.status);
      }
      if (!res.ok) throw mapOrsError(res.status, text, res.headers, this.#now());
      let data: unknown;
      try {
        data = JSON.parse(text);
      } catch {
        throw new ProviderUnavailableError("bad_response", res.status);
      }
      return parseOrsResponse(data);
    })();
    work.catch(() => undefined); // observe late rejections after the deadline won

    try {
      return await Promise.race([work, deadline]);
    } finally {
      clearTimeout(timer);
      if (onAbort) query.signal?.removeEventListener("abort", onAbort);
    }
  }
}
