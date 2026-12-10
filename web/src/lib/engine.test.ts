import { describe, expect, it } from "vitest";
import {
  HALF_MARATHON_M,
  dataCoverage,
  generatePlan,
  predictRace,
  previewCantDo,
  previewMove,
  previewSoften,
  riegel,
  splitTable,
  weeklyVolume,
  gpsAdjustedPace,
  type PlanInput,
} from "./engine";
import type { Activity, Availability, Weekday } from "./types";
import { addDays, weekdayOf } from "./time";
import { prng } from "./demo/seed";

const run = (date: string, km: number, sec: number, extra: Partial<Activity> = {}): Activity => ({
  id: `a_${date}_${km}`, provenance: "demo", externalId: `d-${date}-${km}`, startLocal: `${date}T08:00`,
  distanceM: km * 1000, movingTimeSec: sec, elapsedTimeSec: null, avgHr: null, rpeMin: null, rpeMax: null,
  notes: null, sport: "run", createdAt: `${date}T09:00:00Z`, ...extra,
});

const allAvailable: Availability = Array.from({ length: 7 }, (_, i) => ({ weekday: i as Weekday, available: true, maxMinutes: null, gym: false }));

describe("riegel / predictRace", () => {
  it("matches the Riegel formula", () => {
    // 10 km in 45:00 → HM = 2700 × 2.10975^1.06 ≈ 5957 s (1:39:17)
    expect(Math.round(riegel(10000, 2700, HALF_MARATHON_M))).toBe(5957);
  });

  it("returns null without usable data (absence ≠ 0)", () => {
    expect(predictRace([], HALF_MARATHON_M, "2027-01-31")).toBeNull();
    expect(predictRace([run("2027-01-20", 2, 600)], HALF_MARATHON_M, "2027-01-31")).toBeNull(); // too short
    expect(predictRace([run("2026-10-01", 10, 2700)], HALF_MARATHON_M, "2027-01-31")).toBeNull(); // too old
    expect(predictRace([run("2027-01-20", 10, 2700, { movingTimeSec: null })], HALF_MARATHON_M, "2027-01-31")).toBeNull();
  });

  it("produces a range around the estimate whose width shrinks with more data", () => {
    const one = predictRace([run("2027-01-20", 10, 2700)], HALF_MARATHON_M, "2027-01-31")!;
    const three = predictRace(
      [run("2027-01-10", 12, 3300), run("2027-01-17", 10, 2700), run("2027-01-24", 15, 4200)],
      HALF_MARATHON_M,
      "2027-01-31",
    )!;
    expect(one.lowSec).toBeLessThan(one.estimateSec);
    expect(one.highSec).toBeGreaterThan(one.estimateSec);
    expect(three.highSec - three.lowSec).toBeLessThan(one.highSec - one.lowSec);
    expect(one.confidence).toBe("low");
    expect(three.confidence).toBe("high");
  });
});

describe("splitTable", () => {
  it.each(["even", "negative"] as const)("%s splits sum exactly to the goal", (s) => {
    const rows = splitTable(5399, HALF_MARATHON_M, s);
    expect(rows).toHaveLength(22);
    expect(rows.at(-1)!.cumulativeSec).toBe(5399);
    expect(rows.reduce((sum, r) => sum + r.splitSec, 0)).toBe(5399);
    expect(rows.at(-1)!.km).toBeCloseTo(21.098, 3);
  });

  it("negative split runs the second half faster", () => {
    const rows = splitTable(6000, HALF_MARATHON_M, "negative");
    expect(rows[19].paceSecPerKm).toBeLessThan(rows[1].paceSecPerKm);
    const even = splitTable(6000, HALF_MARATHON_M, "even");
    expect(new Set(even.slice(0, 20).map((r) => r.paceSecPerKm)).size).toBeLessThanOrEqual(2); // rounding only
  });

  it("GPS-adjusted watch pace is slightly faster than the official pace", () => {
    const official = 5399 / (HALF_MARATHON_M / 1000);
    expect(gpsAdjustedPace(5399, HALF_MARATHON_M)).toBeLessThan(official);
  });
});

describe("weeklyVolume / coverage", () => {
  it("marks weeks before the first record as null, and later empty weeks as 0", () => {
    const weeks = weeklyVolume([run("2027-01-18", 10, 3000)], "2027-02-03", 4);
    expect(weeks.map((w) => w.distanceKm)).toEqual([null, 10, 0, 0]);
  });
  it("reports null percentages when there are no activities", () => {
    expect(dataCoverage([], [], "2027-01-31")).toEqual({ activities: 0, withHrPct: null, withRpePct: null, checkinDays14: 0 });
  });
});

function planInput(over: Partial<PlanInput> = {}): PlanInput {
  return {
    today: "2027-01-04",
    race: {
      id: "r", name: "Cursa fictícia", startLocal: "2027-03-21T09:00", timezone: "Europe/Madrid",
      distanceM: HALF_MARATHON_M, goalTimeSec: 6300, notes: null, isPrimary: true,
    },
    availability: allAvailable,
    preferences: { longRunWeekday: 6, gymSessionsPerWeek: 1, runDaysPerWeek: 4, theme: "system" },
    recentWeeklyM: 30000,
    racePaceSecPerKm: 6300 / 21.0975,
    ...over,
  };
}

const HARD = new Set(["long", "tempo", "intervals"]);

