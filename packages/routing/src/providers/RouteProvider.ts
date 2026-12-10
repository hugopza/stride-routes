/**
 * Provider abstraction. Low-level on purpose: a provider only answers ONE directions query.
 * Candidate generation, distance matching, validation, scoring and selection live in the
 * provider-agnostic engine (generate.ts), so a GraphHopper / self-hosted adapter only has to
 * implement `directions`.
 *
 * Legacy `RouteProvider.generateRoutes(params)` mixed both levels inside the ORS class.
 */
import type { ElevationPreference, LatLng, ProviderRoute, RouteProfile } from "../types";

export interface DirectionsQuery {
  profile: RouteProfile;
  /** >= 2 coordinates, or exactly 1 with `roundTrip`. */
  coordinates: LatLng[];
  roundTrip?: { lengthM: number; points: number; seed: number };
  /** Number of routes wanted (> 1 only for 2-coordinate queries, provider permitting). */
  alternatives?: number;
  elevation: ElevationPreference;
  /** Max snapping radius per coordinate (m). Same length as `coordinates` when present. */
  snapRadiiM?: number[];
  signal?: AbortSignal;
}

export interface ProviderCapabilities {
  roundTrip: boolean;
  alternatives: boolean;
  maxAlternatives: number;
  /** Provider cap for round-trip / alternative-route distance (m). */
  maxRoundTripM: number;
  maxCoordinates: number;
  profiles: readonly RouteProfile[];
}

export interface RouteProvider {
  readonly name: string;
  readonly attribution: string;
  readonly capabilities: ProviderCapabilities;
  /**
   * Resolve one query. Must throw typed RoutingErrors (QuotaExceededError, ProviderAuthError,
   * OffNetworkError, NoRouteError, ProviderUnavailableError, AbortedError).
   */
  directions(query: DirectionsQuery): Promise<ProviderRoute[]>;
}

/** Minimal fetch signature so callers can inject global fetch, undici, or a mock. */
export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;
