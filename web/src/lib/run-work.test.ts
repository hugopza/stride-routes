import { describe, expect, it } from "vitest";
import { isKeyRun, type RunDetail, type RunSection } from "@stride/core";
import { computeEngineState, createInitialPlan, refreshPlan, sessionOutcomes, weekStandingM, type EngineInputs } from "./engine";
import { seedDemo } from "./demo/seed";
import { addDays } from "./time";
import type { Activity, PlanVersion } from "./types";

/* A threshold session recorded as one activity, with a low effort. Fictional runner. */
const START = "2027-01-11";
const at = (d: string, h = "09") => `${d}T${h}:00:00.000Z`;
/** Only runs without a mark: easy pace then follows the easy runs, which is where the mistake showed. */
function inputs(today: string, extra: Activity[] = []): EngineInputs {
  const db = seedDemo(START, at(START));
  const run = (ago: number, km: number, pace: number, rpe: number, hr: number): Activity => ({ id: `r${ago}`, provenance: "manual", externalId: null, startLocal: `${addDays(START, -ago)}T18:00`, sport: "run", distanceM: km * 1000, movingTimeSec: km * pace, elapsedTimeSec: km * pace, avgHr: hr, maxHr: hr + 14, rpeMin: rpe, rpeMax: rpe, notes: null, createdAt: at(addDays(START, -ago)) });
  const past = Array.from({ length: 8 }, (_, w) => [run(w * 7 + 2, 9, 312, 3, 140), run(w * 7 + 4, 8, 314, 3, 139), run(w * 7 + 6, 12, 316, 3, 141)]).flat();
  return { today, nowIso: at(today), timezone: "Europe/Madrid", race: { ...db.race!, startLocal: `${addDays(START, 75)}T09:00` }, availability: db.availability, preferences: db.preferences, activities: [...past, run(12, 10, 275, 8, 172), ...extra], checkins: [] };
}
const save = (next: NonNullable<ReturnType<typeof refreshPlan>>["next"], version: number): PlanVersion => ({ id: next.core.id, version, createdAt: next.core.createdAt, engineVersion: "test", revertedAt: null, basedOnId: null, ...next });
const first = save(createInitialPlan(computeEngineState(inputs(START)), at(START)).next, 1);
const key = first.core!.items.find((i) => isKeyRun(i) && i.sessionType !== "test" && i.date > START)!;
const easyPace = (v: PlanVersion, from: string) => v.core!.items.find((i) => i.sessionType === "easy" && i.date > from)!.run!.paceSPerKm!;

/** The planned session as a watch records it: warm-up, blocks, rests and a longer cool-down. */
const parts: Array<[number, number]> = [[key.run!.warmupMin * 60, 308]];
for (const b of key.run!.blocks.filter((x) => x.zone !== "easy")) for (let k = 0; k < b.reps; k++) parts.push([(b.workMin ?? 0) * 60, (b.paceSPerKm!.min + b.paceSPerKm!.max) / 2], [Math.max(60, b.recoveryMin * 60), 350]);
parts.push([key.run!.cooldownMin * 60 + 420, 308]);
let t = 0;
const sections: RunSection[] = parts.map(([durationS, pace]) => { const s = { startS: t, durationS, distanceM: (durationS / pace) * 1000, avgHrBpm: null }; t += durationS; return s; });
const metres = sections.reduce((a, s) => a + s.distanceM, 0);
const detail = { version: 1, splits: [], sections, pausedS: 0, gainM: null, lossM: null, cadenceSpm: null, drift: null } as RunDetail;
const session = (d?: RunDetail): Activity => ({ id: "key", provenance: "intervals", externalId: "i1", startLocal: `${key.date}T07:30`, sport: "run", distanceM: metres, movingTimeSec: t, elapsedTimeSec: t, avgHr: 152, maxHr: 176, rpeMin: 4, rpeMax: 4, notes: null, createdAt: at(key.date), ...(d ? { detail: d } : {}) });
const state = (today: string, extra: Activity[], plan: PlanVersion | null) => computeEngineState({ ...inputs(today, extra), plan: plan?.core });
const kind = (s: ReturnType<typeof state>) => s.classified.find((a) => a.id === "key")!.classification;

