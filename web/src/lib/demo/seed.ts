/**
 * SYNTHETIC demo runner. Entirely fictional: the name, race, goal and every
 * activity are generated from a fixed PRNG seed relative to "today" so the
 * demo always looks current. Never replace with real personal data.
 */
import type {
  Activity,
  Availability,
  CheckIn,
  ISODate,
  PlanVersion,
  Preferences,
  PredictionSnapshot,
  Profile,
  Race,
} from "../types";
import { analyzeRun, type RunDetail } from "@stride/core";
import { addDays, weekdayOf } from "../time";
import { ENGINE_VERSION, HALF_MARATHON_M, computeEngineState, createInitialPlan, snapshotIfChanged } from "../engine";

export interface DemoDB {
  schema: 2;
  /** True once the user's own copy was imported: no longer the fictional runner. */
  personal?: boolean;
  seededAt: string;
  lastWriteAt: string;
  profile: Profile;
  race: Race | null;
  availability: Availability;
  preferences: Preferences;
  activities: Activity[];
  checkins: CheckIn[];
  planVersions: PlanVersion[];
  predictions: PredictionSnapshot[];
}

/** Deterministic PRNG (mulberry32). */
export function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A made-up recording that matches the totals of the activity: gentle hills and a slower start. */
function demoDetail(a: Activity): RunDetail | undefined {
  if (a.sport !== "run" || a.distanceM == null || a.movingTimeSec == null) return undefined;
  const total = a.movingTimeSec;
  const time = Array.from({ length: Math.floor(total / 5) }, (_, i) => i * 5).concat(total);
  const metres = time.map((t) => t - 25 * Math.sin(t / 170) - Math.min(t, 300) * 0.06);
  const scale = a.distanceM / metres[metres.length - 1];
  return (
    analyzeRun({
      time,
      distance: metres.map((m) => m * scale),
      heartRate: time.map((t) => (a.avgHr == null ? null : Math.round(a.avgHr - 14 * Math.exp(-t / 240) + 3 * Math.sin(t / 200)))),
      altitude: time.map((t) => 120 + 9 * Math.sin(t / 260)),
      cadence: time.map(() => 170),
    }) ?? undefined
  );
}

export const DEMO_USER_ID = "00000000-0000-4000-8000-000000000001";

export function demoAvailability(): Availability {
  // Mon rest, Tue/Thu run+gym-able, Wed run, Fri gym, Sat off, Sun long run.
  const days: Array<[boolean, number | null, boolean]> = [
    [false, null, false],
    [true, 60, true],
    [true, 60, false],
    [true, 60, true],
    [true, 45, true],
    [false, null, false],
    [true, 120, false],
  ];
  return days.map(([available, maxMinutes, gym], i) => ({
    weekday: i as Availability[number]["weekday"],
    available,
    maxMinutes,
    gym,
  }));
}

export function demoPreferences(): Preferences {
  return { longRunWeekday: 6, gymSessionsPerWeek: 1, runDaysPerWeek: 4, theme: "system" };
}

