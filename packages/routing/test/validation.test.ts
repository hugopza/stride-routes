import { describe, expect, it } from "vitest";
import { offsetPoint, polylineLengthM } from "../src/geo";
import { DEFAULT_PROFILES } from "../src/profiles";
import {
  closureGapM,
  findDuplicateAlternatives,
  findLongSegments,
  isStraightLineOnly,
  jaccard,
  loopCompactness,
  repetitionRatio,
  routeCells,
  validateRoute,
  type ValidationContext,
} from "../src/validation";
import type { GeoPoint, WayTypeBreakdown } from "../src/types";
import { circleLoop, mirrored, ORIGIN, staircase, through } from "./fixtures";

const ctx = (over: Partial<ValidationContext> = {}): ValidationContext => ({
  shape: "loop",
  profile: DEFAULT_PROFILES.run_urban,
  start: ORIGIN,
  end: null,
  targetDistanceM: 10_000,
  tolerance: 0.1,
  ...over,
});

const route = (geometry: GeoPoint[], extra: { wayTypes?: WayTypeBreakdown | null; providerDistanceM?: number | null } = {}) => ({
  geometry,
  distanceM: polylineLengthM(geometry),
  providerDistanceM: extra.providerDistanceM ?? null,
  wayTypes: extra.wayTypes ?? null,
  wayCategories: null,
});

const codes = (issues: { code: string; severity: string }[], severity = "error") => issues.filter((i) => i.severity === severity).map((i) => i.code);

describe("primitive geometry checks", () => {
  it("detects long straight segments (no network)", () => {
    const g = [ORIGIN, offsetPoint(ORIGIN, 100, 90), offsetPoint(ORIGIN, 2_100, 90)];
    expect(findLongSegments(g, 1000)).toHaveLength(1);
    expect(findLongSegments(staircase(ORIGIN, offsetPoint(ORIGIN, 3000, 45)), 1000)).toHaveLength(0);
  });

  it("detects straight-line-only geometries, open and there-and-back", () => {
    const a = ORIGIN;
    const b = offsetPoint(ORIGIN, 2000, 30);
    expect(isStraightLineOnly([a, b], 5, 300)).toBe(true);
    const collinear = [0, 500, 1000, 1500, 2000].map((d) => offsetPoint(a, d, 30));
    expect(isStraightLineOnly(collinear, 5, 300)).toBe(true);
    expect(isStraightLineOnly([...collinear, ...collinear.slice(0, -1).reverse()], 5, 300)).toBe(true);
    expect(isStraightLineOnly(staircase(a, b), 5, 300)).toBe(false);
    expect(isStraightLineOnly(circleLoop(a, 5000), 5, 300)).toBe(false);
  });

  it("measures loop closure", () => {
    expect(closureGapM(circleLoop(ORIGIN, 5000))).toBeLessThan(1);
    const open = staircase(ORIGIN, offsetPoint(ORIGIN, 1500, 0));
    expect(closureGapM(open)).toBeGreaterThan(1400);
  });

  it("repetition ratio: ~0 for a circle, ~0.5 for a pure out-and-back", () => {
    expect(repetitionRatio(circleLoop(ORIGIN, 8000))).toBeLessThan(0.03);
    const oab = mirrored(staircase(ORIGIN, offsetPoint(ORIGIN, 4000, 60)));
    const r = repetitionRatio(oab);
    expect(r).toBeGreaterThan(0.4);
    expect(r).toBeLessThanOrEqual(0.5);
  });

  it("compactness: circle ≈ 1, out-and-back ≈ 0", () => {
    expect(loopCompactness(circleLoop(ORIGIN, 8000))).toBeGreaterThan(0.95);
    expect(loopCompactness(mirrored(staircase(ORIGIN, offsetPoint(ORIGIN, 4000, 60))))).toBeLessThan(0.02);
  });

  it("jaccard / duplicates between alternatives", () => {
    const a = circleLoop(ORIGIN, 8000);
    const aShifted = a.map((p) => ({ lat: p.lat + 0.00003, lng: p.lng })); // ~3 m offset
    const b = circleLoop(ORIGIN, 8000).map((p) => ({ lat: 2 * ORIGIN.lat - p.lat, lng: p.lng })); // mirrored south
    expect(jaccard(routeCells(a), routeCells(aShifted))).toBeGreaterThan(0.7);
    expect(jaccard(routeCells(a), routeCells(b))).toBeLessThan(0.1);
    const dups = findDuplicateAlternatives([a, b, aShifted]);
    expect(dups).toEqual([{ a: 0, b: 2, similarity: expect.any(Number) }]);
  });
});

