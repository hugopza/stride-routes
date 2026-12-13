import { describe, expect, it } from "vitest";
import { addDays } from "./time";
import { computeEngineState, createInitialPlan, rebuildPlan, refreshPlan, seasonOutline, sessionOutcomes, type EngineInputs } from "./engine";
import { withoutSynced, type StrideData } from "@/components/stride/stride-provider";
import { seedDemo } from "./demo/seed";
import type { Activity, PlanVersion } from "./types";

const TODAY = "2027-01-13";
const at = (day: string) => `${day}T20:00:00.000Z`;
const base = seedDemo(TODAY, at(TODAY));
const inputs = (today: string, activities: Activity[] = base.activities): EngineInputs => ({
  today, nowIso: at(today), timezone: "Europe/Madrid", race: base.race, availability: base.availability, preferences: base.preferences, activities, checkins: base.checkins,
});
const saved = (next: ReturnType<typeof createInitialPlan>["next"], version = 1): PlanVersion => ({ id: next.core.id, version, createdAt: next.core.createdAt, engineVersion: "test", revertedAt: null, basedOnId: null, ...next });
const work = (i?: { run?: { intensityMinutes: { moderate: number; high: number } } | null }) => (i?.run ? i.run.intensityMinutes.moderate + i.run.intensityMinutes.high : 0);

const first = createInitialPlan(computeEngineState(inputs(TODAY)), at(TODAY)).next;
const core = first.core;
const plan = saved(first);
const runs = core.items.filter((i) => i.kind === "run");
const isKey = (i: (typeof runs)[number]) => i.isHard && i.sessionType !== "long" && i.sessionType !== "test";
const key = runs.filter(isKey)[0];
const next = runs.filter((i) => isKey(i) && i.date > key.date)[0];

/** Every planned run up to the key session, and that one as told. */
function lived(over: Partial<Activity>): Activity[] {
  const done = runs.filter((i) => i.date <= key.date).map((i): Activity => ({
    id: `done-${i.date}`, provenance: "manual", externalId: null, startLocal: `${i.date}T07:30`, distanceM: i.distanceM, movingTimeSec: i.durationMin * 60, elapsedTimeSec: i.durationMin * 60,
    avgHr: null, rpeMin: 3, rpeMax: 3, notes: null, sport: "run", createdAt: at(i.date), ...(i === key ? over : {}),
  }));
  return [...base.activities, ...done];
}

describe("what happened in a session reaches the plan", () => {
  it("a failed key session lightens the next one the same day, once, and leaves today alone", () => {
    expect(key && next).toBeTruthy();
    const active = { ...plan, core: { ...core, startDate: key.date } };
    const state = computeEngineState(inputs(key.date, lived({ rpeMin: 10, rpeMax: 10, distanceM: key.distanceM! * 0.6, movingTimeSec: key.durationMin * 36 })));
    expect(sessionOutcomes(state, active.core).at(-1)).toMatchObject({ itemId: key.id, status: "failed" });
    const up = refreshPlan(state, active, [active], at(key.date))!;
    const after = up.next.core.items.find((i) => i.id === next.id);
    expect(work(after)).toBeLessThan(Math.max(work(next), work(key)));
    expect(up.next.core.items.find((i) => i.id === key.id)).toEqual(key);
    expect(up.next.reason).toContain("sessió d'avui");
    expect(up.validation.errors).toEqual([]);
    const again = saved(up.next, 2);
    expect(refreshPlan(state, again, [active, again], at(key.date))).toBeNull();
  });
  it("a session without effort or detail is not a failure: the next one keeps at least the same work", () => {
    const active = { ...plan, core: { ...core, startDate: key.date } };
    const state = computeEngineState(inputs(key.date, lived({ rpeMin: null, rpeMax: null })));
    expect(sessionOutcomes(state, active.core).at(-1)?.status).toBe("unknown");
    const up = refreshPlan(state, active, [active], at(key.date));
    // Neither a success nor a failure: the next one may grow less, never below what was planned for this one.
    if (up) expect(work(up.next.core.items.find((i) => i.id === next.id))).toBeGreaterThanOrEqual(Math.min(work(key), work(next)));
  });
  it("the start of the season is kept when the plan is built again", () => {
    const day = addDays(TODAY, 4);
    const state = computeEngineState(inputs(day));
    const up = rebuildPlan(state, plan, [plan], at(day), "prova");
    expect(up.next.core.summary.anchor).toEqual(core.summary.anchor);
    expect(seasonOutline(state, up.next.core)!.goalPaceSPerKm).toBeCloseTo(base.race!.goalTimeSec! / (base.race!.distanceM / 1000), 5);
  });
  it("the offline copy keeps no distance of a synced run, not even in the daily totals", () => {
    const synced: Activity = { ...lived({})[0], id: "s1", provenance: "strava", externalId: "1", startLocal: `${addDays(TODAY, -1)}T06:05`, distanceM: 15251, movingTimeSec: 5000 };
    const state = computeEngineState(inputs(TODAY, [...base.activities, synced]));
    const day = addDays(TODAY, -1);
    const own = computeEngineState(inputs(TODAY)).load.runByDate[day] ?? 0;
    expect(state.load.runByDate[day]).toBe(own + 15251);
    const copy = withoutSynced({ activities: [...base.activities, synced], engine: state } as unknown as StrideData);
    expect(copy.engine.load.runByDate[day] ?? 0).toBe(own);
    expect(copy.engine.predictionInput?.load?.runByDate[day] ?? 0).toBe(own);
  });
});
