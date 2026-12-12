/**
 * Server logic of /api/strava/* (framework-agnostic, unit-testable).
 * Never logs or returns tokens, upstream text or activity payloads.
 */
import { createHash } from "node:crypto";
import type { RunStreams } from "@stride/core";
import {
  StravaError,
  StravaHttpError,
  buildAuthorizeUrl,
  createOAuthState,
  createStravaClient,
  exchangeCode,
  refreshStoredTokens,
  revokeToken,
  type RetryOptions,
  type StravaFetch,
} from "@stride/strava";
import { readStravaSetup, type StravaServerConfig } from "./config";
import { toActivityRow } from "./map";
import { StravaStoreError, type StravaStore } from "./store";
import { AUTO_SYNC_MS } from "../sync/activity-sync";
import { StopReading, numbers, stepsPerMinute, syncRunDetails, type DetailStore } from "../sync/run-details";
import type { Twins } from "../sync/twins";
import { sameOrigin as requestOrigin } from "../sync/same-origin";

export const BACKFILL_DAYS = 84;
export const PAGE_SIZE = 100;
export const MAX_PAGES = 10;
export const SYNC_COOLDOWN_MS = 30_000;
export const STATE_COOKIE = "stride_strava_state";
const COOKIE_PATH = "/api/strava";
const SETTINGS = "/configuracio";
/** Strava moves its API to a new host, available from this day (changelog read on 2026-12-12). */
const NEW_HOST_FROM = Date.parse("2027-01-04T00:00:00Z");
const apiHost = (nowMs: number) => (nowMs >= NEW_HOST_FROM ? "api-v3.strava.com" : "www.strava.com") as "api-v3.strava.com" | "www.strava.com";

export interface StravaDeps {
  env: Readonly<Record<string, string | undefined>>;
  getUserId: () => Promise<string | null>;
  createStore: (config: StravaServerConfig) => StravaStore | null;
  createDetails?: (userId: string) => DetailStore | null;
  createTwins?: (userId: string) => Twins | null;
  fetch: StravaFetch;
  now?: () => number;
  retry?: RetryOptions;
}

const MESSAGES = {
  forbidden: [403, "Petició no permesa."],
  unauthenticated: [401, "Cal iniciar sessió."],
  not_configured: [503, "Strava no està configurat en aquest servidor."],
  not_connected: [409, "No hi ha cap compte de Strava connectat."],
  reauthorize: [409, "Cal tornar a connectar Strava."],
  too_soon: [429, "Acabes de sincronitzar. Espera mig minut."],
  busy: [409, "Ja hi ha una operació en marxa. Torna-ho a provar d'aquí a un moment."],
  rate_limited: [429, "Strava ha arribat al límit de peticions. Torna-ho a provar més tard."],
  unavailable: [502, "Strava no respon ara mateix. Torna-ho a provar més tard."],
  internal: [500, "Alguna cosa ha fallat."],
} as const;
type Code = keyof typeof MESSAGES;

class Fail extends Error {
  constructor(
    readonly code: Code,
    readonly retryAtMs: number | null = null,
  ) {
    super(code);
  }
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store", ...headers } });
}

function failure(e: unknown, now: number): Response {
  let f: Fail;
  if (e instanceof Fail) f = e;
  else if (e instanceof StravaStoreError) f = new Fail(e.code === "busy" ? "busy" : "internal");
  else if (e instanceof StravaHttpError) f = e.status === 429 ? new Fail("rate_limited", e.retryAtMs) : new Fail("unavailable");
  else if (e instanceof StravaError) f = new Fail(e.code === "reauthorization_required" ? "reauthorize" : "unavailable");
  else f = new Fail("internal");
  const [status, message] = MESSAGES[f.code];
  const wait = f.retryAtMs != null ? Math.max(1, Math.ceil((f.retryAtMs - now) / 1000)) : null;
  return json({ code: f.code, message }, status, wait != null ? { "Retry-After": String(wait) } : {});
}

function sameOrigin(request: Request): string {
  const origin = requestOrigin(request);
  if (!origin) throw new Fail("forbidden");
  return origin;
}

async function context(deps: StravaDeps) {
  const userId = await deps.getUserId();
  if (!userId) throw new Fail("unauthenticated");
  const { config } = readStravaSetup(deps.env);
  const store = config && deps.createStore(config);
  if (!config || !store) throw new Fail("not_configured");
  return { userId, config, store, oauth: { clientId: config.clientId, clientSecret: config.clientSecret, fetch: deps.fetch } };
}

const hash = (v: string) => createHash("sha256").update(v).digest("hex");

