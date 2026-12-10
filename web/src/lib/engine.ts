/**
 * Engine adapter.
 *
 * The UI ONLY talks to the engines through this module. The canonical
 * deterministic engines live in `@stride/core` (packages/core). Until that
 * package's public API stabilises, this file holds small, deterministic
 * fallbacks with the same shape so the vertical slice works end-to-end.
 * Swapping to core = re-implement these functions as thin wrappers.
 *
 * Already delegated to @stride/core: Riegel, HALF_MARATHON_M, ENGINE_VERSION.
 * Next to migrate (needs web ↔ core type mapping): core `predict`,
 * `generatePlan`, `replan`/`undo`/`diffPlans` and `validatePlan`.
 *
 * Rules: no hardcoded athlete constants (everything comes from inputs or the
 * versioned `RULES` object), missing data stays null, units are m / s / bpm.
 */
import type {
  Activity,
  Availability,
  ISODate,
  Phase,
  PlanItem,
  Preferences,
  PredictionSnapshot,
  Race,
  SessionType,
  Weekday,
} from "./types";
import { addDays, diffDays, weekdayOf, weekStart } from "./time";
import {
  ENGINE_VERSION as CORE_ENGINE_VERSION,
  HALF_MARATHON_M as CORE_HALF_MARATHON_M,
  riegel as coreRiegel,
} from "@stride/core";

export { CORE_ENGINE_VERSION };
export const ENGINE_VERSION = `web-adapter-0.1.0+core-${CORE_ENGINE_VERSION}`;

/** Versioned rule parameters (would come from `rule_versions` in prod). */
export const RULES = {
  version: "rules-web-0.1.0",
  riegelExponent: 1.06,
  predictionWindowDays: 56,
  predictionMinDistanceM: 3000,
  /** Conservative default when there is no recent volume at all. */
  fallbackWeeklyM: 15000,
  maxWeeklyIncrease: 0.1,
  longRunShare: 0.32,
  qualityShare: 0.2,
  longRunMaxRaceRatio: 1.0,
  taperFactor: 0.6,
  phaseWeeks: { taper: 2, specific: 6, build: 12 },
  negativeSplitDelta: 0.01,
  gpsOverDistancePct: 0.01,
} as const;

export const HALF_MARATHON_M = CORE_HALF_MARATHON_M;

/* ------------------------------------------------------------------ */
/* Predictions                                                         */
/* ------------------------------------------------------------------ */

export function riegel(
  distanceM: number,
  timeSec: number,
  targetM: number,
  exponent: number = RULES.riegelExponent,
): number {
  // Canonical formula from @stride/core (argument order: time, d1, d2, k).
  return coreRiegel(timeSec, distanceM, targetM, exponent);
}

export interface Prediction {
  distanceM: number;
  estimateSec: number;
  lowSec: number;
  highSec: number;
  confidence: "low" | "medium" | "high";
  basis: string;
  sampleSize: number;
}

/** Deterministic prediction from recent runs (Riegel, median of best 3). */
export function predictRace(
  activities: Activity[],
  targetM: number,
  today: ISODate,
): Prediction | null {
  const minDate = addDays(today, -RULES.predictionWindowDays);
  const candidates = activities
    .filter(
      (a) =>
        a.sport === "run" &&
        a.distanceM != null &&
        a.movingTimeSec != null &&
        a.distanceM >= RULES.predictionMinDistanceM &&
        a.startLocal.slice(0, 10) >= minDate &&
        a.startLocal.slice(0, 10) <= today,
    )
    .map((a) => ({
      a,
      eq: riegel(a.distanceM as number, a.movingTimeSec as number, targetM),
    }))
    .sort((x, y) => x.eq - y.eq);

  if (candidates.length === 0) return null;
  const top = candidates.slice(0, 3);
  const sorted = top.map((c) => c.eq).sort((x, y) => x - y);
  const estimate = sorted[Math.floor(sorted.length / 2)];
  const longest = Math.max(...top.map((c) => c.a.distanceM as number));

  let pct = top.length >= 3 ? 0.025 : top.length === 2 ? 0.04 : 0.06;
  if (longest < targetM * 0.5) pct += 0.02;
  const confidence: Prediction["confidence"] =
    pct <= 0.03 ? "high" : pct <= 0.05 ? "medium" : "low";

  return {
    distanceM: targetM,
    estimateSec: Math.round(estimate),
    lowSec: Math.round(estimate * (1 - pct)),
    highSec: Math.round(estimate * (1 + pct)),
    confidence,
    basis: `Riegel (exp ${RULES.riegelExponent}) · ${top.length} curses recents ≥ ${RULES.predictionMinDistanceM / 1000} km · ${RULES.predictionWindowDays} dies`,
    sampleSize: top.length,
  };
}

