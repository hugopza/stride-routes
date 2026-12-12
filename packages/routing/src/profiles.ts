/**
 * Activity profiles (replace the legacy asphalt / mixed / trail selector).
 *
 * Every profile maps EXPLICITLY to one ORS profile + options. Surface remains suitability
 * information used for soft scoring and data-quality flags, never a hard gate (except
 * ways that are forbidden for the activity, e.g. steps on a road bike).
 *
 * All numbers here are configuration (overridable via `deps.profiles`), not engine constants.
 */
import type { ElevationPreference, RouteProfile, SurfaceClass, WayTypeClass } from "./types";

export type OrsProfileName = "foot-walking" | "foot-hiking" | "cycling-road" | "cycling-regular" | "cycling-mountain";
export type ProfileFamily = "foot" | "bike";

export interface ProfileConfig {
  profile: RouteProfile;
  family: ProfileFamily;
  label: string;
  ors: {
    profile: OrsProfileName;
    /** ORS `options.avoid_features` (foot-*: ferries/fords/steps, cycling-*: ferries/fords/steps). */
    avoidFeatures: readonly ("ferries" | "fords" | "steps")[];
    /** cycling-* only: `profile_params.weightings.steepness_difficulty` (0-3) per elevation preference. */
    steepnessDifficulty?: Partial<Record<ElevationPreference, 0 | 1 | 2 | 3>>;
    /**
     * foot-* only: optional `profile_params.weightings` (green / quiet), plain numbers 0..1. Off: tested
     * live in 12-2026, the hosted server has no green / noise data for Spain, so they change nothing there.
     */
    footWeightings?: { green?: number; quiet?: number };
  };
  /** Desirability 0..1 per surface class, used for soft surface-suitability scoring. */
  surfaceDesirability: Record<Exclude<SurfaceClass, "unknown">, number>;
  /** Penalty applied when surface is unknown for the whole route (0..1). */
  unknownSurfacePenalty: number;
  /** Way types that disqualify a route above `maxM` metres. */
  forbiddenWayTypes: Partial<Record<WayTypeClass, { maxM: number }>>;
  /** Way types that only produce a warning above `ratio` of route length. */
  discouragedWayTypes: Partial<Record<WayTypeClass, { ratio: number }>>;
  /** Major roads (waycategory "Highway") share above which a warning is emitted. */
  majorRoadWarnRatio: number;
  /** Ascent per km (m/km) thresholds for elevation preference scoring. */
  elevation: { flatMaxGainPerKm: number; hillyMinGainPerKm: number };
  /** Allowed target distance range (m). Upper bound also respects the hosted ORS 100 km round-trip cap. */
  distanceRangeM: { min: number; max: number };
  /** Max straight vertex-to-vertex segment (m) before we suspect "no network" (straight line). */
  maxStraightSegmentM: number;
  /** Typical road-distance / straight-line ratio, used to place generated waypoints. */
  detourFactor: number;
}

const FOOT_FORBIDDEN: ProfileConfig["forbiddenWayTypes"] = { ferry: { maxM: 0 } };
const BIKE_FORBIDDEN: ProfileConfig["forbiddenWayTypes"] = { ferry: { maxM: 0 }, steps: { maxM: 30 } };

