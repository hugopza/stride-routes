import { describe, expect, it } from "vitest";
import { parseBundle } from "./import-bundle";
import { DemoRepository, DEMO_KEY } from "./repo/demo";
import { memoryStore } from "./repo/storage";
import type { ExportBundle } from "./types";

const now = () => new Date("2027-01-13T10:00:00Z");

/** Fictional user A: hand-written copy with no plan and date-only activities. */
async function userA(): Promise<ExportBundle> {
  const b = await new DemoRepository(memoryStore(), now).exportAll();
  return {
    ...b,
    profile: { ...b.profile!, displayName: "Usuari A" },
    activities: [
      { id: "a1", provenance: "manual", externalId: null, startLocal: "2027-01-10", distanceM: 8000, movingTimeSec: 2640, elapsedTimeSec: null, avgHr: null, rpeMin: null, rpeMax: null, notes: null, sport: "run", createdAt: "2027-01-10T20:00:00Z" },
    ],
    checkins: [],
    planVersions: [],
    predictions: [],
  };
}

describe("parseBundle + importAll", () => {
  it("round-trips a full export", async () => {
    const b = await new DemoRepository(memoryStore(), now).exportAll();
    expect(parseBundle(JSON.stringify(b)).ok).toBe(true);
  });

  it("replaces the fictional runner and clears its leftovers, keeping unknown values null", async () => {
    const store = memoryStore({ "stride:decisions:x": "[]", "other:key": "keep" });
    const repo = new DemoRepository(store, now);
    expect(await repo.isSynthetic()).toBe(true);
    const r = parseBundle(JSON.stringify(await userA()));
    if (!r.ok) throw new Error(r.field);
    await repo.importAll(r.bundle);
    expect(await repo.isSynthetic()).toBe(false);
    expect((await repo.getProfile())?.displayName).toBe("Usuari A");
    const acts = await repo.listActivities();
    expect(acts).toHaveLength(1);
    expect(acts[0].avgHr).toBeNull();
    expect(await repo.getActivePlan()).toBeNull();
    expect(store.keys().sort()).toEqual(["other:key", DEMO_KEY].sort());
  });

  it("rejects broken copies naming only the field", async () => {
    const b = await userA();
    const bad = (patch: object) => parseBundle(JSON.stringify({ ...b, ...patch }));
    expect(parseBundle("{")).toEqual({ ok: false, field: "json" });
    expect(bad({ schema: "x" })).toEqual({ ok: false, field: "schema" });
    expect(bad({ profile: null })).toEqual({ ok: false, field: "profile" });
    expect(bad({ activities: [{ ...b.activities[0], avgHr: 0 }] })).toEqual({ ok: false, field: "activities[0]" });
    expect(bad({ activities: [{ ...b.activities[0], startLocal: "2027-02-30" }] })).toEqual({ ok: false, field: "activities[0]" });
    expect(bad({ availability: b.availability.slice(1) })).toEqual({ ok: false, field: "availability" });
  });
});
