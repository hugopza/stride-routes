import { describe, expect, it } from "vitest";
import {
  HALF_MARATHON_M,
  computeEngineState,
  cancelledSessions,
  cantDoFlow,
  coverageRows,
  createInitialPlan,
  gpsAdjustedPace,
  moveTargets,
  previewAdaptation,
  refreshPlan,
  restrictionLifted,
  riegel,
  snapshotIfChanged,
  splitTable,
  weekDoneDistanceM,
  weeklyVolume,
  type EngineInputs,
} from "./engine";
import { seedDemo } from "./demo/seed";
import type { CheckIn, PlanVersion } from "./types";
import { addDays } from "./time";

const TODAY = "2027-01-13"; // Wednesday
const NOW = "2027-01-13T10:00:00.000Z";

function inputs(over: Partial<EngineInputs> = {}): EngineInputs {
  const db = seedDemo(TODAY, NOW);
  return {
    today: TODAY,
    nowIso: NOW,
    timezone: "Europe/Madrid",
    race: db.race,
    availability: db.availability,
    preferences: db.preferences,
    activities: db.activities,
    checkins: db.checkins,
    ...over,
  };
}

const ci = (date: string, over: Partial<CheckIn>): CheckIn => ({
  id: `ci_${date}_${Math.random().toString(36).slice(2, 7)}`, date, kind: "pre", feeling: null, reasons: [], pain: false,
  painNote: null, rpe: null, activityId: null, createdAt: `${date}T07:00:00Z`, ...over,
});

/** Persisted-version stand-in (what a repository returns). */
function asVersion(next: ReturnType<typeof createInitialPlan>["next"], version = 1, basedOnId: string | null = null): PlanVersion {
  return { id: next.core.id, version, createdAt: next.core.createdAt, engineVersion: "test", revertedAt: null, basedOnId, ...next };
}

describe("riegel / Race Center (web-only helpers)", () => {
  it("delegates Riegel to core", () => {
    expect(Math.round(riegel(10000, 2700, HALF_MARATHON_M))).toBe(Math.round(2700 * Math.pow(HALF_MARATHON_M / 10000, 1.07))); // one exponent everywhere, 1.07 since 0.5.0
  });
  it.each(["even", "negative"] as const)("%s splits sum exactly to the goal", (s) => {
    const rows = splitTable(5399, HALF_MARATHON_M, s);
    expect(rows).toHaveLength(22);
    expect(rows.at(-1)!.cumulativeSec).toBe(5399);
    expect(rows.reduce((sum, r) => sum + r.splitSec, 0)).toBe(5399);
  });
  it("GPS-adjusted watch pace is slightly faster than the official pace", () => {
    expect(gpsAdjustedPace(5399, HALF_MARATHON_M)).toBeLessThan(5399 / (HALF_MARATHON_M / 1000));
  });
});

describe("missing data is never 0", () => {
  it("weeks without runs are null ('sense dades'), not 0 km", () => {
    const weeks = weeklyVolume(inputs().activities.filter((a) => a.startLocal < "2026-12-28"), TODAY, 4);
    expect(weeks.at(-1)!.distanceKm).toBeNull();
    expect(weeks.at(-2)!.distanceKm).toBeNull();
    expect(weeks.every((w) => w.distanceKm !== 0)).toBe(true);
  });
  it("this week's done distance is null when nothing is logged", () => {
    expect(weekDoneDistanceM([], TODAY)).toBeNull();
  });
  it("coverage is reported per metric with core labels", () => {
    const rows = coverageRows(computeEngineState(inputs()));
    expect(rows.map((r) => r.key)).toEqual(["rpe7", "rpe28", "hr28", "checkins"]);
    for (const r of rows) expect(r.coverage.label).toMatch(/\d+\/\d+|sense dades/);
    const empty = coverageRows(computeEngineState(inputs({ activities: [], checkins: [] })));
    expect(empty.find((r) => r.key === "rpe28")!.coverage.status).toBe("none");
  });
});

