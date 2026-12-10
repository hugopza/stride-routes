import { describe, expect, it } from "vitest";
import { generateRoutes } from "../src/generate";
import {
  AbortedError,
  InvalidRequestError,
  NoValidRouteError,
  OffNetworkError,
  ProviderAuthError,
  ProviderUnavailableError,
  QuotaExceededError,
} from "../src/errors";
import { offsetPoint } from "../src/geo";
import { ROUTING_ATTRIBUTION } from "../src/attribution";
import { findDuplicateAlternatives } from "../src/validation";
import type { RouteRequest } from "../src/types";
import { circleLoop, defaultExtras, fakeOrs, fc, mockFetch, orsError, orsFeature, ORIGIN } from "./fixtures";

const KEY = "test-key-not-real";
const loopReq = (over: Partial<RouteRequest> = {}): RouteRequest => ({
  profile: "run_urban",
  shape: "loop",
  start: ORIGIN,
  targetDistanceM: 10_000,
  alternatives: 3,
  ...over,
});

describe("generateRoutes – loops", () => {
  it("returns distinct, validated loops within tolerance via round_trip", async () => {
    const { fetch, calls } = mockFetch(fakeOrs());
    const res = await generateRoutes(loopReq(), { fetch, apiKey: KEY });
    expect(res.routes.length).toBeGreaterThanOrEqual(1);
    for (const r of res.routes) {
      expect(Math.abs(r.summary.deviationPct!)).toBeLessThanOrEqual(10);
      expect(r.attribution).toBe(ROUTING_ATTRIBUTION);
      expect(r.summary.surface!.ratios.paved).toBeCloseTo(1);
      expect(r.id).toMatch(/^fp2_[0-9a-f]{32}$/);
    }
    expect(findDuplicateAlternatives(res.routes.map((r) => r.geometry))).toEqual([]);
    expect(calls.every((c) => (c.body.options as { round_trip?: unknown }).round_trip || (c.body.coordinates as unknown[]).length > 2)).toBe(true);
    expect(res.providerRequests).toBe(calls.length);
    expect(res.providerRequests).toBeLessThanOrEqual(10);
  });

  it("refines round-trip length when the provider overshoots (distance matching iteration)", async () => {
    // Provider returns loops 40 % longer than requested; refinement corrects the requested length.
    const { fetch, calls } = mockFetch(fakeOrs({ roundTripFactor: 1.4 }));
    const res = await generateRoutes(loopReq({ alternatives: 1 }), { fetch, apiKey: KEY });
    expect(res.routes).toHaveLength(1);
    expect(Math.abs(res.routes[0]!.summary.deviationPct!)).toBeLessThanOrEqual(10);
    const lengths = calls.map((c) => (c.body.options as { round_trip?: { length: number } }).round_trip?.length).filter(Boolean) as number[];
    expect(Math.min(...lengths)).toBeLessThan(8_000);
  });

  it("deviated distance everywhere -> NoValidRouteError (distance), never a wrong-length route", async () => {
    // Every candidate (round trip AND waypoint fallback) is 3x the target.
    const { fetch } = mockFetch((body) => {
      const coords = body.coordinates as number[][];
      return { status: 200, json: fc(orsFeature(circleLoop({ lat: coords[0]![1]!, lng: coords[0]![0]! }, 30_000), defaultExtras(30_000))) };
    });
    const err = (await generateRoutes(loopReq(), { fetch, apiKey: KEY }).catch((e: unknown) => e)) as NoValidRouteError;
    expect(err).toBeInstanceOf(NoValidRouteError);
    expect(err.details?.dominant).toBe("distance_deviation");
    expect(err.message).toMatch(/closest: 30\.0 km/);
    expect(err.message).not.toMatch(/surface/i);
  });

  it("degenerate loops (out-and-back returned for a loop) are rejected", async () => {
    const { fetch } = mockFetch(() => {
      const out = Array.from({ length: 51 }, (_, i) => offsetPoint(ORIGIN, i * 100 + (i % 2) * 3, 45 + (i % 2) * 0.5));
      const g = [...out, ...out.slice(0, -1).reverse()];
      return { status: 200, json: fc(orsFeature(g, defaultExtras(10_000))) };
    });
    const err = (await generateRoutes(loopReq(), { fetch, apiKey: KEY }).catch((e: unknown) => e)) as NoValidRouteError;
    expect(err).toBeInstanceOf(NoValidRouteError);
    expect(err.details?.candidateErrors).toMatchObject({ loop_mostly_repeated: expect.any(Number) });
  });

  it("duplicate alternatives are collapsed (provider returns the same loop for every seed)", async () => {
    const same = circleLoop(ORIGIN, 10_000);
    const { fetch } = mockFetch(() => ({ status: 200, json: fc(orsFeature(same, defaultExtras(10_000))) }));
    const res = await generateRoutes(loopReq({ alternatives: 3 }), { fetch, apiKey: KEY });
    expect(res.routes).toHaveLength(1);
    expect(res.rejected.duplicate_alternative).toBeGreaterThan(0);
    expect(res.notes[0]).toMatch(/Only 1 of 3/);
  });

  it("forbidden ways (ferry) reject candidates", async () => {
    const { fetch } = mockFetch(fakeOrs({ extras: (len) => ({ ...defaultExtras(len), waytype: [{ value: 3, distance: len - 500 }, { value: 9, distance: 500 }] }) }));
    const err = (await generateRoutes(loopReq(), { fetch, apiKey: KEY }).catch((e: unknown) => e)) as NoValidRouteError;
    expect(err).toBeInstanceOf(NoValidRouteError);
    expect(err.details?.dominant).toBe("forbidden_way");
  });

  it("loop with user waypoints routes through them", async () => {
    const wp = offsetPoint(ORIGIN, 1500, 90);
    const { fetch, calls } = mockFetch(fakeOrs());
    const res = await generateRoutes(loopReq({ waypoints: [wp], targetDistanceM: 6_000, alternatives: 1, tolerance: 0.3 }), { fetch, apiKey: KEY });
    expect(res.routes).toHaveLength(1);
    const first = calls[0]!.body.coordinates as number[][];
    expect(first[1]).toEqual([wp.lng, wp.lat]);
  });
});

