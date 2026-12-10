# @stride/routing

Route generation for Stride v2: loops, out-and-backs and point-to-point routes. Written in pure TypeScript (ESM, strict) with no React, React Native or Next.js dependencies. It runs **server-side only** (in a Next.js route handler) so the openrouteservice key never reaches the browser.

```
cd packages/routing && npm install && npm test && npm run typecheck
```

## Server-side usage contract

```ts
// web/src/app/api/routes/route.ts  (sketch; owned by the web/integration agent)
import { generateRoutes, isRoutingError } from "@stride/routing";

export async function POST(req: Request) {
  // 1. authenticate user + per-user / global quota check (see docs/adr/0002)
  const body = await req.json();
  try {
    const result = await generateRoutes(body, {
      apiKey: process.env.ORS_API_KEY!,      // server env only, never NEXT_PUBLIC_*
      fetch,                                  // injected (global fetch in Node 18+)
      // baseUrl: process.env.ORS_BASE_URL,   // default https://api.heigit.org/openrouteservice
      timeoutMs: 12_000,                      // per provider request
      maxRequests: 8,                         // hard budget per generation
      signal: req.signal,                     // client disconnect cancels everything
    });
    return Response.json(result);
  } catch (err) {
    if (isRoutingError(err)) return Response.json(err.toJSON(), { status: err.httpStatus });
    throw err;
  }
}
```

`generateRoutes(request, deps): Promise<GenerateRoutesResult>`

- `request` is untrusted JSON. It is validated and normalized by `normalizeRouteRequest`, which throws `InvalidRequestError` with every issue listed:
  - `profile`: `run_urban | run_trail | walk_urban | hike | bike_road | bike_gravel | bike_mtb`
  - `shape`: `loop | out_and_back | point_to_point` (`end` is required for point-to-point)
  - `start {lat,lng}`, optional `waypoints` (at most 3)
  - `targetDistanceM`, or `targetDurationS` + `paceSecPerKm`. A target is optional only for point-to-point.
  - `elevation`: `flat | any | hilly` (default `any`)
  - `alternatives`: 1–3 (default 2)
  - `tolerance`: 0.02–0.5 (default 0.1 = ±10 %)
  - `seed`: drives the "regenerate" button. The same request and seed produce the same provider queries.
- `deps` takes either `{ provider }` (any `RouteProvider`) or `{ apiKey, fetch?, baseUrl?, timeoutMs? }` to build the ORS provider. It also accepts `maxRequests` (integer 1–50, default 10), `concurrency` (integer 1–6, default 3), `signal`, `profiles` (overrides), `validationRules` and `onEvent`. `onEvent` is an observability hook whose events never include coordinates or keys.
- Invalid execution options (`maxRequests: 0`, fractional numbers, NaN, a non-positive `timeoutMs`) throw `InvalidConfigError` before any provider call.
- The result contains:
  - `routes[]`: `id` (a fingerprint), `rank`, `geometry {lat,lng,ele?}[]`, `summary`, `warnings`, `score`, `strategy`, `attribution`, `engineVersion`
  - `providerRequests`
  - `rejected` (counts per reason)
  - `notes`
  - the normalized `request`
- `summary` contains:
  - measured `distanceM` and `providerDistanceM`
  - `targetDistanceM` and signed `deviationPct`
  - `ascentM` / `descentM`, min/max elevation
  - `estimatedDurationS` (from the pace) and `providerDurationS`
  - `surface` (metres and ratios over `paved | compacted | unpaved | other | unknown`, plus `knownRatio`)
  - `wayTypes` and `majorRoadRatio`
  - `dataQuality` flags: `surface_data_missing`, `surface_unknown_high`, `waytype_data_missing`, `elevation_missing`, `provider_distance_mismatch`, `start_snapped_far`, `major_roads_present`, `repeated_segments`
- Errors are always `RoutingError` subclasses. Each has a stable `code`, `httpStatus`, `retryable` and a safe `toJSON()`. They are **sanitized by construction**: no `cause`, URL, headers, request body, upstream text or coordinates. Only the failure class, HTTP status, numeric ORS code and coordinate index/role are kept. Raw errors from an injected transport or provider are replaced, never wrapped.

  | Class | code | HTTP | When |
  |---|---|---|---|
  | `InvalidRequestError` | invalid_request | 400 | Bad input. The provider is never called. |
  | `QuotaExceededError` | quota_exceeded | 429 | ORS 429 is the per-minute limit (`rate_limit`). ORS 403 with "Quota exceeded" is the daily quota (`daily_quota`). `retryAfterS` comes from `Retry-After` (seconds or HTTP-date) or `x-ratelimit-reset`. In-flight sibling requests are aborted immediately. |
  | `ProviderAuthError` | provider_auth | 502 | 401/403 or a missing key. This is a server misconfiguration. |
  | `OffNetworkError` | off_network | 422 | ORS 2010 on a **user** point (`role`: start, end or waypoint). Engine-generated anchors that fall off the network are skipped. |
  | `NoRouteError` | no_route | 422 | ORS 2009 (`not_found`), 2004 (`limit_exceeded`), or another 4xx (`rejected`). |
  | `ProviderUnavailableError` | provider_unavailable | 503 | 5xx, network failure, timeout or malformed response. The circuit breaker opens after 2 provider-down failures with no success in between; already validated candidates are kept. |
  | `NoValidRouteError` | no_valid_route | 422 | Candidates came back but none passed validation. `details.dominant` gives the reason, e.g. `distance_deviation` with the closest distance found. |
  | `AbortedError` | aborted | 499 | `deps.signal` was aborted. |

