/** Route summary + data-quality flags (new; legacy only exposed distance/duration/ascent). */
import { computeGainLoss } from "./elevation";
import type { ProfileConfig } from "./profiles";
import {
  SURFACE_CLASSES,
  type DataQualityFlag,
  type GeoPoint,
  type RouteSummary,
  type SurfaceBreakdown,
  type SurfaceSummary,
  type ValidationIssue,
  type WayCategoryMetres,
  type WayTypeBreakdown,
} from "./types";

export const SUMMARY_RULES = {
  /** Unknown surface share above which `surface_unknown_high` is flagged (legacy MAX_IGNORED_RATIO). */
  surfaceUnknownHigh: 0.35,
  /** Minimum share of length that waycategory must cover to report a major-road ratio. */
  minWayCategoryCoverage: 0.5,
  elevationThresholdM: 3,
} as const;

export function summarizeSurface(surface: SurfaceBreakdown | null, distanceM: number): SurfaceSummary | null {
  if (!surface || !(distanceM > 0)) return null;
  const total = SURFACE_CLASSES.reduce((s, k) => s + surface[k], 0);
  if (total <= 0) return null;
  const ratios = Object.fromEntries(SURFACE_CLASSES.map((k) => [k, surface[k] / total])) as SurfaceBreakdown;
  const metres = Object.fromEntries(SURFACE_CLASSES.map((k) => [k, Math.round((surface[k] / total) * distanceM)])) as SurfaceBreakdown;
  return { metres, ratios, knownRatio: 1 - ratios.unknown };
}

export interface SummaryInput {
  geometry: readonly GeoPoint[];
  distanceM: number;
  providerDistanceM: number | null;
  providerDurationS: number | null;
  providerAscentM: number | null;
  providerDescentM: number | null;
  surface: SurfaceBreakdown | null;
  wayTypes: WayTypeBreakdown | null;
  wayCategories: WayCategoryMetres | null;
  targetDistanceM: number | null;
  paceSecPerKm: number | null;
  issues: readonly ValidationIssue[];
  profile: ProfileConfig;
}

export function majorRoadRatio(w: WayCategoryMetres | null): number | null {
  if (!w || w.classifiedM <= 0) return null;
  return Math.min(1, w.highway / w.classifiedM);
}

export function buildRouteSummary(input: SummaryInput): RouteSummary {
  const gl = computeGainLoss(input.geometry, SUMMARY_RULES.elevationThresholdM);
  const ascentM = input.providerAscentM ?? gl?.ascentM ?? null;
  const descentM = input.providerDescentM ?? gl?.descentM ?? null;
  const surface = summarizeSurface(input.surface, input.distanceM);
  const wcCoverage = input.wayCategories ? input.wayCategories.classifiedM / input.distanceM : 0;
  const major = wcCoverage >= SUMMARY_RULES.minWayCategoryCoverage ? majorRoadRatio(input.wayCategories) : null;

  const flags = new Set<DataQualityFlag>();
  if (!surface) flags.add("surface_data_missing");
  else if (surface.ratios.unknown > SUMMARY_RULES.surfaceUnknownHigh) flags.add("surface_unknown_high");
  if (!input.wayTypes) flags.add("waytype_data_missing");
  if (ascentM === null) flags.add("elevation_missing");
  if (major !== null && major > input.profile.majorRoadWarnRatio) flags.add("major_roads_present");
  for (const i of input.issues) {
    if (i.code === "distance_mismatch_provider") flags.add("provider_distance_mismatch");
    if (i.code === "start_snapped_far") flags.add("start_snapped_far");
    if (i.code === "repeated_segments") flags.add("repeated_segments");
  }

  return {
    distanceM: Math.round(input.distanceM),
    providerDistanceM: input.providerDistanceM === null ? null : Math.round(input.providerDistanceM),
    targetDistanceM: input.targetDistanceM,
    deviationPct:
      input.targetDistanceM === null ? null : Math.round(((input.distanceM - input.targetDistanceM) / input.targetDistanceM) * 1000) / 10,
    ascentM: ascentM === null ? null : Math.round(ascentM),
    descentM: descentM === null ? null : Math.round(descentM),
    minElevationM: gl?.minM ?? null,
    maxElevationM: gl?.maxM ?? null,
    estimatedDurationS: input.paceSecPerKm === null ? null : Math.round((input.distanceM / 1000) * input.paceSecPerKm),
    providerDurationS: input.providerDurationS === null ? null : Math.round(input.providerDurationS),
    surface,
    wayTypes: input.wayTypes,
    majorRoadRatio: major,
    dataQuality: [...flags],
  };
}
