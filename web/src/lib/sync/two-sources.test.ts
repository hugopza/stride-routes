// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { StravaFetch, StravaTokens } from "@stride/strava";
import { handleSync as syncIntervals } from "../intervals/handlers";
import { SupabaseIntervalsStore } from "../intervals/store";
import { handleDisconnect, handleSync as syncStrava, type StravaDeps } from "../strava/handlers";
import type { StravaStore } from "../strava/store";
import { computeEngineState, createInitialPlan, refreshPlan } from "../engine";
import { seedDemo } from "../demo/seed";
import { memoryDb } from "../repo/fake-supabase";
import type { Activity, PlanVersion } from "../types";
import { combineSyncs } from "./combined-sync";
import { SupabaseDetailStore } from "./run-details";
import { engineActivities, hideSyncedDuplicates, planWithSyncedDone } from "./synced-activities";
import { SupabaseTwins } from "./twins";

/* Synthetic data only: the same made-up run as each service would describe it. */
const USER = "aaaaaaaa-0000-4000-8000-00000000000a";
const TODAY = "2027-01-13";
const NOW = Date.parse(`${TODAY}T10:00:00Z`);
const DAY = 86_400_000;
const n = 2641;
const stream = (f: (i: number) => number) => Array.from({ length: n }, (_, i) => f(i));
const distance = stream((i) => (i * 8000) / 2640);

