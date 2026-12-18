import { describe, expect, it } from "vitest";
import { analyzeRun, type PlanItem as CorePlanItem } from "@stride/core";
import { computeEngineState, createInitialPlan, previewAdaptation, refreshPlan, type EngineInputs } from "./engine";
import { addDays, weekdayOf } from "./time";
import type { Activity, Availability, CheckIn, PlanVersion, Preferences, Race } from "./types";

/*
 * Fictional runner B, three runs a week: key session on Monday, easy run on Wednesday, long run on
 * Friday. Back from a short calf pain, so the first key session is the short one (2×6). It goes
 * well; Wednesday's easy run is cancelled with "No puc" and run on Thursday instead, off the plan;
 * on Thursday the plan is also rebuilt for new rules. Next Monday's key session must keep its step.
 */
const START = "2027-01-04"; // Monday
const at = (d: string, h = "06:00") => `${d}T${h}:00.000Z`;
const LONG: Preferences["longRunWeekday"] = 4;
const availability: Availability = Array.from({ length: 7 }, (_, i) => ({ weekday: i as Availability[number]["weekday"], available: [0, 2, 4].includes(i), maxMinutes: i === LONG ? 120 : 75, gym: i === 1 || i === 3 }));
const preferences: Preferences = { longRunWeekday: LONG, gymSessionsPerWeek: 2, runDaysPerWeek: 3, theme: "system" };
const race: Race = { id: "r", name: "Fictional half", startLocal: `${addDays(START, 7 * 14 + 6)}T09:00`, timezone: "Europe/Madrid", distanceM: 21097.5, goalTimeSec: 6300, notes: null, isPrimary: true };
const history: Activity[] = [];
for (let back = 56; back >= 1; back--) {
  const d = addDays(START, -back);
  const wd = weekdayOf(d);
  if (back <= 13 && back >= 8) continue; // a week off
  const km = wd === 0 ? 6.5 : wd === 2 ? 5 : wd === LONG ? 10 : 0;
  if (!km) continue;
  const pace = wd === 0 ? 300 : 345;
  history.push({ id: `h-${d}`, provenance: "manual", externalId: null, startLocal: `${d}T18:30`, distanceM: km * 1000, movingTimeSec: km * pace, elapsedTimeSec: km * pace, avgHr: null, rpeMin: wd === 0 ? 6 : 3, rpeMax: null, notes: null, sport: "run", createdAt: at(d) });
}
const checkins: CheckIn[] = [
  ...[4, 3, 2, 1].map((b, k): CheckIn => ({ id: `p${k}`, date: addDays(START, -b), kind: "pre", feeling: 3, reasons: [], pain: true, painNote: "calf", rpe: null, activityId: null, createdAt: at(addDays(START, -b)), painDetails: { severity: 3 } })),
  { id: "pg", date: addDays(START, 1), kind: "pre", feeling: 4, reasons: [], pain: false, painNote: "calf", rpe: null, activityId: null, createdAt: at(addDays(START, 1)), painDetails: { gone: true } },
];
const inputs = (today: string, activities: Activity[]): EngineInputs => ({ today, nowIso: at(today), timezone: "Europe/Madrid", race, availability, preferences, activities, checkins });
const state = (today: string, acts: Activity[]) => computeEngineState(inputs(today, acts));
const work = (i?: CorePlanItem | null) => (i?.run ? i.run.intensityMinutes.moderate + i.run.intensityMinutes.high : 0);
const isKey = (i: CorePlanItem) => i.kind === "run" && i.isHard && i.sessionType !== "long" && i.sessionType !== "test";

/** A run as planned. With `laps`, the recording has the work blocks as a watch splits them. */
function done(i: CorePlanItem, laps: boolean): Activity {
  let detail;
  if (laps && i.run) {
    const time: number[] = [];
    const dist: number[] = [];
    let t = 0;
    let d = 0;
    for (const b of i.run.blocks) {
      const pace = b.paceSPerKm ? (b.paceSPerKm.min + b.paceSPerKm.max) / 2 : 360;
      for (let r = 0; r < b.reps; r++) {
        for (let s = 0; s < (b.workMin ?? 0) * 60; s += 5, t += 5, d += 5000 / pace) {
          time.push(t);
          dist.push(d);
        }
        if (b.recoveryMin && r < b.reps - 1) {
          for (let s = 0; s < b.recoveryMin * 60; s += 5, t += 5, d += 5000 / 420) {
            time.push(t);
            dist.push(d);
          }
        }
      }
    }
    time.push(t);
    dist.push(d);
    detail = analyzeRun({ time, distance: dist }) ?? undefined;
  }
  return {
    id: `run-${i.date}`, provenance: laps ? "strava" : "manual", externalId: laps ? i.date : null, startLocal: `${i.date}T18:30`, distanceM: i.distanceM, movingTimeSec: i.durationMin * 60, elapsedTimeSec: i.durationMin * 60,
    avgHr: null, rpeMin: isKey(i) ? 4 : 3, rpeMax: null, notes: null, sport: "run", createdAt: at(i.date), ...(detail ? { detail } : {}),
  };
}
const offPlan = (day: string, km: number): Activity => ({ id: `extra-${day}`, provenance: "manual", externalId: null, startLocal: `${day}T07:00`, distanceM: km * 1000, movingTimeSec: km * 345, elapsedTimeSec: km * 345, avgHr: null, rpeMin: 3, rpeMax: null, notes: null, sport: "run", createdAt: at(day) });