describe("engine state (core classify / load / recovery / predict)", () => {
  it("demo data: ok prediction with three scenarios and assumptions", () => {
    const s = computeEngineState(inputs());
    expect(s.recovery.status).toBe("ok");
    expect(s.safetyKey).toBe("ok");
    expect(s.prediction?.status).toBe("ok");
    expect(s.prediction?.scenarios.map((x) => x.bound).sort()).toEqual(["expected", "faster", "slower"]);
    expect(s.prediction?.scenarios.every((x) => x.assumptions.length > 0)).toBe(true);
  });

  it("no qualifying efforts → insufficient with intermediate targets, no time", () => {
    const s = computeEngineState(inputs({ activities: [] }));
    expect(s.prediction?.status).toBe("insufficient");
    expect(s.prediction?.expectedTimeS).toBeNull();
    expect(s.prediction?.intermediateTargets.length).toBeGreaterThan(0);
    expect(s.load.weeklyAvgRunDistanceM).toBe(0);
    expect(s.load.lastRunDate).toBeNull();
  });

  it("snapshots are immutable and only stored on material change", () => {
    const s = computeEngineState(inputs());
    const first = snapshotIfChanged(s, undefined, NOW)!;
    expect(first.status).toBe("ok");
    expect(Object.isFrozen(first.core)).toBe(true);
    expect(first.lowSec! <= first.estimateSec! && first.estimateSec! <= first.highSec!).toBe(true);
    expect(snapshotIfChanged(s, first, "2027-01-13T11:00:00.000Z")).toBeNull();
    const insufficient = snapshotIfChanged(computeEngineState(inputs({ activities: [] })), first, NOW)!;
    expect(insufficient).toMatchObject({ status: "insufficient", estimateSec: null, lowSec: null, highSec: null });
  });
});

describe("safety hold flow", () => {
  const raceSoon = () => {
    const race = inputs().race!;
    return { ...race, startLocal: `${addDays(TODAY, 9)}T09:00` };
  };

  it("illness → hold: every session suspended, race blocked, prediction on hold; symptom-free next day lifts it", () => {
    const race = raceSoon();
    const base = computeEngineState(inputs({ race }));
    const v1 = asVersion(createInitialPlan(base, NOW).next);
    expect(v1.items.some((i) => i.kind === "run")).toBe(true);

    const ill = computeEngineState(inputs({ race, checkins: [ci(TODAY, { illness: ["fever"] })] }));
    expect(ill.recovery.hold).toMatchObject({ active: true, kind: "illness" });
    expect(ill.prediction?.onHold).toBe(true);
    const up = refreshPlan(ill, v1, [v1], "2027-01-13T12:00:00.000Z")!;
    expect(up.next.source).toBe("auto");
    const future = up.next.items.filter((i) => i.date >= TODAY);
    expect(future.filter((i) => i.kind === "run" || i.kind === "strength")).toEqual([]);
    expect(future.find((i) => i.kind === "race")?.blockedBySafety).toBe(true);
    const v2 = asVersion(up.next, 2, v1.id);

    // next day, attested symptom-free: hold lifted, future rebuilt (core replan alone would keep it all rest)
    const d2 = addDays(TODAY, 1);
    const ok = computeEngineState(inputs({ race, today: d2, nowIso: `${d2}T08:00:00.000Z`, checkins: [ci(TODAY, { illness: ["fever"] }), ci(d2, { symptomFree: true })] }));
    expect(ok.recovery.hold.active).toBe(false);
    expect(restrictionLifted(v2.safetyKey, ok.safetyKey)).toBe(true);
    const up2 = refreshPlan(ok, v2, [v1, v2], `${d2}T08:00:00.000Z`)!;
    expect(up2.next.items.some((i) => i.date >= d2 && i.kind === "run")).toBe(true);
    expect(up2.next.items.find((i) => i.kind === "race")?.blockedBySafety).toBeFalsy();
    expect(up2.validation.errors).toEqual([]);
  });

  it("red flag → hold until attested medical clearance", () => {
    const s = computeEngineState(inputs({ checkins: [ci(TODAY, { symptoms: ["chest_pain"] })] }));
    expect(s.recovery.hold).toMatchObject({ active: true, kind: "red_flag" });
    expect(s.recovery.advice.some((a) => a.text.includes("112"))).toBe(true);
    const held = (first: Partial<CheckIn>, second: Partial<CheckIn>) =>
      computeEngineState(inputs({ checkins: [ci(TODAY, { ...first, createdAt: `${TODAY}T08:00:00Z` }), ci(TODAY, { ...second, createdAt: `${TODAY}T10:00:00Z` })] })).recovery.hold.active;
    expect(held({ symptoms: ["chest_pain"] }, { medicalClearance: true })).toBe(false);
    // An earlier clearance says nothing about a symptom that came later the same day.
    expect(held({ medicalClearance: true }, { symptoms: ["chest_pain"] })).toBe(true);
  });

  it("the return after a severe pain counts recorded runs, not answers", () => {
    const d = (n: number) => addDays(TODAY, -n);
    const run = (n: number) => ({ ...inputs().activities[0], id: `r${n}`, sport: "run" as const, startLocal: `${d(n)}T07:00`, distanceM: 3000, movingTimeSec: 1100 });
    const checkins = [ci(d(9), { pain: true, painDetails: { severity: 6 } }), ci(d(7), { walkingPainFree: true }), ...[5, 3, 1].map((n) => ci(d(n), { painFreeRun: true }))];
    expect(computeEngineState(inputs({ checkins, activities: [] })).recovery.maxRunMinutes).not.toBeNull();
    expect(computeEngineState(inputs({ checkins, activities: [5, 3, 1].map(run) })).recovery.maxRunMinutes).toBeNull();
  });

  it("pain without a score suspends running (Tier S) until a pain-free walking re-check", () => {
    const s = computeEngineState(inputs({ checkins: [ci(TODAY, { pain: true })] }));
    expect(s.recovery.runningSuspended).toBe(true);
    const v1 = asVersion(createInitialPlan(computeEngineState(inputs()), NOW).next);
    const up = refreshPlan(s, v1, [v1], "2027-01-13T12:00:00.000Z")!;
    // Paused on their days, not deleted (0.5.0).
    const runs = up.next.items.filter((i) => i.date >= TODAY && i.kind === "run");
    expect(runs.length).toBeGreaterThan(0);
    expect(runs.every((i) => i.blockedBySafety)).toBe(true);
    // The level was missing and it was mild: two days later, once it is gone, the same sessions are back.
    const v2 = asVersion(up.next, 2, v1.id);
    const day2 = addDays(TODAY, 2);
    const clean = computeEngineState(inputs({ today: day2, nowIso: `${day2}T08:00:00.000Z`, checkins: [ci(TODAY, { pain: true }), ci(day2, { painDetails: { gone: true } })] }));
    expect(clean.safetyKey).toBe("ok");
    const back = refreshPlan(clean, v2, [v1, v2], `${day2}T08:00:00.000Z`)!;
    const ahead = (items: typeof up.next.items) => items.filter((i) => i.date >= day2 && i.date <= v1.core!.endDate && i.kind === "run").map((i) => [i.id, i.title, i.targetDistanceM, i.blockedBySafety]);
    expect(ahead(back.next.items)).toEqual(ahead(v1.items));
  });

  it("heat symptoms: no exercise today", () => {
    const s = computeEngineState(inputs({ checkins: [ci(TODAY, { heat: true })] }));
    expect(s.recovery.noExerciseUntil).toBe(TODAY);
  });
});