type Row = Record<string, unknown>;
function world() {
  const db = memoryDb({ activities: [], manual_checkins: [], activity_splits: [] });
  const clock = { now: NOW };
  const body = {
    intervals: [{ id: "i1", type: "Run", source: "OAUTH_CLIENT", start_date_local: "2027-01-12T18:30:05", timezone: "Europe/Madrid", distance: 8004, moving_time: 2640, elapsed_time: 2700, average_heartrate: 151, max_heartrate: 172 }, { id: "i0", type: "WeightTraining", source: "OAUTH_CLIENT", start_date_local: "2027-01-11T18:30:05", timezone: "Europe/Madrid", moving_time: 3000, elapsed_time: 3000 }],
    strava: [{ id: 501, sport_type: "Run", start_date: "2027-01-12T17:30:07Z", timezone: "(GMT+01:00) Europe/Madrid", distance: 8031.2, moving_time: 2633, elapsed_time: 2700, has_heartrate: true, average_heartrate: 150.6, max_heartrate: 172, private: false }],
  };
  const calls: string[] = [];
  const strava: StravaFetch = async (u) => {
    const url = new URL(u);
    calls.push(url.href);
    if (url.pathname.endsWith("/streams")) return Response.json({ time: { data: stream((i) => i) }, distance: { data: distance }, heartrate: { data: stream(() => 150) }, cadence: { data: stream(() => 85) }, altitude: { data: stream(() => 20) } });
    return Response.json(url.pathname.endsWith("/revoke") ? {} : body.strava);
  };
  const tokens: StravaTokens = { accessToken: "fake-a", refreshToken: "fake-r", expiresAt: 4_000_000_000 };
  const conn: { on: boolean; last: string | null } = { on: true, last: null };
  const deletedPlans: string[] = [];
  const store = {
    getConnection: async () => (conn.on ? { id: "c1", status: "active", athleteId: "9", scopes: ["activity:read"], lastSyncedAt: conn.last, createdAt: new Date(NOW - DAY).toISOString() } : null),
    readRefreshToken: async () => "fake-r",
    markSynced: async (_: string, __: string, at: string) => ((conn.last = at), true),
    deleteConnection: async () => void (conn.on = false),
    upsertActivities: async (rows: Row[]) => void (await db.client.from("activities").upsert(rows, { onConflict: "user_id,provenance,external_id" })),
    deleteActivities: async (_: string, o: { fetchedBefore?: string } = {}) => {
      const gone = db.tables.activities.filter((r) => r.provenance === "strava" && (!o.fetchedBefore || String(r.fetched_at) < o.fetchedBefore));
      db.tables.activities = db.tables.activities.filter((r) => !gone.includes(r));
      // As the foreign key does.
      for (const c of db.tables.manual_checkins) if (gone.some((g) => g.id === c.activity_id)) c.activity_id = null;
    },
    deleteDerived: async (_: string, since: string) => void deletedPlans.push(since),
    withLockedTokens: async (_: string, run: Parameters<StravaStore["withLockedTokens"]>[1]) => run(tokens, async () => {}),
  } as unknown as StravaStore;
  const twins = new SupabaseTwins(db.client, USER);
  const deps: StravaDeps = {
    env: { STRAVA_ENABLED: "1", STRAVA_CLIENT_ID: "123", STRAVA_CLIENT_SECRET: "fake", TOKEN_ENCRYPTION_KEY: "ab".repeat(32), SUPABASE_SERVICE_ROLE_KEY: "fake" },
    getUserId: async () => USER, createStore: () => store, createTwins: () => twins, createDetails: () => new SupabaseDetailStore(db.client, USER, "strava"),
    fetch: strava, now: () => clock.now, retry: { maxRetries: 0 },
  };
  const post = () => new Request("http://localhost:3000/api/x", { method: "POST", headers: { origin: "http://localhost:3000", host: "localhost:3000" }, body: "{}" });
  const json = async (r: Promise<Response>) => {
    clock.now += 60_000;
    const res = await r;
    return { status: res.status, ...((await res.json()) as Row) };
  };
  return {
    db, body, calls, deletedPlans, clock,
    strava: () => json(syncStrava(post(), deps)),
    disconnect: () => json(handleDisconnect(post(), deps)),
    intervals: () =>
      json(
        syncIntervals(post(), {
          env: { INTERVALS_API_KEY: "synthetic-key-0001", INTERVALS_STRIDE_USER_ID: USER },
          session: async () => ({ userId: USER, store: new SupabaseIntervalsStore(db.client, USER), twins }),
          fetch: async () => Response.json(body.intervals),
          now: () => clock.now,
        }),
      ),
    row: (provenance: string) => db.tables.activities.find((r) => r.provenance === provenance && r.sport === "run")!,
    /** What the app shows, as the repository reads it. */
    shown(): Activity[] {
      const acts = (deleted: boolean) =>
        db.tables.activities.filter((r) => (r.deleted_at != null) === deleted).map(
          (r) => ({ id: r.id, provenance: r.provenance, externalId: r.external_id, startLocal: r.start_local, distanceM: r.distance_m, movingTimeSec: r.moving_time_sec, elapsedTimeSec: r.elapsed_time_sec, avgHr: r.avg_hr, maxHr: r.max_hr, rpeMin: null, rpeMax: null, notes: null, sport: r.sport, createdAt: "", effort: r.declared_effort ?? null, stoppedEarly: r.stopped_early === true }) as Activity,
        );
      return hideSyncedDuplicates(acts(false), new Set(db.tables.manual_checkins.flatMap((c) => (c.activity_id ? [String(c.activity_id)] : []))), acts(true));
    },
    runs() {
      return this.shown().filter((a) => a.sport === "run");
    },
    /** The runner marks the run that is on screen. */
    mark() {
      const r = db.tables.activities.find((x) => x.id === this.runs()[0].id)!;
      Object.assign(r, { declared_effort: "quality", stopped_early: true });
      db.tables.manual_checkins.push({ id: "c", user_id: USER, activity_id: r.id, pain: false });
    },
  };
}
type World = ReturnType<typeof world>;
const expectOneMarkedRun = (w: World, provenance: string) => {
  expect(w.runs()).toMatchObject([{ provenance, effort: "quality", stoppedEarly: true }]);
  expect(w.db.tables.manual_checkins[0].activity_id).toBe(w.runs()[0].id);
};

