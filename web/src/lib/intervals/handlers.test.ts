// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { handleStatus, handleSync, type IntervalsDeps } from "./handlers";
import { mapActivity } from "./map";
import { SupabaseIntervalsStore } from "./store";
import { memoryDb } from "../repo/fake-supabase";

/* Synthetic data only. */
const A = "aaaaaaaa-0000-4000-8000-00000000000a";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";
const KEY = "synthetic-key-0001";
const NOW = Date.parse("2027-01-13T10:00:00Z");
const run = (id: string, p: Record<string, unknown> = {}) => ({
  id, type: "Run", source: "OAUTH_CLIENT", start_date_local: "2027-01-12T18:30:05", timezone: "Europe/Madrid",
  distance: 8012.4, moving_time: 2640, elapsed_time: 2700, average_heartrate: 151, max_heartrate: 172, name: "NOM PRIVAT", ...p,
});

function setup(o: { user?: string | null; env?: Record<string, string>; respond?: () => Response | Promise<Response> } = {}) {
  const db = memoryDb();
  const user = o.user === undefined ? A : o.user;
  const state = { body: [run("i1")] as unknown, now: NOW };
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    void url;
    void init;
    return o.respond ? o.respond() : Response.json(state.body);
  });
  const deps: IntervalsDeps = {
    env: o.env ?? { INTERVALS_API_KEY: KEY, INTERVALS_STRIDE_USER_ID: A },
    session: async () => (user ? { userId: user, store: new SupabaseIntervalsStore(db.client, user) } : null),
    fetch,
    now: () => state.now,
  };
  const sync = async (body: unknown = {}, headers: Record<string, string> = { origin: "http://localhost:3000" }) => {
    const res = await handleSync(new Request("http://localhost:3000/api/intervals/sync", { method: "POST", headers: { host: "localhost:3000", ...headers }, body: JSON.stringify(body) }), deps);
    return { status: res.status, headers: res.headers, body: (await res.json()) as Record<string, unknown> };
  };
  const status = async () => (await handleStatus(deps)).json() as Promise<Record<string, unknown>>;
  const stored = () => (db.tables.activities ?? []).map((r) => r.external_id);
  return { db, state, fetch, sync, status, stored, later: (min = 1) => (state.now += min * 60_000) };
}

describe("who may use the key", () => {
  it("another signed-in user gets nothing, and Intervals.icu is never called", async () => {
    const s = setup({ user: B });
    expect(await s.status()).toEqual({ state: "other_account" });
    expect((await s.sync()).body.code).toBe("not_owner");
    expect(s.fetch).not.toHaveBeenCalled();
    expect(s.db.log).toEqual([]);
  });
  it.each([
    [{ INTERVALS_API_KEY: KEY }, ["INTERVALS_STRIDE_USER_ID"]],
    [{ INTERVALS_API_KEY: KEY, INTERVALS_STRIDE_USER_ID: "me" }, ["INTERVALS_STRIDE_USER_ID"]],
    [{ INTERVALS_STRIDE_USER_ID: A }, ["INTERVALS_API_KEY"]],
    [{}, ["INTERVALS_API_KEY", "INTERVALS_STRIDE_USER_ID"]],
  ])("an incomplete setup is off for everyone (%#)", async (env, missing) => {
    const s = setup({ env: env as Record<string, string> });
    expect(await s.status()).toEqual({ state: "not_configured", missing, userId: A });
    expect((await s.sync()).status).toBe(503);
    expect(s.fetch).not.toHaveBeenCalled();
  });
  it("needs a session and a same-origin request", async () => {
    expect((await setup({ user: null }).sync()).status).toBe(401);
    const s = setup();
    expect((await s.sync({}, {})).status).toBe(403);
    expect((await s.sync({}, { origin: "https://evil.example" })).status).toBe(403);
    expect(s.fetch).not.toHaveBeenCalled();
  });
});

