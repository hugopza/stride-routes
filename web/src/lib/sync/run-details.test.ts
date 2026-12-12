// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { SPLITS_VERSION } from "@stride/core";
import { getStreams } from "../intervals/api";
import { handleSync, type IntervalsDeps } from "../intervals/handlers";
import { SupabaseIntervalsStore } from "../intervals/store";
import { memoryDb } from "../repo/fake-supabase";
import { DETAIL_BATCH, SupabaseDetailStore } from "./run-details";

/* Synthetic data only. */
const A = "aaaaaaaa-0000-4000-8000-00000000000a";
const KEY = "synthetic-key-0001";
const run = (i: number, p: Record<string, unknown> = {}) => ({
  id: `i${i}`, type: "Run", start_date_local: `2027-01-${String(i).padStart(2, "0")}T18:30:00`, timezone: "Europe/Madrid", distance: 2500, moving_time: 1000, elapsed_time: 1000, average_heartrate: 150, ...p,
});
const seconds = Array.from({ length: 1001 }, (_, i) => i);
const STREAMS = [
  { type: "time", data: seconds },
  { type: "distance", data: seconds.map((s) => s * 2.5) },
  { type: "heartrate", data: seconds.map((s) => (s < 500 ? 140 : 160)) },
  { type: "cadence", data: seconds.map(() => 85) },
  { type: "altitude", data: seconds.map(() => 999) },
  { type: "fixed_altitude", data: seconds.map((s) => 100 + s / 100) },
];

function setup(count = 1, table = true) {
  const db = memoryDb();
  const client = table
    ? db.client
    : ({ from: (t: string) => (t === "activity_splits" ? failing() : db.client.from(t)) } as unknown as typeof db.client);
  const state = { now: Date.parse("2027-01-30T10:00:00Z"), runs: Array.from({ length: count }, (_, i) => run(i + 1)), respond: (id: string): Response => (void id, Response.json(STREAMS)) };
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    void init;
    const id = /activity\/([^/]+)\/streams/.exec(url)?.[1];
    return id ? state.respond(id) : Response.json(state.runs);
  });
  const deps: IntervalsDeps = {
    env: { INTERVALS_API_KEY: KEY, INTERVALS_STRIDE_USER_ID: A },
    session: async () => ({ userId: A, store: new SupabaseIntervalsStore(db.client, A), details: new SupabaseDetailStore(client, A, "intervals") }),
    fetch,
    now: () => state.now,
  };
  const sync = async () => {
    const res = await handleSync(new Request("http://localhost:3000/x", { method: "POST", headers: { host: "localhost:3000", origin: "http://localhost:3000" }, body: "{}" }), deps);
    state.now += 60_000;
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const asked = () => fetch.mock.calls.map(([u]) => /activity\/([^/]+)\/streams/.exec(u)?.[1]).filter(Boolean);
  return { db, state, fetch, sync, asked, splits: () => db.tables.activity_splits ?? [] };
}
/** A table that does not exist. */
function failing() {
  const b: Record<string, unknown> = {};
  for (const k of ["select", "eq", "limit", "upsert"]) b[k] = () => b;
  b.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: "relation does not exist" } }).then(ok);
  return b;
}

