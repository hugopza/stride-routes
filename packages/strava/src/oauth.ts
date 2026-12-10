import { randomBytes } from "node:crypto";
import { StravaError, StravaHttpError } from "./errors.ts";
import { discardBody, fetchStrava, readJson } from "./http.ts";
import type { StravaFetch } from "./http.ts";
import {
  STRAVA_ORIGIN, constantTimeEqual, isInteger, isRecord, nonEmptyString, recordId, singleQueryValue, stravaId,
} from "./internal.ts";
import { parseRateLimitHeaders, parseRetryAfter } from "./rate-limits.ts";

const STATE_TTL_MS = 10 * 60 * 1000;
const REFRESH_WINDOW_MS = 5 * 60 * 1000;
const TOKEN_WRITE_ATTEMPTS = 3;
const READ_SCOPE = "activity:read";
const PRIVATE_SCOPE = "activity:read_all";

export type ActivityScope = typeof READ_SCOPE | typeof PRIVATE_SCOPE;

export interface OAuthState {
  readonly value: string;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
  readonly includePrivateActivities: boolean;
}

export function createOAuthState(options: {
  includePrivateActivities?: boolean;
  ttlMs?: number;
  nowMs?: number;
} = {}): OAuthState {
  const { ttlMs = STATE_TTL_MS, nowMs = Date.now(), includePrivateActivities = false } = options;
  if (!isInteger(nowMs, 0) || !isInteger(ttlMs, 1, STATE_TTL_MS) || !isInteger(nowMs + ttlMs, 1)) {
    throw new StravaError("invalid_input");
  }
  return { value: randomBytes(32).toString("base64url"), issuedAtMs: nowMs, expiresAtMs: nowMs + ttlMs, includePrivateActivities };
}

export function verifyOAuthState(candidate: string | null, expected: OAuthState, nowMs = Date.now()): boolean {
  return candidate !== null && /^[A-Za-z0-9_-]{43}$/.test(expected.value) && constantTimeEqual(candidate, expected.value) &&
    isInteger(nowMs, 0) && isInteger(expected.issuedAtMs, 0, nowMs) &&
    isInteger(expected.expiresAtMs, nowMs + 1, expected.issuedAtMs + STATE_TTL_MS);
}

export function buildAuthorizeUrl(options: { clientId: string | number; redirectUri: string; state: OAuthState }): URL {
  const id = stravaId(options.clientId);
  if (id === null || !/^[A-Za-z0-9_-]{43}$/.test(options.state.value)) {
    throw new StravaError("invalid_input");
  }
  let redirect: URL;
  try {
    redirect = new URL(options.redirectUri);
  } catch {
    throw new StravaError("invalid_input");
  }
  const localHttp = redirect.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(redirect.hostname);
  if ((redirect.protocol !== "https:" && !localHttp) || redirect.username || redirect.password || redirect.hash) {
    throw new StravaError("invalid_input");
  }
  const scopes = options.state.includePrivateActivities ? [READ_SCOPE, PRIVATE_SCOPE] : [READ_SCOPE];
  const url = new URL("/oauth/authorize", STRAVA_ORIGIN);
  url.search = new URLSearchParams({
    client_id: id,
    redirect_uri: redirect.href,
    response_type: "code",
    approval_prompt: options.state.includePrivateActivities ? "force" : "auto",
    scope: scopes.join(","),
    state: options.state.value,
  }).toString();
  return url;
}

export interface OAuthConfig {
  clientId: string | number;
  clientSecret: string;
  fetch: StravaFetch;
}

export interface StravaTokens {
  accessToken: string;
  refreshToken: string;
  /** Unix epoch seconds. */
  expiresAt: number;
}

export interface ConnectedAthlete extends StravaTokens {
  athleteId: string;
  scopes: readonly ActivityScope[];
}

export interface OAuthCallback {
  query: URLSearchParams;
  state: OAuthState;
  /** Atomically compare and consume the expected state in the current session. */
  consumeState: (expectedValue: string) => boolean | Promise<boolean>;
  nowMs?: number;
  signal?: AbortSignal;
}

function credentials(config: OAuthConfig): { id: string; secret: string } {
  const id = stravaId(config.clientId);
  if (id === null || !nonEmptyString(config.clientSecret)) throw new StravaError("invalid_input");
  return { id, secret: config.clientSecret };
}

async function post(
  config: OAuthConfig,
  path: string,
  fields: Record<string, string>,
  signal: AbortSignal | undefined,
  authorization?: string,
): Promise<Response> {
  const response = await fetchStrava(config.fetch, new URL(path, STRAVA_ORIGIN), {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      ...(authorization === undefined ? {} : { Authorization: authorization }),
    },
    body: new URLSearchParams(fields),
    signal: signal ?? null,
  });
  if (!response.ok) {
    discardBody(response);
    throw new StravaHttpError(
      response.status,
      parseRateLimitHeaders(response.headers),
      parseRetryAfter(response.headers.get("Retry-After"), Date.now()),
    );
  }
  return response;
}

