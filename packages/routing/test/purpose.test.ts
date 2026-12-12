import { describe, expect, it } from "vitest";
import {
  assessFit, bestStretch, estimateClimb, generateRoutes, isRoutingError, normalizeRouteRequest, offsetPoint, polylineLengthM, routeToGpx, sliceRoute,
  trimSpurs, turnPositions, type GeoPoint, type LatLng, type ProviderRoute, type RouteProvider, type RouteSummary,
} from "../src";
import { circleLoop, mirrored, ORIGIN } from "./fixtures";

/** Straight road with a vertex every 20 m. */
function road(start: LatLng, bearing: number, lengthM: number, ele: (m: number) => number | undefined = () => 10): GeoPoint[] {
  return Array.from({ length: Math.round(lengthM / 20) + 1 }, (_, i) => {
    const e = ele(i * 20);
    return { ...offsetPoint(start, i * 20, bearing), ...(e === undefined ? {} : { ele: e }) };
  });
}

const breakdown = (m: number) => ({
  surface: { paved: m, compacted: 0, unpaved: 0, other: 0, unknown: 0 },
  wayTypes: { state_road: 0, road: 0, street: 0, path: 0, track: 0, cycleway: 0, footway: m, steps: 0, ferry: 0, construction: 0, unknown: 0 },
});

function route(geometry: GeoPoint[], over: Partial<ProviderRoute> = {}): ProviderRoute {
  const m = polylineLengthM(geometry);
  return { geometry, distanceM: m, durationS: m / 2, ascentM: 999, descentM: 999, ...breakdown(m), wayCategories: null, networkEvidence: "routed", ...over };
}

function provider(make: (coords: LatLng[], roundTripM: number | null, call: number) => ProviderRoute): RouteProvider & { calls: number } {
  const p = {
    name: "fake", attribution: "fake", calls: 0,
    capabilities: { roundTrip: true, alternatives: true, maxAlternatives: 3, maxRoundTripM: 100_000, maxCoordinates: 50, profiles: ["run_urban"] },
    async directions(q: { coordinates: LatLng[]; roundTrip?: { lengthM: number } }) { p.calls += 1; return [make(q.coordinates, q.roundTrip?.lengthM ?? null, p.calls)]; },
  };
  return p as unknown as RouteProvider & { calls: number };
}

const bearingTo = (a: LatLng, b: LatLng) => (Math.atan2((b.lng - a.lng) * Math.cos((a.lat * Math.PI) / 180), b.lat - a.lat) * 180) / Math.PI;
const base = { profile: "run_urban", shape: "auto", start: ORIGIN } as const;

describe("climb estimate", () => {
  it("ignores roofs and bridges in a flat city", () => {
    const noisy = road(ORIGIN, 0, 5000, (m) => (m % 260 === 0 ? 28 : m % 140 === 0 ? 14 : 8));
    expect(estimateClimb(noisy)!.ascentM).toBeLessThan(10);
  });
  it("keeps real hills", () => {
    const hills = road(ORIGIN, 0, 8000, (m) => 100 + 40 * Math.sin((2 * Math.PI * m) / 4000));
    const up = estimateClimb(hills)!.ascentM;
    expect(up).toBeGreaterThan(130);
    expect(up).toBeLessThanOrEqual(160);
  });
  it("is unknown when one vertex has no elevation", () => {
    expect(estimateClimb(road(ORIGIN, 0, 1000, (m) => (m === 500 ? undefined : 10)))).toBeNull();
  });
});

describe("turns and stretches", () => {
  const first = road(ORIGIN, 0, 1000);
  const corner = [...first, ...road(first[first.length - 1]!, 90, 1000).slice(1)];
  it("counts one corner, and none on a straight or gently curved road", () => {
    expect(turnPositions(first)).toHaveLength(0);
    expect(turnPositions(circleLoop(ORIGIN, 4000, { n: 400 }))).toHaveLength(0);
    const at = turnPositions(corner);
    expect(at).toHaveLength(1);
    expect(Math.abs(at[0]! - 1000)).toBeLessThan(20);
  });
  it("counts the turning point of an out-and-back", () => expect(turnPositions(mirrored(first))).toHaveLength(1));
  it("places the work away from the corner, after the warm-up and off blocked ranges", () => {
    expect(bestStretch(corner, { lengthM: 800, notBeforeM: 500 })!.fromM).toBeGreaterThan(990);
    expect(bestStretch(corner, { lengthM: 800, blocked: [[1100, 1900]] })!.toM).toBeLessThanOrEqual(1100);
    expect(bestStretch(corner, { lengthM: 800, blocked: [[0, 2000]] })).toBeNull();
    expect(bestStretch(corner, { lengthM: 5000 })).toBeNull();
  });
  it("says the climb of a stretch is unknown without elevation", () => {
    expect(bestStretch(road(ORIGIN, 0, 2000, () => undefined), { lengthM: 500 })!.climbPerKm).toBeNull();
  });
});

