/**
 * Server logic of /api/intervals/* (framework-agnostic, unit-testable).
 * Never logs or returns the key, upstream text or activity payloads.
 */
import { AUTO_SYNC_MS } from "../sync/activity-sync";
import { sameOrigin } from "../sync/same-origin";
import { syncRunDetails, type DetailStore } from "../sync/run-details";
import type { Twins } from "../sync/twins";
import { IntervalsError, getStreams, listActivities, type FetchLike } from "./api";
import { isApiKey, personalKeyCipher, readIntervalsSetup } from "./config";
import { mapActivity, type IntervalsActivityRow } from "./map";
import { IntervalsStoreError, type IntervalsStore, type KeyStore } from "./store";

export const BACKFILL_DAYS = 365;
export const SYNC_COOLDOWN_MS = 30_000;

interface Session {
  userId: string;
  store: IntervalsStore;
  details?: DetailStore;
  twins?: Twins;
  /** Where this person's own key is kept. */
  keys?: KeyStore;
}

export interface IntervalsDeps {
  env: Readonly<Record<string, string | undefined>>;
  /** The signed-in user, verified with the auth server, and a store bound to their session. */
  session: () => Promise<Session | null>;
  fetch: FetchLike;
  /** False when this person has tried too many keys in a row. */
  mayTryKey?: (userId: string) => boolean;
  now?: () => number;
}

const MESSAGES = {
  forbidden: [403, "Petició no permesa."],
  unauthenticated: [401, "Cal iniciar sessió."],
  not_configured: [503, "Intervals.icu no està configurat en aquest servidor."],
  not_owner: [403, "Aquesta connexió és d'un altre compte."],
  bad_key: [409, "Intervals.icu no accepta la clau. Genera'n una de nova i actualitza INTERVALS_API_KEY."],
  bad_own_key: [409, "Intervals.icu no accepta la teva clau. Copia'n una de nova i torna a connectar."],
  key_rejected: [422, "Intervals.icu no accepta aquesta clau. Copia-la sencera, sense espais, i torna-ho a provar."],
  not_offered: [503, "Ara mateix no es pot connectar el rellotge. Pots apuntar els entrenos a mà."],
  not_connected: [409, "Encara no has connectat Intervals.icu."],
  too_many_tries: [429, "Massa intents seguits. Espera un minut."],
  too_soon: [429, "Acabes de sincronitzar. Espera mig minut."],
  rate_limited: [429, "Intervals.icu ha arribat al límit de peticions. Torna-ho a provar més tard."],
  unavailable: [502, "Intervals.icu no respon ara mateix. Torna-ho a provar més tard."],
  storage: [500, "No s'han pogut desar els entrenos. Comprova que la migració 0005 està aplicada."],
  internal: [500, "Alguna cosa ha fallat."],
} as const;
type Code = keyof typeof MESSAGES;

class Fail extends Error {
  constructor(
    readonly code: Code,
    readonly retryAfterSec: number | null = null,
  ) {
    super(code);
  }
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store", ...headers } });
}

function failure(e: unknown): Response {
  const f =
    e instanceof Fail
      ? e
      : e instanceof IntervalsStoreError
        ? new Fail("storage")
        : e instanceof IntervalsError
          ? new Fail(e.code === "unauthorized" ? "bad_key" : e.code, e.retryAfterSec)
          : new Fail("internal");
  const [status, message] = MESSAGES[f.code];
  return json({ code: f.code, message }, status, f.retryAfterSec != null ? { "Retry-After": String(f.retryAfterSec) } : {});
}

/**
 * The key this person may use. The owner's key (env) only ever answers to the owner's account;
 * everybody else has their own, or none.
 */
type Access =
  | { kind: "owner" | "own"; apiKey: string }
  | { kind: "unreadable" }
  | { kind: "disconnected" }
  | { kind: "off"; code: "not_configured" | "not_owner" };

async function accessOf(deps: IntervalsDeps, session: Session): Promise<Access> {
  const { config } = readIntervalsSetup(deps.env);
  if (config && config.ownerId === session.userId.toLowerCase()) return { kind: "owner", apiKey: config.apiKey };
  const cipher = personalKeyCipher(deps.env);
  const stored = cipher && session.keys ? await session.keys.read() : undefined;
  if (!cipher || stored === undefined) return { kind: "off", code: config ? "not_owner" : "not_configured" };
  if (stored === null) return { kind: "disconnected" };
  try {
    return { kind: "own", apiKey: cipher.decryptToken(stored, session.userId, "access") };
  } catch {
    return { kind: "unreadable" };
  }
}

/** GET /status: setup and last sync. Other accounts only learn that it is not theirs. */
export async function handleStatus(deps: IntervalsDeps): Promise<Response> {
  try {
    const session = await deps.session();
    if (!session) throw new Fail("unauthenticated");
    const access = await accessOf(deps, session);
    // The id is the caller's own: they need it for INTERVALS_STRIDE_USER_ID.
    if (access.kind === "off") return json(access.code === "not_owner" ? { state: "other_account" } : { state: "not_configured", missing: readIntervalsSetup(deps.env).missing, userId: session.userId });
    if (access.kind === "disconnected") return json({ state: "disconnected" });
    try {
      const s = await session.store.getState();
      return json({
        state: "ready",
        ...(access.kind === "owner" ? {} : { own: true }),
        lastSyncedAt: s?.lastSyncedAt ?? null,
        needsKey: access.kind === "unreadable" || (s?.needsKey ?? false),
        skippedStrava: s?.skippedStrava ?? 0,
      });
    } catch {
      return json({ state: "no_storage" });
    }
  } catch (e) {
    return failure(e);
  }
}