export function toPredictionSnapshot(p: Prediction, id: string, createdAt: string): PredictionSnapshot {
  return {
    id,
    createdAt,
    distanceM: p.distanceM,
    estimateSec: p.estimateSec,
    lowSec: p.lowSec,
    highSec: p.highSec,
    confidence: p.confidence,
    basis: p.basis,
    engineVersion: ENGINE_VERSION,
  };
}

/* ------------------------------------------------------------------ */
/* Performance aggregates                                              */
/* ------------------------------------------------------------------ */

export interface WeekVolume {
  weekStart: ISODate;
  /** null = no data coverage at all for that week (before first record). */
  distanceKm: number | null;
  runs: number;
}

export function weeklyVolume(activities: Activity[], today: ISODate, weeks = 8): WeekVolume[] {
  const runs = activities.filter((a) => a.sport === "run" && a.distanceM != null);
  const first = runs.map((a) => a.startLocal.slice(0, 10)).sort()[0];
  const current = weekStart(today);
  const out: WeekVolume[] = [];
  for (let i = weeks - 1; i >= 0; i--) {
    const ws = addDays(current, -7 * i);
    const we = addDays(ws, 6);
    const inWeek = runs.filter((a) => {
      const d = a.startLocal.slice(0, 10);
      return d >= ws && d <= we;
    });
    const covered = first != null && first <= we;
    const total = inWeek.reduce((s, a) => s + (a.distanceM as number), 0);
    out.push({
      weekStart: ws,
      distanceKm: covered ? Math.round(total / 100) / 10 : null,
      runs: inWeek.length,
    });
  }
  return out;
}

export function longestRun(activities: Activity[]): Activity | null {
  return (
    activities
      .filter((a) => a.sport === "run" && a.distanceM != null)
      .sort((a, b) => (b.distanceM as number) - (a.distanceM as number))[0] ?? null
  );
}

export interface DataCoverage {
  activities: number;
  withHrPct: number | null;
  withRpePct: number | null;
  checkinDays14: number;
}

export function dataCoverage(
  activities: Activity[],
  checkinDates: ISODate[],
  today: ISODate,
  /** Activities rated via a post-activity check-in (counted as having RPE). */
  ratedActivityIds: ReadonlySet<string> = new Set(),
): DataCoverage {
  const n = activities.length;
  const pct = (k: number) => (n === 0 ? null : Math.round((k / n) * 100));
  const from = addDays(today, -13);
  const days = new Set(checkinDates.filter((d) => d >= from && d <= today));
  return {
    activities: n,
    withHrPct: pct(activities.filter((a) => a.avgHr != null).length),
    withRpePct: pct(activities.filter((a) => a.rpeMin != null || ratedActivityIds.has(a.id)).length),
    checkinDays14: days.size,
  };
}

/** Average weekly running distance over the last 4 full weeks, null if no runs. */
export function recentWeeklyM(activities: Activity[], today: ISODate): number | null {
  const end = addDays(weekStart(today), -1);
  const start = addDays(end, -27);
  const runs = activities.filter(
    (a) =>
      a.sport === "run" &&
      a.distanceM != null &&
      a.startLocal.slice(0, 10) >= start &&
      a.startLocal.slice(0, 10) <= end,
  );
  if (runs.length === 0) return null;
  return runs.reduce((s, a) => s + (a.distanceM as number), 0) / 4;
}

/* ------------------------------------------------------------------ */
/* Race Center                                                         */
/* ------------------------------------------------------------------ */

export interface SplitRow {
  km: number; // cumulative distance mark in km (last row may be fractional)
  splitSec: number;
  cumulativeSec: number;
  paceSecPerKm: number;
}

