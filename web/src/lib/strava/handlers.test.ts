// @vitest-environment node
import { describe, expect, it } from "vitest";
import { StravaError, createTokenCipher, type ConnectedAthlete, type StravaFetch, type StravaTokens } from "@stride/strava";
import { createClient } from "@supabase/supabase-js";
import { BACKFILL_DAYS, STATE_COOKIE, handleCallback, handleConnect, handleDisconnect, handleStatus, handleSync, type StravaDeps } from "./handlers";
import { toActivityRow, type StravaActivityRow } from "./map";
import { SupabaseStravaStore, type StoredState, type StravaConnection, type StravaStore } from "./store";

// Synthetic values only: no real account, token or activity.
const NOW = Date.parse("2027-01-13T10:00:00Z");
const ENV = { STRAVA_ENABLED: "1", STRAVA_CLIENT_ID: "123", STRAVA_CLIENT_SECRET: "fake-secret", TOKEN_ENCRYPTION_KEY: "ab".repeat(32), SUPABASE_SERVICE_ROLE_KEY: "fake-role" };

class MemoryStore implements StravaStore {
  state: StoredState | null = null;
  connection: (StravaConnection & { tokens: StravaTokens }) | null = null;
  rows = new Map<string, StravaActivityRow>();
  derivedDeletedSince: string | null = null;
  ids = 0;
  async saveState(_: string, s: StoredState) { this.state = s; }
  async readState() { return this.state; }
  async consumeState(_: string, hash: string) {
    const hit = this.state?.hash === hash;
    if (hit) this.state = null;
    return hit;
  }
  async getConnection() { return this.connection; }
  async saveConnection(_: string, a: ConnectedAthlete) {
    this.connection = { id: this.connection?.id ?? `c${++this.ids}`, status: "active", athleteId: a.athleteId, scopes: [...a.scopes], lastSyncedAt: null, createdAt: new Date(NOW).toISOString(), tokens: a };
  }
  async readRefreshToken() { return this.connection?.tokens.refreshToken ?? null; }
  async markNeedsReauth() { if (this.connection) this.connection.status = "error"; }
  async markSynced(_: string, id: string, at: string) {
    if (this.connection?.id !== id) return false;
    this.connection.lastSyncedAt = at;
    return true;
  }
  async deleteConnection() { this.connection = null; }
  async upsertActivities(rows: StravaActivityRow[]) { for (const r of rows) this.rows.set(r.external_id, r); }
  async deleteActivities(_: string, o: { fetchedBefore?: string; expiredAt?: string } = {}) {
    for (const [k, r] of this.rows) if ((!o.fetchedBefore || r.fetched_at < o.fetchedBefore) && (!o.expiredAt || r.expires_at <= o.expiredAt)) this.rows.delete(k);
  }
  async deleteDerived(_: string, since: string) { this.derivedDeletedSince = since; }
  async withLockedTokens(_: string, run: Parameters<StravaStore["withLockedTokens"]>[1]) {
    return run(this.connection!.tokens, async (next) => void (this.connection!.tokens = next));
  }
}

const activity = (id: number, p: object = {}) => ({
  id, sport_type: "Run", start_date: "2027-01-12T17:30:00Z", timezone: "(GMT+01:00) Europe/Madrid", distance: 8000.4, moving_time: 2640, elapsed_time: 2700, has_heartrate: false, private: false, ...p,
});

function setup(respond: (url: URL) => Response | Promise<Response> = () => Response.json([]), env: Record<string, string | undefined> = ENV) {
  const store = new MemoryStore();
  const calls: URL[] = [];
  const fetch: StravaFetch = async (u) => {
    calls.push(new URL(u));
    return respond(new URL(u));
  };
  const clock = { now: NOW };
  const deps: StravaDeps = { env, getUserId: async () => "user-a", createStore: () => store, fetch, now: () => clock.now, retry: { maxRetries: 0 } };
  return { store, calls, deps, clock };
}
const tokens: StravaTokens = { accessToken: "fake-access", refreshToken: "fake-refresh", expiresAt: NOW / 1000 + 3600 };
const connect = (s: MemoryStore, p: Partial<ConnectedAthlete> = {}) => s.saveConnection("user-a", { ...tokens, athleteId: "9", scopes: ["activity:read"], ...p });
const post = (path: string, body: object = {}, origin = "http://localhost:3000") =>
  new Request(`http://localhost:3000/api/strava/${path}`, { method: "POST", headers: { origin, host: "localhost:3000" }, body: JSON.stringify(body) });

