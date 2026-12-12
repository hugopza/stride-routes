/**
 * Core types for @stride/routing.
 *
 * Units: metres, seconds, degrees (WGS84). Missing data is `null`, never `0`.
 */

export interface LatLng {
  lat: number;
  lng: number;
}

/** A geometry vertex. `ele` (metres) is omitted when the provider gave no elevation. */
export interface GeoPoint extends LatLng {
  ele?: number;
}

export const ROUTE_PROFILES = [
  "run_urban",
  "run_trail",
  "walk_urban",
  "hike",
  "bike_road",
  "bike_gravel",
  "bike_mtb",
] as const;
export type RouteProfile = (typeof ROUTE_PROFILES)[number];

export const ROUTE_SHAPES = ["loop", "out_and_back", "point_to_point"] as const;
export type RouteShape = (typeof ROUTE_SHAPES)[number];
/** `auto`: the engine chooses loops, laps of a short circuit or out-and-back from the purpose. */
export type RequestedShape = RouteShape | "auto";

/**
 * What the run is for:
 * - easy / long: pleasant, varied, little repetition
 * - race_long: long run, resembling the race course when `raceGainPerKm` is known
 * - quality: goal pace, threshold, tests (continuous and flat)
 * - intervals: short repeats on a clean stretch
 */
export const ROUTE_PURPOSES = ["any", "easy", "long", "race_long", "quality", "intervals"] as const;
export type RoutePurpose = (typeof ROUTE_PURPOSES)[number];

export const ELEVATION_PREFERENCES = ["flat", "any", "hilly"] as const;
export type ElevationPreference = (typeof ELEVATION_PREFERENCES)[number];

/** What the caller (route handler) sends. */
export interface RouteRequest {
  profile: RouteProfile;
  shape: RequestedShape;
  start: LatLng;
  /** Required for `point_to_point`, ignored otherwise. */
  end?: LatLng;
  /** Target distance in metres. Either this or duration+pace (optional for point_to_point). */
  targetDistanceM?: number;
  /** Target duration in seconds, combined with `paceSecPerKm` to derive a distance. */
  targetDurationS?: number;
  /** Pace in seconds per km. Used for duration->distance and for the ETA in the summary. */
  paceSecPerKm?: number;
  elevation?: ElevationPreference;
  /** User-chosen via points (max 3). */
  waypoints?: LatLng[];
  /** Number of distinct alternatives wanted (1-3). */
  alternatives?: number;
  /** Accepted relative distance deviation, e.g. 0.1 = +/-10 %. */
  tolerance?: number;
  purpose?: RoutePurpose;
  /** Length of one hard bout (m): the stretch that must be flat and continuous. */
  workM?: number;
  /** Warm-up before the work (m). */
  warmupM?: number;
  /** Climb of the race course in m/km. Leave out when unknown: it is never guessed. */
  raceGainPerKm?: number;
  /** Loops only: pass by the start about halfway (water, toilet). */
  passStartHalfway?: boolean;
  /** Variation seed ("regenerate" button). Same request + seed => same provider queries. */
  seed?: number;
}

export interface NormalizedRouteRequest {
  profile: RouteProfile;
  shape: RequestedShape;
  start: LatLng;
  end: LatLng | null;
  targetDistanceM: number | null;
  distanceSource: "distance" | "duration_pace" | "none";
  paceSecPerKm: number | null;
  elevation: ElevationPreference;
  waypoints: LatLng[];
  alternatives: number;
  tolerance: number;
  purpose: RoutePurpose;
  workM: number | null;
  warmupM: number | null;
  raceGainPerKm: number | null;
  passStartHalfway: boolean;
  seed: number;
}

// ---------------------------------------------------------------------------
// Surface / way-type model (kept as suitability information, not as selector)
// ---------------------------------------------------------------------------

export const SURFACE_CLASSES = ["paved", "compacted", "unpaved", "other", "unknown"] as const;
export type SurfaceClass = (typeof SURFACE_CLASSES)[number];
/** Metres per surface class. */
export type SurfaceBreakdown = Record<SurfaceClass, number>;

export const WAY_TYPE_CLASSES = [
  "state_road",
  "road",
  "street",
  "path",
  "track",
  "cycleway",
  "footway",
  "steps",
  "ferry",
  "construction",
  "unknown",
] as const;
export type WayTypeClass = (typeof WAY_TYPE_CLASSES)[number];
/** Metres per way type. */
export type WayTypeBreakdown = Record<WayTypeClass, number>;

/**
 * Metres flagged by each ORS `waycategory` bit (1 Highway, 2 Tollways, 4 Steps, 8 Ferry, 16 Ford;
 * verified against the ORS docs 2026-12-10). Bits overlap, so these do not sum to the total.
 * `classifiedM` is the length covered by the provider summary (may be < route length).
 */
export interface WayCategoryMetres {
  highway: number;
  tollways: number;
  steps: number;
  ferry: number;
  ford: number;
  classifiedM: number;
}

/** Vertex range [from, to] of one way type. */
export interface WayTypeSpan {
  from: number;
  to: number;
  type: WayTypeClass;
}

