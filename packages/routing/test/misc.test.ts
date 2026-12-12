import { describe, expect, it } from "vitest";
import { ORS_ATTRIBUTION, OSM_ATTRIBUTION, ROUTING_ATTRIBUTION } from "../src/attribution";
import { computeGainLoss, elevationProfile } from "../src/elevation";
import { InvalidRequestError } from "../src/errors";
import { hash128, legacyFnv1a32, routeFingerprint } from "../src/fingerprint";
import { midpoint, offsetPoint, resample, polylineLengthM } from "../src/geo";
import { escapeXml, gpxFileName, routeToGpx } from "../src/gpx";
import { DEFAULT_PROFILES } from "../src/profiles";
import { normalizeRouteRequest } from "../src/request";
import { compareScores, pickDiverse, type Score } from "../src/scoring";
import { buildRouteSummary } from "../src/summary";
import type { GeoPoint } from "../src/types";
import { circleLoop, ORIGIN } from "./fixtures";
import * as api from "../src/index";

describe("attribution", () => {
  it("exports a constant crediting OSM (ODbL) and openrouteservice", () => {
    expect(ROUTING_ATTRIBUTION).toContain("OpenStreetMap contributors");
    expect(ROUTING_ATTRIBUTION).toContain("ODbL");
    expect(ROUTING_ATTRIBUTION).toContain("openrouteservice");
    expect(ROUTING_ATTRIBUTION).toContain(OSM_ATTRIBUTION);
    expect(ROUTING_ATTRIBUTION).toContain(ORS_ATTRIBUTION);
    expect(api.ROUTING_ATTRIBUTION).toBe(ROUTING_ATTRIBUTION);
  });
});

describe("geo", () => {
  it("antimeridian-safe midpoint", () => {
    expect(midpoint({ lat: 0, lng: 179.9 }, { lat: 0, lng: -179.9 }).lng).toBeCloseTo(-180, 5);
  });
  it("resample keeps total length", () => {
    const g = circleLoop(ORIGIN, 5000);
    expect(polylineLengthM(resample(g, 10))).toBeCloseTo(polylineLengthM(g), -1);
  });
});

describe("elevation", () => {
  it("hysteresis ignores sub-threshold noise and reports ascent + descent", () => {
    const g: GeoPoint[] = [0, 1, 0, 1, 0, 10, 20, 15, 5].map((e, i) => ({ ...offsetPoint(ORIGIN, i * 50, 0), ele: 100 + e }));
    const gl = computeGainLoss(g, 3)!;
    expect(gl.ascentM).toBe(20);
    expect(gl.descentM).toBe(15);
    expect(gl.minM).toBe(100);
    expect(gl.maxM).toBe(120);
  });
  it("returns null (not 0) when elevation is missing", () => {
    expect(computeGainLoss([ORIGIN, offsetPoint(ORIGIN, 100, 0)])).toBeNull();
    expect(elevationProfile([ORIGIN, offsetPoint(ORIGIN, 100, 0)])).toBeNull();
  });
  it("profile is downsampled", () => {
    const p = elevationProfile(circleLoop(ORIGIN, 20_000, { eleAmplitude: 30 }), 50)!;
    expect(p).toHaveLength(50);
    expect(p[49]!.distanceM).toBeGreaterThan(19_000);
  });
});