export function splitTable(
  goalSec: number,
  distanceM: number,
  strategy: "even" | "negative",
  delta: number = RULES.negativeSplitDelta,
): SplitRow[] {
  const half = distanceM / 2;
  const avgPace = goalSec / distanceM; // s per metre
  const p1 = strategy === "negative" ? avgPace * (1 + delta) : avgPace;
  const p2 = strategy === "negative" ? avgPace * (1 - delta) : avgPace;
  const timeAt = (m: number) => (m <= half ? m * p1 : half * p1 + (m - half) * p2);

  const marks: number[] = [];
  for (let m = 1000; m < distanceM; m += 1000) marks.push(m);
  marks.push(distanceM);

  const rows: SplitRow[] = [];
  let prevCum = 0;
  let prevM = 0;
  for (const m of marks) {
    const cum = m === distanceM ? goalSec : Math.round(timeAt(m));
    const split = cum - prevCum;
    rows.push({
      km: Math.round(m) / 1000,
      splitSec: split,
      cumulativeSec: cum,
      paceSecPerKm: Math.round(split / ((m - prevM) / 1000)),
    });
    prevCum = cum;
    prevM = m;
  }
  return rows;
}

/** Pace to target on the watch, assuming GPS over-measures the course. */
export function gpsAdjustedPace(goalSec: number, distanceM: number, overPct: number = RULES.gpsOverDistancePct): number {
  return goalSec / ((distanceM * (1 + overPct)) / 1000);
}

/* ------------------------------------------------------------------ */
/* Plan generation                                                     */
/* ------------------------------------------------------------------ */

export interface PlanInput {
  today: ISODate;
  race: Race | null;
  availability: Availability;
  preferences: Preferences;
  recentWeeklyM: number | null;
  /** Goal or predicted race pace (s/km) used for pace guidance. */
  racePaceSecPerKm: number | null;
  days?: number;
}

export function phaseFor(date: ISODate, raceDate: ISODate | null): Phase {
  if (!raceDate) return "base";
  const d = diffDays(date, raceDate);
  if (d === 0) return "race";
  const weeks = d / 7;
  if (weeks <= RULES.phaseWeeks.taper) return "taper";
  if (weeks <= RULES.phaseWeeks.specific) return "specific";
  if (weeks <= RULES.phaseWeeks.build) return "build";
  return "base";
}

const PHASE_VOLUME: Record<Phase, number> = {
  base: 1.0,
  build: 1.05,
  specific: 1.08,
  taper: RULES.taperFactor,
  race: 0,
};

/** Deterministic id: one plan item per calendar date. */
function planId(date: ISODate, type: SessionType) {
  return `pi_${date}_${type}`;
}

function paceRange(base: number | null, lo: number, hi: number) {
  if (base == null) return { paceMinSecPerKm: null, paceMaxSecPerKm: null };
  return { paceMinSecPerKm: Math.round(base + lo), paceMaxSecPerKm: Math.round(base + hi) };
}

const TITLES: Record<SessionType, string> = {
  easy: "Rodatge suau",
  long: "Tirada llarga",
  tempo: "Ritme de cursa",
  intervals: "Sèries",
  recovery: "Recuperació",
  gym: "Força (gimnàs)",
  rest: "Descans",
};

const HARD_TYPES = new Set<SessionType>(["long", "tempo", "intervals"]);

/** Safety pass: never two hard sessions on consecutive days (the earlier one is eased unless it is the race). */
function enforceNoBackToBackHard(items: PlanItem[]): PlanItem[] {
  const out = items.map((i) => ({ ...i }));
  for (let k = 1; k < out.length; k++) {
    const prev = out[k - 1];
    const cur = out[k];
    if (!HARD_TYPES.has(prev.type) || !HARD_TYPES.has(cur.type)) continue;
    const demoteIdx = cur.phase === "race" || cur.type === "long" ? k - 1 : k;
    const d = out[demoteIdx];
    if (d.phase === "race") continue;
    out[demoteIdx] = {
      ...d,
      type: "easy",
      title: TITLES.easy,
      key: false,
      targetDistanceM: d.targetDistanceM != null ? Math.round((d.targetDistanceM * 0.6) / 500) * 500 : null,
      paceMinSecPerKm: null,
      paceMaxSecPerKm: null,
      description: "Conversacional. Si et costa parlar, afluixa.",
      reason: "Suau per no encadenar dues sessions exigents seguides.",
    };
  }
  return out;
}

