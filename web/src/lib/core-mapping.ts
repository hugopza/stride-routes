/**
 * Web ↔ @stride/core type mapping. Pure functions, no I/O, no clock.
 *
 * The web model (Supabase rows, UI) is intentionally simpler than the core
 * contracts. Every assumption made to bridge the two lives here:
 *
 * - Availability: the web stores "available + max minutes + gym" per weekday,
 *   with no time of day. Core needs time windows, so a day becomes ONE window
 *   anchored at `AVAILABILITY_ANCHOR.startMin` lasting `maxMinutes` (or the
 *   whole default day when no limit is set). Windows are never shown to the user.
 * - Preferences: single numbers become fixed ranges ({min: n, max: n}); doubles
 *   are disabled because the web availability does not model two slots a day.
 * - Check-ins: the 1–5 feeling maps to core `mood`; the optional reasons
 *   "Cansament" / "Cames" map to core fatigue / legFatigue = 4 (the user's own
 *   report of marked fatigue). Sleep hours are never invented. Pain without a
 *   score keeps `severity` undefined, which core treats conservatively.
 * - Activities: local wall time + profile timezone → ISO instant. Declared
 *   effort "race"/"test" → max_test (race = official), "controlled" → controlled.
 * Missing values stay null/undefined, never 0.
 */
import {
  DEFAULT_PREFERENCES,
  DEFAULT_RULES,
  WEEKDAYS,
  classifyActivities,
  dedupeActivities,
  deriveFitnessProfile,
  localDateTimeToInstant,
  markFatiguedEfforts,
  normalizeActivities,
  type CheckIn as CoreCheckIn,
  type ClassifiedActivity,
  type DayAvailability as CoreDayAvailability,
  type FitnessProfile,
  type PlanItem as CorePlanItem,
  type PlanPhase,
  type RaceGoal,
  type RawActivity,
  type RulesConfig,
  type RunSessionType,
  type TrainingPreferences,
  type WeeklyAvailability,
} from "@stride/core";
import type {
  Activity,
  Availability,
  CheckIn,
  ISODate,
  Phase,
  PlanItem,
  Preferences,
  Race,
  SessionType,
} from "./types";

export const DEFAULT_TZ = "Europe/Madrid";

/** Time-of-day assumptions used only to build core windows (minutes from midnight). */
export const AVAILABILITY_ANCHOR = { startMin: 7 * 60, endMin: 22 * 60, limitedStartMin: 18 * 60 } as const;

/** Location label used when the user reported pain without saying where. */
export const UNSPECIFIED_PAIN_LOCATION = "sense especificar";

/** Fatigue score (core 1–5 scale) recorded when the user picks "Cansament" / "Cames". */
export const REPORTED_FATIGUE_SCORE = 4;

/* ------------------------------------------------------------------ */
/* Activities                                                          */
/* ------------------------------------------------------------------ */

const SPORT: Record<Activity["sport"], string> = { run: "run", gym: "WeightTraining", other: "other" };

/** Minutes from local midnight of "YYYY-MM-DDTHH:mm" (defaults to noon when time is missing). */
function minutesOf(startLocal: string): number {
  const m = /T(\d{2}):(\d{2})/.exec(startLocal);
  return m ? Number(m[1]) * 60 + Number(m[2]) : 12 * 60;
}

export function toRawActivity(a: Activity, timezone: string = DEFAULT_TZ, postRpe: number | null = null): RawActivity {
  const date = a.startLocal.slice(0, 10);
  const rpe = a.rpeMin != null ? (a.rpeMax != null && a.rpeMax !== a.rpeMin ? { min: a.rpeMin, max: a.rpeMax } : a.rpeMin) : postRpe;
  const raw: RawActivity = {
    id: a.id,
    source: a.provenance,
    externalId: a.externalId,
    sport: SPORT[a.sport] ?? "other",
    start: localDateTimeToInstant(date, minutesOf(a.startLocal), timezone),
    timezone,
    distance: a.distanceM != null ? { value: a.distanceM, unit: "m" } : null,
    movingTime: a.movingTimeSec,
    elapsedTime: a.elapsedTimeSec,
    avgHr: a.avgHr,
    maxHr: a.maxHr ?? null,
    rpe: rpe ?? null,
    notes: a.notes,
  };
  if (a.effort === "race" || a.effort === "test") {
    raw.declaredEffort = "max_test";
    raw.isOfficialRace = a.effort === "race";
  } else if (a.effort === "controlled") {
    raw.declaredEffort = "controlled";
  }
  return raw;
}

/** RPE given afterwards through a post-activity check-in, by activity id. */
export function postRpeByActivity(checkins: CheckIn[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const c of checkins) if (c.kind === "post" && c.activityId && c.rpe != null) m.set(c.activityId, c.rpe);
  return m;
}

export interface ClassifiedResult {
  classified: ClassifiedActivity[];
  fitness: FitnessProfile;
  duplicates: Array<{ keptId: string; droppedId: string }>;
}