describe("plan refresh and user adaptations (core replan + validatePlan)", () => {
  const state = computeEngineState(inputs());
  const v1 = asVersion(createInitialPlan(state, NOW).next);

  it("an up-to-date plan is left untouched", () => {
    expect(refreshPlan(state, v1, [v1], NOW)).toBeNull();
  });

  it("moving to new rules keeps what was marked as done today, also without an activity and in a pause", () => {
    const run = v1.core!.items.find((i) => i.kind === "run" && i.date >= TODAY)!;
    const today = run.date;
    const old = { ...v1, core: { ...v1.core!, engineVersion: "0.3.3" }, items: v1.items.map((i) => (i.date === today && i.type !== "rest" ? { ...i, status: "done" as const } : i)) };
    const done = old.items.filter((i) => i.status === "done").map((i) => i.id);
    for (const checkins of [[], [ci(today, { heat: true })]]) {
      const s = computeEngineState(inputs({ today, nowIso: `${today}T18:00:00.000Z`, checkins }));
      const up = refreshPlan(s, old, [old], `${today}T18:00:00.000Z`)!;
      expect(up.next.reason).toBe("Pla refet amb les regles noves");
      expect(up.next.items.filter((i) => i.status === "done").map((i) => i.id), `${checkins.length}`).toEqual(done);
      expect(up.next.core.items.find((i) => i.id === run.id)).toEqual(old.core.items.find((i) => i.id === run.id));
      expect(up.next.core.items.filter((i) => i.date === today && i.kind === "run")).toHaveLength(1);
    }
  });

  it("rolls forward the next day and records missed sessions without compensating", () => {
    const d2 = addDays(TODAY, 1);
    const s2 = computeEngineState(inputs({ today: d2, nowIso: `${d2}T08:00:00.000Z` }));
    const up = refreshPlan(s2, v1, [v1], `${d2}T08:00:00.000Z`)!;
    expect(up.next.core.startDate).toBe(d2);
    expect(up.next.core.parentId).toBe(v1.core!.id);
    const todayRun = v1.core!.items.find((i) => i.date === TODAY && i.kind === "run");
    if (todayRun) {
      expect(up.next.core.events).toContainEqual(expect.objectContaining({ type: "missed", itemId: todayRun.id }));
      expect(up.next.items.find((i) => i.id === todayRun.id)?.status).toBe("missed");
    }
    // the past is carried verbatim
    expect(up.next.core.items.filter((i) => i.date < d2)).toEqual(v1.core!.items.filter((i) => i.date < d2));
  });

  it("'no puc' → preview: the session is removed, nothing compensated, validated by core", () => {
    const run = v1.items.find((i) => i.kind === "run" && i.date >= TODAY)!;
    const p = previewAdaptation(state, v1, [v1], { type: "cant_do", itemId: run.id }, NOW)!;
    expect(p.diff.changes).toContainEqual(expect.objectContaining({ type: "removed", itemId: run.id }));
    expect(p.issues).toEqual([]);
    expect(p.next.source).toBe("user");
    const before = v1.core!.items.filter((i) => i.kind === "run").reduce((s, i) => s + (i.distanceM ?? 0), 0);
    const after = p.next.core.items.filter((i) => i.kind === "run").reduce((s, i) => s + (i.distanceM ?? 0), 0);
    expect(after).toBeLessThan(before); // SAFE-006: missed volume is never added elsewhere
    // preview is side-effect free
    expect(v1.core!.items.some((i) => i.id === run.id)).toBe(true);
  });

  it("'més suau' makes a hard run easy and shorter", () => {
    const hard = v1.core!.items.find((i) => i.kind === "run" && i.isHard && i.date >= TODAY)!;
    const p = previewAdaptation(state, v1, [v1], { type: "soften", itemId: hard.id }, NOW)!;
    const after = p.next.core.items.find((i) => i.id === hard.id);
    if (after) {
      expect(after.isHard).toBe(false);
      expect(after.distanceM!).toBeLessThan(hard.distanceM!);
    }
    expect(p.issues).toEqual([]);
  });

  it("the weekly total is added up again after 'més suau' and after moving", () => {
    const hard = v1.core!.items.find((i) => i.kind === "run" && i.isHard && i.date >= TODAY)!;
    const free = v1.core!.items.filter((i) => i.kind === "rest" && i.date > TODAY);
    const actions = [{ type: "soften" as const, itemId: hard.id }, ...free.map((r) => ({ type: "move" as const, itemId: hard.id, toDate: r.date }))];
    for (const action of actions) {
      const core = previewAdaptation(state, v1, [v1], action, NOW)!.next.core;
      for (const w of core.summary.weeks) {
        const km = core.items.filter((i) => i.kind === "run" && i.date >= w.startDate && i.date <= w.endDate).reduce((s, i) => s + (i.distanceM ?? 0), 0);
        expect(w.runDistanceM).toBeCloseTo(km, 5);
      }
    }
  });

  it("a planned test is made easy on the day a pain is reported, and only once", () => {
    const src = v1.core!.items.find((i) => i.kind === "run" && i.isHard && i.date > TODAY)!;
    const items = v1.core!.items.map((i) => (i.id === src.id ? { ...i, sessionType: "test" as const, title: "Test", run: { ...i.run!, type: "test" as const } } : i));
    const v = { ...v1, core: { ...v1.core!, items } };
    const sore = computeEngineState(inputs({ checkins: [ci(TODAY, { pain: true, painDetails: { severity: 2 } })] }));
    const up = refreshPlan(sore, v, [v], NOW)!;
    const after = up.next.core.items.find((i) => i.id === src.id)!;
    expect(after.sessionType).toBe("easy");
    expect(after.reasons.some((r) => r.key === "test_not_ready")).toBe(true);
    const saved = asVersion({ ...up.next }, 2, v.id);
    expect(refreshPlan(sore, saved, [v, saved], NOW)).toBeNull();
  });

  it("moving a hard session next to another hard one is blocked by the core validator", () => {
    const hard = v1.core!.items.filter((i) => i.kind === "run" && i.isHard && i.date >= TODAY);
    const results = hard.flatMap((h) =>
      [-1, 1].map((k) => {
        const other = hard.find((x) => x.id !== h.id)!;
        const to = addDays(other.date, k);
        return to >= TODAY && to !== h.date ? previewAdaptation(state, v1, [v1], { type: "move", itemId: h.id, toDate: to }, NOW) : null;
      }),
    );
    const blocked = results.filter((r) => r && r.issues.length > 0);
    expect(blocked.length).toBeGreaterThan(0);
    expect(blocked.some((r) => r!.issues.some((v) => v.ruleId.startsWith("SAFE")))).toBe(true);
  });

  describe("moving a session: the runner's choice of day wins, safety still decides", () => {
    // Synthetic demo week (user A): Wed 13 easy run, Thu 14 tempo, Fri 15 gym (Fri: 45 min, gym),
    // Sat 16 unavailable, Sun 17 long run, Mon 18 unavailable.
    const on = <T extends { date: string; kind: string }>(core: { items: T[] }, date: string, kind: string) => core.items.find((i) => i.date === date && i.kind === kind);
    const easy = () => v1.core!.items.find((i) => i.date === TODAY && i.kind === "run")!;
    const gymDay = () => v1.core!.items.find((i) => i.kind === "strength" && i.date > TODAY)!;

    it("a run moved onto a gym day keeps the gym there: both that day, no overlap, nothing swapped", () => {
      const run = easy();
      const gym = gymDay();
      const p = previewAdaptation(state, v1, [v1], { type: "move", itemId: run.id, toDate: gym.date }, NOW)!;
      expect(p.issues).toEqual([]);
      const moved = on(p.next.core, gym.date, "run")!;
      const keptGym = on(p.next.core, gym.date, "strength")!;
      expect(moved).toMatchObject({ sessionType: run.sessionType, distanceM: run.distanceM });
      expect(keptGym).toEqual(gym); // the gym session is untouched
      expect(moved.window!.endMin <= keptGym.window!.startMin || keptGym.window!.endMin <= moved.window!.startMin).toBe(true);
      // the old day is free, and no gym went there
      expect(p.next.core.items.filter((i) => i.date === TODAY).map((i) => i.kind)).toEqual(["rest"]);
    });

    it("a gym session moved onto a run day keeps the run", () => {
      const gym = gymDay();
      const run = v1.core!.items.find((i) => i.kind === "run" && !i.isHard && i.date > gym.date)!;
      const p = previewAdaptation(state, v1, [v1], { type: "move", itemId: gym.id, toDate: run.date }, NOW)!;
      expect(p.issues).toEqual([]);
      expect(on(p.next.core, run.date, "run")).toEqual(run);
      expect(on(p.next.core, run.date, "strength")).toBeDefined();
    });

    it("a day outside the usual availability is offered and the move works, with a neutral note", () => {
      const run = easy();
      const sat = "2027-01-16"; // not available in the demo week
      const t = moveTargets(state, v1, [v1], run.id).find((x) => x.date === sat);
      expect(t).toEqual({ date: sat, outsideAvailability: true });
      const p = previewAdaptation(state, v1, [v1], { type: "move", itemId: run.id, toDate: sat }, NOW)!;
      expect(p.issues).toEqual([]);
      expect(p.extendedDays).toEqual([sat]);
      expect(on(p.next.core, sat, "run")).toBeDefined();
      // the choice is kept as that day's availability, so the next replans keep the session
      expect(p.next.core.events).toContainEqual(expect.objectContaining({ type: "availability_change", date: sat }));
    });

    it("every day to the end of the plan is offered, except the race day", () => {
      const race = { ...inputs().race!, startLocal: `${addDays(TODAY, 9)}T09:00` };
      const s = computeEngineState(inputs({ race }));
      const v = asVersion(createInitialPlan(s, NOW).next);
      const run = v.core!.items.find((i) => i.date >= TODAY && i.kind === "run")!;
      const days = moveTargets(s, v, [v], run.id).map((x) => x.date);
      expect(days).not.toContain(addDays(TODAY, 9));
      expect(days).not.toContain(run.date);
      const all = [...new Set(v.core!.items.filter((i) => i.date >= TODAY).map((i) => i.date))];
      expect(days).toEqual(all.filter((d) => d !== run.date && d !== addDays(TODAY, 9)));
      expect(previewAdaptation(s, v, [v], { type: "move", itemId: run.id, toDate: addDays(TODAY, 9) }, NOW)).toBeNull();
    });

    it("days stopped for safety are not offered, and a move there is still blocked", () => {
      const hot = computeEngineState(inputs({ checkins: [ci(TODAY, { heat: true })] }));
      const tomorrow = v1.core!.items.find((i) => i.kind === "run" && i.date > TODAY)!;
      expect(moveTargets(hot, v1, [v1], tomorrow.id).map((x) => x.date)).not.toContain(TODAY);
      // today's sessions are suspended for safety: nothing can be moved onto it
      expect(previewAdaptation(hot, v1, [v1], { type: "move", itemId: tomorrow.id, toDate: TODAY }, NOW)).toBeNull();
      // during a hold nothing can be moved
      const ill = computeEngineState(inputs({ checkins: [ci(TODAY, { illness: ["fever"] })] }));
      expect(moveTargets(ill, v1, [v1], easy().id)).toEqual([]);
    });

    it("two runs on one day are not kept: the two runs swap days, as before", () => {
      const run = easy();
      const other = v1.core!.items.find((i) => i.kind === "run" && !i.isHard && i.date > addDays(TODAY, 3))!;
      const p = previewAdaptation(state, v1, [v1], { type: "move", itemId: run.id, toDate: other.date }, NOW)!;
      expect(p.next.core.items.filter((i) => i.date === other.date && i.kind === "run")).toHaveLength(1);
      expect(on(p.next.core, TODAY, "run")).toMatchObject({ distanceM: other.distanceM });
    });

    it("yesterday's missed run can be moved to a later day of its week; the past is kept and nothing is compensated", () => {
      const d2 = addDays(TODAY, 1); // Thursday: Wednesday's easy run was not done
      const s2 = computeEngineState(inputs({ today: d2, nowIso: `${d2}T08:00:00.000Z` }));
      const up = refreshPlan(s2, v1, [v1], `${d2}T08:00:00.000Z`)!;
      const v2 = asVersion(up.next, 2, v1.id);
      const missed = v2.items.find((i) => i.date === TODAY && i.kind === "run")!;
      expect(missed.status).toBe("missed");
      const targets = moveTargets(s2, v2, [v1, v2], missed.id).map((x) => x.date);
      expect(targets).not.toContain(d2); // Thursday already has a run: nothing can be swapped into the past
      expect(targets.every((d) => d > TODAY && d <= "2027-01-17")).toBe(true); // same week only
      const gym = on(v2.core!, "2027-01-15", "strength")!;
      expect(targets).toContain(gym.date);
      const p = previewAdaptation(s2, v2, [v1, v2], { type: "move", itemId: missed.id, toDate: gym.date }, `${d2}T08:05:00.000Z`)!;
      expect(p.issues).toEqual([]);
      expect(p.blockedBySafety).toEqual([]);
      // the past is not rewritten; the original is marked as rescheduled
      expect(p.next.core.items.find((i) => i.id === missed.id)).toEqual(v2.core!.items.find((i) => i.id === missed.id));
      expect(p.next.items.find((i) => i.id === missed.id)!.status).toBe("rescheduled");
      const moved = on(p.next.core, gym.date, "run")!;
      expect(moved).toMatchObject({ distanceM: v1.core!.items.find((i) => i.id === missed.id)!.distanceM });
      expect(on(p.next.core, gym.date, "strength")).toEqual(gym);
      // the week holds what it was planned with, no more
      const week = (items: { date: string; kind: string; distanceM: number | null }[]) => items.filter((i) => i.kind === "run" && i.date >= "2027-01-11" && i.date <= "2027-01-17" && i.date !== TODAY).reduce((a, i) => a + (i.distanceM ?? 0), 0);
      expect(week(p.next.core.items)).toBe(week(v2.core!.items) + (moved.distanceM ?? 0));
      // once moved, it cannot be moved again nor counted as missed
      const v3 = asVersion(p.next, 3, v2.id);
      expect(moveTargets(s2, v3, [v1, v2, v3], missed.id)).toEqual([]);
      expect(previewAdaptation(s2, v3, [v1, v2, v3], { type: "move", itemId: missed.id, toDate: "2027-01-16" }, `${d2}T08:06:00.000Z`)).toBeNull();
    });

    it("a missed run is not moved into the next week (that would add volume on top)", () => {
      const d2 = addDays(TODAY, 1);
      const s2 = computeEngineState(inputs({ today: d2, nowIso: `${d2}T08:00:00.000Z` }));
      const v2 = asVersion(refreshPlan(s2, v1, [v1], `${d2}T08:00:00.000Z`)!.next, 2, v1.id);
      const missed = v2.items.find((i) => i.date === TODAY && i.kind === "run")!;
      expect(previewAdaptation(s2, v2, [v1, v2], { type: "move", itemId: missed.id, toDate: "2027-01-18" }, `${d2}T08:05:00.000Z`)).toBeNull();
    });

    describe("'no puc': first a move, and a cancelled session can still be moved within its week", () => {
      const week = (items: { date: string; kind: string; distanceM: number | null }[]) => items.filter((i) => i.kind === "run" && i.date >= "2027-01-11" && i.date <= "2027-01-17").reduce((a, i) => a + (i.distanceM ?? 0), 0);
      /** Wednesday's easy run cancelled with "No puc" on Wednesday (v2). */
      const cancelledToday = () => {
        const run = easy();
        const p = previewAdaptation(state, v1, [v1], { type: "cant_do", itemId: run.id }, "2027-01-13T10:05:00.000Z")!;
        expect(p.issues).toEqual([]);
        return { run, v2: asVersion(p.next, 2, v1.id) };
      };
      /** The next day (Thursday), after the daily refresh (v3). */
      const nextDay = () => {
        const { run, v2 } = cancelledToday();
        const d2 = addDays(TODAY, 1);
        const s2 = computeEngineState(inputs({ today: d2, nowIso: `${d2}T08:00:00.000Z` }));
        const up = refreshPlan(s2, v2, [v1, v2], `${d2}T08:00:00.000Z`);
        const v3 = up ? asVersion(up.next, 3, v2.id) : v2;
        return { run, v1, v2, v3, s2, d2, history: up ? [v1, v2, v3] : [v1, v2] };
      };

      it("'no puc' offers a move first; with no day to move it to it goes straight to taking it out", () => {
        const run = easy();
        expect(moveTargets(state, v1, [v1], run.id).length).toBeGreaterThan(0);
        expect(cantDoFlow(state, v1, [v1], run.id)).toBe("offer_move");
        // A plan that ends today: no other day to move it to.
        const short = { ...v1, core: { ...v1.core!, endDate: TODAY } };
        expect(moveTargets(state, short, [short], run.id)).toEqual([]);
        expect(cantDoFlow(state, short, [short], run.id)).toBe("cant_do");
        expect(previewAdaptation(state, short, [short], { type: "cant_do", itemId: run.id }, NOW)).not.toBeNull();
        // During a safety hold there is nothing to move either.
        const ill = computeEngineState(inputs({ checkins: [ci(TODAY, { illness: ["fever"] })] }));
        expect(cantDoFlow(ill, v1, [v1], run.id)).toBe("cant_do");
      });

      it("yesterday's session cancelled with 'no puc' moves to a later day with no run; the week does not grow and its day stays rest", () => {
        const { run, v3, s2, d2, history } = nextDay();
        expect(v3.core!.items.filter((i) => i.date === TODAY).map((i) => i.kind)).toEqual(["rest"]);
        expect(cancelledSessions(s2, v3, history, TODAY).map((i) => i.id)).toEqual([run.id]);
        const targets = moveTargets(s2, v3, history, run.id).map((x) => x.date);
        expect(targets).not.toContain(d2); // Thursday already has a run
        expect(targets).not.toContain("2027-01-17"); // Sunday's long run
        expect(targets).not.toContain(TODAY);
        expect(targets.every((d) => d > d2 && d <= "2027-01-17")).toBe(true);
        const fri = "2027-01-15";
        expect(targets).toContain(fri);
        const p = previewAdaptation(s2, v3, history, { type: "move", itemId: run.id, toDate: fri }, `${d2}T08:05:00.000Z`)!;
        expect(p.issues).toEqual([]);
        expect(p.blockedBySafety).toEqual([]);
        const moved = on(p.next.core, fri, "run")!;
        expect(moved).toMatchObject({ sessionType: run.sessionType, distanceM: run.distanceM });
        expect(moved.reasons.at(-1)).toMatchObject({ key: "user_move_missed", params: { from: run.id } });
        expect(moved.reasons.at(-1)!.text).toContain("No puc");
        expect(on(p.next.core, fri, "strength")).toEqual(on(v3.core!, fri, "strength")); // the gym stays
        // the cancelled day stays rest, and the week holds no more than it was planned with
        expect(p.next.core.items.filter((i) => i.date === TODAY).map((i) => i.kind)).toEqual(["rest"]);
        expect(week(p.next.core.items)).toBeLessThanOrEqual(week(v1.core!.items));
        expect(p.diff.changes).toContainEqual(expect.objectContaining({ type: "added", itemId: moved.id }));
      });

      it("a cancelled session is not moved twice, nor into the next week, nor onto a day with a run", () => {
        const { run, v3, s2, d2, history } = nextDay();
        const at = (toDate: string) => previewAdaptation(s2, v3, history, { type: "move", itemId: run.id, toDate }, `${d2}T08:05:00.000Z`);
        expect(at("2027-01-18")).toBeNull(); // next week
        expect(at(d2)).toBeNull(); // Thursday's run
        expect(at("2027-01-17")).toBeNull(); // Sunday's long run
        expect(at(TODAY)).toBeNull(); // its own day (and the past)
        const p = at("2027-01-16")!;
        expect(p.issues).toEqual([]);
        const v4 = asVersion(p.next, 4, v3.id);
        const h4 = [...history, v4];
        expect(cancelledSessions(s2, v4, h4)).toEqual([]);
        expect(moveTargets(s2, v4, h4, run.id)).toEqual([]);
        expect(previewAdaptation(s2, v4, h4, { type: "move", itemId: run.id, toDate: "2027-01-15" }, `${d2}T08:06:00.000Z`)).toBeNull();
        // and the moved copy, cancelled in turn, is not offered again either
        const copy = on(v4.core!, "2027-01-16", "run")!;
        const c = previewAdaptation(s2, v4, h4, { type: "cant_do", itemId: copy.id }, `${d2}T08:07:00.000Z`)!;
        const v5 = asVersion(c.next, 5, v4.id);
        expect(cancelledSessions(s2, v5, [...h4, v5])).toEqual([]);
      });

      it("a run logged that day, or a safety hold, keeps it from being moved", () => {
        const { run, v3, d2, history } = nextDay();
        const logged = computeEngineState(inputs({ today: d2, nowIso: `${d2}T08:00:00.000Z`, activities: [...inputs().activities, { ...inputs().activities[0], id: "wed", sport: "run" as const, startLocal: `${TODAY}T19:00`, distanceM: 5000, movingTimeSec: 1800 }] }));
        expect(cancelledSessions(logged, v3, history)).toEqual([]);
        const ill = computeEngineState(inputs({ today: d2, nowIso: `${d2}T08:00:00.000Z`, checkins: [ci(d2, { illness: ["fever"] })] }));
        expect(ill.recovery.hold.active).toBe(true);
        expect(moveTargets(ill, v3, history, run.id)).toEqual([]);
        expect(previewAdaptation(ill, v3, history, { type: "move", itemId: run.id, toDate: "2027-01-15" }, `${d2}T08:05:00.000Z`)).toBeNull();
      });

      it("today's session cancelled with 'no puc' moves to a later day of the week the same way", () => {
        const { run, v2 } = cancelledToday();
        expect(v2.core!.items.filter((i) => i.date === TODAY).map((i) => i.kind)).toEqual(["rest"]);
        expect(cancelledSessions(state, v2, [v1, v2], TODAY).map((i) => i.id)).toEqual([run.id]);
        const targets = moveTargets(state, v2, [v1, v2], run.id).map((x) => x.date);
        expect(targets).not.toContain(TODAY);
        expect(targets).not.toContain("2027-01-14"); // Thursday's tempo: no swap into the cancelled day
        expect(targets.every((d) => d > TODAY && d <= "2027-01-17")).toBe(true);
        const p = previewAdaptation(state, v2, [v1, v2], { type: "move", itemId: run.id, toDate: "2027-01-15" }, "2027-01-13T10:10:00.000Z")!;
        expect(p.issues).toEqual([]);
        expect(p.next.core.items.filter((i) => i.date === TODAY).map((i) => i.kind)).toEqual(["rest"]);
        expect(week(p.next.core.items)).toBeLessThanOrEqual(week(v1.core!.items));
        // the day stays without availability: the session is not brought back there
        const v3 = asVersion(p.next, 3, v2.id);
        const again = refreshPlan(state, v3, [v1, v2, v3], "2027-01-13T12:00:00.000Z");
        const after = again ? again.next.core : v3.core!;
        expect(after.items.filter((i) => i.date === TODAY && i.kind === "run")).toEqual([]);
        expect(on(after, "2027-01-15", "run")).toBeDefined();
      });

      it("the week of a cancelled session never grows above what it was planned with", () => {
        const { run, v3, s2, d2, history } = nextDay();
        // Another run of the week got longer since: moving the cancelled one back would add volume.
        const sun = on(v3.core!, "2027-01-17", "run")!;
        const longer = { ...v3, core: { ...v3.core!, items: v3.core!.items.map((i) => (i.id === sun.id ? { ...i, distanceM: (i.distanceM ?? 0) + 2000 } : i)) } };
        const p = previewAdaptation(s2, longer, [...history.filter((h) => h !== v3), longer], { type: "move", itemId: run.id, toDate: "2027-01-15" }, `${d2}T08:05:00.000Z`)!;
        expect(p.issues.some((v) => v.ruleId === "SAFE-006")).toBe(true);
      });
    });
  });

  it("no adaptation is offered for rest or past days", () => {
    const rest = v1.items.find((i) => i.kind === "rest")!;
    expect(previewAdaptation(state, v1, [v1], { type: "cant_do", itemId: rest.id }, NOW)).toBeNull();
  });
});