describe("validateRoute", () => {
  it("accepts a good loop", () => {
    const issues = validateRoute(route(circleLoop(ORIGIN, 10_000)), ctx());
    expect(codes(issues)).toEqual([]);
  });

  it("rejects empty geometry", () => {
    expect(codes(validateRoute(route([ORIGIN]), ctx()))).toEqual(["empty_geometry"]);
  });

  it("rejects distance deviation beyond tolerance (both directions) in every shape", () => {
    expect(codes(validateRoute(route(circleLoop(ORIGIN, 14_000)), ctx()))).toContain("distance_deviation");
    expect(codes(validateRoute(route(circleLoop(ORIGIN, 7_000)), ctx()))).toContain("distance_deviation");
    expect(codes(validateRoute(route(circleLoop(ORIGIN, 10_800)), ctx()))).not.toContain("distance_deviation");
    const p2p = staircase(ORIGIN, offsetPoint(ORIGIN, 14_000, 0));
    expect(codes(validateRoute(route(p2p), ctx({ shape: "point_to_point", end: p2p[p2p.length - 1]!, targetDistanceM: 5_000 })))).toContain(
      "distance_deviation",
    );
  });

  it("rejects an open polyline returned for a loop", () => {
    const open = staircase(ORIGIN, offsetPoint(ORIGIN, 3500, 45));
    expect(codes(validateRoute(route(open), ctx({ targetDistanceM: polylineLengthM(open) })))).toContain("loop_not_closed");
  });

  it("rejects a degenerate loop (there-and-back disguised as loop)", () => {
    const g = mirrored(staircase(ORIGIN, offsetPoint(ORIGIN, 3500, 45)));
    const c = codes(validateRoute(route(g), ctx({ targetDistanceM: polylineLengthM(g) })));
    expect(c).toContain("loop_mostly_repeated");
    expect(c).toContain("degenerate_loop");
  });

  it("does not flag repetition for out_and_back shape", () => {
    const g = mirrored(staircase(ORIGIN, offsetPoint(ORIGIN, 3500, 45)));
    expect(codes(validateRoute(route(g), ctx({ shape: "out_and_back", targetDistanceM: polylineLengthM(g) })))).toEqual([]);
  });

  it("rejects straight lines and unrouted segments", () => {
    const g = [ORIGIN, offsetPoint(ORIGIN, 5000, 0), ORIGIN];
    const c = codes(validateRoute(route(g), ctx()));
    expect(c).toContain("straight_line_only");
    expect(c).toContain("unrouted_segment");
  });

  it("rejects forbidden way types reported by the provider and warns on discouraged ones", () => {
    const g = circleLoop(ORIGIN, 10_000);
    const wt = (over: Partial<WayTypeBreakdown>): WayTypeBreakdown => ({
      state_road: 0, road: 0, street: 10_000, path: 0, track: 0, cycleway: 0, footway: 0, steps: 0, ferry: 0, construction: 0, unknown: 0, ...over,
    });
    expect(codes(validateRoute(route(g, { wayTypes: wt({ ferry: 400 }) }), ctx()))).toContain("forbidden_way");
    expect(codes(validateRoute(route(g, { wayTypes: wt({ steps: 200 }) }), ctx({ profile: DEFAULT_PROFILES.bike_road, targetDistanceM: 10_000 })))).toContain(
      "forbidden_way",
    );
    // steps are fine for runners (only a warning above 3 %)
    const runIssues = validateRoute(route(g, { wayTypes: wt({ steps: 500 }) }), ctx());
    expect(codes(runIssues)).toEqual([]);
    expect(codes(runIssues, "warning")).toContain("discouraged_way");
  });

  it("warns when the start snapped far and when provider distance mismatches", () => {
    const g = circleLoop(offsetPoint(ORIGIN, 300, 0), 10_000);
    const issues = validateRoute(route(g, { providerDistanceM: 13_000 }), ctx());
    expect(codes(issues, "warning")).toEqual(expect.arrayContaining(["start_snapped_far", "distance_mismatch_provider"]));
  });

  it("point-to-point: errors when the route ends far from the destination", () => {
    const end = offsetPoint(ORIGIN, 3000, 90);
    const g = through([ORIGIN, offsetPoint(ORIGIN, 2000, 90)]);
    expect(codes(validateRoute(route(g), ctx({ shape: "point_to_point", end, targetDistanceM: null })))).toContain("end_snapped_far");
  });
});