/**
 * POST /connect `{ key }`: the person's own key. It is tried against Intervals.icu first and
 * kept only if it works, encrypted. It is never sent back.
 */
export async function handleConnect(request: Request, deps: IntervalsDeps): Promise<Response> {
  try {
    if (!sameOrigin(request)) throw new Fail("forbidden");
    const session = await deps.session();
    if (!session) throw new Fail("unauthenticated");
    const access = await accessOf(deps, session);
    const cipher = personalKeyCipher(deps.env);
    if (access.kind === "owner" || access.kind === "off" || !cipher || !session.keys) throw new Fail("not_offered");
    if (deps.mayTryKey && !deps.mayTryKey(session.userId)) throw new Fail("too_many_tries");
    const body = (await request.json().catch(() => null)) as { key?: unknown } | null;
    const key = typeof body?.key === "string" ? body.key.trim() : null;
    // The owner's key belongs to the owner's account, whoever may have learnt it.
    if (!isApiKey(key) || key === readIntervalsSetup(deps.env).config?.apiKey) throw new Fail("key_rejected");
    const today = isoDate((deps.now ?? Date.now)());
    try {
      await listActivities(key, { oldest: today, newest: today }, deps.fetch);
    } catch (e) {
      throw e instanceof IntervalsError && e.code === "unauthorized" ? new Fail("key_rejected") : e;
    }
    await session.keys.save(cipher.encryptToken(key, session.userId, "access"));
    // A new connection reads everything again; a replaced key goes on where it was.
    await session.store.saveState({ needsKey: false, ...(access.kind === "disconnected" ? { lastSyncedAt: null, skippedStrava: 0 } : {}) });
    return json({ connected: true });
  } catch (e) {
    return failure(e);
  }
}

/** POST /disconnect: forgets the person's own key. What was already read stays. */
export async function handleDisconnect(request: Request, deps: IntervalsDeps): Promise<Response> {
  try {
    if (!sameOrigin(request)) throw new Fail("forbidden");
    const session = await deps.session();
    if (!session) throw new Fail("unauthenticated");
    if (!session.keys) throw new Fail("not_offered");
    await session.keys.remove();
    return json({ connected: false });
  } catch (e) {
    return failure(e);
  }
}

const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * POST /sync: idempotent re-read of the last year. Activities that
 * Intervals.icu no longer returns are removed, but only on the strength of a
 * complete, well-formed, non-empty answer. `{ auto: true }` is a no-op within
 * the automatic interval.
 */
export async function handleSync(request: Request, deps: IntervalsDeps): Promise<Response> {
  const now = (deps.now ?? Date.now)();
  try {
    if (!sameOrigin(request)) throw new Fail("forbidden");
    const session = await deps.session();
    if (!session) throw new Fail("unauthenticated");
    const access = await accessOf(deps, session);
    if (access.kind === "off") throw new Fail(access.code);
    if (access.kind === "disconnected") throw new Fail("not_connected");
    if (access.kind === "unreadable") throw new Fail("bad_own_key");
    const { apiKey } = access;
    const { userId, store } = session;
    const body = (await request.json().catch(() => null)) as { auto?: unknown } | null;

    const previous = await store.getState();
    const age = previous?.lastSyncedAt ? now - Date.parse(previous.lastSyncedAt) : Infinity;
    if (body?.auto === true && age < AUTO_SYNC_MS) return json({ synced: 0, removed: 0, skippedStrava: previous?.skippedStrava ?? 0, skipped: true, first: false });
    if (age < SYNC_COOLDOWN_MS) throw new Fail("too_soon");

    const oldest = isoDate(now - BACKFILL_DAYS * 86_400_000);
    // Read BEFORE fetching: whatever a parallel sync adds meanwhile is never a candidate for removal.
    const before = await store.listImported(oldest);
    let records: unknown[];
    try {
      // Local dates: one day ahead covers every timezone.
      records = await listActivities(apiKey, { oldest, newest: isoDate(now + 86_400_000) }, deps.fetch);
    } catch (e) {
      if (e instanceof IntervalsError && e.code === "unauthorized") {
        await store.saveState({ needsKey: true });
        if (access.kind === "own") throw new Fail("bad_own_key");
      }
      throw e;
    }

    // Keyed by id: one upsert cannot touch the same row twice.
    const rows = new Map<string, IntervalsActivityRow>();
    let skippedStrava = 0;
    let invalid = 0;
    for (const r of records) {
      const m = mapActivity(r, userId);
      if (m.kind === "activity") rows.set(m.row.external_id, m.row);
      else if (m.kind === "strava") skippedStrava++;
      else invalid++;
    }
    await store.upsert([...rows.values()]);

    const trusted = invalid === 0 && records.length > 0;
    const gone = trusted ? before.filter((b) => !rows.has(b.externalId)) : [];
    // The same runs from Strava, if connected: the user's marks follow the copy that stays.
    const moved = await session.twins?.handOver(gone.map((g) => g.id)).then(() => true, () => false);
    // Could not be moved: the next sync tries again, and removes them then.
    if (moved !== false) await store.remove(gone.map((g) => g.id));
    await store.saveState({ lastSyncedAt: new Date(now).toISOString(), needsKey: false, skippedStrava });
    // Everything is stored: whatever happens from here on, the sync was fine.
    const details = session.details
      ? await syncRunDetails({ store: session.details, read: (id) => getStreams(apiKey, id, deps.fetch), now: deps.now ?? Date.now })
      : 0;
    return json({ synced: rows.size, removed: moved === false ? 0 : gone.length, skippedStrava, invalid, details, first: previous?.lastSyncedAt == null });
  } catch (e) {
    return failure(e);
  }
}