describe("work stretch on the map and in the GPX", () => {
  it("slices the route and exports named points before the track", () => {
    const g = road(ORIGIN, 0, 2000);
    const part = sliceRoute(g, 510, 1290);
    expect(polylineLengthM(part)).toBeCloseTo(780, 0);
    const gpx = routeToGpx(g, { name: "x", waypoints: [{ ...part[0]!, name: "Inici <tram>" }] });
    expect(gpx).toContain("<name>Inici &lt;tram&gt;</name></wpt>");
    expect(gpx.indexOf("<wpt")).toBeLessThan(gpx.indexOf("<trk>"));
  });
});

describe("dead-end spurs", () => {
  it("drops the spur and keeps every other vertex", () => {
    const loop = circleLoop(ORIGIN, 4000);
    const spur = road(loop[20]!, 300, 200).slice(1);
    const withSpur = [...loop.slice(0, 21), ...spur, ...spur.slice(0, -1).reverse(), ...loop.slice(20)];
    expect(polylineLengthM(trimSpurs(withSpur).map((i) => withSpur[i]!))).toBeCloseTo(polylineLengthM(loop), 0);
  });
});

describe("session fit", () => {
  const summary = (o: Partial<RouteSummary>): RouteSummary => ({
    distanceM: 10_000, providerDistanceM: null, targetDistanceM: 10_000, deviationPct: 0, ascentM: 20, descentM: 20, minElevationM: 0, maxElevationM: 9,
    estimatedDurationS: null, providerDurationS: null, surface: null, wayTypes: null, majorRoadRatio: null, stateRoadRatio: null, stepsM: null,
    pedestrianRatio: null, turnsPerKm: 2, repetitionRatio: 0, laps: null, dataQuality: [], ...o,
  });
  const at = { raceGainPerKm: null, shape: "loop", passesStart: false } as const;
  const flat = { fromM: 2000, toM: 3000, turnsPerKm: 0, climbPerKm: 0 };
  it("wants a flat, continuous stretch for fast work", () => {
    expect(assessFit({ ...at, purpose: "quality", summary: summary({}), stretch: flat }).verdict).toBe("good");
    expect(assessFit({ ...at, purpose: "quality", summary: summary({}), stretch: { ...flat, climbPerKm: 30 } })).toMatchObject({ verdict: "poor", reasons: expect.arrayContaining(["too_hilly"]) });
    expect(assessFit({ ...at, purpose: "intervals", summary: summary({}), stretch: null })).toMatchObject({ verdict: "poor" });
  });
  it("never calls a route good for fast work when the climb is unknown", () => {
    const r = assessFit({ ...at, purpose: "quality", summary: summary({ ascentM: null }), stretch: { ...flat, climbPerKm: null } });
    expect(r.verdict).toBe("fair");
    expect(r.reasons).toEqual(expect.arrayContaining(["climb_unknown", "surface_unknown"]));
    expect(r.reasons).not.toContain("flat");
  });
  it("compares with the race only when its climb is known", () => {
    const i = { ...at, purpose: "race_long", summary: summary({ ascentM: 150 }), stretch: null } as const;
    expect(assessFit({ ...i, raceGainPerKm: 14 }).reasons).toContain("like_race");
    expect(assessFit({ ...i, raceGainPerKm: 2 }).reasons).toContain("hillier_than_race");
    expect(assessFit(i).reasons.filter((r) => r.includes("race"))).toEqual([]);
  });
});