describe("a planned key session that was done", () => {
  it("is a hard session, with its detail or only with the plan, and easy pace does not move", () => {
    const none = state(key.date, [], first).fitness.paceRanges.find((p) => p.zone === "easy");
    for (const s of [state(key.date, [session(detail)], first), state(key.date, [session(detail)], null), state(key.date, [session()], first)]) {
      expect(kind(s)).toMatchObject({ kind: "quality", isHard: true });
      expect(s.load.lastHardDate).toBe(key.date);
      expect(s.fitness.paceRanges.find((p) => p.zone === "easy")).toEqual(none);
    }
  });

  it("a saved plan with easy paces that no longer hold gets the right ones, the same day too", () => {
    const day = addDays(key.date, 1);
    const quick = (r: { min: number; max: number }) => ({ min: r.min * 0.94, max: r.max * 0.94 });
    const off = (v: PlanVersion): PlanVersion => ({ ...v, core: { ...v.core!, items: v.core!.items.map((i) => (i.date >= day && i.sessionType === "easy" && i.run?.paceSPerKm ? { ...i, run: { ...i.run, paceSPerKm: quick(i.run.paceSPerKm), blocks: i.run.blocks.map((b) => ({ ...b, paceSPerKm: quick(b.paceSPerKm!) })) } } : i)) } });
    const saved = off(save(refreshPlan(state(day, [session()], first), first, [first], at(day))!.next, 2));
    const up = refreshPlan(state(day, [session(detail)], saved), saved, [first, saved], at(day, "12"))!;
    const now = save(up.next, 3);
    expect(easyPace(saved, day).min).toBeLessThan(easyPace(first, day).min * 0.95);
    expect(easyPace(now, day).min).toBeCloseTo(easyPace(first, day).min, 0);
    expect(up.validation.errors).toEqual([]);
    expect(now.core!.items.filter((i) => i.date < day)).toEqual(saved.core!.items.filter((i) => i.date < day));
    expect(refreshPlan(state(day, [session(detail)], now), now, [first, saved, now], at(day, "13"))).toBeNull();
  });

  it("the effort of the blocks reaches the outcome of the session, apart from the effort of the run", () => {
    const post = (blockEffort?: number) => ({ id: "c", date: key.date, kind: "post" as const, feeling: null, reasons: [], pain: false, painNote: null, rpe: 4, activityId: "key", createdAt: at(key.date), painDetails: blockEffort ? { blockEffort } : null });
    const outcome = (n?: number) => sessionOutcomes(computeEngineState({ ...inputs(key.date, [session(detail)]), checkins: [post(n)], plan: first.core }), first.core).find((o) => o.activityId === "key")!.status;
    expect([outcome(), outcome(7), outcome(9), outcome(10)]).toEqual(["done", "done", "borderline", "failed"]);
    // It is no pain report: nothing is paused by it.
    expect(computeEngineState({ ...inputs(key.date, [session(detail)]), checkins: [post(10)] }).recovery.status).toBe("ok");
  });

  it("the week shown holds what was really run and what is left of the plan", () => {
    const ws = START;
    const rest = first.items.filter((i) => i.date > key.date && i.date < addDays(ws, 7) && i.targetDistanceM != null).reduce((s, i) => s + i.targetDistanceM!, 0);
    expect(weekStandingM(first.items, [session()], ws, key.date)).toBeCloseTo(metres + rest, 3);
    expect(metres).toBeGreaterThan(key.distanceM! + 1000);
  });

  it("detail that shows a hard run yesterday moves the hard session of today, when the day has already rolled", () => {
    const day = addDays(key.date, -1);
    const run = (d?: RunDetail): Activity => ({ ...session(d), startLocal: `${day}T07:30`, rpeMin: null, rpeMax: null });
    const saved = save(refreshPlan(state(key.date, [run()], first), first, [first], at(key.date))!.next, 2);
    expect(saved.core!.items.some((i) => i.date === key.date && isKeyRun(i))).toBe(true);
    const up = refreshPlan(state(key.date, [run(detail)], saved), saved, [first, saved], at(key.date, "12"))!;
    expect(up.next.core.items.some((i) => i.date === key.date && isKeyRun(i))).toBe(false);
    expect(up.validation.errors).toEqual([]);
    const now = save(up.next, 3);
    expect(refreshPlan(state(key.date, [run(detail)], now), now, [first, saved, now], at(key.date, "13"))).toBeNull();
  });
});