export const DEFAULT_PROFILES: Readonly<Record<RouteProfile, ProfileConfig>> = {
  run_urban: {
    profile: "run_urban",
    family: "foot",
    label: "Urban running",
    ors: { profile: "foot-walking", avoidFeatures: ["ferries", "steps"] },
    // Does not require asphalt: parks, greenways and compacted paths are equally good.
    surfaceDesirability: { paved: 1, compacted: 1, unpaved: 0.75, other: 0.8 },
    unknownSurfacePenalty: 0.2,
    forbiddenWayTypes: FOOT_FORBIDDEN,
    discouragedWayTypes: { state_road: { ratio: 0.15 }, steps: { ratio: 0.03 } },
    majorRoadWarnRatio: 0.1,
    elevation: { flatMaxGainPerKm: 8, hillyMinGainPerKm: 25 },
    distanceRangeM: { min: 1_000, max: 50_000 },
    maxStraightSegmentM: 1_000,
    detourFactor: 1.3,
  },
  run_trail: {
    profile: "run_trail",
    family: "foot",
    label: "Trail running",
    ors: { profile: "foot-hiking", avoidFeatures: ["ferries"] },
    surfaceDesirability: { paved: 0.2, compacted: 0.75, unpaved: 1, other: 0.6 },
    unknownSurfacePenalty: 0.4,
    forbiddenWayTypes: FOOT_FORBIDDEN,
    discouragedWayTypes: { state_road: { ratio: 0.1 } },
    majorRoadWarnRatio: 0.05,
    elevation: { flatMaxGainPerKm: 10, hillyMinGainPerKm: 30 },
    distanceRangeM: { min: 1_000, max: 50_000 },
    maxStraightSegmentM: 1_200,
    detourFactor: 1.4,
  },
  walk_urban: {
    profile: "walk_urban",
    family: "foot",
    label: "Walking",
    ors: { profile: "foot-walking", avoidFeatures: ["ferries"] },
    surfaceDesirability: { paved: 1, compacted: 1, unpaved: 0.8, other: 0.9 },
    unknownSurfacePenalty: 0.2,
    forbiddenWayTypes: FOOT_FORBIDDEN,
    discouragedWayTypes: { state_road: { ratio: 0.15 } },
    majorRoadWarnRatio: 0.1,
    elevation: { flatMaxGainPerKm: 8, hillyMinGainPerKm: 25 },
    distanceRangeM: { min: 500, max: 30_000 },
    maxStraightSegmentM: 1_000,
    detourFactor: 1.3,
  },
  hike: {
    profile: "hike",
    family: "foot",
    label: "Hiking",
    ors: { profile: "foot-hiking", avoidFeatures: ["ferries"] },
    surfaceDesirability: { paved: 0.2, compacted: 0.7, unpaved: 1, other: 0.6 },
    unknownSurfacePenalty: 0.4,
    forbiddenWayTypes: FOOT_FORBIDDEN,
    discouragedWayTypes: { state_road: { ratio: 0.1 } },
    majorRoadWarnRatio: 0.05,
    elevation: { flatMaxGainPerKm: 12, hillyMinGainPerKm: 40 },
    distanceRangeM: { min: 1_000, max: 40_000 },
    maxStraightSegmentM: 1_200,
    detourFactor: 1.4,
  },
  bike_road: {
    profile: "bike_road",
    family: "bike",
    label: "Road cycling",
    ors: {
      profile: "cycling-road",
      avoidFeatures: ["ferries", "steps"],
      steepnessDifficulty: { flat: 0, hilly: 3 },
    },
    surfaceDesirability: { paved: 1, compacted: 0.3, unpaved: 0, other: 0.5 },
    unknownSurfacePenalty: 0.3,
    forbiddenWayTypes: BIKE_FORBIDDEN,
    discouragedWayTypes: { track: { ratio: 0.1 }, path: { ratio: 0.1 } },
    majorRoadWarnRatio: 0.3,
    elevation: { flatMaxGainPerKm: 6, hillyMinGainPerKm: 15 },
    distanceRangeM: { min: 5_000, max: 100_000 },
    maxStraightSegmentM: 3_000,
    detourFactor: 1.25,
  },
  bike_gravel: {
    profile: "bike_gravel",
    family: "bike",
    label: "Gravel / mixed cycling",
    ors: {
      profile: "cycling-regular",
      avoidFeatures: ["ferries", "steps"],
      steepnessDifficulty: { flat: 0, hilly: 2 },
    },
    surfaceDesirability: { paved: 0.5, compacted: 1, unpaved: 0.9, other: 0.5 },
    unknownSurfacePenalty: 0.3,
    forbiddenWayTypes: BIKE_FORBIDDEN,
    discouragedWayTypes: { state_road: { ratio: 0.15 } },
    majorRoadWarnRatio: 0.15,
    elevation: { flatMaxGainPerKm: 6, hillyMinGainPerKm: 15 },
    distanceRangeM: { min: 3_000, max: 100_000 },
    maxStraightSegmentM: 3_000,
    detourFactor: 1.3,
  },
  bike_mtb: {
    profile: "bike_mtb",
    family: "bike",
    label: "Mountain biking",
    ors: {
      profile: "cycling-mountain",
      avoidFeatures: ["ferries"],
      steepnessDifficulty: { flat: 0, hilly: 3 },
    },
    surfaceDesirability: { paved: 0.2, compacted: 0.6, unpaved: 1, other: 0.5 },
    unknownSurfacePenalty: 0.4,
    forbiddenWayTypes: { ferry: { maxM: 0 } },
    discouragedWayTypes: { state_road: { ratio: 0.1 } },
    majorRoadWarnRatio: 0.05,
    elevation: { flatMaxGainPerKm: 8, hillyMinGainPerKm: 25 },
    distanceRangeM: { min: 3_000, max: 80_000 },
    maxStraightSegmentM: 2_000,
    detourFactor: 1.4,
  },
};

export type ProfileOverrides = Partial<Record<RouteProfile, Partial<ProfileConfig>>>;

export function resolveProfile(profile: RouteProfile, overrides?: ProfileOverrides): ProfileConfig {
  const base = DEFAULT_PROFILES[profile];
  const o = overrides?.[profile];
  if (!o) return base;
  return { ...base, ...o, ors: { ...base.ors, ...(o.ors ?? {}) } };
}