type Story = { cancel: boolean; late: boolean; rebuild: boolean; laps: boolean };
/** Day by day as the app does; the key session done this week, and the plan the next Monday sees. */
function live(o: Story) {
  let acts = [...history];
  const hist: PlanVersion[] = [];
  const save = (next: ReturnType<typeof createInitialPlan>["next"]) => {
    const v: PlanVersion = { id: next.core.id, version: hist.length + 1, createdAt: next.core.createdAt, engineVersion: "test", revertedAt: null, basedOnId: hist.at(-1)?.id ?? null, ...next };
    hist.push(v);
    return v;
  };
  let active = save(createInitialPlan(state(START, acts), at(START)).next);
  let key: CorePlanItem | null = null;
  let easyDay: string | null = null;
  for (let day = START; day <= addDays(START, 10); day = addDays(day, 1)) {
    const thursday = easyDay !== null && day === addDays(easyDay, 1);
    if (thursday && o.late) acts = [...acts, offPlan(day, 4.7)];
    if (thursday && o.rebuild) {
      // A plan of the rules before: rebuilt once, the way a new engine version does it.
      const old = hist.map((v) => ({ ...v, core: { ...v.core!, engineVersion: "0.6.0" } }));
      const up = refreshPlan(state(day, acts), old.at(-1)!, old, at(day, "09:00"))!;
      expect(up.next.reason).toBe("Pla refet amb les regles noves");
      active = save(up.next);
    } else {
      const up = refreshPlan(state(day, acts), active, hist, at(day));
      if (up) active = save(up.next);
    }
    if (day === addDays(START, 10)) break;
    const today = active.core!.items.find((i) => i.date === day && i.kind === "run");
    if (!today) continue;
    if (key && easyDay === null && today.sessionType === "easy") {
      easyDay = day;
      if (o.cancel) {
        active = save(previewAdaptation(state(day, acts), active, hist, { type: "cant_do", itemId: today.id }, at(day, "07:00"))!.next);
        continue;
      }
    }
    acts = [...acts, done(today, o.laps)];
    if (!key && isKey(today)) key = today;
    const up = refreshPlan(state(day, acts), active, hist, at(day, "20:00"));
    if (up) active = save(up.next);
  }
  const nextKey = active.core!.items.find((i) => isKey(i) && key && i.date > key.date)!;
  const friday = active.core!.items.find((i) => i.kind === "run" && i.date === addDays(easyDay!, 2))!;
  return { key: key!, nextKey, friday, plan: active, hist, acts };
}

describe("one easy run missed or done a day late does not set the season back", () => {
  const plain = live({ cancel: false, late: false, rebuild: false, laps: true });

  it("the story holds: a short first key session, and a longer one the next week", () => {
    expect(plain.key.reasons.some((r) => r.key === "after_pain_dose")).toBe(true);
    expect(work(plain.key)).toBe(12);
    expect(work(plain.nextKey)).toBeGreaterThan(work(plain.key));
  });

  for (const story of [
    { cancel: true, late: false, rebuild: false, laps: true },
    { cancel: true, late: true, rebuild: false, laps: true },
    { cancel: true, late: true, rebuild: true, laps: true },
    { cancel: true, late: true, rebuild: true, laps: false },
  ]) {
    it(`next key session keeps its step: ${JSON.stringify(story)}`, () => {
      const s = live(story);
      expect(s.nextKey.date).toBe(plain.nextKey.date);
      expect(work(s.nextKey)).toBe(work(plain.nextKey));
      // Without the run done on Thursday the long run is the same; with it, it gives way only a little.
      expect(s.friday.distanceM!).toBeGreaterThanOrEqual(plain.friday.distanceM! * (story.late ? 0.9 : 1) - 100);
    });
  }

  it("rebuilding the same plan again changes nothing", () => {
    const s = live({ cancel: true, late: true, rebuild: true, laps: true });
    const day = addDays(START, 10);
    const old = s.hist.map((v) => ({ ...v, core: { ...v.core!, engineVersion: "0.6.1" } }));
    const up = refreshPlan(state(day, s.acts), old.at(-1)!, old, at(day, "10:00"))!;
    expect(up.next.reason).toBe("Pla refet amb les regles noves");
    expect(work(up.next.core.items.find((i) => i.id === s.nextKey.id))).toBe(work(s.nextKey));
    expect(up.validation.errors).toEqual([]);
  });
});
