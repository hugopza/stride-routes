import { describe, expect, it } from "vitest";
import {
  NoRouteError,
  OffNetworkError,
  ProviderAuthError,
  ProviderUnavailableError,
  QuotaExceededError,
} from "../src/errors";
import {
  buildOrsRequestBody,
  OpenRouteServiceProvider,
  ORS_DEFAULT_BASE_URL,
  ORS_RETIRED_HOST,
  parseOrsResponse,
} from "../src/providers/OpenRouteServiceProvider";
import { DEFAULT_PROFILES } from "../src/profiles";
import { classifySurfaceCode, surfaceBreakdownFromSummary, wayCategoriesFromSummary, wayTypeBreakdownFromSummary } from "../src/surface";
import { ROUTE_PROFILES, type RouteProfile } from "../src/types";
import { circleLoop, fc, mockFetch, orsError, orsFeature, ORIGIN } from "./fixtures";

const KEY = "test-key-not-real";
const query = (profile: RouteProfile = "run_urban") => ({ profile, coordinates: [ORIGIN, { lat: 47.01, lng: 8.01 }], elevation: "any" as const });

describe("profile -> ORS mapping", () => {
  it("every profile maps explicitly and the mappings are distinct", () => {
    // Full profile = ORS query + engine config (surface desirability, limits, thresholds): all distinct.
    const full = ROUTE_PROFILES.map((p) =>
      JSON.stringify([buildOrsRequestBody({ ...query(p), elevation: "hilly" }), { ...DEFAULT_PROFILES[p], profile: undefined, label: undefined }]),
    );
    expect(new Set(full).size).toBe(ROUTE_PROFILES.length);
    // ORS side: 5 distinct ORS profiles; bike profiles differ in request options too.
    expect(new Set(ROUTE_PROFILES.map((p) => DEFAULT_PROFILES[p].ors.profile)).size).toBe(5);
    const bikeBodies = (["bike_road", "bike_gravel", "bike_mtb"] as const).map((p) => JSON.stringify(buildOrsRequestBody({ ...query(p), elevation: "hilly" })));
    expect(new Set(bikeBodies).size).toBe(3);
    // run vs walk (both foot-walking) differ in engine-side suitability scoring.
    expect(DEFAULT_PROFILES.run_urban.surfaceDesirability).not.toEqual(DEFAULT_PROFILES.walk_urban.surfaceDesirability);
    expect(DEFAULT_PROFILES.run_trail.surfaceDesirability).not.toEqual(DEFAULT_PROFILES.hike.surfaceDesirability);
    expect(DEFAULT_PROFILES.run_urban.ors.profile).toBe("foot-walking");
    expect(DEFAULT_PROFILES.run_trail.ors.profile).toBe("foot-hiking");
    expect(DEFAULT_PROFILES.walk_urban.ors.profile).toBe("foot-walking");
    expect(DEFAULT_PROFILES.hike.ors.profile).toBe("foot-hiking");
    expect(DEFAULT_PROFILES.bike_road.ors.profile).toBe("cycling-road");
    expect(DEFAULT_PROFILES.bike_gravel.ors.profile).toBe("cycling-regular");
    expect(DEFAULT_PROFILES.bike_mtb.ors.profile).toBe("cycling-mountain");
  });

  it("uses the new HeiGIT host, never the retired one, and the key only in the Authorization header", async () => {
    const { fetch, calls } = mockFetch(() => ({ status: 200, json: fc(orsFeature(circleLoop(ORIGIN, 3000))) }));
    const p = new OpenRouteServiceProvider({ apiKey: KEY, fetch });
    await p.directions(query("bike_mtb"));
    expect(calls[0]!.url).toBe(`${ORS_DEFAULT_BASE_URL}/v2/directions/cycling-mountain/geojson`);
    expect(calls[0]!.url).toContain("api.heigit.org/openrouteservice");
    expect(calls[0]!.url).not.toContain(ORS_RETIRED_HOST);
    expect(calls[0]!.headers.Authorization).toBe(KEY);
    expect(JSON.stringify(calls[0]!.body)).not.toContain(KEY);
  });

  it("baseUrl is configurable", async () => {
    const { fetch, calls } = mockFetch(() => ({ status: 200, json: fc(orsFeature(circleLoop(ORIGIN, 3000))) }));
    await new OpenRouteServiceProvider({ apiKey: KEY, fetch, baseUrl: "http://ors.local:8080/ors/" }).directions(query());
    expect(calls[0]!.url).toBe("http://ors.local:8080/ors/v2/directions/foot-walking/geojson");
  });

  it("builds round-trip, alternatives, steepness and radiuses correctly; caps round trip at 100 km", () => {
    const rt = buildOrsRequestBody({ profile: "bike_road", coordinates: [ORIGIN], elevation: "flat", roundTrip: { lengthM: 140_000, points: 5, seed: 7 }, snapRadiiM: [350] });
    expect(rt).toMatchObject({
      coordinates: [[8, 47]],
      elevation: true,
      extra_info: ["surface", "waytype", "waycategory"],
      options: { round_trip: { length: 100_000, points: 5, seed: 7 }, avoid_features: ["ferries", "steps"], profile_params: { weightings: { steepness_difficulty: 0 } } },
    });
    expect(rt.alternative_routes).toBeUndefined();
    // ORS ignores radiuses for native round trips; we do not pretend otherwise (start gap enforced on output).
    expect(rt.radiuses).toBeUndefined();
    expect(buildOrsRequestBody({ ...query(), snapRadiiM: [350, 1000] }).radiuses).toEqual([350, 1000]);
    const alt = buildOrsRequestBody({ ...query(), alternatives: 3 });
    expect(alt.alternative_routes).toEqual({ target_count: 3, share_factor: 0.6, weight_factor: 1.4 });
    expect((alt.options as Record<string, unknown>).profile_params).toBeUndefined(); // foot: no steepness weighting
  });
});