/**
 * Activities → normalize → dedupe → classify (two passes: the second uses the
 * threshold pace derived from the first) → mark fatigued efforts (SAFE-005).
 */
export function classifyWebActivities(
  activities: Activity[],
  checkins: CheckIn[],
  opts: { asOf: ISODate; timezone?: string; nowIso?: string; rules?: RulesConfig },
): ClassifiedResult {
  const rules = opts.rules ?? DEFAULT_RULES;
  const tz = opts.timezone ?? DEFAULT_TZ;
  const post = postRpeByActivity(checkins);
  const raws = activities.map((a) => toRawActivity(a, tz, post.get(a.id) ?? null));
  const { kept, duplicates } = dedupeActivities(normalizeActivities(raws, rules, opts.nowIso));
  const first = classifyActivities(kept, { asOf: opts.asOf }, rules);
  const prelim = deriveFitnessProfile(first, opts.asOf, rules);
  const second = classifyActivities(kept, { asOf: opts.asOf, thresholdPaceSPerKm: prelim.thresholdPaceSPerKm }, rules);
  const classified = markFatiguedEfforts(second, rules);
  return { classified, fitness: deriveFitnessProfile(classified, opts.asOf, rules), duplicates };
}

/* ------------------------------------------------------------------ */
/* Check-ins                                                           */
/* ------------------------------------------------------------------ */

/** True when the web check-in carries anything the safety/recovery engine reads. */
export function hasWellnessData(c: CheckIn): boolean {
  return (
    c.feeling != null ||
    c.reasons.length > 0 ||
    c.pain ||
    !!c.symptoms?.length ||
    !!c.illness?.length ||
    c.heat === true ||
    c.symptomFree === true ||
    c.medicalClearance === true ||
    c.walkingPainFree === true ||
    c.painFreeRun === true
  );
}

export function toCoreCheckIn(c: CheckIn): CoreCheckIn {
  const out: CoreCheckIn = { date: c.date };
  if (c.feeling != null) out.mood = c.feeling;
  if (c.reasons.includes("tired")) out.fatigue = REPORTED_FATIGUE_SCORE;
  if (c.reasons.includes("legs")) out.legFatigue = REPORTED_FATIGUE_SCORE;
  if (c.pain) {
    const d = c.painDetails ?? {};
    out.pain = { location: c.painNote?.trim() || UNSPECIFIED_PAIN_LOCATION };
    if (d.severity != null) out.pain.severity = d.severity;
    if (d.altersGait) out.pain.altersGait = true;
    if (d.cannotBearWeight) out.pain.cannotBearWeight = true;
    if (d.swelling) out.pain.swelling = true;
    if (d.numbness) out.pain.numbness = true;
    if (d.worsening) out.pain.worsening = true;
  }
  if (c.symptoms?.length) out.symptoms = [...c.symptoms];
  if (c.illness?.length) out.illnessSymptoms = [...c.illness];
  if (c.heat) out.heatSymptoms = true;
  if (c.symptomFree) out.symptomFree = true;
  if (c.medicalClearance) out.medicalClearance = true;
  if (c.walkingPainFree) out.walkingPainFree = true;
  if (c.painFreeRun) out.painFreeRun = true;
  return out;
}