describe("gpx", () => {
  const g = circleLoop(ORIGIN, 2000, { n: 10, eleAmplitude: 5 });
  it("produces GPX 1.1 with escaped name, elevation, bounds and OSM attribution", () => {
    const xml = routeToGpx(g, { name: `Tom & "Jerry" <loop>\u0000`, time: new Date("2026-12-10T07:30:00Z") });
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('<gpx version="1.1"');
    expect(xml).toContain('xmlns="http://www.topografix.com/GPX/1/1"');
    expect(xml).toContain("<name>Tom &amp; &quot;Jerry&quot; &lt;loop&gt;</name>");
    expect(xml).not.toContain("\u0000");
    expect(xml).toContain("<ele>");
    expect(xml).toContain("<bounds ");
    expect(xml).toContain("OpenStreetMap contributors");
    expect((xml.match(/<trkpt /g) ?? []).length).toBe(g.length);
    // metadata child order per GPX 1.1 schema: name, desc?, copyright, link, time, bounds
    const order = ["<name>", "<copyright", "<link", "<time>", "<bounds"].map((t) => xml.indexOf(t));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
  it("rejects invalid coordinates", () => {
    expect(() => routeToGpx([ORIGIN, { lat: 91, lng: 0 }], { name: "x" })).toThrow(/invalid coordinate/);
    expect(() => routeToGpx([ORIGIN, { lat: Number.NaN, lng: 0 }], { name: "x" })).toThrow();
  });
  it("escapeXml and deterministic filename", () => {
    expect(escapeXml("a'b")).toBe("a&apos;b");
    expect(gpxFileName("  Morning Loop!! ", new Date("2026-12-10T07:30:05Z"))).toBe("morning-loop-20261210-073005.gpx");
  });
});

describe("fingerprint", () => {
  it("depends on geometry + profile only, versioned, 128-bit", () => {
    const g = circleLoop(ORIGIN, 3000);
    const id = routeFingerprint("run_urban", g);
    expect(id).toMatch(/^fp2_[0-9a-f]{32}$/);
    expect(routeFingerprint("run_urban", g)).toBe(id);
    expect(routeFingerprint("bike_road", g)).not.toBe(id);
    expect(routeFingerprint("run_urban", [...g].reverse())).not.toBe(id);
    expect(hash128("a")).not.toBe(hash128("b"));
    expect(legacyFnv1a32("abc")).toBe("1a47e90b");
  });
});

describe("request normalization", () => {
  it("applies defaults", () => {
    const r = normalizeRouteRequest({ profile: "hike", shape: "loop", start: ORIGIN, targetDistanceM: 8000 });
    expect(r).toMatchObject({ elevation: "any", alternatives: 2, tolerance: 0.1, seed: 0, waypoints: [], end: null });
  });
  it("collects all issues", () => {
    try {
      normalizeRouteRequest({ profile: "skate", shape: "spiral", start: { lat: "1", lng: 2 }, alternatives: 7, tolerance: 2, waypoints: [ORIGIN, ORIGIN, ORIGIN, ORIGIN] });
      expect.unreachable();
    } catch (e) {
      const fields = (e as InvalidRequestError).issues.map((i) => i.field);
      expect(fields).toEqual(expect.arrayContaining(["profile", "shape", "start", "alternatives", "tolerance", "waypoints"]));
    }
  });
  it("requires end for point_to_point, pace with duration, and profile distance range", () => {
    expect(() => normalizeRouteRequest({ profile: "run_urban", shape: "point_to_point", start: ORIGIN })).toThrow(InvalidRequestError);
    expect(() => normalizeRouteRequest({ profile: "run_urban", shape: "loop", start: ORIGIN, targetDurationS: 1800 })).toThrow(/paceSecPerKm/);
    expect(() => normalizeRouteRequest({ profile: "run_urban", shape: "loop", start: ORIGIN, targetDistanceM: 120_000 })).toThrow(/between/);
    expect(() => normalizeRouteRequest({ profile: "run_urban", shape: "loop", start: { lat: 89, lng: 0 }, targetDistanceM: 5000 })).toThrow(/latitude/);
  });
});

describe("scoring", () => {
  it("ranking is transitive (legacy tie-window counterexample 10.0/10.2/10.4 km with hard 3/2/1)", () => {
    const s = (km: number, hard: number): Score => ({ hard, preference: 0, total: hard, distanceErrorM: Math.abs(km - 10) * 1000 });
    const a = s(10.0, 3), b = s(10.2, 2), c = s(10.4, 1);
    const orders = [[a, b, c], [c, b, a], [b, a, c], [c, a, b]].map((arr) => [...arr].sort((x, y) => compareScores(x, y, 10_000)));
    for (const o of orders) expect(o).toEqual(orders[0]);
  });
  it("pickDiverse never backfills with weak candidates", () => {
    const items = [{ s: { hard: 0, preference: 0, total: 0, distanceErrorM: 0 } }, { s: { hard: 5, preference: 0, total: 5, distanceErrorM: 0 } }];
    const { picked, belowQuality } = pickDiverse(items, 3, (i) => i.s, () => 0, { targetDistanceM: 10_000, duplicateThreshold: 0.7 });
    expect(picked).toHaveLength(1);
    expect(belowQuality).toBe(1);
  });
});

describe("summary", () => {
  it("flags missing data instead of inventing zeros", () => {
    const g = circleLoop(ORIGIN, 5000);
    const s = buildRouteSummary({
      geometry: g, distanceM: 5000, providerDistanceM: null, providerDurationS: null,
      surface: null, wayTypes: null, wayCategories: null, targetDistanceM: 5000, paceSecPerKm: null, turnsPerKm: 0, repetitionRatio: 0, laps: null, issues: [], profile: DEFAULT_PROFILES.run_trail,
    });
    expect(s.ascentM).toBeNull();
    expect(s.majorRoadRatio).toBeNull();
    expect(s.surface).toBeNull();
    expect(s.estimatedDurationS).toBeNull();
    expect(s.dataQuality).toEqual(expect.arrayContaining(["surface_data_missing", "waytype_data_missing", "elevation_missing"]));
  });
  it("computes surface breakdown, deviation and high-unknown flag", () => {
    const g = circleLoop(ORIGIN, 10_000);
    const s = buildRouteSummary({
      geometry: g, distanceM: 10_500, providerDistanceM: 10_500, providerDurationS: 7000,
      surface: { paved: 2000, compacted: 1000, unpaved: 2000, other: 0, unknown: 5500 }, wayTypes: null,
      wayCategories: { highway: 2100, tollways: 0, steps: 0, ferry: 0, ford: 0, classifiedM: 10_500 },
      targetDistanceM: 10_000, paceSecPerKm: 300, turnsPerKm: 0, repetitionRatio: 0, laps: null, issues: [], profile: DEFAULT_PROFILES.run_urban,
    });
    expect(s.deviationPct).toBe(5);
    expect(s.surface!.ratios.unknown).toBeCloseTo(5500 / 10500);
    expect(s.dataQuality).toEqual(expect.arrayContaining(["surface_unknown_high", "major_roads_present"]));
    expect(s.majorRoadRatio).toBeCloseTo(0.2);
    expect(s.estimatedDurationS).toBe(3150);
  });
});