describe("generation by purpose", () => {
  it("validates the new fields", () => {
    expect(normalizeRouteRequest({ ...base, targetDistanceM: 8000 })).toMatchObject({ purpose: "any", workM: null, raceGainPerKm: null, passStartHalfway: false });
    for (const bad of [{ purpose: "fly" }, { workM: -1 }, { raceGainPerKm: "x" }, { passStartHalfway: 1 }]) {
      expect(() => normalizeRouteRequest({ ...base, targetDistanceM: 8000, ...bad })).toThrow();
    }
  });
  it("fast work: an out-and-back of the exact distance that says where to do the work", async () => {
    const p = provider((c, rt) => route(rt ? circleLoop(ORIGIN, rt * 3) : road(c[0]!, bearingTo(c[0]!, c[1]!), 4600)));
    const r = await generateRoutes({ ...base, targetDistanceM: 6500, purpose: "quality", workM: 800 }, { provider: p, maxRequests: 8 });
    const best = r.routes[0]!;
    expect(best).toMatchObject({ shape: "out_and_back", fit: { verdict: "good", purpose: "quality" } });
    expect(Math.abs(best.summary.distanceM - 6500)).toBeLessThan(5);
    expect(best.fit!.stretch!.toM - best.fit!.stretch!.fromM).toBe(800);
    expect(best.summary.ascentM).toBe(0); // not the provider's 999
    expect(p.calls).toBeLessThanOrEqual(8);
  });
  it("fast work: repeats a short circuit when that is what suits", async () => {
    const hilly = (m: number) => 100 + m * 0.08;
    const p = provider((c, rt) => route(rt ? circleLoop(ORIGIN, rt, { n: 200, eleAmplitude: 0 }) : road(c[0]!, bearingTo(c[0]!, c[1]!), 4600, hilly)));
    const r = await generateRoutes({ ...base, targetDistanceM: 8000, purpose: "intervals", workM: 1000 }, { provider: p, maxRequests: 8 });
    expect(r.routes[0]!.strategy).toBe("laps");
    expect(r.routes[0]!.summary.laps!.count).toBeGreaterThan(2);
    expect(r.routes[0]!.summary.repetitionRatio).toBeLessThan(0.05); // of one lap
    expect(Math.abs(r.routes[0]!.summary.deviationPct!)).toBeLessThan(5);
  });
  it("offers nothing, with the reason, when no route suits the session", async () => {
    const hilly = (m: number) => 100 + m * 0.08;
    const p = provider((c, rt) => route(rt ? circleLoop(ORIGIN, rt * 4, { eleAmplitude: 80 }) : road(c[0]!, bearingTo(c[0]!, c[1]!), 4600, hilly)));
    const e = await generateRoutes({ ...base, targetDistanceM: 6500, purpose: "quality", workM: 800 }, { provider: p, maxRequests: 8 }).catch((x: unknown) => x);
    expect(isRoutingError(e) && e.toJSON()).toMatchObject({ code: "no_valid_route", details: { dominant: "unsuited_for_session", reasons: expect.arrayContaining(["too_hilly"]) } });
  });
  it("easy: falls back to an out-and-back where no loop of that distance exists", async () => {
    const p = provider((c, rt) => route(rt ? circleLoop(ORIGIN, 12_000) : road(c[0]!, bearingTo(c[0]!, c[c.length - 2]!), 9000)));
    const r = await generateRoutes({ ...base, targetDistanceM: 5000, purpose: "easy" }, { provider: p, maxRequests: 8 });
    expect(r.routes[0]!.shape).toBe("out_and_back");
    expect(p.calls).toBeLessThanOrEqual(8);
  });
  it("long: passes by the start halfway", async () => {
    const p = provider((_, rt, call) => {
      const g = circleLoop(ORIGIN, rt!);
      return route(call % 2 ? g : g.map((x) => ({ ...x, lat: 2 * ORIGIN.lat - x.lat }))); // loop to the north, loop to the south
    });
    const r = await generateRoutes({ ...base, targetDistanceM: 16_000, purpose: "long", passStartHalfway: true }, { provider: p, maxRequests: 8 });
    const best = r.routes[0]!;
    expect(best.strategy).toBe("two_loops");
    expect(best.fit!.reasons).toContain("passes_start");
    const mid = best.geometry.findIndex((g, i) => i > 5 && polylineLengthM([g, ORIGIN]) < 1);
    expect(polylineLengthM(best.geometry.slice(0, mid + 1)) / best.summary.distanceM).toBeCloseTo(0.5, 1);
  });
});