describe("generateRoutes – other shapes", () => {
  it("out_and_back mirrors the outbound leg and closes at the start", async () => {
    const { fetch } = mockFetch(fakeOrs());
    const res = await generateRoutes(loopReq({ shape: "out_and_back", alternatives: 2, tolerance: 0.15 }), { fetch, apiKey: KEY });
    expect(res.routes.length).toBeGreaterThanOrEqual(1);
    const g = res.routes[0]!.geometry;
    expect(g[0]).toEqual(g[g.length - 1]);
    expect(res.routes[0]!.strategy).toBe("out_and_back");
  });

  it("point_to_point uses provider alternatives and needs no target", async () => {
    const end = offsetPoint(ORIGIN, 3000, 70);
    const { fetch, calls } = mockFetch(fakeOrs());
    const res = await generateRoutes({ profile: "bike_road", shape: "point_to_point", start: ORIGIN, end, alternatives: 3 }, { fetch, apiKey: KEY });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body.alternative_routes).toMatchObject({ target_count: 3 });
    expect(res.routes.length).toBeGreaterThanOrEqual(2);
    expect(res.routes[0]!.summary.deviationPct).toBeNull();
  });

  it("point_to_point with a longer target adds detour candidates", async () => {
    const end = offsetPoint(ORIGIN, 2000, 90);
    const { fetch, calls } = mockFetch(fakeOrs());
    const res = await generateRoutes(
      { profile: "walk_urban", shape: "point_to_point", start: ORIGIN, end, targetDistanceM: 5_000, alternatives: 1, tolerance: 0.25 },
      { fetch, apiKey: KEY },
    );
    expect(calls.length).toBeGreaterThan(1);
    expect(res.routes[0]!.strategy).toBe("detour");
  });

  it("duration + pace derive the distance", async () => {
    const { fetch } = mockFetch(fakeOrs());
    const res = await generateRoutes(loopReq({ targetDistanceM: undefined, targetDurationS: 3000, paceSecPerKm: 300, alternatives: 1 }), { fetch, apiKey: KEY });
    expect(res.request.targetDistanceM).toBe(10_000);
    expect(res.routes[0]!.summary.estimatedDurationS).toBeGreaterThan(2700);
  });
});