/**
 * Deterministic 14-day plan respecting availability: no session on an
 * unavailable day, never two hard days in a row, long run on the preferred
 * weekday (or the nearest available), progressive load capped by RULES.
 */
export function generatePlan(input: PlanInput): PlanItem[] {
  const days = input.days ?? 14;
  const raceDate = input.race ? input.race.startLocal.slice(0, 10) : null;
  const baseWeekly = input.recentWeeklyM ?? RULES.fallbackWeeklyM;
  const avail = new Map<Weekday, Availability[number]>(input.availability.map((a) => [a.weekday, a]));
  const items: PlanItem[] = [];
  const pace = input.racePaceSecPerKm;

  // Group days into ISO weeks so weekly structure is coherent.
  const dates = Array.from({ length: days }, (_, i) => addDays(input.today, i));
  const weeks = new Map<ISODate, ISODate[]>();
  for (const d of dates) {
    const ws = weekStart(d);
    weeks.set(ws, [...(weeks.get(ws) ?? []), d]);
  }

  // Hard dates already emitted (previous weeks) so week boundaries stay safe.
  const priorHard = new Set<ISODate>();
  let weekIdx = 0;
  for (const [, weekDates] of weeks) {
    const midPhase = phaseFor(weekDates[0], raceDate);
    const growth = Math.min(1 + RULES.maxWeeklyIncrease, PHASE_VOLUME[midPhase] * (1 + 0.04 * weekIdx));
    const weeklyM = baseWeekly * (midPhase === "taper" ? RULES.taperFactor : growth);
    const fullWeek = Array.from({ length: 7 }, (_, i) => addDays(weekStart(weekDates[0]), i));
    const available = fullWeek.filter((d) => avail.get(weekdayOf(d))?.available);
    const runDays = Math.min(input.preferences.runDaysPerWeek, available.length);

    // Long run day: preferred weekday or the latest available day.
    const longDay =
      available.find((d) => weekdayOf(d) === input.preferences.longRunWeekday) ??
      available[available.length - 1];
    // Quality day: available, ≥2 days from long run.
    const qualityDay = available.find(
      (d) =>
        longDay &&
        Math.abs(diffDays(d, longDay)) >= 2 &&
        !priorHard.has(addDays(d, -1)) &&
        !priorHard.has(addDays(d, 1)),
    );
    const runSet = new Set<ISODate>();
    if (longDay && runDays >= 1) runSet.add(longDay);
    if (qualityDay && runDays >= 3) runSet.add(qualityDay);
    for (const d of available) {
      if (runSet.size >= runDays) break;
      runSet.add(d);
    }
    // Gym: on gym-flagged available days not the day before the long/quality run.
    const hardDays = new Set([longDay, runDays >= 3 ? qualityDay : undefined].filter(Boolean) as ISODate[]);
    const gymDays = fullWeek
      .filter((d) => avail.get(weekdayOf(d))?.available && avail.get(weekdayOf(d))?.gym)
      .filter((d) => !hardDays.has(addDays(d, 1)) && !hardDays.has(d))
      .slice(0, input.preferences.gymSessionsPerWeek);

    const easyCount = Math.max(1, runSet.size - (hardDays.size));
    const raceCap = input.race ? input.race.distanceM * RULES.longRunMaxRaceRatio : Infinity;
    const longM = Math.min(raceCap, weeklyM * RULES.longRunShare);
    // No single non-race session longer than the race itself.
    const qualityM = Math.min(raceCap * 0.75, weeklyM * RULES.qualityShare);
    const easyM = Math.min(raceCap * 0.75, Math.max(4000, (weeklyM - longM - (hardDays.size > 1 ? qualityM : 0)) / easyCount));
    const qualityType: SessionType = weekIdx % 2 === 0 ? "tempo" : "intervals";

    for (const d of weekDates) {
      const phase = phaseFor(d, raceDate);
      const isAvail = avail.get(weekdayOf(d))?.available ?? false;
      const base = { id: planId(d, "rest"), date: d, phase, status: "planned" as const, key: false };
      if (raceDate && d === raceDate && input.race) {
        items.push({
          ...base,
          id: planId(d, "long"),
          type: "long",
          title: input.race.name,
          targetDistanceM: input.race.distanceM,
          targetDurationSec: input.race.goalTimeSec,
          ...paceRange(pace, -2, 2),
          description: "Dia de cursa. Escalfament curt, sortida controlada.",
          reason: "És el dia objectiu.",
          key: true,
        });
        continue;
      }
      if (raceDate && d > raceDate) {
        items.push({ ...base, type: "rest", title: TITLES.rest, targetDistanceM: null, targetDurationSec: null, paceMinSecPerKm: null, paceMaxSecPerKm: null, description: "Recuperació post-cursa.", reason: "Després de la cursa prioritzem recuperar." });
        continue;
      }
      if (!isAvail) {
        items.push({ ...base, type: "rest", title: TITLES.rest, targetDistanceM: null, targetDurationSec: null, paceMinSecPerKm: null, paceMaxSecPerKm: null, description: "Dia no disponible.", reason: "Has marcat aquest dia com a no disponible." });
        continue;
      }
      if (d === longDay && runSet.has(d)) {
        items.push({
          ...base,
          id: planId(d, "long"),
          type: "long",
          title: TITLES.long,
          targetDistanceM: Math.round(longM / 500) * 500,
          targetDurationSec: null,
          ...paceRange(pace, 45, 75),
          description: "Ritme còmode i constant. Practica hidratació i, si escau, carbohidrats.",
          reason: `Construeix resistència aeròbica (fase ${phase}). ~${Math.round(RULES.longRunShare * 100)}% del volum setmanal.`,
          key: true,
        });
        continue;
      }
      if (d === qualityDay && runSet.has(d) && runDays >= 3) {
        const isTempo = qualityType === "tempo";
        items.push({
          ...base,
          id: planId(d, qualityType),
          type: qualityType,
          title: TITLES[qualityType],
          targetDistanceM: Math.round(qualityM / 500) * 500,
          targetDurationSec: null,
          ...(isTempo ? paceRange(pace, -3, 5) : paceRange(pace, -18, -10)),
          description: isTempo
            ? "Escalfament 15′, 2×12′ a ritme objectiu amb 3′ suau, refredament."
            : "Escalfament 15′, 6×1000 m amb 2′ de recuperació trotant, refredament.",
          reason: isTempo
            ? "Acostuma el cos al ritme objectiu de la mitja."
            : "Millora la capacitat aeròbica i l'economia a ritme superior al de cursa.",
          key: true,
        });
        continue;
      }
      if (runSet.has(d)) {
        const prevHard = hardDays.has(addDays(d, -1));
        const type: SessionType = prevHard ? "recovery" : "easy";
        items.push({
          ...base,
          id: planId(d, type),
          type,
          title: TITLES[type],
          targetDistanceM: Math.round((prevHard ? easyM * 0.7 : easyM) / 500) * 500,
          targetDurationSec: null,
          ...paceRange(pace, prevHard ? 75 : 60, prevHard ? 105 : 90),
          description: "Conversacional. Si et costa parlar, afluixa.",
          reason: prevHard ? "Ve després d'una sessió exigent: suau per assimilar." : "Volum aeròbic de baixa intensitat.",
        });
        continue;
      }
      if (gymDays.includes(d)) {
        items.push({
          ...base,
          id: planId(d, "gym"),
          type: "gym",
          title: TITLES.gym,
          targetDistanceM: null,
          targetDurationSec: 45 * 60,
          paceMinSecPerKm: null,
          paceMaxSecPerKm: null,
          description: "Força general: esquat, pes mort romanès, pont de glutis, core. Sense arribar al fallo.",
          reason: "La força ajuda a l'economia de cursa i a prevenir lesions. Lluny de les sessions clau.",
        });
        continue;
      }
      items.push({ ...base, type: "rest", title: TITLES.rest, targetDistanceM: null, targetDurationSec: null, paceMinSecPerKm: null, paceMaxSecPerKm: null, description: "Descans o mobilitat suau.", reason: "El descans també és entrenament." });
    }
    for (const i of items) if (HARD_TYPES.has(i.type)) priorHard.add(i.date);
    weekIdx++;
  }
  return enforceNoBackToBackHard(items);
}

