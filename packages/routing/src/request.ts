/**
 * Runtime validation + normalization of an untrusted RouteRequest (it arrives as JSON from the
 * client). Rewritten: legacy accepted numeric inputs without range/finiteness checks.
 */
import { InvalidRequestError, type RequestIssue } from "./errors";
import { isFiniteLatLng } from "./geo";
import { resolveProfile, type ProfileOverrides } from "./profiles";
import {
  ELEVATION_PREFERENCES,
  ROUTE_PROFILES,
  ROUTE_PURPOSES,
  ROUTE_SHAPES,
  type ElevationPreference,
  type LatLng,
  type NormalizedRouteRequest,
  type RequestedShape,
  type RouteProfile,
  type RoutePurpose,
} from "./types";

export const REQUEST_LIMITS = {
  maxWaypoints: 3,
  minAlternatives: 1,
  maxAlternatives: 3,
  defaultAlternatives: 2,
  minTolerance: 0.02,
  maxTolerance: 0.5,
  defaultTolerance: 0.1,
  /** Pace bounds, s/km (1:30 min/km .. 30 min/km). */
  minPaceSecPerKm: 90,
  maxPaceSecPerKm: 1_800,
  maxDurationS: 24 * 3600,
  /** Longitude offsets degenerate near the poles; no sensible running there either. */
  maxAbsLat: 85,
} as const;

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function checkPoint(field: string, v: unknown, issues: RequestIssue[]): LatLng | null {
  if (!isFiniteLatLng(v)) {
    issues.push({ field, message: "must be {lat, lng} with finite values in range" });
    return null;
  }
  if (Math.abs(v.lat) > REQUEST_LIMITS.maxAbsLat) {
    issues.push({ field, message: `latitude beyond ±${REQUEST_LIMITS.maxAbsLat}° is not supported` });
    return null;
  }
  return { lat: v.lat, lng: v.lng };
}