describe("configuration", () => {
  it("is off by default and names what is missing, never values", async () => {
    const { deps } = setup(undefined, { ...ENV, STRAVA_ENABLED: undefined });
    expect(await (await handleStatus(deps)).json()).toEqual({ configured: false, missing: ["STRAVA_ENABLED"], connection: null });
    expect((await handleConnect(post("connect"), deps)).status).toBe(503);
  });
  it("rejects cross-site and signed-out requests", async () => {
    const { deps } = setup();
    for (const h of [handleConnect, handleSync, handleDisconnect]) expect((await h(post("x", {}, "https://evil.example"), deps)).status).toBe(403);
    expect((await handleSync(post("sync"), { ...deps, getUserId: async () => null })).status).toBe(401);
  });
});

describe("OAuth", () => {
  async function authorize(scope = "read,activity:read") {
    const s = setup(() => Response.json({ access_token: "fake-access", refresh_token: "fake-refresh", expires_at: NOW / 1000 + 3600, token_type: "Bearer", athlete: { id: 9 } }));
    const res = await handleConnect(post("connect"), s.deps);
    const state = new URL((await res.json()).url).searchParams.get("state")!;
    const cookie = res.headers.get("set-cookie")!;
    const callback = (cookieValue = state) =>
      handleCallback(new Request(`http://localhost:3000/api/strava/callback?state=${state}&code=fake&scope=${scope}`, { headers: { cookie: `${STATE_COOKIE}=${cookieValue}` } }), s.deps);
    return { ...s, cookie, callback };
  }
  it("connects once per state", async () => {
    const { store, cookie, callback } = await authorize();
    expect(cookie).toMatch(/HttpOnly; SameSite=Lax/);
    expect((await callback()).headers.get("location")).toBe("/configuracio?strava=connected");
    expect(store.connection?.athleteId).toBe("9");
    expect((await callback()).headers.get("location")).toBe("/configuracio?strava=expired");
  });
  it("needs the browser that started it, and the activity scope", async () => {
    const a = await authorize();
    expect((await a.callback("x".repeat(43))).headers.get("location")).toBe("/configuracio?strava=expired");
    const b = await authorize("read");
    expect((await b.callback()).headers.get("location")).toBe("/configuracio?strava=scope");
    expect(b.store.connection).toBeNull();
  });
});

describe("sync", () => {
  it("re-reads the whole window, is idempotent, renews retention and drops what Strava no longer returns", async () => {
    let list = [activity(1), activity(2, { sport_type: "Swim" }), activity(3, { private: true })];
    const { store, calls, deps, clock } = setup(() => Response.json(list));
    await connect(store);
    expect(await (await handleSync(post("sync"), deps)).json()).toEqual({ synced: 2, complete: true, details: 0 });
    expect([...store.rows.keys()]).toEqual(["1", "2"]); // private activity without the private scope
    expect(store.rows.get("1")).toMatchObject({ sport: "run", start_local: "2027-01-12T18:30", distance_m: 8000, avg_hr: null });
    expect(store.rows.get("2")).toMatchObject({ sport: "other", notes: "Natació" });

    clock.now += 5 * 86_400_000;
    store.connection!.tokens = { ...tokens, expiresAt: clock.now / 1000 + 3600 };
    list = [activity(1)];
    await handleSync(post("sync"), deps);
    expect([...store.rows.keys()]).toEqual(["1"]);
    expect(Date.parse(store.rows.get("1")!.expires_at)).toBe(clock.now + 7 * 86_400_000);
    expect(Number(calls.at(-1)!.searchParams.get("after"))).toBe(clock.now / 1000 - BACKFILL_DAYS * 86_400);
  });
  it("throttles automatic syncs without calling Strava", async () => {
    const { store, calls, deps } = setup();
    await connect(store);
    store.connection!.lastSyncedAt = new Date(NOW - 5 * 60_000).toISOString();
    expect(await (await handleSync(post("sync", { auto: true }), deps)).json()).toMatchObject({ skipped: true });
    expect(calls).toHaveLength(0);
  });
  it("reports the rate limit, keeps live rows and purges expired ones", async () => {
    const { store, deps } = setup(() => new Response(null, { status: 429, headers: { "Retry-After": "600" } }));
    await connect(store);
    const row = (id: string, at: number) => toActivityRow({ source: "strava", externalId: id, startTime: "2027-01-01T10:00:00Z", timezone: "Europe/Madrid", sportType: "Run", distanceM: 1, movingTimeS: 1, elapsedTimeS: 1, elevationGainM: null, avgHr: null, maxHr: null, private: false }, "user-a", at, 7);
    await store.upsertActivities([row("old", NOW - 8 * 86_400_000), row("live", NOW - 86_400_000)]);
    const res = await handleSync(post("sync"), deps);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThanOrEqual(600);
    expect([...store.rows.keys()]).toEqual(["live"]);
  });
  it("asks to reconnect when the grant is gone", async () => {
    const { store, deps } = setup(() => new Response(null, { status: 401 }));
    await connect(store);
    expect((await (await handleSync(post("sync"), deps)).json()).code).toBe("reauthorize");
    expect(store.connection?.status).toBe("error");
  });
  it("leaves nothing behind if disconnected meanwhile", async () => {
    const s = setup(() => {
      s.store.connection = null;
      return Response.json([activity(1)]);
    });
    await connect(s.store);
    expect((await handleSync(post("sync"), s.deps)).status).toBe(409);
    expect(s.store.rows.size).toBe(0);
  });
});