describe("splits of synced runs", () => {
  it("keeps only what is derived from the recording, and never asks for positions", async () => {
    const s = setup();
    expect((await s.sync()).body).toMatchObject({ synced: 1, details: 1 });
    const url = s.fetch.mock.calls[1][0];
    expect(url).toBe("https://intervals.icu/api/v1/activity/i1/streams.json?types=time,distance,heartrate,cadence,altitude,fixed_altitude");
    expect(url).not.toMatch(/latlng|lat|lng/);
    const [row] = s.splits();
    expect(row).toMatchObject({ user_id: A, activity_id: s.db.tables.activities[0].id, status: "ok", version: SPLITS_VERSION, expires_at: null });
    const detail = row.detail as { splits: unknown[]; cadenceSpm: number; gainM: number };
    expect(detail.splits).toHaveLength(3);
    expect(detail.splits[0]).toMatchObject({ distanceM: 1000, timeS: 400, avgHrBpm: 140 });
    expect(detail.splits[2]).toMatchObject({ distanceM: 500, timeS: 200, avgHrBpm: 160 });
    // Both feet, and the corrected altitude.
    expect(detail).toMatchObject({ cadenceSpm: 170, gainM: 10 });
    expect(JSON.stringify(row).length).toBeLessThan(2000);
  });

  it("new runs first, the history a few at a time, and nothing twice", async () => {
    const s = setup(DETAIL_BATCH + 3);
    await s.sync();
    expect(s.asked()).toEqual(Array.from({ length: DETAIL_BATCH }, (_, i) => `i${DETAIL_BATCH + 3 - i}`));
    await s.sync();
    expect(s.splits()).toHaveLength(DETAIL_BATCH + 3);
    const asked = s.asked().length;
    await s.sync();
    expect(s.asked()).toHaveLength(asked);
  });

  it("reads again only the run that changed at the source", async () => {
    const s = setup(2);
    await s.sync();
    s.state.runs[0] = run(1, { distance: 2400 });
    await s.sync();
    expect(s.asked()).toEqual(["i2", "i1", "i1"]);
    expect(s.splits()).toHaveLength(2);
  });

  it("gym sessions are not read", async () => {
    const s = setup();
    s.state.runs = [run(1, { type: "WeightTraining" })];
    await s.sync();
    expect(s.asked()).toEqual([]);
  });

  it("one bad recording breaks nothing and waits a day", async () => {
    const s = setup(3);
    s.state.respond = (id) => (id === "i2" ? new Response("boom", { status: 500 }) : Response.json(STREAMS));
    expect(await s.sync()).toMatchObject({ status: 200, body: { synced: 3, details: 2 } });
    expect(s.db.tables.activities).toHaveLength(3);
    expect(s.splits().map((r) => r.status).sort()).toEqual(["failed", "ok", "ok"]);
    await s.sync();
    expect(s.asked()).toHaveLength(3);
    s.state.now += 25 * 3_600_000;
    s.state.respond = () => Response.json(STREAMS);
    await s.sync();
    expect(s.splits().every((r) => r.status === "ok")).toBe(true);
  });

  it("stops at once at the rate limit: the sync is fine and the rest comes later", async () => {
    const s = setup(4);
    s.state.respond = (id) => (id === "i3" ? new Response("", { status: 429, headers: { "retry-after": "60" } }) : Response.json(STREAMS));
    expect(await s.sync()).toMatchObject({ status: 200, body: { synced: 4, details: 1 } });
    expect(s.asked()).toEqual(["i4", "i3"]);
    s.state.respond = () => Response.json(STREAMS);
    await s.sync();
    expect(s.splits()).toHaveLength(4);
  });

  it.each([
    ["404", () => new Response("", { status: 404 })],
    ["no distance", () => Response.json([STREAMS[0]])],
  ])("a run without recording is remembered as such (%s)", async (_, respond) => {
    const s = setup();
    s.state.respond = respond;
    await s.sync();
    await s.sync();
    expect(s.splits()).toMatchObject([{ status: "no_data", detail: null }]);
    expect(s.asked()).toHaveLength(1);
  });

  it("before migration 0007 the sync works and nothing is read", async () => {
    const s = setup(2, false);
    expect(await s.sync()).toMatchObject({ status: 200, body: { synced: 2, details: 0 } });
    expect(s.asked()).toEqual([]);
  });

  it("unknown heart rate stays unknown", async () => {
    const streams = await getStreams(KEY, "i1", async () => Response.json([STREAMS[0], STREAMS[1], { type: "heartrate", data: [null, "x", 150] }]));
    expect(streams?.heartRate).toEqual([null, null, 150]);
    expect(streams?.altitude).toBeNull();
  });
});