describe("generateRoutes – provider failures", () => {
  it("off-network start -> OffNetworkError immediately (role start)", async () => {
    const { fetch, calls } = mockFetch(() => orsError(404, 2010, "Could not find routable point within a radius of 350.0 meters of specified coordinate 0: 8.0 47.0."));
    const err = (await generateRoutes(loopReq(), { fetch, apiKey: KEY, concurrency: 1 }).catch((e: unknown) => e)) as OffNetworkError;
    expect(err).toBeInstanceOf(OffNetworkError);
    expect(err.details?.role).toBe("start");
    expect(calls).toHaveLength(1);
  });

  it("off-network GENERATED anchor is skipped, not fatal", async () => {
    const good = fakeOrs();
    const { fetch } = mockFetch((body, n) => {
      const coords = body.coordinates as unknown[];
      if (coords.length === 2 && n % 2 === 0) return orsError(404, 2010, "Could not find routable point within a radius of 1000.0 meters of specified coordinate 1: 0 0.");
      return good(body, n);
    });
    const res = await generateRoutes(loopReq({ shape: "out_and_back", alternatives: 1, tolerance: 0.2 }), { fetch, apiKey: KEY });
    expect(res.routes).toHaveLength(1);
    expect(res.rejected.provider_off_network_anchor).toBeGreaterThan(0);
  });

  it("429 stops the whole batch at once (QuotaExceededError, no further calls)", async () => {
    const { fetch, calls } = mockFetch(() => orsError(429, null, "Rate limit exceeded"));
    const err = await generateRoutes(loopReq(), { fetch, apiKey: KEY, concurrency: 3 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(QuotaExceededError);
    expect(calls.length).toBeLessThanOrEqual(3);
  });

  it("429 aborts in-flight sibling requests", async () => {
    const { fetch, calls } = mockFetch((_, n) => (n === 1 ? orsError(429, null, "Quota exceeded") : "hang"));
    const t0 = Date.now();
    const err = await generateRoutes(loopReq(), { fetch, apiKey: KEY, concurrency: 3, timeoutMs: 10_000 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(QuotaExceededError);
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(calls).toHaveLength(3);
  });

  it("auth failure is fatal", async () => {
    const { fetch } = mockFetch(() => orsError(403, null, "Access to this API has been disallowed"));
    await expect(generateRoutes(loopReq(), { fetch, apiKey: KEY })).rejects.toBeInstanceOf(ProviderAuthError);
  });

  it("provider down: stops after consecutive failures instead of burning the budget", async () => {
    const { fetch, calls } = mockFetch(() => orsError(502, null, "Bad gateway"));
    const err = await generateRoutes(loopReq(), { fetch, apiKey: KEY, concurrency: 1 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderUnavailableError);
    expect(calls).toHaveLength(2);
  });

  it("timeouts per request become ProviderUnavailableError(timeout)", async () => {
    const { fetch } = mockFetch(() => "hang");
    const err = (await generateRoutes(loopReq(), { fetch, apiKey: KEY, timeoutMs: 20, concurrency: 1 }).catch((e: unknown) => e)) as ProviderUnavailableError;
    expect(err).toBeInstanceOf(ProviderUnavailableError);
    expect(err.reason).toBe("timeout");
  });

  it("respects the request budget", async () => {
    const { fetch, calls } = mockFetch(fakeOrs({ roundTripFactor: 3 }));
    await generateRoutes(loopReq(), { fetch, apiKey: KEY, maxRequests: 4 }).catch(() => undefined);
    expect(calls.length).toBeLessThanOrEqual(4);
  });

  it("external abort -> AbortedError", async () => {
    const ac = new AbortController();
    const { fetch } = mockFetch(() => "hang");
    const p = generateRoutes(loopReq(), { fetch, apiKey: KEY, signal: ac.signal, timeoutMs: 10_000 });
    setTimeout(() => ac.abort(), 10);
    await expect(p).rejects.toBeInstanceOf(AbortedError);
  });

  it("invalid request never reaches the provider", async () => {
    const { fetch, calls } = mockFetch(fakeOrs());
    await expect(generateRoutes({ profile: "run_urban", shape: "loop", start: { lat: 200, lng: 0 } }, { fetch, apiKey: KEY })).rejects.toBeInstanceOf(
      InvalidRequestError,
    );
    expect(calls).toHaveLength(0);
  });
});
