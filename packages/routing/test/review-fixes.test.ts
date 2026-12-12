/**
 * Regression tests for docs/reviews/routing-review-codex.md findings (H1-H3, M1-M12, L1).
 * Synthetic data only.
 */
import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { generateRoutes } from "../src/generate";
import {
  InvalidConfigError,
  NoValidRouteError,
  ProviderUnavailableError,
  QuotaExceededError,
  ProviderAuthError,
  RoutingError,
} from "../src/errors";
import { bearingDeg, haversineM, midpoint, offsetPoint, polylineLengthM, resample } from "../src/geo";
import { routeToGpx } from "../src/gpx";
import { DEFAULT_PROFILES } from "../src/profiles";
import { buildOrsRequestBody, mapOrsError, OpenRouteServiceProvider, parseOrsResponse, parseRetryAfterS } from "../src/providers/OpenRouteServiceProvider";
import type { RouteProvider } from "../src/providers/RouteProvider";
import type { GeoPoint, LatLng } from "../src/types";
import {
  findDuplicateAlternatives,
  firstMissedWaypoint,
  loopCompactness,
  routeCells,
  validateRoute,
  validateRouteDetailed,
  type ValidationContext,
} from "../src/validation";
import { circleLoop, defaultExtras, fakeOrs, fc, mockFetch, orsError, orsFeature, ORIGIN, staircase, through } from "./fixtures";

const KEY = "sk-SYNTHETIC-SECRET-123";
const SECRET_COORD = "47.123456,8.654321";

const errCodes = (issues: { code: string; severity: string }[]) => issues.filter((i) => i.severity === "error").map((i) => i.code);
const baseRoute = (geometry: GeoPoint[], over: Partial<{ wayTypes: unknown; wayCategories: unknown; networkEvidence: "routed" | "unknown" }> = {}) => ({
  geometry,
  distanceM: polylineLengthM(geometry),
  providerDistanceM: null,
  wayTypes: (over.wayTypes ?? null) as never,
  wayCategories: (over.wayCategories ?? null) as never,
  networkEvidence: over.networkEvidence ?? "unknown",
});
const vctx = (over: Partial<ValidationContext> = {}): ValidationContext => ({
  shape: "loop",
  profile: DEFAULT_PROFILES.run_urban,
  start: ORIGIN,
  end: null,
  targetDistanceM: null,
  tolerance: 0.1,
  ...over,
});

function deepStrings(e: unknown): string {
  // Everything a server log could print: inspect (incl. cause chain), JSON, message, stack.
  const parts = [inspect(e, { depth: 10, showHidden: true }), String(e)];
  if (e instanceof Error) parts.push(e.stack ?? "", JSON.stringify(e), JSON.stringify((e as RoutingError).toJSON?.() ?? {}));
  return parts.join("\n");
}