describe("generatePlan", () => {
  it("is deterministic and covers 14 days", () => {
    const a = generatePlan(planInput());
    const b = generatePlan(planInput());
    expect(a).toEqual(b);
    expect(a).toHaveLength(14);
    expect(a[0].date).toBe("2027-01-04");
    expect(a[13].date).toBe("2027-01-17");
  });

  it("puts the long run on the preferred weekday and explains every session", () => {
    const plan = generatePlan(planInput());
    const longs = plan.filter((i) => i.type === "long");
    expect(longs.length).toBe(2);
    longs.forEach((l) => expect(weekdayOf(l.date)).toBe(6));
    plan.forEach((i) => expect(i.reason.length).toBeGreaterThan(0));
  });

  it("caps the long run at the race distance and uses null paces without a pace reference", () => {
    const plan = generatePlan(planInput({ recentWeeklyM: 200000, racePaceSecPerKm: null }));
    plan.forEach((i) => {
      if (i.targetDistanceM != null) expect(i.targetDistanceM).toBeLessThanOrEqual(HALF_MARATHON_M + 500);
      expect(i.paceMinSecPerKm).toBeNull();
    });
  });

  it("enters taper near the race and marks race day", () => {
    const plan = generatePlan(planInput({ today: "2027-03-10" }));
    expect(plan.find((i) => i.date === "2027-03-21")?.phase).toBe("race");
    expect(plan.find((i) => i.date === "2027-03-15")?.phase).toBe("taper");
  });

  // Property test: random availability/preferences never break hard constraints.
  it("property: respects availability, run-day cap and no consecutive hard days", () => {
    const rnd = prng(42);
    for (let c = 0; c < 300; c++) {
      const availability: Availability = Array.from({ length: 7 }, (_, i) => ({
        weekday: i as Weekday,
        available: rnd() < 0.65,
        maxMinutes: null,
        gym: rnd() < 0.4,
      }));
      const prefs = {
        longRunWeekday: Math.floor(rnd() * 7) as Weekday,
        gymSessionsPerWeek: Math.floor(rnd() * 3),
        runDaysPerWeek: 2 + Math.floor(rnd() * 5),
        theme: "system" as const,
      };
      const today = addDays("2027-01-04", Math.floor(rnd() * 40));
      const plan = generatePlan(planInput({ today, availability, preferences: prefs, recentWeeklyM: rnd() < 0.2 ? null : 10000 + rnd() * 50000 }));
      expect(plan).toHaveLength(14);
      for (const item of plan) {
        const avail = availability[weekdayOf(item.date)].available;
        if (!avail && item.phase !== "race") expect(item.type).toBe("rest");
      }
      for (let i = 1; i < plan.length; i++) {
        const bothHard = HARD.has(plan[i].type) && HARD.has(plan[i - 1].type);
        expect(bothHard, `consecutive hard days ${plan[i - 1].date}/${plan[i].date}`).toBe(false);
      }
      // weekly run-day cap (per ISO week)
      const perWeek = new Map<string, number>();
      for (const item of plan) {
        if (item.type === "gym" || item.type === "rest") continue;
        const k = addDays(item.date, -weekdayOf(item.date));
        perWeek.set(k, (perWeek.get(k) ?? 0) + 1);
      }
      perWeek.forEach((n) => expect(n).toBeLessThanOrEqual(prefs.runDaysPerWeek));
    }
  });
});

describe("adaptations", () => {
  const plan = generatePlan(planInput());

  it("'no puc' on a key session moves it to a safe day and skips the original", () => {
    const key = plan.find((i) => i.type === "tempo" || i.type === "intervals")!;
    const p = previewCantDo(plan, key.id, allAvailable);
    expect(p.items.find((i) => i.id === key.id)?.status).toBe("skipped");
    expect(p.changes.length).toBeGreaterThanOrEqual(2);
    const moved = p.items.find((i) => i.status === "rescheduled");
    if (moved) {
      expect(moved.date > key.date).toBe(true);
      const idx = p.items.findIndex((i) => i.id === moved.id);
      expect(HARD.has(p.items[idx - 1]?.type ?? "rest") && p.items[idx - 1].status !== "skipped").toBe(false);
    }
  });

  it("'no puc' on an easy session simply skips it", () => {
    const easy = plan.find((i) => i.type === "easy")!;
    const p = previewCantDo(plan, easy.id, allAvailable);
    expect(p.items.filter((i) => i.status !== "planned").map((i) => i.id)).toEqual([easy.id]);
  });

  it("softening reduces distance and drops quality paces", () => {
    const key = plan.find((i) => i.type === "tempo" || i.type === "intervals")!;
    const p = previewSoften(plan, key.id);
    const s = p.items.find((i) => i.id === key.id)!;
    expect(s.type).toBe("easy");
    expect(s.status).toBe("modified");
    expect(s.targetDistanceM!).toBeLessThan(key.targetDistanceM!);
  });

  it("moving swaps two dates and keeps the plan sorted", () => {
    const a = plan[1];
    const b = plan[3];
    const p = previewMove(plan, a.id, b.date);
    expect(p.items.find((i) => i.id === a.id)?.date).toBe(b.date);
    expect(p.items.find((i) => i.id === b.id)?.date).toBe(a.date);
    expect(p.items.map((i) => i.date)).toEqual([...p.items.map((i) => i.date)].sort());
  });

  it("never mutates the input plan (preview is side-effect free)", () => {
    const snapshot = JSON.stringify(plan);
    previewCantDo(plan, plan[2].id, allAvailable);
    previewSoften(plan, plan[2].id);
    previewMove(plan, plan[2].id, plan[5].date);
    expect(JSON.stringify(plan)).toBe(snapshot);
  });
});
