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
import { surfaceBreakdownFromSummary, wayCategoriesFromSummary, wayTypeBreakdownFromSummary, type OrsExtraSummaryItem } from "../surface";
import { polylineLengthM } from "../geo";
import { ROUTE_PROFILES, type GeoPoint, type ProviderRoute } from "../types";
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
}

interface OrsFeature {
  geometry?: { coordinates?: unknown };
  properties?: {
    ascent?: unknown;
    descent?: unknown;
    summary?: { distance?: unknown; duration?: unknown };
    extras?: Record<string, { summary?: OrsExtraSummaryItem[] } | undefined>;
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
  if (query.snapRadiiM && query.snapRadiiM.length === query.coordinates.length) body.radiuses = [...query.snapRadiiM];
  const alts = Math.min(query.alternatives ?? 1, ORS_HOSTED_LIMITS.maxAlternatives);
  if (alts > 1 && query.coordinates.length === 2 && !query.roundTrip) {
    body.alternative_routes = { target_count: alts, share_factor: 0.6, weight_factor: 1.4 };
  }
  return body;
}

/** Map an HTTP error response to a typed error. */
export function mapOrsError(status: number, bodyText: string, retryAfter: string | null): Error {
  let code: number | null = null;
  let message = "";
  try {
    const parsed = JSON.parse(bodyText) as { error?: unknown };
    if (typeof parsed.error === "string") message = parsed.error;
    else if (parsed.error && typeof parsed.error === "object") {
      const e = parsed.error as { code?: unknown; message?: unknown };
      code = num(e.code);
      message = typeof e.message === "string" ? e.message : "";
    }
  } catch {
    message = bodyText.slice(0, 200);
  }
  if (status === 429) {
    const kind = /quota/i.test(message) ? "daily_quota" : /rate/i.test(message) ? "rate_limit" : "unknown";
    const ra = retryAfter !== null && /^\d+$/.test(retryAfter.trim()) ? Number(retryAfter.trim()) : null;
    return new QuotaExceededError(kind, ra);
  }
  if (status === 401 || status === 403) return new ProviderAuthError(status);
  if (code === 2010) {
    const m = /coordinate\s+(\d+)/i.exec(message);
    return new OffNetworkError(m ? Number(m[1]) : null);
  }
  if (code === 2009) return new NoRouteError("not_found");
  if (code === 2004) return new NoRouteError("limit_exceeded");
  if (status >= 500) return new ProviderUnavailableError("http_5xx", status);
  if (status === 404) return new NoRouteError("not_found");
  // Other 4xx = our request was rejected (parameter issue). Never echo provider text containing coordinates.
  return new NoRouteError("rejected", code !== null ? `ORS error ${code}` : `HTTP ${status}`);
}

function parseGeometry(raw: unknown): GeoPoint[] | null {
  if (!Array.isArray(raw)) return null;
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

/** Map an ORS GeoJSON FeatureCollection to ProviderRoutes. Throws ProviderUnavailableError on malformed data. */
export function parseOrsResponse(data: unknown): ProviderRoute[] {
  if (!data || typeof data !== "object" || !Array.isArray((data as { features?: unknown }).features)) {
    throw new ProviderUnavailableError("bad_response");
  }
  const routes: ProviderRoute[] = [];
  for (const f of (data as { features: OrsFeature[] }).features) {
    const geometry = parseGeometry(f?.geometry?.coordinates);
    if (!geometry || geometry.length < 2) continue; // unusable feature; validation would reject it anyway
    const props = f.properties ?? {};
    const distanceM = num(props.summary?.distance);
    // Extras are proportioned on the provider distance when present, else on measured length.
    const lengthForExtras = distanceM ?? polylineLengthM(geometry);
    const extras = props.extras ?? {};
    routes.push({
      geometry,
      distanceM,
      durationS: num(props.summary?.duration),
      ascentM: num(props.ascent),
      descentM: num(props.descent),
      surface: surfaceBreakdownFromSummary(extras.surface?.summary, lengthForExtras),
      wayTypes: wayTypeBreakdownFromSummary((extras.waytype ?? extras.waytypes)?.summary, lengthForExtras),
      wayCategories: wayCategoriesFromSummary((extras.waycategory ?? extras.waycategories)?.summary, lengthForExtras),
    });
  }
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

  constructor(opts: OpenRouteServiceOptions) {
    if (!opts.apiKey || typeof opts.apiKey !== "string") throw new ProviderAuthError(null);
    const f = opts.fetch ?? (globalThis.fetch as unknown as FetchLike | undefined);
    if (!f) throw new Error("No fetch implementation available; inject one via options.fetch.");
    this.#apiKey = opts.apiKey;
    this.#fetch = f;
    this.#baseUrl = (opts.baseUrl ?? ORS_DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.#timeoutMs = opts.timeoutMs ?? ORS_DEFAULT_TIMEOUT_MS;
    this.#profiles = opts.profiles;
  }

  endpointFor(profile: DirectionsQuery["profile"]): string {
    return `${this.#baseUrl}/v2/directions/${resolveProfile(profile, this.#profiles).ors.profile}/geojson`;
  }

  async directions(query: DirectionsQuery): Promise<ProviderRoute[]> {
    if (query.signal?.aborted) throw new AbortedError();
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, this.#timeoutMs);
    const onAbort = () => controller.abort();
    query.signal?.addEventListener("abort", onAbort, { once: true });

    try {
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
      } catch (cause) {
        if (timedOut) throw new ProviderUnavailableError("timeout", undefined, cause);
        if (query.signal?.aborted) throw new AbortedError();
        throw new ProviderUnavailableError("network", undefined, cause);
      }
      let text: string;
      try {
        text = await res.text();
      } catch (cause) {
        if (timedOut) throw new ProviderUnavailableError("timeout", undefined, cause);
        if (query.signal?.aborted) throw new AbortedError();
        throw new ProviderUnavailableError("network", res.status, cause);
      }
      if (!res.ok) throw mapOrsError(res.status, text, res.headers.get("retry-after"));
      let data: unknown;
      try {
        data = JSON.parse(text);
      } catch (cause) {
        throw new ProviderUnavailableError("bad_response", res.status, cause);
      }
      return parseOrsResponse(data);
    } finally {
      clearTimeout(timer);
      query.signal?.removeEventListener("abort", onAbort);
    }
  }
}