// ---------------------------------------------------------------------------
describe("H1 out-and-back return leg is routed for bikes", () => {
  it("bike: second provider call routes turnaround -> start; durations come from both legs", async () => {
    const { fetch, calls } = mockFetch((body) => {
      const coords = (body.coordinates as number[][]).map(([lng, lat]) => ({ lat: lat!, lng: lng! }));
      const g = through(coords);
      const len = polylineLengthM(g);
      // Outbound duration 1000 s, return 1300 s (direction-dependent).
      const isReturn = haversineM(coords[1]!, ORIGIN) < 1;
      return { status: 200, json: fc(orsFeature(g, { ...defaultExtras(len), duration: isReturn ? 1300 : 1000, ascent: isReturn ? 5 : 40, descent: isReturn ? 40 : 5 })) };
    });
    const res = await generateRoutes(
      { profile: "bike_road", shape: "out_and_back", start: ORIGIN, targetDistanceM: 20_000, alternatives: 1, tolerance: 0.2 },
      { fetch, apiKey: KEY },
    );
    expect(calls.length % 2).toBe(0); // calls come in pairs (outbound + routed return)
    const returns = calls.filter((c) => {
      const co = c.body.coordinates as number[][];
      return co[1]![0] === ORIGIN.lng && co[1]![1] === ORIGIN.lat;
    });
    expect(returns.length).toBe(calls.length / 2);
    const r = res.routes[0]!;
    expect(r.summary.providerDurationS).toBe(2300);
    // No elevation in this geometry: the provider total is a noisy raw sum and is ignored.
    expect(r.summary.ascentM).toBeNull();
    expect(res.providerRequests).toBe(calls.length);
  });

  it("bike: a blocked return leg (no route back) discards the candidate", async () => {
    const { fetch } = mockFetch((body, n) => {
      const coords = (body.coordinates as number[][]).map(([lng, lat]) => ({ lat: lat!, lng: lng! }));
      if (haversineM(coords[1]!, ORIGIN) < 1) return orsError(404, 2009, "Route could not be found");
      return fakeOrs()(body, n);
    });
    const err = await generateRoutes({ profile: "bike_road", shape: "out_and_back", start: ORIGIN, targetDistanceM: 20_000 }, { fetch, apiKey: KEY }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RoutingError);
    expect((err as RoutingError).code).toBe("no_route");
  });

  it("bike: a return leg that does not follow the outbound corridor is rejected", async () => {
    const { fetch } = mockFetch((body) => {
      const coords = (body.coordinates as number[][]).map(([lng, lat]) => ({ lat: lat!, lng: lng! }));
      const isReturn = haversineM(coords[1]!, ORIGIN) < 1;
      // Return goes around a far detour (completely different corridor).
      // Return swings 3 km sideways from the outbound line.
      const side = offsetPoint(midpoint(coords[0]!, coords[1]!), 3000, bearingDeg(coords[0]!, coords[1]!) + 90);
      const g = isReturn ? through([coords[0]!, side, coords[1]!]) : through(coords);
      return { status: 200, json: fc(orsFeature(g, defaultExtras(polylineLengthM(g)))) };
    });
    const err = (await generateRoutes(
      { profile: "bike_road", shape: "out_and_back", start: ORIGIN, targetDistanceM: 20_000, tolerance: 0.5 },
      { fetch, apiKey: KEY },
    ).catch((e: unknown) => e)) as NoValidRouteError;
    expect(err).toBeInstanceOf(NoValidRouteError);
    expect(err.details?.candidateErrors).toMatchObject({ return_leg_diverges: expect.any(Number) });
  });

  it("foot: reversal is kept (ORS foot ignores one-way), one call per candidate", async () => {
    const { fetch, calls } = mockFetch(fakeOrs());
    await generateRoutes({ profile: "run_urban", shape: "out_and_back", start: ORIGIN, targetDistanceM: 8_000, alternatives: 1, tolerance: 0.2 }, { fetch, apiKey: KEY });
    expect(calls.every((c) => haversineM({ lat: (c.body.coordinates as number[][])[1]![1]!, lng: (c.body.coordinates as number[][])[1]![0]! }, ORIGIN) > 1)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe("H2 errors never expose credentials, coordinates or raw causes", () => {
  it("transport error containing a token and coordinates is dropped (no cause, not in inspect/JSON)", async () => {
    const p = new OpenRouteServiceProvider({
      apiKey: KEY,
      fetch: async (url, init) => {
        throw new Error(`connect failed ${url} Authorization=${init.headers.Authorization} body=${init.body} at ${SECRET_COORD}`);
      },
    });
    const err = await p.directions({ profile: "run_urban", coordinates: [{ lat: 47.123456, lng: 8.654321 }, ORIGIN], elevation: "any" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderUnavailableError);
    expect((err as Error).cause).toBeUndefined();
    const dump = deepStrings(err);
    expect(dump).not.toContain(KEY);
    expect(dump).not.toContain("47.123456");
    expect(dump).not.toContain("api.heigit.org");
  });

  it("upstream error bodies are never copied into errors (only status / code / index)", async () => {
    const bodies = [
      orsError(404, 2010, `Could not find routable point within a radius of 350.0 meters of specified coordinate 0: 8.654321 47.123456. key=${KEY}`),
      orsError(400, 2003, `Parameter 'x' has incorrect value ${SECRET_COORD} ${KEY}`),
      orsError(500, null, `stack trace ${KEY} ${SECRET_COORD}`),
      { status: 200, text: `<html>${KEY} ${SECRET_COORD}` },
      orsError(403, null, `bad key ${KEY}`),
    ];
    for (const b of bodies) {
      const { fetch } = mockFetch(() => b);
      const e = await new OpenRouteServiceProvider({ apiKey: KEY, fetch }).directions({ profile: "run_urban", coordinates: [ORIGIN, ORIGIN], elevation: "any" }).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(RoutingError);
      const dump = deepStrings(e);
      expect(dump).not.toContain(KEY);
      expect(dump).not.toContain("47.123456");
      expect((e as Error).cause).toBeUndefined();
    }
  });

  it("a raw non-RoutingError thrown by an injected provider is replaced, not wrapped", async () => {
    const provider: RouteProvider = {
      name: "x",
      attribution: "x",
      capabilities: { roundTrip: true, alternatives: false, maxAlternatives: 1, maxRoundTripM: 100_000, maxCoordinates: 50, profiles: ["run_urban"] },
      directions: async () => { throw new Error(`boom ${KEY} ${SECRET_COORD}`); },
    };
    const err = await generateRoutes({ profile: "run_urban", shape: "loop", start: ORIGIN, targetDistanceM: 5000 }, { provider }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderUnavailableError);
    expect(deepStrings(err)).not.toContain(KEY);
  });
});

// ---------------------------------------------------------------------------
describe("H3 required waypoints and start displacement are enforced", () => {
  it("firstMissedWaypoint checks order and distance", () => {
    const a = ORIGIN;
    const w1 = offsetPoint(ORIGIN, 1000, 90);
    const w2 = offsetPoint(ORIGIN, 2000, 90);
    const g = through([a, w1, w2]);
    expect(firstMissedWaypoint(g, [w1, w2], 50)).toBe(-1);
    expect(firstMissedWaypoint(g, [w2, w1], 50)).toBe(1); // wrong order
    expect(firstMissedWaypoint(g, [offsetPoint(ORIGIN, 1500, 0)], 400)).toBe(0); // 1.5 km off the route
  });

  it("point-to-point with a waypoint: a route that skips it is rejected", async () => {
    const end = offsetPoint(ORIGIN, 3000, 90);
    const wp = offsetPoint(ORIGIN, 2000, 0);
    const { fetch } = mockFetch(() => ({ status: 200, json: fc(orsFeature(through([ORIGIN, end]), defaultExtras(3000))) }));
    const err = (await generateRoutes(
      { profile: "walk_urban", shape: "point_to_point", start: ORIGIN, end, waypoints: [wp] },
      { fetch, apiKey: KEY },
    ).catch((e: unknown) => e)) as NoValidRouteError;
    expect(err).toBeInstanceOf(NoValidRouteError);
    expect(err.details?.candidateErrors).toMatchObject({ waypoint_missed: 1 });
  });

  it("a route starting far (100 km) from the chosen start is a hard failure", async () => {
    const far = offsetPoint(ORIGIN, 100_000, 0);
    const end = offsetPoint(ORIGIN, 3000, 90);
    const { fetch } = mockFetch(() => ({ status: 200, json: fc(orsFeature(through([far, offsetPoint(far, 3000, 180), end]).slice(0), defaultExtras(3000))) }));
    const err = (await generateRoutes({ profile: "walk_urban", shape: "point_to_point", start: ORIGIN, end }, { fetch, apiKey: KEY }).catch((e: unknown) => e)) as NoValidRouteError;
    expect(err).toBeInstanceOf(NoValidRouteError);
    expect(err.details?.candidateErrors).toMatchObject({ start_too_far: 1 });
  });

  it("validation: start gap > 500 m is an error, 250-500 m a warning", () => {
    const g600 = circleLoop(offsetPoint(ORIGIN, 600, 180), 5000);
    expect(errCodes(validateRoute(baseRoute(g600), vctx()))).toEqual(["start_too_far"]);
    const g300 = circleLoop(offsetPoint(ORIGIN, 300, 180), 5000);
    expect(errCodes(validateRoute(baseRoute(g300), vctx()))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
describe("M1 quota classification", () => {
  it("403 + 'Quota exceeded' is a daily quota (retryable 429), plain 403 is auth", () => {
    const q = mapOrsError(403, JSON.stringify({ error: "Quota exceeded" })) as QuotaExceededError;
    expect(q).toBeInstanceOf(QuotaExceededError);
    expect(q.kind).toBe("daily_quota");
    expect(q.retryable).toBe(true);
    expect(mapOrsError(403, JSON.stringify({ error: "Access to this API has been disallowed" }))).toBeInstanceOf(ProviderAuthError);
  });
  it("429 is the minute rate limit; retry from Retry-After or x-ratelimit-reset", () => {
    const now = 1_800_000_000_000;
    const r = mapOrsError(429, "{}", { get: (n) => (n === "x-ratelimit-reset" ? String(now / 1000 + 42) : null) }, now) as QuotaExceededError;
    expect(r.kind).toBe("rate_limit");
    expect(r.retryAfterS).toBe(42);
    expect(parseRetryAfterS({ get: (n) => (n === "retry-after" ? new Date(now + 30_000).toUTCString() : null) }, now)).toBe(30);
    expect(parseRetryAfterS({ get: () => "garbage" }, now)).toBeNull();
  });
});

describe("M2 round-trip snapping is provider-controlled", () => {
  it("no radiuses sent for round trips; a round trip starting 2 km away is rejected", async () => {
    expect(buildOrsRequestBody({ profile: "run_urban", coordinates: [ORIGIN], elevation: "any", roundTrip: { lengthM: 5000, points: 3, seed: 1 }, snapRadiiM: [350] }).radiuses).toBeUndefined();
    const { fetch } = mockFetch((body) => {
      const len = (body.options as { round_trip?: { length: number } }).round_trip?.length ?? 5000;
      return { status: 200, json: fc(orsFeature(circleLoop(offsetPoint(ORIGIN, 2000, 0), len), defaultExtras(len))) };
    });
    const err = (await generateRoutes({ profile: "run_urban", shape: "loop", start: ORIGIN, targetDistanceM: 5000 }, { fetch, apiKey: KEY }).catch((e: unknown) => e)) as NoValidRouteError;
    expect(err).toBeInstanceOf(NoValidRouteError);
    expect(err.details?.dominant).toBe("start_too_far");
  });
});

describe("M3 straightness uses provider evidence", () => {
  it("a routed 500 m straight outbound leg mirrored for a 1 km out-and-back is accepted with a warning", () => {
    const out = [0, 100, 200, 300, 400, 500].map((d) => offsetPoint(ORIGIN, d, 45));
    const g = [...out, ...out.slice(0, -1).reverse()];
    const routed = validateRoute(baseRoute(g, { networkEvidence: "routed" }), vctx({ shape: "out_and_back", targetDistanceM: 1000 }));
    expect(errCodes(routed)).toEqual([]);
    expect(routed.map((i) => i.code)).toContain("straight_line_only");
    const unknown = validateRoute(baseRoute(g), vctx({ shape: "out_and_back", targetDistanceM: 1000 }));
    expect(errCodes(unknown)).toContain("straight_line_only");
  });
  it("ORS responses with extras are marked routed; without extras unknown", () => {
    const g = staircase(ORIGIN, offsetPoint(ORIGIN, 2000, 45));
    expect(parseOrsResponse(fc(orsFeature(g, defaultExtras(polylineLengthM(g)))))[0]!.networkEvidence).toBe("routed");
    expect(parseOrsResponse(fc(orsFeature(g)))[0]!.networkEvidence).toBe("unknown");
  });
});

describe("M4 deadlines settle even when transports ignore signals", () => {
  const ignoringFetch = (delayMs: number, bodyDelayMs = 0) => async () => {
    await new Promise((r) => setTimeout(r, delayMs));
    const g = circleLoop(ORIGIN, 3000);
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      text: async () => {
        await new Promise((r) => setTimeout(r, bodyDelayMs));
        return JSON.stringify(fc(orsFeature(g)));
      },
    };
  };
  it("late success after the timeout during fetch is NOT returned", async () => {
    const p = new OpenRouteServiceProvider({ apiKey: KEY, fetch: ignoringFetch(40), timeoutMs: 10 });
    const e = (await p.directions({ profile: "run_urban", coordinates: [ORIGIN, ORIGIN], elevation: "any" }).catch((x: unknown) => x)) as ProviderUnavailableError;
    expect(e).toBeInstanceOf(ProviderUnavailableError);
    expect(e.reason).toBe("timeout");
  });
  it("timeout during the response-body read", async () => {
    const p = new OpenRouteServiceProvider({ apiKey: KEY, fetch: ignoringFetch(0, 60), timeoutMs: 15 });
    const e = (await p.directions({ profile: "run_urban", coordinates: [ORIGIN, ORIGIN], elevation: "any" }).catch((x: unknown) => x)) as ProviderUnavailableError;
    expect(e.reason).toBe("timeout");
  });
  it("an injected provider that never settles cannot hold the batch forever", async () => {
    const provider: RouteProvider = {
      name: "hang",
      attribution: "x",
      capabilities: { roundTrip: true, alternatives: false, maxAlternatives: 1, maxRoundTripM: 100_000, maxCoordinates: 50, profiles: ["run_urban"] },
      directions: () => new Promise(() => undefined),
    };
    const t0 = Date.now();
    const err = await generateRoutes({ profile: "run_urban", shape: "loop", start: ORIGIN, targetDistanceM: 5000 }, { provider, timeoutMs: 10, concurrency: 3 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderUnavailableError);
    expect(Date.now() - t0).toBeLessThan(5_000);
  }, 10_000);
});

describe("M5 circuit breaker keeps validated candidates", () => {
  it("[success, 503, 503] returns the successful route and stops scheduling", async () => {
    const ok = fakeOrs();
    const { fetch, calls } = mockFetch((body, n) => (n === 1 ? ok(body, n) : orsError(503, null, "down")));
    const res = await generateRoutes({ profile: "run_urban", shape: "loop", start: ORIGIN, targetDistanceM: 10_000, alternatives: 3 }, { fetch, apiKey: KEY, concurrency: 1 });
    expect(res.routes).toHaveLength(1);
    expect(calls).toHaveLength(3);
    expect(res.rejected.provider_unavailable).toBe(2);
  });
  it("[503, 503, ...] with no success throws provider_unavailable after 2 calls", async () => {
    const { fetch, calls } = mockFetch(() => orsError(503, null, "down"));
    await expect(generateRoutes({ profile: "run_urban", shape: "loop", start: ORIGIN, targetDistanceM: 10_000 }, { fetch, apiKey: KEY, concurrency: 1 })).rejects.toBeInstanceOf(
      ProviderUnavailableError,
    );
    expect(calls).toHaveLength(2);
  });
});

describe("M6 dateline and shared frame", () => {
  it("a small square across the dateline keeps compactness ≈ 0.785", () => {
    const sq: LatLng[] = [
      { lat: 0, lng: 179.995 }, { lat: 0, lng: -179.995 }, { lat: 0.01, lng: -179.995 }, { lat: 0.01, lng: 179.995 }, { lat: 0, lng: 179.995 },
    ];
    const c = loopCompactness(sq);
    expect(c).toBeGreaterThan(0.7);
    expect(c).toBeLessThanOrEqual(1);
    expect(resample(sq, 50).every((p) => Math.abs(p.lng) > 179.9)).toBe(true);
  });
  it("near-identical paths across a latitude rounding boundary are detected as duplicates", () => {
    const base = staircase({ lat: 46.4999995, lng: 8 }, { lat: 46.52, lng: 8.03 });
    const shifted = [{ lat: 46.5000005, lng: 8 }, ...base.slice(1)];
    expect(findDuplicateAlternatives([base, shifted])).toHaveLength(1);
  });
});

describe("M7 malformed extras / features", () => {
  it("a null summary item does not throw and geometry is kept", () => {
    const g = staircase(ORIGIN, offsetPoint(ORIGIN, 1500, 45));
    const feature = orsFeature(g);
    (feature.properties as Record<string, unknown>).extras = { surface: { summary: [null, { value: 3, distance: 100 }] }, waytype: { summary: "nope" }, waycategory: null };
    const [r] = parseOrsResponse(fc(feature));
    expect(r!.geometry.length).toBe(g.length);
    expect(r!.surface!.paved).toBe(100);
    expect(r!.wayTypes).toBeNull();
    expect(r!.wayCategories).toBeNull();
  });
  it("features present but none usable -> bad_response; no features -> []", () => {
    expect(() => parseOrsResponse(fc({ type: "Feature", geometry: { coordinates: [] }, properties: {} }))).toThrow(ProviderUnavailableError);
    expect(() => parseOrsResponse({ features: [null] })).toThrow(ProviderUnavailableError);
    expect(parseOrsResponse({ features: [] })).toEqual([]);
  });
});

describe("M8 steps from waycategory when waytype is missing", () => {
  it("bike_road with wayTypes null and waycategory steps 90 m is forbidden", () => {
    const g = circleLoop(ORIGIN, 20_000);
    const issues = validateRoute(
      baseRoute(g, { wayCategories: { highway: 0, tollways: 0, steps: 90, ferry: 0, ford: 0, classifiedM: 20_000 } }),
      vctx({ profile: DEFAULT_PROFILES.bike_road }),
    );
    expect(errCodes(issues)).toContain("forbidden_way");
  });
  it("takes the larger of waytype vs waycategory (no double counting)", () => {
    const g = circleLoop(ORIGIN, 20_000);
    const wt = { state_road: 0, road: 0, street: 19_980, path: 0, track: 0, cycleway: 0, footway: 0, steps: 20, ferry: 0, construction: 0, unknown: 0 };
    const issues = validateRoute(
      baseRoute(g, { wayTypes: wt, wayCategories: { highway: 0, tollways: 0, steps: 20, ferry: 0, ford: 0, classifiedM: 20_000 } }),
      vctx({ profile: DEFAULT_PROFILES.bike_road }),
    );
    expect(errCodes(issues)).not.toContain("forbidden_way"); // 20 m, not 40 m, vs 30 m limit
  });
});

describe("M9 point-to-point limits and empty base response", () => {
  it("85 km straight-line road-bike query still requests alternatives", async () => {
    const end = offsetPoint(ORIGIN, 85_000, 90);
    const { fetch, calls } = mockFetch(() => ({ status: 200, json: fc() }));
    await generateRoutes({ profile: "bike_road", shape: "point_to_point", start: ORIGIN, end, alternatives: 2 }, { fetch, apiKey: KEY }).catch(() => undefined);
    expect(calls[0]!.body.alternative_routes).toMatchObject({ target_count: 2 });
  });
  it("targeted query with an empty first response still tries bounded detours", async () => {
    const end = offsetPoint(ORIGIN, 2000, 90);
    const ok = fakeOrs();
    const { fetch, calls } = mockFetch((body, n) => (n === 1 ? { status: 200, json: fc() } : ok(body, n)));
    const res = await generateRoutes(
      { profile: "walk_urban", shape: "point_to_point", start: ORIGIN, end, targetDistanceM: 5000, alternatives: 1, tolerance: 0.25 },
      { fetch, apiKey: KEY },
    );
    expect(calls.length).toBeGreaterThan(1);
    expect(res.routes[0]!.strategy).toBe("detour");
  });
});

describe("M10 GPX values satisfy the GPX 1.1 schema types", () => {
  it("longitude rounding to 180 becomes -180; huge elevation omitted; no exponent notation", () => {
    const g: GeoPoint[] = [
      { lat: 10, lng: 179.9999999, ele: 1e21 },
      { lat: 10.001, lng: 179.9995, ele: 12.34 },
      { lat: -0.0000001, lng: -0.0000001 },
    ];
    const xml = routeToGpx(g, { name: "edge" });
    expect(xml).toContain('lon="-180.000000"');
    expect(xml).not.toContain('lon="180.000000"');
    expect(xml).not.toMatch(/\d[eE][+-]?\d/);
    expect(xml).not.toContain("<ele>1e");
    expect(xml).toContain("<ele>12.3</ele>");
    // Schema-type check (no XSD validator offline): lat in [-90,90], lon in [-180,180), plain decimals.
    const nums = [...xml.matchAll(/(?:lat|lon|minlat|minlon|maxlat|maxlon)="([^"]+)"/g)].map((m) => m[1]!);
    for (const n of nums) expect(n).toMatch(/^-?\d+\.\d+$/);
    for (const m of xml.matchAll(/ lon="([^"]+)"/g)) expect(Number(m[1])).toBeLessThan(180);
    for (const m of xml.matchAll(/<ele>([^<]+)<\/ele>/g)) expect(m[1]).toMatch(/^-?\d+\.\d+$/);
    expect(xml).not.toContain('"-0.000000"');
  });
});

describe("M11 execution options", () => {
  it.each([[{ maxRequests: 0 }], [{ maxRequests: 2.5 }], [{ maxRequests: Number.NaN }], [{ concurrency: 0 }], [{ concurrency: Infinity }], [{ timeoutMs: -1 }]])(
    "rejects %o before calling the provider",
    async (opts) => {
      const { fetch, calls } = mockFetch(fakeOrs());
      await expect(generateRoutes({ profile: "run_urban", shape: "loop", start: ORIGIN, targetDistanceM: 5000 }, { fetch, apiKey: KEY, ...opts })).rejects.toBeInstanceOf(
        InvalidConfigError,
      );
      expect(calls).toHaveLength(0);
    },
  );
});

describe("M12 bounded geometry work", () => {
  it("routeCells / resample reject non-positive steps", () => {
    const g = staircase(ORIGIN, offsetPoint(ORIGIN, 500, 0));
    expect(() => routeCells(g, 25, 0)).toThrow(RangeError);
    expect(() => routeCells(g, 0, 10)).toThrow(RangeError);
    expect(() => resample(g, -1)).toThrow(RangeError);
  });
  it("resampling a near-global segment is capped", () => {
    const s = resample([{ lat: 0, lng: 0 }, { lat: 0, lng: 179 }], 1);
    expect(s.length).toBeLessThanOrEqual(20_000);
  });
  it("a loop with a near-global jump stops after the hard failure (no resampling)", () => {
    const g = [...circleLoop(ORIGIN, 5000), { lat: -40, lng: -170 }, ORIGIN];
    const t0 = Date.now();
    const { issues, metrics } = validateRouteDetailed(baseRoute(g), vctx());
    expect(errCodes(issues)).toContain("unrouted_segment");
    expect(metrics.aborted).toBe(true);
    expect(metrics.repetition).toBeNull();
    expect(Date.now() - t0).toBeLessThan(200);
  });
  it("oversized geometry is rejected outright", () => {
    const big: GeoPoint[] = Array.from({ length: 50_001 }, (_, i) => ({ lat: ORIGIN.lat + i * 1e-6, lng: ORIGIN.lng }));
    expect(errCodes(validateRoute(baseRoute(big), vctx()))).toEqual(["geometry_too_large"]);
  });
});

describe("L1 haversine antipodal roundoff", () => {
  it("is finite for near-antipodal inputs", () => {
    const d = haversineM({ lat: 0.12, lng: 0 }, { lat: -0.12, lng: 180 });
    expect(Number.isFinite(d)).toBe(true);
    expect(d).toBeGreaterThan(20_000_000);
  });
});