/* ------------------------------------------------------------------ */
/* Adaptation (preview → apply → undo handled by repository versions)  */
/* ------------------------------------------------------------------ */

export interface AdaptationPreview {
  items: PlanItem[];
  changes: string[];
}

const HARD: SessionType[] = ["long", "tempo", "intervals"];

/** "No puc": skip the session; a key session is moved to a safe free day if one exists. */
export function previewCantDo(items: PlanItem[], itemId: string, availability: Availability): AdaptationPreview {
  const target = items.find((i) => i.id === itemId);
  if (!target) return { items, changes: [] };
  const changes: string[] = [`${target.title} (${target.date}) → no es fa.`];
  let next = items.map((i) => (i.id === itemId ? { ...i, status: "skipped" as const } : i));

  if (target.key && HARD.includes(target.type)) {
    const isAvail = (d: ISODate) => availability.find((a) => a.weekday === weekdayOf(d))?.available ?? false;
    const isHard = (d: ISODate) => next.some((i) => i.date === d && HARD.includes(i.type) && i.status !== "skipped");
    const slot = next.find(
      (i) =>
        i.date > target.date &&
        diffDays(target.date, i.date) <= 4 &&
        i.type === "easy" && // never consume a rest day
        i.status === "planned" &&
        isAvail(i.date) &&
        !isHard(addDays(i.date, -1)) &&
        !isHard(addDays(i.date, 1)),
    );
    if (slot) {
      next = next.map((i) =>
        i.id === slot.id
          ? { ...target, id: `${target.id}_r`, date: slot.date, status: "rescheduled" as const, reason: `${target.reason} (Reprogramada des del ${target.date}.)` }
          : i,
      );
      changes.push(`${target.title} es mou al ${slot.date} (substitueix ${slot.title.toLowerCase()}).`);
    } else {
      changes.push("No hi ha cap dia segur per recuperar-la: es descarta sense compensar volum.");
    }
  }
  return { items: next, changes };
}