describe("ORS error mapping", () => {
  const call = async (r: ReturnType<typeof orsError> | { status: number; text: string }) => {
    const { fetch } = mockFetch(() => r);
    return new OpenRouteServiceProvider({ apiKey: KEY, fetch }).directions(query()).catch((e: unknown) => e);
  };

  it("429 -> QuotaExceededError with kind and retry-after", async () => {
    const e = (await call(orsError(429, null, "Quota exceeded", { "retry-after": "3600" }))) as QuotaExceededError;
    expect(e).toBeInstanceOf(QuotaExceededError);
    expect(e.kind).toBe("daily_quota");
    expect(e.retryAfterS).toBe(3600);
    expect(e.httpStatus).toBe(429);
    const r = (await call(orsError(429, null, "Rate limit exceeded"))) as QuotaExceededError;
    expect(r.kind).toBe("rate_limit");
  });

  it("401/403 -> ProviderAuthError without leaking the key", async () => {
    for (const status of [401, 403]) {
      const e = (await call(orsError(status, null, "Access to this API has been disallowed"))) as ProviderAuthError;
      expect(e).toBeInstanceOf(ProviderAuthError);
      expect(JSON.stringify(e.toJSON())).not.toContain(KEY);
      expect(e.message).not.toContain(KEY);
    }
  });

  it("2010 -> OffNetworkError with coordinate index; 2009 -> no route; 2004 -> limit", async () => {
    const off = (await call(orsError(404, 2010, "Could not find routable point within a radius of 350.0 meters of specified coordinate 1: 8.01 47.01."))) as OffNetworkError;
    expect(off).toBeInstanceOf(OffNetworkError);
    expect(off.coordinateIndex).toBe(1);
    const nr = (await call(orsError(404, 2009, "Route could not be found"))) as NoRouteError;
    expect(nr).toBeInstanceOf(NoRouteError);
    expect(nr.reason).toBe("not_found");
    const lim = (await call(orsError(400, 2004, "Request parameters exceed the server configuration limits."))) as NoRouteError;
    expect(lim.reason).toBe("limit_exceeded");
  });

  it("5xx, invalid JSON, network errors -> ProviderUnavailableError", async () => {
    expect(((await call(orsError(503, null, "down"))) as ProviderUnavailableError).reason).toBe("http_5xx");
    expect(((await call({ status: 200, text: "<html>" })) as ProviderUnavailableError).reason).toBe("bad_response");
    expect(((await call({ status: 200, text: "{\"nope\":1}" })) as ProviderUnavailableError).reason).toBe("bad_response");
    const failing = new OpenRouteServiceProvider({ apiKey: KEY, fetch: async () => { throw new TypeError("fetch failed"); } });
    expect(((await failing.directions(query()).catch((e: unknown) => e)) as ProviderUnavailableError).reason).toBe("network");
  });

  it("times out a hanging request", async () => {
    const { fetch } = mockFetch(() => "hang");
    const e = (await new OpenRouteServiceProvider({ apiKey: KEY, fetch, timeoutMs: 30 }).directions(query()).catch((x: unknown) => x)) as ProviderUnavailableError;
    expect(e).toBeInstanceOf(ProviderUnavailableError);
    expect(e.reason).toBe("timeout");
  });

  it("missing API key fails fast as an auth error", () => {
    expect(() => new OpenRouteServiceProvider({ apiKey: "", fetch: async () => { throw new Error(); } })).toThrow(ProviderAuthError);
  });
});

