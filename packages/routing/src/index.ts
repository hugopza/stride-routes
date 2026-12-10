export * from "./types";
export * from "./errors";
export * from "./attribution";
export { ROUTING_ENGINE_VERSION } from "./version";
export { generateRoutes, GENERATION_RULES, type GenerateDeps } from "./generate";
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
  type OpenRouteServiceOptions,
} from "./providers/OpenRouteServiceProvider";
export {
  validateRoute,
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
} from "./validation";
export { buildRouteSummary, summarizeSurface, SUMMARY_RULES } from "./summary";
export { computeGainLoss, elevationProfile, hasFullElevation, type GainLoss, type ElevationSample } from "./elevation";
export { routeToGpx, gpxFileName, escapeXml, safeFilePart, GPX_MIME_TYPE, type GpxOptions } from "./gpx";
export { routeFingerprint, legacyFnv1a32, hash128, FINGERPRINT_VERSION } from "./fingerprint";
export { SCORING_RULES, scoreCandidate, compareScores, pickDiverse } from "./scoring";
export { ORS_SURFACE_CODES, ORS_WAYTYPE_CODES, ORS_WAYCATEGORY_BITS } from "./surface";
export { haversineM, polylineLengthM, offsetPoint } from "./geo";
