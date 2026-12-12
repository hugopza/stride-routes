export * from "./types";
export * from "./errors";
export * from "./attribution";
export { ROUTING_ENGINE_VERSION } from "./version";
export { generateRoutes, joinLegs, GENERATION_RULES, type GenerateDeps } from "./generate";
export { normalizeRouteRequest, REQUEST_LIMITS } from "./request";
export { DEFAULT_PROFILES, resolveProfile, type ProfileConfig, type ProfileOverrides, type OrsProfileName, type ProfileFamily } from "./profiles";
export type { RouteProvider, DirectionsQuery, ProviderCapabilities, FetchLike } from "./providers/RouteProvider";
export {
  OpenRouteServiceProvider,
  ORS_DEFAULT_BASE_URL,
  ORS_HOSTED_LIMITS,
  buildOrsRequestBody,
  parseOrsResponse,
  mapOrsError,
  parseRetryAfterS,
  ORS_MAX_GEOMETRY_POINTS,
  type OpenRouteServiceOptions,
} from "./providers/OpenRouteServiceProvider";
export {
  validateRoute,
  validateRouteDetailed,
  firstMissedWaypoint,
  corridorShare,
  hasErrors,
  VALIDATION_RULES,
  findLongSegments,
  isStraightLineOnly,
  distanceDeviation,
  closureGapM,
  repetitionRatio,
  loopCompactness,
  routeCells,
  jaccard,
  routeSimilarity,
  findDuplicateAlternatives,
  type ValidationContext,
  type RouteForValidation,
  type ValidationMetrics,
} from "./validation";
export { buildRouteSummary, summarizeSurface, SUMMARY_RULES } from "./summary";
export { computeGainLoss, climbSeries, estimateClimb, CLIMB_RULES, type ClimbSeries, elevationProfile, hasFullElevation, type GainLoss, type ElevationSample } from "./elevation";
export { routeToGpx, gpxFileName, escapeXml, safeFilePart, formatLat, formatLon, formatEle, GPX_MIME_TYPE, GPX_ELEVATION_RANGE, type GpxOptions } from "./gpx";
export { routeFingerprint, legacyFnv1a32, hash128, FINGERPRINT_VERSION } from "./fingerprint";
export { turnPositions, bestStretch, trimSpurs, pointAt, sliceRoute, FLOW_RULES } from "./flow";
export { assessFit, stretchLengthM, isWorkPurpose, FIT_RULES } from "./fit";
export { SCORING_RULES, scoreCandidate, compareScores, pickDiverse } from "./scoring";
export { ORS_SURFACE_CODES, ORS_WAYTYPE_CODES, ORS_WAYCATEGORY_BITS } from "./surface";
export { haversineM, polylineLengthM, offsetPoint, resample, MAX_RESAMPLE_POINTS, type Frame } from "./geo";