describe("the same run from Intervals.icu and from Strava", () => {
  it.each([["intervals", "strava"], ["strava", "intervals"]] as const)("%s first, then %s: one run, with the user's marks", async (first, second) => {
    const w = world();
    expect((await w[first]()).status).toBe(200);
    w.mark();
    expect((await w[second]()).status).toBe(200);
    expectOneMarkedRun(w, "intervals");
    for (let i = 0; i < 2; i++) {
      await w.strava();
      await w.intervals();
    }
    expectOneMarkedRun(w, "intervals");
  });

  it("a mark taken away does not come back with the next sync", async () => {
    const w = world();
    await w.strava();
    w.mark();
    await w.intervals();
    Object.assign(w.row("intervals"), { declared_effort: null, stopped_early: false });
    await w.strava();
    expect(w.runs()).toMatchObject([{ effort: null, stoppedEarly: false }]);
  });

  it("a run the user deleted does not come back from the other source", async () => {
    const w = world();
    await w.intervals();
    await w.strava();
    w.row("intervals").deleted_at = "2027-01-13T10:05:00Z";
    expect(w.runs()).toEqual([]); // at once, before any sync
    await w.strava();
    await w.intervals();
    expect(w.row("strava").deleted_at).toBeTruthy();
    await w.disconnect();
    expect(w.runs()).toEqual([]);
  });

  it("disconnecting Strava keeps the run, the marks and the plan", async () => {
    const w = world();
    await w.strava();
    w.mark();
    await w.intervals();
    expect(await w.disconnect()).toMatchObject({ revoked: true, planKept: true });
    expectOneMarkedRun(w, "intervals");
    expect(w.deletedPlans).toEqual([]);
    expect(w.db.tables.activities.some((r) => r.provenance === "strava")).toBe(false);
  });

  it("disconnecting with runs that only Strava had deletes what was computed with them", async () => {
    const w = world();
    await w.strava();
    expect(await w.disconnect()).toMatchObject({ planKept: false });
    expect(w.deletedPlans).toHaveLength(1);
  });

  it("gone from Intervals.icu: the Strava copy takes over with the marks", async () => {
    const w = world();
    await w.intervals();
    await w.strava();
    w.mark();
    w.body.intervals = w.body.intervals.filter((a) => a.id !== "i1");
    expect(await w.intervals()).toMatchObject({ removed: 1 });
    expectOneMarkedRun(w, "strava");
  });

  it("splits: read from Strava without position, only for runs nobody else has, and kept as long as allowed", async () => {
    const w = world();
    expect(await w.strava()).toMatchObject({ details: 1 });
    const kept = w.db.tables.activity_splits[0] as { detail: { splits: unknown[]; cadenceSpm: number }; expires_at: string };
    expect(kept.detail.splits).toHaveLength(8);
    expect(kept.detail.cadenceSpm).toBe(170);
    expect(Date.parse(kept.expires_at) - w.clock.now).toBeLessThanOrEqual(7 * DAY);
    const asked = w.calls.filter((u) => u.includes("/streams"));
    expect(asked).toEqual(["https://api-v3.strava.com/activities/501/streams?keys=time%2Cdistance%2Cheartrate%2Caltitude%2Ccadence&key_by_type=true"]);
    const both = world();
    await both.intervals();
    expect(await both.strava()).toMatchObject({ details: 0 });
    expect(both.calls.some((u) => u.includes("/streams"))).toBe(false);
  });

  it.each([["intervals", "strava"], ["strava", "intervals"]] as const)("the plan stays the same: %s, then %s, then Strava disconnected", async (first, second) => {
    const w = world();
    const seed = seedDemo(TODAY, new Date(NOW).toISOString());
    const at = new Date(NOW).toISOString();
    const activities = () => [...seed.activities.filter((a) => a.startLocal < "2027-01-11"), ...w.shown()];
    const state = () => computeEngineState({ today: TODAY, nowIso: at, race: seed.race, availability: seed.availability, preferences: seed.preferences, activities: engineActivities(activities()), checkins: [] });
    await w[first]();
    const init = createInitialPlan(state(), at).next;
    const plan = { ...init, id: init.core.id, version: 1, createdAt: at, engineVersion: "x", revertedAt: null, basedOnId: null } as PlanVersion;
    const same = () => refreshPlan(state(), planWithSyncedDone(plan, activities(), TODAY), [plan], at);
    expect(same()).toBeNull();
    await w[second]();
    expect(same()).toBeNull();
    await w.disconnect();
    expect(same()).toBeNull();
  });
});

describe("combineSyncs", () => {
  const source = (lastSyncedAt: string | null | undefined, run = async () => true) => ({ state: async () => (lastSyncedAt === undefined ? null : { active: true, lastSyncedAt }), run: vi.fn(run) });
  const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
  it("runs only what is due, and the newest answer says how recent the history is", async () => {
    const [a, b] = [source(ago(5)), source(ago(3000))];
    const both = combineSyncs([a, b], () => NOW);
    expect(await both.state()).toEqual({ active: true, lastSyncedAt: ago(5), due: true });
    expect(await both.run()).toBe(true);
    expect([a.run, b.run].map((f) => f.mock.calls.length)).toEqual([0, 1]);
  });
  it("one that fails does not spoil the other, and a source not connected does not count", async () => {
    const failing = source(null, async () => { throw new Error("x"); });
    expect(await combineSyncs([source(ago(20)), failing, source(undefined)], () => NOW).run()).toBe(true);
    expect(await combineSyncs([failing], () => NOW).run()).toBe(false);
    expect(await combineSyncs([source(undefined)], () => NOW).state()).toBeNull();
  });
});