/** "Canviar": make the session easier (shorter, easy pace). */
export function previewSoften(items: PlanItem[], itemId: string): AdaptationPreview {
  const target = items.find((i) => i.id === itemId);
  if (!target || target.type === "rest") return { items, changes: [] };
  const dist = target.targetDistanceM != null ? Math.round((target.targetDistanceM * 0.7) / 500) * 500 : null;
  const softened: PlanItem = {
    ...target,
    type: target.type === "gym" ? "gym" : "easy",
    title: target.type === "gym" ? "Força suau" : "Rodatge suau (adaptat)",
    targetDistanceM: dist,
    targetDurationSec: target.targetDurationSec != null ? Math.round(target.targetDurationSec * 0.7) : null,
    paceMinSecPerKm: target.paceMinSecPerKm != null && HARD.includes(target.type) ? null : target.paceMinSecPerKm,
    paceMaxSecPerKm: target.paceMaxSecPerKm != null && HARD.includes(target.type) ? null : target.paceMaxSecPerKm,
    status: "modified",
    key: false,
    reason: `Adaptada a petició teva: ${target.reason}`,
  };
  return {
    items: items.map((i) => (i.id === itemId ? softened : i)),
    changes: [`${target.title} (${target.date}) → ${softened.title}${dist != null ? `, ${(dist / 1000).toFixed(1)} km` : ""}.`],
  };
}

/** Swap a session with another date in the plan. */
export function previewMove(items: PlanItem[], itemId: string, toDate: ISODate): AdaptationPreview {
  const a = items.find((i) => i.id === itemId);
  const b = items.find((i) => i.date === toDate);
  if (!a || !b || a.id === b.id) return { items, changes: [] };
  return {
    items: items
      .map((i) => (i.id === a.id ? { ...a, date: b.date, status: "rescheduled" as const } : i.id === b.id ? { ...b, date: a.date } : i))
      .sort((x, y) => x.date.localeCompare(y.date)),
    changes: [`${a.title}: ${a.date} → ${b.date}. ${b.title}: ${b.date} → ${a.date}.`],
  };
}