Other exports:

- `routeToGpx(geometry, {name, description?, time?})`, `gpxFileName(name, date)`, `GPX_MIME_TYPE`
- `computeGainLoss`, `elevationProfile`
- validation primitives: `validateRoute`, `repetitionRatio`, `loopCompactness`, `routeSimilarity`, `findDuplicateAlternatives`, …
- `routeFingerprint`
- the constants `ROUTING_ATTRIBUTION` / `ROUTING_ATTRIBUTION_LINKS` / `ROUTE_SAFETY_DISCLAIMER`
- versioned rule objects: `GENERATION_RULES`, `SCORING_RULES`, `VALIDATION_RULES`, `SUMMARY_RULES`, `ROUTING_ENGINE_VERSION`

## Profile → ORS mapping

The old asphalt/mixed/trail selector is gone. Surface is now suitability information: it feeds soft scoring and the summary. Only ways that are **forbidden** for the activity reject a route.

| Profile | ORS profile | ORS options | Engine-side differences |
|---|---|---|---|
| `run_urban` | `foot-walking` | avoid `ferries` | Asphalt is not required: paved and compacted score 1, unpaved 0.75. Warns above 15 % state roads. Distance 1–50 km. |
| `run_trail` | `foot-hiking` | avoid `ferries` | Prefers unpaved/compacted. Unknown surface is penalised more heavily (it raises the "data insufficient" flag). 1–50 km. |
| `walk_urban` | `foot-walking` | avoid `ferries` | Like `run_urban`, but more tolerant of unpaved surfaces. 0.5–30 km. |
| `hike` | `foot-hiking` | avoid `ferries` | Prefers unpaved. Higher hilly threshold (40 m/km). 1–40 km. |
| `bike_road` | `cycling-road` | avoid `ferries`, `steps`; `steepness_difficulty` flat=0, hilly=3 | Unpaved desirability is 0. More than 30 m of steps is forbidden. 5–100 km. |
| `bike_gravel` | `cycling-regular` | avoid `ferries`, `steps`; `steepness_difficulty` flat=0, hilly=2 | Prefers compacted/unpaved. ORS has no gravel profile, so this is approximated through scoring. 3–100 km. |
| `bike_mtb` | `cycling-mountain` | avoid `ferries`; `steepness_difficulty` flat=0, hilly=3 | ORS supports this profile. Prefers unpaved. 3–80 km. |

- Ferries are forbidden for every profile.
- `elevation` maps to ORS `steepness_difficulty` (cycling only). For foot profiles it only affects scoring, via the ascent-per-km thresholds in each profile.
- `green` / `quiet` foot weightings exist as an opt-in (`ors.footWeightings`) but are **off by default**. The ORS docs are ambiguous about the value format (0/1 vs `{factor}`), so they should be tested against the live API first.
- Every number is in `DEFAULT_PROFILES` and can be overridden through `deps.profiles`.

## Pipeline

1. Validate the request.
2. Build candidate plans for the requested shape.
3. Run the plans under the request budget and concurrency limit, with a per-request timeout.
4. Validate every candidate.
5. Score.
6. Pick diverse candidates (Jaccard on 25 m cells; ≥ 0.7 counts as a duplicate).
7. Return them, or throw a typed error.

How each shape is planned:

- **loop**: ORS `round_trip` with 3–5 seeds (the point count depends on distance), then one length-correction refinement of the best 2 (`requested × target / actual`), clamped to the 100 km hosted cap. If too few distinct valid loops remain, the engine falls back to geometric waypoint patterns (triangle/box/skewed/elongated). With user waypoints it routes start → waypoints → start, plus detour variants.
- **out_and_back**: a ring of outbound endpoints at `(target/2)/detourFactor`, then ±14° refinement.
  - Bike profiles (`GENERATION_RULES.routedReturnFamilies`): the return leg is **routed by the provider** (turnaround → start), so one-way streets are respected. Distance, duration, ascent/descent, surface and way types are summed from both legs. Each candidate costs 2 requests. If the routed return does not stay within the outbound corridor (≥ 50 % within ~100 m), the candidate is rejected (`return_leg_diverges`).
  - Foot profiles: ORS foot routing ignores one-way restrictions, so the outbound leg is mirrored. This costs 1 request per candidate.