describe("sync", () => {
  it("reads one year with Basic auth and stores only mapped columns", async () => {
    const s = setup();
    expect((await s.sync()).body).toMatchObject({ synced: 1, removed: 0, skippedStrava: 0, first: true });
    const [url, init] = s.fetch.mock.calls[0];
    expect(url).toBe("https://intervals.icu/api/v1/athlete/0/activities?oldest=2026-01-13&newest=2027-01-14");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Basic ${btoa(`API_KEY:${KEY}`)}`);
    expect(init.redirect).toBe("error");
    expect(s.db.tables.activities).toEqual([
      { id: expect.any(String), user_id: A, provenance: "intervals", external_id: "i1", sport: "run", start_local: "2027-01-12T18:30", timezone: "Europe/Madrid", distance_m: 8012, moving_time_sec: 2640, elapsed_time_sec: 2700, avg_hr: 151, max_hr: 172, notes: null },
    ]);
    expect(await s.status()).toEqual({ state: "ready", lastSyncedAt: "2027-01-13T10:00:00.000Z", needsKey: false, skippedStrava: 0 });
  });

  it("is idempotent, updates in place and keeps the row id", async () => {
    const s = setup();
    await s.sync();
    const id = s.db.tables.activities[0].id;
    s.later();
    s.state.body = [run("i1", { distance: 8100 }), run("i2", { type: "WeightTraining" }), run("i2", { type: "WeightTraining" })];
    expect((await s.sync()).body).toMatchObject({ synced: 2, first: false });
    expect(s.stored()).toEqual(["i1", "i2"]);
    expect(s.db.tables.activities[0]).toMatchObject({ id, distance_m: 8100 });
  });

  it("removes what was deleted upstream, but never older history or other sources", async () => {
    const s = setup();
    s.state.body = [run("i1"), run("i2")];
    await s.sync();
    s.db.tables.activities.push(
      { id: "old", user_id: A, provenance: "intervals", external_id: "i0", start_local: "2025-12-01T08:00" },
      { id: "typed", user_id: A, provenance: "manual", external_id: null, start_local: "2027-01-12T08:00" },
    );
    s.later();
    s.state.body = [run("i2")];
    expect((await s.sync()).body.removed).toBe(1);
    expect(s.stored()).toEqual(["i2", "i0", null]);
  });

  it.each([
    ["server error", () => new Response("SECRET", { status: 500 }), "unavailable"],
    ["not JSON", () => new Response("<html>SECRET"), "unavailable"],
    ["not a list", () => Response.json({ error: "SECRET" }), "unavailable"],
    ["network failure", () => Promise.reject(new Error(`SECRET ${KEY}`)), "unavailable"],
    ["bad key", () => new Response("SECRET", { status: 403 }), "bad_key"],
    ["rate limit", () => new Response("SECRET", { status: 429, headers: { "retry-after": "90" } }), "rate_limited"],
  ])("%s: nothing deleted, no detail leaked", async (_n, respond, code) => {
    let broken = false;
    const s = setup({ respond: () => (broken ? respond() : Response.json([run("i1")])) });
    await s.sync();
    broken = true;
    s.later();
    const r = await s.sync();
    expect(r.body.code).toBe(code);
    expect(JSON.stringify(r.body)).not.toMatch(/SECRET|synthetic-key/);
    expect(s.stored()).toEqual(["i1"]);
    if (code === "rate_limited") expect(r.headers.get("retry-after")).toBe("90");
    expect(await s.status()).toMatchObject({ lastSyncedAt: "2027-01-13T10:00:00.000Z", needsKey: code === "bad_key" });
  });

  it.each([["empty", []], ["partly unreadable", [run("i2"), { id: "i1" }]]])("a %s answer does not delete anything", async (_n, body) => {
    const s = setup();
    await s.sync();
    s.later();
    s.state.body = body;
    expect((await s.sync()).body.removed).toBe(0);
    expect(s.stored()).toContain("i1");
  });

  it("skips and counts Strava records without failing", async () => {
    const s = setup();
    s.state.body = [run("i1"), { id: "77", source: "STRAVA", start_date_local: "2027-01-10T08:00:00" }, { id: "78", _note: "STRAVA activities are not available via the API" }];
    expect((await s.sync()).body).toMatchObject({ synced: 1, skippedStrava: 2, invalid: 0 });
    expect(s.stored()).toEqual(["i1"]);
    expect((await s.status()).skippedStrava).toBe(2);
  });

  it("automatic: at most every 15 minutes; manual: not twice in a row", async () => {
    const s = setup();
    await s.sync({ auto: true });
    expect((await s.sync()).body.code).toBe("too_soon");
    s.later(14);
    expect((await s.sync({ auto: true })).body.skipped).toBe(true);
    expect(s.fetch).toHaveBeenCalledTimes(1);
    s.later(1);
    await s.sync({ auto: true });
    expect(s.fetch).toHaveBeenCalledTimes(2);
  });

  it("a missing table is reported, not thrown", async () => {
    const s = setup();
    const broken: IntervalsDeps = {
      env: { INTERVALS_API_KEY: KEY, INTERVALS_STRIDE_USER_ID: A }, fetch: s.fetch,
      session: async () => ({ userId: A, store: { getState: async () => Promise.reject(new Error("relation")) } as never }),
    };
    expect(await (await handleStatus(broken)).json()).toEqual({ state: "no_storage" });
  });
});

describe("mapActivity", () => {
  const row = (p: Record<string, unknown>) => {
    const m = mapActivity(run("i1", p), A);
    return m.kind === "activity" ? m.row : m.kind;
  };
  it("maps sports", () => {
    expect(["Run", "TrailRun", "VirtualRun", "WeightTraining", "Crossfit", "Ride", "Padel", undefined].map((type) => (row({ type }) as { sport: string }).sport)).toEqual(["run", "run", "run", "gym", "gym", "other", "other", "other"]);
    expect(row({ type: "Padel" })).toMatchObject({ notes: "Pàdel" });
  });
  it("keeps missing values null, never 0", () => {
    expect(row({ distance: 0, moving_time: null, elapsed_time: undefined, average_heartrate: 0, max_heartrate: "x", timezone: "Nowhere/Else" })).toMatchObject({
      distance_m: null, moving_time_sec: null, elapsed_time_sec: null, avg_hr: null, max_hr: null, timezone: "Europe/Madrid",
    });
  });
  it("uses elapsed time for strength only", () => {
    expect(row({ type: "WeightTraining", moving_time: 0 })).toMatchObject({ moving_time_sec: 2700 });
    expect(row({ moving_time: 0 })).toMatchObject({ moving_time_sec: null });
  });
  it("rejects records without id or a real start", () => {
    expect([row({ id: null }), row({ start_date_local: "2027-02-30T10:00:00" }), row({ start_date_local: null }), mapActivity(null, A).kind]).toEqual(Array(4).fill("invalid"));
  });
});