/** A single route as returned by a provider, before validation / scoring. */
export interface ProviderRoute {
  geometry: GeoPoint[];
  /** Provider-reported distance; `null` if absent. The engine re-measures the geometry anyway. */
  distanceM: number | null;
  durationS: number | null;
  ascentM: number | null;
  descentM: number | null;
  surface: SurfaceBreakdown | null;
  wayTypes: WayTypeBreakdown | null;
  wayCategories: WayCategoryMetres | null;
  /** Where each way type is along the geometry; absent/null when the provider does not say. */
  wayTypeSpans?: WayTypeSpan[] | null;
  /**
   * Provider evidence that the geometry follows the routing graph. "routed" when the provider
   * returned per-way extras (surface / waytype) covering the route; "unknown" otherwise. Pure
   * geometric straightness is only a hard failure without such evidence.
   */
  networkEvidence: "routed" | "unknown";
}

// ---------------------------------------------------------------------------
// Validation / summary / output
// ---------------------------------------------------------------------------

export type ValidationIssueCode =
  | "empty_geometry"
  | "geometry_too_large"
  | "straight_line_only"
  | "unrouted_segment"
  | "distance_deviation"
  | "distance_mismatch_provider"
  | "loop_not_closed"
  | "loop_mostly_repeated"
  | "repeated_segments"
  | "degenerate_loop"
  | "forbidden_way"
  | "discouraged_way"
  | "start_snapped_far"
  | "start_too_far"
  | "end_snapped_far"
  | "waypoint_missed"
  | "return_leg_diverges"
  | "duplicate_alternative";

export interface ValidationIssue {
  code: ValidationIssueCode;
  severity: "error" | "warning";
  message: string;
  value?: number;
  threshold?: number;
}

export type DataQualityFlag =
  | "surface_data_missing"
  | "surface_unknown_high"
  | "waytype_data_missing"
  | "elevation_missing"
  | "provider_distance_mismatch"
  | "start_snapped_far"
  | "major_roads_present"
  | "repeated_segments";

export interface SurfaceSummary {
  metres: SurfaceBreakdown;
  /** Ratios over the full route length (sum to 1). */
  ratios: SurfaceBreakdown;
  /** Share of route length whose surface is known (not `unknown`). */
  knownRatio: number;
}

export interface RouteSummary {
  /** Measured length of the returned geometry (canonical). */
  distanceM: number;
  providerDistanceM: number | null;
  targetDistanceM: number | null;
  /** Signed deviation in percent ((actual - target) / target * 100), null without target. */
  deviationPct: number | null;
  ascentM: number | null;
  descentM: number | null;
  minElevationM: number | null;
  maxElevationM: number | null;
  /** distance x pace when a pace was given, else null. */
  estimatedDurationS: number | null;
  /** Provider ETA (profile default speed, rarely meaningful for running). */
  providerDurationS: number | null;
  surface: SurfaceSummary | null;
  wayTypes: WayTypeBreakdown | null;
  /** Share of length on roads flagged "highway" by the provider, null if unknown. */
  majorRoadRatio: number | null;
  /** Share on state roads, null if unknown. */
  stateRoadRatio: number | null;
  /** Metres of steps, null if unknown. */
  stepsM: number | null;
  /** Share on footways (pavements included), paths, tracks and cycleways. Null if unknown. */
  pedestrianRatio: number | null;
  /** Direction changes of 45 degrees or more per km. */
  turnsPerKm: number;
  /** Share of the route (of one lap, when there are laps) that retraces itself. */
  repetitionRatio: number;
  /** Set when the route is a short circuit run several times. */
  laps: { count: number; lapM: number } | null;
  dataQuality: DataQualityFlag[];
}

export type CandidateStrategy =
  | "round_trip"
  | "waypoint_pattern"
  | "detour"
  | "directions"
  | "out_and_back"
  | "laps"
  | "two_loops";

/** Best place on the route for the hard work. Distances from the start. */
export interface RouteStretch {
  fromM: number;
  toM: number;
  turnsPerKm: number;
  /** Larger of climb and descent, m/km. Null without elevation. */
  climbPerKm: number | null;
}

export type RouteFitReason =
  | "flat"
  | "continuous"
  | "firm_surface"
  | "laps"
  | "out_and_back"
  | "varied"
  | "pedestrian"
  | "passes_start"
  | "like_race"
  | "hillier_than_race"
  | "flatter_than_race"
  | "some_turns"
  | "many_turns"
  | "some_climb"
  | "too_hilly"
  | "hilly"
  | "climb_unknown"
  | "surface_unknown"
  | "loose_surface"
  | "no_clean_stretch"
  | "steps"
  | "major_roads"
  | "repeated";

/** Why the route suits the session. Routes that do not suit it are never returned. */
export interface RouteFit {
  purpose: RoutePurpose;
  verdict: "good" | "fair";
  reasons: RouteFitReason[];
  stretch: RouteStretch | null;
}

export interface GeneratedRoute {
  /** Stable fingerprint of profile + geometry. */
  id: string;
  /** 1-based rank among the returned alternatives. */
  rank: number;
  profile: RouteProfile;
  shape: RouteShape;
  geometry: GeoPoint[];
  summary: RouteSummary;
  /** Null when no purpose was given. */
  fit: RouteFit | null;
  /** Non-blocking issues only (routes with errors are never returned). */
  warnings: ValidationIssue[];
  /** Lower is better. */
  score: number;
  strategy: CandidateStrategy;
  attribution: string;
  engineVersion: string;
}

export interface GenerateRoutesResult {
  routes: GeneratedRoute[];
  requestedAlternatives: number;
  providerRequests: number;
  /** Why candidates were dropped (counts per reason). */
  rejected: Record<string, number>;
  /** Human-readable notes, e.g. "Only 1 of 3 distinct alternatives found." */
  notes: string[];
  request: NormalizedRouteRequest;
  attribution: string;
  engineVersion: string;
}
