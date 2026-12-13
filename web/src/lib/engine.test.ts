import { describe, expect, it } from "vitest";
import {
  HALF_MARATHON_M,
  computeEngineState,
  coverageRows,
  createInitialPlan,
  gpsAdjustedPace,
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

  it("no adaptation is offered for rest or past days", () => {
    const rest = v1.items.find((i) => i.kind === "rest")!;
    expect(previewAdaptation(state, v1, [v1], { type: "cant_do", itemId: rest.id }, NOW)).toBeNull();
  });
});