async function requestTokens(config: OAuthConfig, grant: Record<string, string>, signal?: AbortSignal) {
  const { id, secret } = credentials(config);
  const response = await post(config, "/oauth/token", { client_id: id, client_secret: secret, ...grant }, signal);
  const body = await readJson(response, signal);
  if (!isRecord(body) || !nonEmptyString(body.access_token) || !nonEmptyString(body.refresh_token) ||
    !isInteger(body.expires_at, 1, Number.MAX_SAFE_INTEGER / 1000) ||
    (body.token_type !== undefined && (typeof body.token_type !== "string" || body.token_type.toLowerCase() !== "bearer"))) {
    throw new StravaError("invalid_response");
  }
  const tokens: StravaTokens = {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresAt: body.expires_at,
  };
  return { tokens, body };
}

function parseScopes(value: string): Set<string> {
  return new Set(value.split(/[,\s]+/).filter(Boolean));
}

export async function exchangeCode(config: OAuthConfig, callback: OAuthCallback): Promise<ConnectedAthlete> {
  const { query, state, consumeState, nowMs, signal } = callback;
  if (!verifyOAuthState(singleQueryValue(query, "state"), state, nowMs) || !await consumeState(state.value)) {
    throw new StravaError("invalid_state");
  }
  if (query.has("error")) {
    throw new StravaError(singleQueryValue(query, "error") === "access_denied" ? "access_denied" : "invalid_input");
  }
  const code = singleQueryValue(query, "code");
  if (!nonEmptyString(code)) throw new StravaError("invalid_input");
  const callbackScope = singleQueryValue(query, "scope");
  const fromCallback = callbackScope === null ? null : parseScopes(callbackScope);
  if ((query.has("scope") && fromCallback === null) || (fromCallback && !fromCallback.has(READ_SCOPE))) {
    throw new StravaError("missing_scope");
  }

  const { tokens, body } = await requestTokens(config, { grant_type: "authorization_code", code }, signal);
  const athleteId = recordId(body.athlete);
  if (athleteId === null || (body.scope !== undefined && typeof body.scope !== "string")) {
    throw new StravaError("invalid_response");
  }
  const granted = typeof body.scope === "string" ? parseScopes(body.scope) : fromCallback;
  if (!granted?.has(READ_SCOPE)) throw new StravaError("missing_scope");
  const scopes: ActivityScope[] = [READ_SCOPE];
  if (state.includePrivateActivities && granted.has(PRIVATE_SCOPE) && (fromCallback?.has(PRIVATE_SCOPE) ?? true)) {
    scopes.push(PRIVATE_SCOPE);
  }
  return { ...tokens, athleteId, scopes };
}

export async function refreshToken(config: OAuthConfig, currentRefreshToken: string, signal?: AbortSignal): Promise<StravaTokens> {
  if (!nonEmptyString(currentRefreshToken)) throw new StravaError("invalid_input");
  const { tokens } = await requestTokens(config, {
    grant_type: "refresh_token",
    refresh_token: currentRefreshToken,
  }, signal);
  return tokens;
}

export interface LockedTokenStore {
  /**
   * Serialize refreshes for this connection across workers. Keep the lock across write retries.
   * Replace must be idempotent and resolve only after the whole pair and expiry are durably
   * stored. It must support another attempt after a failed or unacknowledged write.
   * Handle reauthorization_required under the lock by marking the connection needs_reauth
   * before propagating the error. See the README for recovery if the store is unavailable.
   */
  withLockedTokens(
    userId: string,
    run: (current: StravaTokens, replace: (next: StravaTokens) => Promise<void>) => Promise<StravaTokens>,
  ): Promise<StravaTokens>;
}

export function refreshStoredTokens(
  config: OAuthConfig,
  store: LockedTokenStore,
  userId: string,
  options: { nowMs?: number; signal?: AbortSignal } = {},
): Promise<StravaTokens> {
  return store.withLockedTokens(userId, async (current, replace) => {
    if (options.signal?.aborted) throw new StravaError("aborted");
    const nowMs = options.nowMs ?? Date.now();
    if (current.expiresAt * 1000 - nowMs >= REFRESH_WINDOW_MS) return current;

    // Let an in-flight rotation receive and persist its result even if the caller cancels.
    let next: StravaTokens;
    try {
      next = await refreshToken(config, current.refreshToken);
    } catch (error) {
      if (error instanceof StravaError && (error.code === "network" || error.code === "invalid_response")) {
        throw new StravaError("reauthorization_required");
      }
      throw error;
    }

    for (let attempt = 0; attempt < TOKEN_WRITE_ATTEMPTS; attempt++) {
      try {
        await replace(next);
        return next;
      } catch {
        // The same pair can be written again even if the previous write committed.
      }
    }
    throw new StravaError("reauthorization_required");
  });
}

/** Revoke the supplied access or refresh token and its associated credentials. */
export async function revokeToken(config: OAuthConfig, token: string, signal?: AbortSignal): Promise<void> {
  if (!nonEmptyString(token)) throw new StravaError("invalid_input");
  const { id, secret } = credentials(config);
  const basic = Buffer.from(`${id}:${secret}`, "utf8").toString("base64");
  const response = await post(config, "/oauth/revoke", { token }, signal, `Basic ${basic}`);
  discardBody(response);
}