- **point_to_point**: one query with ORS alternatives (2 coordinates; the limit is checked on the straight-line input legs, ≤ 100 km). If a target is set and the shortest route is below `target × (1 − tolerance)`, or the base query returned nothing (non-fatal), detour variants are added.

Validation applies to **every** shape and strategy. Routes with an error are never returned. Work is bounded: more than 50k vertices is rejected, resampling is capped at 20k samples, and loop-shape and overlap checks are skipped after a hard geometric failure.

- `empty_geometry`, `geometry_too_large`
- `start_too_far` (> 500 m from the chosen start; this also covers ORS round trips, which ignore `radiuses`)
- `unrouted_segment` (a jump > 20 km always fails; a gap longer than the profile's `maxStraightSegmentM` fails only without provider evidence)
- `straight_line_only` (an error without provider evidence; a warning when the provider reports per-way extras for the leg, i.e. `networkEvidence: "routed"`)
- `waypoint_missed` (required waypoints must be passed in order, within 400 m)
- `return_leg_diverges` (routed out-and-back return leaves the corridor)
- `distance_deviation` (measured geometry length vs target, outside tolerance)
- `loop_not_closed` (> 200 m)
- `loop_mostly_repeated` (> 30 % retraced) and `degenerate_loop` (4πA/P² < 0.02 or < 400 m)
- `forbidden_way` (the larger of the waytype and waycategory amounts, for ferries and steps), `end_snapped_far` (> 600 m)

Warnings: `repeated_segments`, `discouraged_way`, `start_snapped_far` / `end_snapped_far` (> 250 m), `distance_mismatch_provider`, and routed `straight_line_only` / `unrouted_segment`.

Geometry helpers are dateline-safe: longitudes are unwrapped along the shortest arc, and the haversine intermediate is clamped. Diversity and duplicate checks use one shared frame (the request start), so near-identical routes always land on the same grid.

## What came from legacy

Legacy files were read only and never modified.

| Legacy (file:function) | v2 | Status |
|---|---|---|
| `OpenRouteServiceProvider.ts:buildRoundTripCandidates`, `getRoundTripPointOptions`, `clampRoundTripLengthMeters` | `generate.ts:roundTripPlans`, `roundTripPointOptions`, `clampRoundTripLength` | Reused (metres). The clamp now also respects the 100 km hosted cap. |
| `:buildRoundTripRefinementCandidates` | `generate.ts:roundTripRefinementPlans` | Reused. Only runs when distinct valid loops are still missing. |
| `:generateWaypointFallbackCandidates`, `createWaypointPattern` | `generate.ts:patternPlans` | Reused (same patterns and jitter). Now used to top up alternatives, not only when there are zero results. |
| `:buildWaypointDistanceCandidates`, `estimateDetourRadiusKm`, `midpointCoordinate`, `bearingBetween` | `generate.ts:detourPlans`, `detourRadius`; `geo.ts` | Adapted. Applied to the detour factor; the midpoint is antimeridian-safe. |
| `:generateCandidateEndpoints`, `createRefinementEndpoints` | `generate.ts:outAndBackPlans`, `outAndBackRefinementPlans`, `executePlan`, `joinLegs` | Adapted. Legacy "start-only non-circular" returned a **one-way** route. v2 builds a real out-and-back: the return leg is routed for bikes and mirrored for foot. |
| `:scoreCircularCandidate`, `scoreStartOnlyNonCircular`, `scoreDirected`, `computePolygonAreaKm2`, `surfacePreferencePenalty` | `scoring.ts:scoreCandidate`, `surfacePenalty`, `elevationPenalty` | Weights kept. Surface preference became per-profile desirability. Elevation preference and repetition terms are new. |
| `:compareByDistanceThenQuality`, `pickDiverse*Best` | `scoring.ts:compareScores`, `rankKey`, `pickDiverse` | Rewritten. The legacy pairwise tie window was non-transitive, so it is now a bucketed total order. Diversity uses Jaccard instead of comparing middle vertices. The "no weak backfill" rule is kept. |
| `:getCircularDistanceGuard` / `applyCircularDistanceGuard` | `validation.ts` `distance_deviation` | Rewritten. The guard now applies to **all** modes. Distance failures are reported as distance failures, never as surface failures (legacy `NoSurfaceMatchError`). |
| `:classifySurfaceValue`, `classifyWaytypeValue`, `isMajorWaycategory`, `getSummaryItemDistanceMeters`, `summarizeExtraByClass`, `mergeClassDistances`, `getSurfaceProfile` | `surface.ts` | Rewritten. Exact ORS code tables only (checked against the ORS docs on 2026-12-10). Surface and waytype are kept separate, so waytype never overrides surface. The full surface table is used (cobblestone, fine gravel and woodchips were dropped before). `amount` is treated as a percentage. Partial summaries leave the remainder as `unknown`. waycategory bits follow the docs (1 Highway, 2 Tollways, 4 Steps, 8 Ferry, 16 Ford). Legacy's "64 paved / 32 tunnel" comment was wrong. |
| `:passesSurfaceGate`, `applySurfaceGate`, `NoSurfaceMatchError` | — | Removed. Surface is soft scoring plus data-quality flags. Only `forbiddenWayTypes` gate a route. |
| `:requestDirectionsWithCoordinates`, `requestCircularRoundTrip`, `requestCircularWaypointLoop`, `getEndpoint` | `providers/OpenRouteServiceProvider.ts:directions`, `buildOrsRequestBody` | Adapted into one method. Changes: injected fetch, key, base URL and timeout; new host; `radiuses` on linear queries only (350 m for user points, 1000 m for generated anchors); `instructions:false`; typed, sanitized errors; a deadline that settles even if the transport ignores its AbortSignal. |
| `mapFeatureToCandidateRoute`, `toPolyline`, `deriveAscentFromCoordinates` | `parseOrsResponse`; `elevation.ts:computeGainLoss` | Adapted. Missing distance stays `null` (legacy used `0`). Coordinates are validated. Gain/loss uses 3 m hysteresis and reports descent and min/max. |
| `:createNonceRng` | `geo.ts:createSeededRng` | Reused. `Date.now()` nonce replaced by an explicit `seed` (default 0). |
| `:debugLog`, `env` imports, `routingDebug` | — | Removed. Optional `onEvent` hook without coordinates. |
| `RouteProvider.ts` | `providers/RouteProvider.ts` | Rewritten. Low-level `directions(query)` plus `capabilities`. The strategy lives in the provider-agnostic engine, so GraphHopper or a self-hosted router can plug in. |
| `routeGenerationService.ts` | `generate.ts:generateRoutes` | Rewritten. Distinct typed outcomes replace the generic "provider failed" error and the `[]` returned on surface mismatch. |
| `gpx.ts:escapeXml`, `safeFilePart`, `polylineToGpx` | `gpx.ts:escapeXml`, `safeFilePart`, `routeToGpx`, `gpxFileName` | Ported. Adds `<ele>`, metadata (OSM copyright, attribution link, bounds) and coordinate validation, and strips XML control characters. The file name uses an injected date in UTC. The Expo `exportPolylineAsGpx` was dropped. |
| `route-fingerprint.ts:getRouteFingerprint`, `fnv1a32` | `fingerprint.ts:routeFingerprint`, `legacyFnv1a32` | Adapted. The id is versioned (`fp2_`), built from geometry + profile only, and 128-bit from 4 independent lanes. Legacy mixed duration and ascent into the id. `legacyFnv1a32` is kept for importing old rows. |
| `types/route.ts` | `types.ts` | Rewritten. Metres and seconds, `{lat,lng}`, `null` for missing data. |

## Limits and caveats

- **Host**: `api.openrouteservice.org` was removed on 2026-11-24 (ORS forum). The default is `https://api.heigit.org/openrouteservice` + `/v2/directions/{orsProfile}/geojson`, and `baseUrl` is configurable. A test asserts the retired host is never called.
- **Hosted ORS limits** (checked 2026-12-10): round-trip and alternative routes up to 100 km, at most 3 alternatives, at most 50 waypoints. The free plan allows about 2,000 directions per day and 40 per minute. One generation uses 3–10 requests (budget default 10; 8 is suggested for the web). Per-user and global counters and caching belong to the web layer (ADR 0002).
- The ORS ToS wording for attribution and caching still has to be confirmed by the owner. `ROUTING_ATTRIBUTION` = "Routing © openrouteservice.org by HeiGIT | Map data © OpenStreetMap contributors (ODbL)". It must be shown with every route and is embedded in the GPX output.
- Safety and access are never guaranteed: show `ROUTE_SAFETY_DISCLAIMER`. Forbidden-way detection relies on what ORS reports (waytype/waycategory summaries). Private or forbidden ways are excluded by the ORS graph, not by this package.
- Thresholds such as the straight-segment length, closure distance, repetition and compactness are heuristics in versioned rule objects. They are tuned on synthetic geometry and should be tuned again on real ORS output.
- No turn-by-turn directions (`instructions:false`). The package itself does not cache or store any location.
- Tests use synthetic geometry and a mocked fetch only. Nothing calls the live API.