/** Build the full synthetic DB as of `today` (YYYY-MM-DD, Europe/Madrid). */
export function seedDemo(today: ISODate, nowIso: string = new Date().toISOString()): DemoDB {
  const rnd = prng(20270321);
  const profile: Profile = {
    id: DEMO_USER_ID,
    displayName: "Alex Demo",
    timezone: "Europe/Madrid",
    locale: "ca",
    birthYear: null,
    maxHr: null,
    restingHr: null,
    units: "metric",
    updatedAt: nowIso,
  };
  const raceDate = addDays(today, 7 * 10 + 3);
  const race: Race = {
    id: "race_demo",
    name: "Mitja Marató Fictícia del Llac",
    startLocal: `${raceDate}T09:00`,
    timezone: "Europe/Madrid",
    distanceM: HALF_MARATHON_M,
    goalTimeSec: 1 * 3600 + 44 * 60 + 59,
    notes: "Recorregut fictici, pla amb un pont al km 15.",
    isPrimary: true,
  };
  const availability = demoAvailability();
  const preferences = demoPreferences();

  // 8 weeks of synthetic history (yesterday backwards), on available days.
  const activities: Activity[] = [];
  for (let back = 56; back >= 1; back--) {
    const d = addDays(today, -back);
    const wd = weekdayOf(d);
    const weekNo = Math.floor((56 - back) / 7); // 0..7, progressive
    let distanceKm: number | null = null;
    let pace = 0;
    if (wd === 6) {
      distanceKm = 11 + weekNo * 0.9 + rnd() * 0.8;
      pace = 345 + rnd() * 15;
    } else if (wd === 3) {
      distanceKm = 7 + rnd() * 1.5;
      pace = weekNo % 2 === 0 ? 300 + rnd() * 8 : 290 + rnd() * 10;
    } else if (wd === 1 || wd === 2) {
      if (rnd() < 0.15) continue; // missed easy run — realistic gaps
      distanceKm = 6 + rnd() * 2.5;
      pace = 355 + rnd() * 20;
    } else if (wd === 4 && rnd() < 0.7) {
      activities.push({
        id: `act_demo_gym_${d}`,
        provenance: "demo",
        externalId: `demo-gym-${d}`,
        startLocal: `${d}T19:00`,
        distanceM: null,
        movingTimeSec: 45 * 60,
        elapsedTimeSec: 50 * 60,
        avgHr: null,
        rpeMin: 6,
        rpeMax: null,
        notes: "Força general",
        sport: "gym",
        createdAt: nowIso,
      });
      continue;
    } else {
      continue;
    }
    const distanceM = Math.round(distanceKm * 1000);
    const moving = Math.round(distanceKm * pace);
    const hasHr = rnd() < 0.75;
    const avgHr = hasHr ? Math.round(140 + (wd === 3 ? 20 : wd === 6 ? 8 : 0) + rnd() * 6) : null;
    const hasRpe = rnd() < 0.6;
    const rpeBase = wd === 3 ? 7 : wd === 6 ? 6 : 4;
    activities.push({
      id: `act_demo_${d}`,
      provenance: "demo",
      externalId: `demo-${d}`,
      startLocal: `${d}T${wd === 6 ? "08:30" : "18:45"}`,
      distanceM,
      movingTimeSec: moving,
      elapsedTimeSec: moving + Math.round(rnd() * 120),
      avgHr,
      maxHr: avgHr != null ? avgHr + 14 + Math.round(rnd() * 10) : null,
      rpeMin: hasRpe ? rpeBase : null,
      // Keep some RPEs as ranges to exercise range handling.
      rpeMax: hasRpe && rnd() < 0.3 ? rpeBase + 1 : null,
      notes: null,
      sport: "run",
      createdAt: nowIso,
    });
  }

  // One declared 5 km test (synthetic) about two and a half weeks ago, on the quality day.
  const testIdx = activities.findIndex((a) => a.sport === "run" && weekdayOf(a.startLocal.slice(0, 10)) === 3 && a.startLocal.slice(0, 10) >= addDays(today, -21));
  if (testIdx >= 0) {
    const a = activities[testIdx];
    activities[testIdx] = {
      ...a,
      distanceM: 5000,
      movingTimeSec: 5 * 283,
      elapsedTimeSec: 5 * 283 + 20,
      rpeMin: 9,
      rpeMax: null,
      notes: "Test de 5 km (sintètic)",
      effort: "test",
    };
  }

  // Sparse check-ins.
  const checkins: CheckIn[] = [];
  for (let back = 13; back >= 1; back--) {
    if (rnd() < 0.5) continue;
    const d = addDays(today, -back);
    const feeling = (2 + Math.floor(rnd() * 4)) as CheckIn["feeling"];
    checkins.push({
      id: `ci_demo_${d}`,
      date: d,
      kind: "pre",
      feeling,
      reasons: feeling === 2 ? ["legs"] : [],
      pain: false,
      painNote: null,
      rpe: null,
      activityId: null,
      createdAt: `${d}T07:30:00.000Z`,
    });
  }

  // Prediction history: one snapshot per week, using only data known at the time (core predict).
  const predictions: PredictionSnapshot[] = [];
  for (let w = 6; w >= 0; w--) {
    const asOf = addDays(today, -7 * w);
    const known = activities.filter((x) => x.startLocal.slice(0, 10) < asOf);
    const st = computeEngineState({ today: asOf, nowIso: `${asOf}T06:00:00.000Z`, race, availability, preferences, activities: known, checkins: [] });
    const snap = snapshotIfChanged(st, undefined, `${asOf}T06:00:00.000Z`);
    if (snap) predictions.push(snap);
  }

  const state = computeEngineState({ today, nowIso, race, availability, preferences, activities, checkins });
  const initial = createInitialPlan(state, nowIso, "Pla inicial (demo)");
  const planVersions: PlanVersion[] = [
    {
      id: initial.next.core.id,
      version: 1,
      createdAt: nowIso,
      reason: initial.next.reason,
      engineVersion: ENGINE_VERSION,
      revertedAt: null,
      basedOnId: null,
      items: initial.next.items,
      core: initial.next.core,
      source: "auto",
      safetyKey: initial.next.safetyKey,
    },
  ];

  return {
    schema: 2,
    seededAt: nowIso,
    lastWriteAt: nowIso,
    profile,
    race,
    availability,
    preferences,
    // Splits are display only: added last, so nothing above can depend on them.
    activities: activities.map((x) => (x.startLocal.slice(0, 10) >= addDays(today, -21) ? { ...x, detail: demoDetail(x) } : x)),
    checkins,
    planVersions,
    predictions,
  };
}