export function normalizeRouteRequest(input: unknown, profiles?: ProfileOverrides): NormalizedRouteRequest {
  const issues: RequestIssue[] = [];
  if (typeof input !== "object" || input === null) {
    throw new InvalidRequestError([{ field: "request", message: "must be an object" }]);
  }
  const r = input as Record<string, unknown>;

  const profile = r.profile as RouteProfile;
  if (!ROUTE_PROFILES.includes(profile)) issues.push({ field: "profile", message: `must be one of ${ROUTE_PROFILES.join(", ")}` });
  const shape = r.shape as RequestedShape;
  if (shape !== "auto" && !ROUTE_SHAPES.includes(shape)) issues.push({ field: "shape", message: `must be one of ${ROUTE_SHAPES.join(", ")}, auto` });

  const start = checkPoint("start", r.start, issues);
  let end: LatLng | null = null;
  if (shape === "point_to_point") {
    end = r.end === undefined ? (issues.push({ field: "end", message: "is required for point_to_point" }), null) : checkPoint("end", r.end, issues);
  }

  const purpose = (r.purpose ?? "any") as RoutePurpose;
  if (!ROUTE_PURPOSES.includes(purpose)) issues.push({ field: "purpose", message: `must be one of ${ROUTE_PURPOSES.join(", ")}` });
  const optional = (field: "workM" | "warmupM" | "raceGainPerKm", max: number): number | null => {
    const v = r[field];
    if (v === undefined || v === null) return null;
    if (!isNum(v) || v < 0 || v > max) { issues.push({ field, message: `must be between 0 and ${max}` }); return null; }
    return v;
  };
  const workM = optional("workM", 50_000) || null;
  const warmupM = optional("warmupM", 50_000);
  const raceGainPerKm = optional("raceGainPerKm", 200);
  if (r.passStartHalfway !== undefined && typeof r.passStartHalfway !== "boolean") issues.push({ field: "passStartHalfway", message: "must be a boolean" });

  const elevation = (r.elevation ?? "any") as ElevationPreference;
  if (!ELEVATION_PREFERENCES.includes(elevation)) issues.push({ field: "elevation", message: "must be flat, any or hilly" });

  const waypoints: LatLng[] = [];
  if (r.waypoints !== undefined) {
    if (!Array.isArray(r.waypoints)) issues.push({ field: "waypoints", message: "must be an array" });
    else if (r.waypoints.length > REQUEST_LIMITS.maxWaypoints) issues.push({ field: "waypoints", message: `at most ${REQUEST_LIMITS.maxWaypoints} waypoints` });
    else r.waypoints.forEach((w, i) => { const p = checkPoint(`waypoints[${i}]`, w, issues); if (p) waypoints.push(p); });
  }

  let alternatives: number = REQUEST_LIMITS.defaultAlternatives;
  if (r.alternatives !== undefined) {
    if (!isNum(r.alternatives) || !Number.isInteger(r.alternatives) || r.alternatives < REQUEST_LIMITS.minAlternatives || r.alternatives > REQUEST_LIMITS.maxAlternatives) {
      issues.push({ field: "alternatives", message: "must be an integer 1-3" });
    } else alternatives = r.alternatives;
  }

  let tolerance: number = REQUEST_LIMITS.defaultTolerance;
  if (r.tolerance !== undefined) {
    if (!isNum(r.tolerance) || r.tolerance < REQUEST_LIMITS.minTolerance || r.tolerance > REQUEST_LIMITS.maxTolerance) {
      issues.push({ field: "tolerance", message: `must be between ${REQUEST_LIMITS.minTolerance} and ${REQUEST_LIMITS.maxTolerance}` });
    } else tolerance = r.tolerance;
  }

  let paceSecPerKm: number | null = null;
  if (r.paceSecPerKm !== undefined) {
    if (!isNum(r.paceSecPerKm) || r.paceSecPerKm < REQUEST_LIMITS.minPaceSecPerKm || r.paceSecPerKm > REQUEST_LIMITS.maxPaceSecPerKm) {
      issues.push({ field: "paceSecPerKm", message: `must be between ${REQUEST_LIMITS.minPaceSecPerKm} and ${REQUEST_LIMITS.maxPaceSecPerKm}` });
    } else paceSecPerKm = r.paceSecPerKm;
  }

  let targetDistanceM: number | null = null;
  let distanceSource: NormalizedRouteRequest["distanceSource"] = "none";
  if (r.targetDistanceM !== undefined) {
    if (!isNum(r.targetDistanceM) || r.targetDistanceM <= 0) issues.push({ field: "targetDistanceM", message: "must be a positive number of metres" });
    else { targetDistanceM = r.targetDistanceM; distanceSource = "distance"; }
  } else if (r.targetDurationS !== undefined) {
    if (!isNum(r.targetDurationS) || r.targetDurationS <= 0 || r.targetDurationS > REQUEST_LIMITS.maxDurationS) {
      issues.push({ field: "targetDurationS", message: "must be a positive number of seconds (max 24 h)" });
    } else if (paceSecPerKm === null) {
      issues.push({ field: "paceSecPerKm", message: "is required when targetDurationS is used" });
    } else {
      targetDistanceM = Math.round((r.targetDurationS / paceSecPerKm) * 1000);
      distanceSource = "duration_pace";
    }
  } else if (shape !== "point_to_point") {
    issues.push({ field: "targetDistanceM", message: "targetDistanceM or targetDurationS+paceSecPerKm is required" });
  }

  if (targetDistanceM !== null && ROUTE_PROFILES.includes(profile)) {
    const { min, max } = resolveProfile(profile, profiles).distanceRangeM;
    if (targetDistanceM < min || targetDistanceM > max) {
      issues.push({ field: "targetDistanceM", message: `must be between ${min} and ${max} m for ${profile}` });
    }
  }

  let seed = 0;
  if (r.seed !== undefined) {
    if (!isNum(r.seed)) issues.push({ field: "seed", message: "must be a finite number" });
    else seed = Math.abs(Math.trunc(r.seed)) % 1_000_000;
  }

  if (issues.length > 0 || !start) throw new InvalidRequestError(issues.length ? issues : [{ field: "start", message: "invalid" }]);

  return { profile, shape, start, end, targetDistanceM, distanceSource, paceSecPerKm, elevation, waypoints, alternatives, tolerance, purpose, workM, warmupM, raceGainPerKm, passStartHalfway: r.passStartHalfway === true, seed };
}