/** Only check-ins with wellness/safety content (a bare post-activity RPE is not a check-in day). */
export function toCoreCheckIns(checkins: CheckIn[]): CoreCheckIn[] {
  return checkins
    .filter(hasWellnessData)
    .map(toCoreCheckIn)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/* ------------------------------------------------------------------ */
/* Profile / availability / preferences / goal                         */
/* ------------------------------------------------------------------ */

export function toCoreDayAvailability(d: Availability[number] | undefined): CoreDayAvailability {
  if (!d || !d.available) return { windows: [], gymOpen: false };
  const { startMin, endMin, limitedStartMin } = AVAILABILITY_ANCHOR;
  let window = { startMin, endMin };
  if (d.maxMinutes != null && d.maxMinutes > 0) {
    const len = Math.min(d.maxMinutes, 24 * 60 - 1);
    const start = Math.max(0, Math.min(limitedStartMin, 24 * 60 - 1 - len));
    window = { startMin: start, endMin: start + len };
  }
  return { windows: [window], gymOpen: d.gym };
}

export function toWeeklyAvailability(av: Availability): WeeklyAvailability {
  const out = {} as WeeklyAvailability;
  WEEKDAYS.forEach((wd, i) => {
    out[wd] = toCoreDayAvailability(av.find((a) => a.weekday === i));
  });
  return out;
}

export function toTrainingPreferences(p: Preferences): TrainingPreferences {
  const runs = Math.max(1, Math.round(p.runDaysPerWeek));
  const gym = Math.max(0, Math.round(p.gymSessionsPerWeek));
  return {
    ...DEFAULT_PREFERENCES,
    longRunWeekday: WEEKDAYS[p.longRunWeekday] ?? DEFAULT_PREFERENCES.longRunWeekday,
    runDaysPerWeek: { min: runs, max: runs },
    gymSessionsPerWeek: { min: gym, max: gym },
    allowDoubles: false,
  };
}

export function toRaceGoal(race: Race | null): RaceGoal | null {
  if (!race) return null;
  return {
    raceDate: race.startLocal.slice(0, 10),
    distanceM: race.distanceM,
    targetTimeS: race.goalTimeSec,
    name: race.name,
  };
}

/* ------------------------------------------------------------------ */
/* Plan items (core → web display)                                     */
/* ------------------------------------------------------------------ */

const RUN_TYPE: Record<RunSessionType, SessionType> = {
  easy: "easy",
  taper: "easy",
  recovery: "recovery",
  long: "long",
  tempo: "tempo",
  progressive: "tempo",
  hm_specific: "tempo",
  intervals: "intervals",
  test: "intervals",
};

const PHASE: Record<PlanPhase, Phase> = {
  base: "base",
  aerobic_development: "build",
  specific: "specific",
  taper: "taper",
  post_race: "post_race",
};

export function webSessionType(item: CorePlanItem): SessionType {
  if (item.kind === "race") return "race";
  if (item.kind === "rest") return "rest";
  if (item.kind === "strength") return "gym";
  return item.run ? RUN_TYPE[item.run.type] : "easy";
}

const ZONE_CA: Record<string, string> = {
  easy: "suau",
  steady: "sostingut",
  threshold: "llindar",
  interval: "intervals",
  hm: "ritme de mitja",
  test: "test",
};

const km = (m: number) => `${(m / 1000).toLocaleString("ca-ES", { maximumFractionDigits: 1 })} km`;

/** Human description of a core item (Catalan). */
export function describeCoreItem(item: CorePlanItem): string {
  if (item.kind === "race") return "Dia de cursa. Escalfament curt i sortida controlada.";
  if (item.kind === "rest") return item.reasons[0]?.text ?? "Descans o mobilitat suau.";
  if (item.kind === "strength" && item.strength) {
    return item.strength.exercises
      .map((e) => `${e.name} ${e.sets}×${e.reps.min === e.reps.max ? e.reps.min : `${e.reps.min}–${e.reps.max}`} (RIR ${e.rir})`)
      .join(" · ");
  }
  const run = item.run;
  if (!run) return item.title;
  const parts: string[] = [];
  if (run.warmupMin > 0) parts.push(`Escalfament ${run.warmupMin}′`);
  for (const b of run.blocks) {
    const work = b.workMin != null ? `${b.workMin}′` : b.workDistanceM != null ? km(b.workDistanceM) : "";
    const rec = b.recoveryMin > 0 && b.reps > 1 ? ` (rec. ${b.recoveryMin}′ ${b.recoveryType === "walk" ? "caminant" : "trotant"})` : "";
    parts.push(`${b.reps > 1 ? `${b.reps}×` : ""}${work} ${ZONE_CA[b.zone] ?? b.zone}${rec}`.trim());
  }
  if (run.cooldownMin > 0) parts.push(`Refredament ${run.cooldownMin}′`);
  parts.push(`RPE ${run.rpe.min}–${run.rpe.max}`);
  return `${parts.join(" · ")}. ${run.purpose.text}`;
}

/**
 * Core item → web display item. `previous` (same id) carries user statuses
 * that are tracking data, not plan content ("done" / "missed").
 */
export function toWebItem(item: CorePlanItem, previous?: PlanItem): PlanItem {
  const pace = item.run?.paceSPerKm ?? null;
  const carried = previous && (previous.status === "done" || previous.status === "missed") ? previous.status : "planned";
  return {
    id: item.id,
    date: item.date,
    type: webSessionType(item),
    title: item.title,
    targetDistanceM: (item.kind === "run" || item.kind === "race") && item.distanceM != null && item.distanceM > 0 ? item.distanceM : null,
    targetDurationSec: item.durationMin > 0 ? Math.round(item.durationMin * 60) : null,
    paceMinSecPerKm: pace ? Math.round(pace.min) : null,
    paceMaxSecPerKm: pace ? Math.round(pace.max) : null,
    description: describeCoreItem(item),
    reason: item.reasons.map((r) => r.text).join(" ") || "Sessió generada pel motor determinista.",
    phase: item.kind === "race" ? "race" : PHASE[item.phase],
    status: item.blockedBySafety ? "planned" : carried,
    key: item.isHard,
    kind: item.kind,
    blockedBySafety: item.blockedBySafety === true,
  };
}

export function toWebItems(items: CorePlanItem[], previous: PlanItem[] = []): PlanItem[] {
  const prev = new Map(previous.map((i) => [i.id, i]));
  return items.map((i) => toWebItem(i, prev.get(i.id)));
}