describe("ORS response parsing / extras", () => {
  it("keeps missing distance as null (not 0) and elevation as 3rd coordinate", () => {
    const [r] = parseOrsResponse(fc(orsFeature(circleLoop(ORIGIN, 3000, { eleAmplitude: 20 }), { distance: null, ascent: 40, descent: 40 })));
    expect(r!.distanceM).toBeNull();
    expect(r!.ascentM).toBe(40);
    expect(r!.geometry[0]!.ele).toBeTypeOf("number");
  });

  it("surface and waytype are independent: 100 % gravel on 100 % footway stays 100 % unpaved", () => {
    const [r] = parseOrsResponse(
      fc(orsFeature(circleLoop(ORIGIN, 5000), { distance: 5000, surface: [{ value: 10, distance: 5000 }], waytype: [{ value: 7, distance: 5000 }] })),
    );
    expect(r!.surface!.unpaved).toBeCloseTo(5000);
    expect(r!.surface!.paved).toBe(0);
    expect(r!.wayTypes!.footway).toBeCloseTo(5000);
  });

  it("exact codes only: textual 'unpaved' is never 'paved'; complete surface table", () => {
    expect(classifySurfaceCode("unpaved")).toBe("unknown");
    expect(classifySurfaceCode("paved")).toBe("unknown");
    expect(classifySurfaceCode(2)).toBe("unpaved");
    expect(classifySurfaceCode("3")).toBe("paved");
    expect(classifySurfaceCode(5)).toBe("paved"); // cobblestone (legacy: ignored)
    expect(classifySurfaceCode(9)).toBe("compacted"); // fine gravel (legacy: ignored)
    expect(classifySurfaceCode(16)).toBe("unpaved"); // woodchips (legacy: ignored)
  });

  it("amount is a percentage and partial summaries are not stretched to the whole route", () => {
    const amountOnly = surfaceBreakdownFromSummary([{ value: 3, amount: 0.5 }], 10_000)!;
    expect(amountOnly.paved).toBeCloseTo(50); // 0.5 % of 10 km, not 50 %
    expect(amountOnly.unknown).toBeCloseTo(9_950);
    const partial = surfaceBreakdownFromSummary([{ value: 11, distance: 100 }], 10_000)!;
    expect(partial.unpaved).toBe(100);
    expect(partial.unknown).toBe(9_900);
    expect(wayTypeBreakdownFromSummary([], 1000)).toBeNull();
  });

  it("waycategory bits follow the documented table", () => {
    const w = wayCategoriesFromSummary([{ value: 1 | 8, distance: 300 }, { value: 4, distance: 50 }, { value: 0, distance: 650 }], 1000)!;
    expect(w).toEqual({ highway: 300, tollways: 0, steps: 50, ferry: 300, ford: 0, classifiedM: 1000 });
  });
});