it("disconnect deletes tokens, activities and derived data even if Strava cannot be reached", async () => {
  const { store, deps } = setup(() => new Response(null, { status: 500 }));
  await connect(store);
  await store.upsertActivities([{ external_id: "1" } as StravaActivityRow]);
  expect(await (await handleDisconnect(post("disconnect"), deps)).json()).toEqual({ revoked: false, planKept: false });
  expect(store.connection).toBeNull();
  expect(store.rows.size).toBe(0);
  expect(store.derivedDeletedSince).toBe(new Date(NOW).toISOString());
});

describe("SupabaseStravaStore", () => {
  const cipher = createTokenCipher({ activeKeyId: "k1", keys: { k1: new Uint8Array(32).fill(7) } });
  function db(reply: (n: number, url: URL) => unknown) {
    const requests: { url: URL; body: string }[] = [];
    const sb = createClient("http://db.invalid", "fake", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: async (u, init) => {
          const url = new URL(String(u));
          requests.push({ url, body: String(init?.body ?? "") });
          return Response.json(reply(requests.length, url));
        },
      },
    });
    return { requests, store: new SupabaseStravaStore(sb, cipher, async () => {}) };
  }
  const locked = { access_token_encrypted: cipher.encryptToken("fake-a", "user-a", "access"), refresh_token_encrypted: cipher.encryptToken("fake-r", "user-a", "refresh"), token_expires_at: "2027-01-13T10:00:00Z" };

  it("takes a lease, stores only ciphertext while holding it, and releases it", async () => {
    const { requests, store } = db((n) => (n === 1 ? [locked] : [{ id: "c1" }]));
    const out = await store.withLockedTokens("user-a", async (current, replace) => {
      expect(current.refreshToken).toBe("fake-r");
      const next = { accessToken: "fake-new-a", refreshToken: "fake-new-r", expiresAt: 1_800_000_000 };
      await replace(next);
      return next;
    });
    expect(out.accessToken).toBe("fake-new-a");
    expect(requests[0].url.searchParams.get("or")).toMatch(/refresh_lock_until\.is\.null,refresh_lock_until\.lt\./);
    expect(requests.every((r) => r.url.searchParams.get("user_id") === "eq.user-a")).toBe(true);
    expect(requests[1].url.searchParams.get("refresh_lock_id")).toBe(`eq.${JSON.parse(requests[0].body).refresh_lock_id}`);
    expect(requests[1].body).not.toContain("fake-new");
    expect(JSON.parse(requests.at(-1)!.body)).toEqual({ refresh_lock_id: null, refresh_lock_until: null });
  });
  it("gives up when another worker holds the lease", async () => {
    const { store } = db(() => []);
    await expect(store.withLockedTokens("user-a", async (c) => c)).rejects.toMatchObject({ code: "busy" });
  });
  it("unreadable tokens mean reconnecting", async () => {
    const { requests, store } = db((n) => (n === 1 ? [{ ...locked, access_token_encrypted: "k1:x:y:z" }] : []));
    await expect(store.withLockedTokens("user-a", async (c) => c)).rejects.toBeInstanceOf(StravaError);
    expect(requests[1].body).toContain('"status":"error"');
  });
});