function stateCookie(value: string, maxAge: number, secure: boolean): string {
  return `${STATE_COOKIE}=${value}; Path=${COOKIE_PATH}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}

function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=") || null;
  }
  return null;
}

/** GET /status: what is missing, and the connection metadata (no tokens). */
export async function handleStatus(deps: StravaDeps): Promise<Response> {
  const now = (deps.now ?? Date.now)();
  try {
    const userId = await deps.getUserId();
    if (!userId) throw new Fail("unauthenticated");
    const { config, missing } = readStravaSetup(deps.env);
    const store = config && deps.createStore(config);
    if (!store) return json({ configured: false, missing, connection: null });
    const c = await store.getConnection(userId);
    return json({
      configured: true,
      missing: [],
      connection: c && { needsReauth: c.status !== "active", includesPrivate: c.scopes.includes("activity:read_all"), lastSyncedAt: c.lastSyncedAt },
    });
  } catch (e) {
    return failure(e, now);
  }
}

/** POST /connect → { url } of the Strava consent page. */
export async function handleConnect(request: Request, deps: StravaDeps): Promise<Response> {
  const now = (deps.now ?? Date.now)();
  try {
    const origin = sameOrigin(request);
    const { userId, config, store } = await context(deps);
    const body = (await request.json().catch(() => null)) as { includePrivate?: unknown } | null;
    const state = createOAuthState({ includePrivateActivities: body?.includePrivate === true, nowMs: now });
    const url = buildAuthorizeUrl({ clientId: config.clientId, redirectUri: `${origin}${COOKIE_PATH}/callback`, state });
    await store.saveState(userId, { hash: hash(state.value), issuedAtMs: state.issuedAtMs, expiresAtMs: state.expiresAtMs, includePrivate: state.includePrivateActivities });
    const maxAge = Math.floor((state.expiresAtMs - state.issuedAtMs) / 1000);
    return json({ url: url.href }, 200, { "Set-Cookie": stateCookie(state.value, maxAge, origin.startsWith("https:")) });
  } catch (e) {
    return failure(e, now);
  }
}

/**
 * Remove everything that came from the connected account. Plans and predictions made since then go
 * too, unless every Strava run is also here from another source: then nothing in them depends on
 * Strava. True when they were kept.
 */
async function forget(store: StravaStore, twins: Twins | null | undefined, userId: string): Promise<boolean> {
  const c = await store.getConnection(userId);
  // Cannot be told: the strict reading.
  const onlyStrava = twins ? await twins.handOver().then((r) => r.onlyStrava, () => null) : null;
  const kept = onlyStrava === 0;
  if (c && !kept) await store.deleteDerived(userId, c.createdAt);
  await store.deleteConnection(userId);
  await store.deleteActivities(userId);
  return kept;
}

/** GET /callback: always ends in Settings with a coarse result code. The app then runs the first sync. */
export async function handleCallback(request: Request, deps: StravaDeps): Promise<Response> {
  const now = (deps.now ?? Date.now)();
  const done = (result: string) =>
    new Response(null, {
      status: 303,
      headers: {
        Location: `${SETTINGS}?strava=${result}`,
        "Set-Cookie": stateCookie("", 0, new URL(request.url).protocol === "https:"),
        "Cache-Control": "private, no-store",
        // The URL carries a one-time code.
        "Referrer-Policy": "no-referrer",
      },
    });
  try {
    const { userId, store, oauth } = await context(deps);
    const value = readCookie(request, STATE_COOKIE);
    const saved = await store.readState(userId);
    if (!value || !saved || saved.hash !== hash(value)) return done("expired");
    const athlete = await exchangeCode(oauth, {
      query: new URL(request.url).searchParams,
      state: { value, issuedAtMs: saved.issuedAtMs, expiresAtMs: saved.expiresAtMs, includePrivateActivities: saved.includePrivate },
      consumeState: (v) => store.consumeState(userId, hash(v)),
      nowMs: now,
    });
    const previous = await store.getConnection(userId);
    if (previous && previous.athleteId !== athlete.athleteId) await forget(store, deps.createTwins?.(userId), userId);
    await store.saveConnection(userId, athlete);
    return done("connected");
  } catch (e) {
    if (e instanceof Fail && e.code === "unauthenticated") return done("login");
    const code = e instanceof StravaError ? e.code : null;
    return done(code === "access_denied" ? "denied" : code === "missing_scope" ? "scope" : code === "invalid_state" ? "expired" : "error");
  }
}

/**
 * POST /sync: bounded, idempotent re-read of the last 12 weeks. The whole
 * window is always re-fetched, which renews the retention of the history the
 * plan relies on. `{ auto: true }` is a no-op within the automatic interval.
 */
export async function handleSync(request: Request, deps: StravaDeps): Promise<Response> {
  const clock = deps.now ?? Date.now;
  const startedAt = clock();
  let purge: (() => Promise<void>) | null = null;
  try {
    sameOrigin(request);
    const { userId, config, store, oauth } = await context(deps);
    purge = () => store.deleteActivities(userId, { expiredAt: new Date(startedAt).toISOString() });
    const body = (await request.json().catch(() => null)) as { auto?: unknown } | null;
    const connection = await store.getConnection(userId);
    if (!connection) throw new Fail("not_connected");
    if (connection.status !== "active") throw new Fail("reauthorize");
    const age = connection.lastSyncedAt ? startedAt - Date.parse(connection.lastSyncedAt) : Infinity;
    if (body?.auto === true && age < AUTO_SYNC_MS) return json({ synced: 0, complete: true, skipped: true });
    if (age < SYNC_COOLDOWN_MS) throw new Fail("too_soon");

    const startedIso = new Date(startedAt).toISOString();
    /** Disconnected or replaced meanwhile: leave nothing behind. */
    const ensureStillConnected = async () => {
      if ((await store.getConnection(userId))?.id === connection.id) return;
      await store.deleteActivities(userId);
      throw new Fail("not_connected");
    };

    let count = 0;
    let page: number | null = 1;
    let token = "";
    try {
      const { accessToken } = await refreshStoredTokens(oauth, store, userId, { nowMs: startedAt });
      token = accessToken;
      // Short in-request retries only; longer waits are reported to the user.
      const client = createStravaClient({ fetch: deps.fetch, apiHost: apiHost(startedAt), retry: { maxRetries: 2, maxDelayMs: 4_000, now: clock, ...deps.retry } });
      const after = Math.floor((startedAt - BACKFILL_DAYS * 86_400_000) / 1000);
      const seesPrivate = connection.scopes.includes("activity:read_all");
      for (let n = 0; page != null && n < MAX_PAGES; n++) {
        const res = await client.listActivities(accessToken, { after, page, per_page: PAGE_SIZE });
        // Without the private scope, only activities known to be visible are stored.
        const rows = res.activities.filter((a) => seesPrivate || a.private === false).map((a) => toActivityRow(a, userId, startedAt, config.retentionDays));
        await store.upsertActivities(rows);
        await ensureStillConnected();
        count += rows.length;
        page = res.nextPage;
      }
    } catch (e) {
      // 400/401: the grant was revoked or is no longer valid.
      if (e instanceof StravaHttpError && (e.status === 401 || e.status === 400)) {
        await store.markNeedsReauth(userId);
        throw new Fail("reauthorize");
      }
      throw e;
    }

    const complete = page == null;
    // Whatever Strava no longer returns was deleted, hidden or is outside the window.
    if (complete) await store.deleteActivities(userId, { fetchedBefore: startedIso });
    // The same runs from Intervals.icu: the user's marks live there. If it fails, the next sync tries again.
    await deps.createTwins?.(userId)?.handOver().catch(() => undefined);
    if (!(await store.markSynced(userId, connection.id, startedIso))) await ensureStillConnected();
    // Everything is stored: whatever happens from here on, the sync was fine.
    const detailStore = deps.createDetails?.(userId);
    const details = detailStore
      ? await syncRunDetails({ store: detailStore, read: (id) => readStreams(deps, token, id), now: clock, retentionMs: config.retentionDays * 86_400_000 })
      : 0;
    return json({ synced: count, complete, details });
  } catch (e) {
    // Nothing was renewed: whatever is past its retention deadline goes now.
    await purge?.().catch(() => undefined);
    return failure(e, clock());
  }
}

/** The recording of one run, only to compute its splits. null = there is none. */
async function readStreams(deps: StravaDeps, token: string, id: string): Promise<RunStreams | null> {
  const client = createStravaClient({ fetch: deps.fetch, apiHost: apiHost((deps.now ?? Date.now)()), retry: { maxRetries: 0 } });
  try {
    const s = await client.getActivityStreams(token, id);
    const [time, distance] = [numbers(s.time), numbers(s.distance)];
    if (!time || !distance) return null;
    return { time, distance, heartRate: numbers(s.heartrate), altitude: numbers(s.altitude), cadence: stepsPerMinute(numbers(s.cadence)) };
  } catch (e) {
    if (e instanceof StravaHttpError && e.status === 404) return null;
    if (e instanceof StravaHttpError && [401, 403, 429].includes(e.status)) throw new StopReading();
    throw e;
  }
}

/** POST /disconnect: revoke at Strava, then delete tokens and synced activities in any case, and what depends on them (see `forget`). */
export async function handleDisconnect(request: Request, deps: StravaDeps): Promise<Response> {
  const now = (deps.now ?? Date.now)();
  try {
    sameOrigin(request);
    const { userId, store, oauth } = await context(deps);
    let revoked = false;
    try {
      const token = await store.readRefreshToken(userId);
      if (token) {
        await revokeToken(oauth, token);
        revoked = true;
      }
    } catch {
      // Reported below: the user can remove the app in Strava's own settings.
    }
    const planKept = await forget(store, deps.createTwins?.(userId), userId);
    return json({ revoked, planKept });
  } catch (e) {
    return failure(e, now);
  }
}
