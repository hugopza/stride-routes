/**
 * Engine adapter. The UI ONLY talks to the engines through this module.
 *
 * Plan generation, replanning, validation, predictions, load and recovery are
 * all delegated to `@stride/core` (v0.5.0). Type mapping lives in
 * `core-mapping.ts`; this file orchestrates core calls for the web flows.
 *
 * Web-only logic kept here (core has no equivalent):
 * - Race Center split tables and the GPS-overdistance watch pace.
 * - Weekly volume series for the chart (null = "sense dades", never 0).
 * - "Més suau" and "Moure" adaptations: core `replan` has no soften/swap event,
 *   so they are built from core primitives (`buildRunSession`) and then checked
 *   by core `validatePlan` / `diffPlans` like every other preview.
 * - Detecting missed/extra events from logged activities, and regenerating the
 *   future after a safety restriction is lifted (see integration notes: core
 *   `replan` keeps the all-rest days of a hold).
 */
import { CORRECTED_PAIN, carriedBasis, painBasis, planNeedsCorrection } from "./plan-pain";
import {
  DEFAULT_RULES,
  ENGINE_VERSION as CORE_ENGINE_VERSION,
  HALF_MARATHON_M as CORE_HALF_MARATHON_M,
  RULES_VERSION as CORE_RULES_VERSION,
  SAME_PLAN_VERSIONS,
  addDays as coreAddDays,
  buildRunSession,
  computeLoad,
  createPredictionSnapshot,
  diffPlans,
  evaluateRecovery,
  generatePlan,
  hashString,
  metricCoverage,
  predict,
  replan,
  riegel as coreRiegel,
  stableStringify,
  easyWeekBackOver,
  withoutPainSetAside,
  validatePlan,
  weekdayOf as coreWeekdayOf,
  type CheckIn as CoreCheckIn,
  type ClassifiedActivity,
  type DayAvailability as CoreDayAvailability,
  type FitnessProfile,
  type LoadSummary,
  type LocalDate,
  type MetricCoverage,
  type PaceZone,
  type PlanDiff,
  type PlanEvent,
  type PlanInput,
  type PlanItem as CorePlanItem,
  type PlanPhase,
  type PlanVersion as CorePlanVersion,
  type Prediction as CorePrediction,
  type PredictionInput,
  type Range,
  type Reason,
  type RecoveryStatus,
  type ValidationContext,
  type ValidationResult,
  type Violation,
  assessSessions,
  evaluateWorkBlocks,
  planSeason,
  racePaceInfo,
  recentEasyPace,
  workingPaceRange,
  recountWeeks,
  testReadiness,
  type SeasonPlan,
  type SessionOutcome,
  type WorkBlocksResult,
} from "@stride/core";
import type {
  Activity,
  Availability,
  CheckIn,
  ISODate,
  NewPlanVersion,
  PlanVersion,
  Preferences,
  PredictionSnapshot,
  Race,
} from "./types";
import { addDays, diffDays, weekStart } from "./time";
import {
  DEFAULT_TZ,
  classifyWebActivities,
  toCoreCheckIns,
  toRaceGoal,
  toTrainingPreferences,
  toWeeklyAvailability,
  toWebItems,
} from "./core-mapping";

export { CORE_ENGINE_VERSION, CORE_RULES_VERSION };
export const ENGINE_VERSION = `web-adapter-0.5.0+core-${CORE_ENGINE_VERSION}`;

/** Web-only parameters (Race Center). Everything else comes from core `DEFAULT_RULES`. */
export const RULES = {
  version: `web-0.5.0+rules-${CORE_RULES_VERSION}`,
  riegelExponent: DEFAULT_RULES.prediction.riegelK,
  negativeSplitDelta: 0.01,
  gpsOverDistancePct: 0.01,
  /** "Més suau": share of the original distance kept (never longer, SAFE-006). */
  softenFactor: 0.7,
  /** Missed sessions are only detected this many days back. */
  missedLookbackDays: 7,
  /** A prediction snapshot is stored at least this often even without material change. */
  snapshotMaxAgeDays: 7,
} as const;

export const HALF_MARATHON_M = CORE_HALF_MARATHON_M;

export function riegel(distanceM: number, timeSec: number, targetM: number, exponent: number = RULES.riegelExponent): number {
  return coreRiegel(timeSec, distanceM, targetM, exponent);
}

/* ------------------------------------------------------------------ */
/* Engine state (classification, load, recovery, fitness, prediction)  */
/* ------------------------------------------------------------------ */

export interface EngineInputs {
  today: ISODate;
  nowIso: string;
  timezone?: string;
  race: Race | null;
  availability: Availability;
  preferences: Preferences;
  activities: Activity[];
  checkins: CheckIn[];
}

export interface EngineState {
  today: ISODate;
  timezone: string;
  classified: ClassifiedActivity[];
  fitness: FitnessProfile;
  load: LoadSummary;
  checkIns: CoreCheckIn[];
  recovery: RecoveryStatus;
  /** Compact description of the active safety restrictions ("ok" when none). */
  safetyKey: string;
  prediction: CorePrediction | null;
  predictionInput: PredictionInput | null;
  inputs: EngineInputs;
}

/** Active restrictions, as stable flags. Used to know when the plan must be rebuilt. */
export function safetyFlags(r: RecoveryStatus): string[] {
  const f: string[] = [];
  if (r.hold.active) f.push(`hold:${r.hold.kind}`);
  if (r.runningSuspended) f.push("running_suspended");
  if (r.noExerciseUntil) f.push(`no_exercise<=${r.noExerciseUntil}`);
  if (r.qualityPaused) f.push("quality_paused");
  if (r.intensityPaused) f.push("intensity_paused");
  if (r.raceHoldUntil) f.push(`race_hold<=${r.raceHoldUntil}`);
  if (r.maxRunMinutes != null) f.push(`max_run=${r.maxRunMinutes}`);
  if (r.durationFactor < 1) f.push(`duration=${r.durationFactor}`);
  if (r.noHardUntil) f.push(`no_hard<=${r.noHardUntil}`);
  if (r.reduceLegsUntil) f.push(`legs_light<=${r.reduceLegsUntil}`);
  if (r.evaluationRecommended) f.push("evaluation");
  return f;
}

export function safetyKeyOf(r: RecoveryStatus): string {
  const f = safetyFlags(r);
  return f.length ? f.join("|") : "ok";
}

/** Restrictions that take sessions away or soften them; lifting one brings the future back. */
const REMOVING = ["hold:", "running_suspended", "no_exercise", "max_run", "duration=", "quality_paused", "intensity_paused"];

/** True when `prevKey` had a session-removing restriction that `nextKey` no longer has. */
export function restrictionLifted(prevKey: string | null, nextKey: string): boolean {
  if (!prevKey || prevKey === "ok") return false;
  const prev = prevKey.split("|");
  const next = nextKey === "ok" ? [] : nextKey.split("|");
  return REMOVING.some((p) => prev.some((f) => f.startsWith(p)) && !next.some((f) => f.startsWith(p)));
}

export function computeEngineState(inp: EngineInputs): EngineState {
  const tz = inp.timezone ?? DEFAULT_TZ;
  const { classified, fitness } = classifyWebActivities(inp.activities, inp.checkins, { asOf: inp.today, timezone: tz, nowIso: inp.nowIso, targetDistanceM: inp.race?.distanceM ?? null });
  const load = computeLoad(classified, inp.today);
  const checkIns = withoutPainSetAside(toCoreCheckIns(inp.checkins), inp.today);
  const recovery = evaluateRecovery(checkIns, inp.today, DEFAULT_RULES, { runDates: load.runDates, runStarts: load.runStarts });
  let prediction: CorePrediction | null = null;
  let predictionInput: PredictionInput | null = null;
  if (inp.race) {
    predictionInput = {
      efforts: classified,
      targetDistanceM: inp.race.distanceM,
      asOf: inp.today,
      goalTimeS: inp.race.goalTimeSec,
      raceDate: inp.race.startLocal.slice(0, 10),
      load,
      safetyHoldActive: recovery.hold.active,
    };
    prediction = predict(predictionInput);
  }
  return {
    today: inp.today,
    timezone: tz,
    classified,
    fitness,
    load,
    checkIns,
    recovery,
    safetyKey: safetyKeyOf(recovery),
    prediction,
    predictionInput,
    inputs: inp,
  };
}

/* ------------------------------------------------------------------ */
/* Plan input / lineage helpers                                        */
/* ------------------------------------------------------------------ */

/** Versions from `active` back to the root, following core parent ids. */
export function lineage(active: PlanVersion, history: PlanVersion[]): PlanVersion[] {
  const byCoreId = new Map(history.filter((v) => v.core).map((v) => [v.core!.id, v]));
  const out: PlanVersion[] = [];
  let cur: PlanVersion | undefined = active;
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    out.push(cur);
    seen.add(cur.id);
    const parentId: string | null | undefined = cur.core?.parentId;
    cur = parentId ? byCoreId.get(parentId) : undefined;
  }
  return out;
}

/** User availability changes ("no puc") still ahead, collected from the active lineage. */
export function pendingAvailabilityOverrides(active: PlanVersion | null, history: PlanVersion[], today: ISODate): Record<LocalDate, CoreDayAvailability> {
  const out: Record<LocalDate, CoreDayAvailability> = {};
  if (!active) return out;
  for (const v of [...lineage(active, history)].reverse()) {
    for (const e of v.core?.events ?? []) if (e.type === "availability_change" && e.date >= today) out[e.date] = e.availability;
  }
  return out;
}

/** How the hard sessions of `plan` went (HEUR-021), with the work blocks when the run has its detail. */
export function sessionOutcomes(state: EngineState, plan: CorePlanVersion | null | undefined): SessionOutcome[] {
  if (!plan) return [];
  const blocks: Record<string, WorkBlocksResult | null> = {};
  const details = new Map(state.inputs.activities.filter((a) => a.detail).map((a) => [a.id, a.detail!]));
  for (const a of state.classified) {
    const detail = details.get(a.id);
    const item = detail && plan.items.find((i) => i.kind === "run" && i.run && i.date === a.localDate);
    if (detail && item?.run) blocks[a.id] = evaluateWorkBlocks(item.run, detail);
  }
  return assessSessions({ items: plan.items.filter((i) => i.date <= state.today), activities: state.classified, checkIns: state.checkIns, asOf: state.today, blocks });
}

export function buildPlanInput(
  state: EngineState,
  opts: { startDate?: ISODate; createdAt: string; overrides?: Record<LocalDate, CoreDayAvailability>; /** Plan being changed: what came of its sessions, and the start of its season. */ plan?: CorePlanVersion | null },
): PlanInput {
  const i = state.inputs;
  return {
    startDate: opts.startDate ?? state.today,
    createdAt: opts.createdAt,
    timezone: state.timezone,
    goal: toRaceGoal(i.race),
    availability: toWeeklyAvailability(i.availability),
    availabilityOverrides: opts.overrides ?? {},
    preferences: toTrainingPreferences(i.preferences),
    load: state.load,
    fitness: state.fitness,
    checkIns: state.checkIns,
    outcomes: sessionOutcomes(state, opts.plan),
    anchor: opts.plan?.summary.anchor ?? null,
  };
}

function validationContextFor(state: EngineState, input: PlanInput, previous: CorePlanVersion | null): ValidationContext {
  return {
    availability: input.availability,
    availabilityOverrides: input.availabilityOverrides,
    preferences: input.preferences,
    goal: input.goal,
    load: input.load,
    checkIns: input.checkIns,
    today: state.today,
    previous,
  };
}

/** Same id scheme as core `planId` (not exported by core). */
function versionId(version: number, items: CorePlanItem[], createdAt: string): string {
  return `plan_v${version}_${hashString(stableStringify({ items, createdAt, version }))}`;
}

const reason = (key: string, text: string, ruleId?: string): Reason => (ruleId ? { key, text, ruleId } : { key, text });

function restCoreItem(date: LocalDate, phase: PlanPhase, reasons: Reason[]): CorePlanItem {
  return {
    id: `${date}:rest`,
    date,
    weekday: coreWeekdayOf(date),
    kind: "rest",
    sessionType: "rest",
    title: "Descans",
    durationMin: 0,
    distanceM: null,
    intensity: "rest",
    isHard: false,
    legsLoad: "none",
    window: null,
    run: null,
    strength: null,
    phase,
    reasons,
    locked: false,
    optional: false,
  };
}

const sortCore = (items: CorePlanItem[]) => {
  const order = { race: 0, run: 1, strength: 2, rest: 3 } as const;
  return items.sort((a, b) => a.date.localeCompare(b.date) || order[a.kind] - order[b.kind]);
};

/** Child version of `prev` holding `items` (used by web-built versions: soften, move, rebuild after hold). */
function childVersion(prev: CorePlanVersion, base: CorePlanVersion, items: CorePlanItem[], events: PlanEvent[], why: string, createdAt: string): CorePlanVersion {
  const version = prev.version + 1;
  const sorted = sortCore(items);
  return {
    ...base,
    id: versionId(version, sorted, createdAt),
    version,
    parentId: prev.id,
    createdAt,
    items: sorted,
    events,
    reason: why,
  };
}

/* ------------------------------------------------------------------ */
/* Plan lifecycle                                                      */
/* ------------------------------------------------------------------ */

export interface PlanUpdate {
  next: NewPlanVersion;
  diff: PlanDiff | null;
  validation: ValidationResult;
}

/** Initial plan from current inputs. */
export function createInitialPlan(state: EngineState, createdAt: string, why = "Pla inicial"): PlanUpdate {
  const input = buildPlanInput(state, { createdAt });
  const core: CorePlanVersion = { ...generatePlan(input), painBasis: painBasis(state.checkIns, state.today) };
  return {
    next: { core, items: toWebItems(core.items), reason: why, source: "auto", safetyKey: state.safetyKey },
    diff: null,
    validation: validatePlan(core, validationContextFor(state, input, null)),
  };
}

function isRunActivity(a: ClassifiedActivity) {
  return a.sport === "run" || a.sport === "trail_run";
}

/**
 * The plan as it was before a short pause: nothing else has changed it since, so once all is well
 * the same sessions come back instead of new ones. null = it has to be built again.
 */
function beforePause(active: PlanVersion, history: PlanVersion[], today: ISODate): CorePlanVersion | null {
  const prev = active.core as CorePlanVersion;
  for (const v of lineage(active, history)) {
    if (!v.core || diffDays(v.core.startDate, today) > 7) return null;
    if (v.safetyKey === "ok") return v.core.endDate < today ? null : { ...v.core, id: prev.id, version: prev.version, events: [], items: [...prev.items.filter((i) => i.date < today), ...v.core.items.filter((i) => i.date >= today)] };
    if (v.source === "user") return null;
  }
  return null;
}

/** Missed planned runs (past, not done, nothing logged that day) and unplanned logged activities. */
export function detectEvents(state: EngineState, active: PlanVersion, history: PlanVersion[]): PlanEvent[] {
  const core = active.core;
  if (!core) return [];
  const recorded = new Set<string>();
  for (const v of history) {
    for (const e of v.core?.events ?? []) {
      if (e.type === "missed") recorded.add(`missed:${e.itemId}`);
      if (e.type === "extra") recorded.add(`extra:${e.date}:${e.activity.kind}`);
    }
  }
  const today = state.today;
  const from = addDays(today, -RULES.missedLookbackDays);
  const runDates = new Set(state.classified.filter((a) => isRunActivity(a) && a.localDate).map((a) => a.localDate as string));
  const webStatus = new Map(active.items.map((i) => [i.id, i.status]));
  const events: PlanEvent[] = [];
  for (const i of core.items) {
    if (i.kind !== "run" || i.blockedBySafety || i.date >= today || i.date < from || i.date < core.startDate) continue;
    const st = webStatus.get(i.id);
    if (st === "done" || st === "missed" || runDates.has(i.date) || recorded.has(`missed:${i.id}`)) continue;
    events.push({ type: "missed", date: i.date, itemId: i.id, note: "Sense activitat registrada" });
  }
  for (const a of state.classified) {
    const d = a.localDate;
    if (!d || d > today || d < core.startDate || d < from) continue;
    const isStrength = a.sport === "strength";
    const planned = core.items.some((i) => i.date === d && (isStrength ? i.kind === "strength" : i.kind === "run" || i.kind === "race"));
    const kind = a.classification.kind;
    if (planned || recorded.has(`extra:${d}:${kind}`)) continue;
    recorded.add(`extra:${d}:${kind}`);
    events.push({
      type: "extra",
      date: d,
      activity: {
        kind,
        distanceM: a.distanceM,
        durationMin: a.movingTimeS != null ? Math.round(a.movingTimeS / 60) : null,
        isHard: a.classification.isHard,
        effortKind: a.classification.effortKind,
        legsLoad: a.legsLoad,
      },
      note: "Activitat registrada fora del pla",
    });
  }
  return events.sort((a, b) => a.date.localeCompare(b.date));
}

function autoReason(events: PlanEvent[], safetyChanged: boolean, rolled: boolean, testOff: boolean): string {
  const parts: string[] = [];
  if (safetyChanged) parts.push("Estat de seguretat actualitzat");
  if (testOff) parts.push("Test ajornat");
  if (events.some((e) => e.type === "missed")) parts.push("Sessió no feta (no es recupera)");
  if (events.some((e) => e.type === "extra")) parts.push("Activitat fora del pla");
  if (!parts.length && rolled) parts.push("Actualització diària del pla");
  return parts.join(" · ") || "Actualització del pla";
}

/**
 * Bring the active plan up to date: rolling window, safety changes, missed and
 * extra events. Safety-driven changes are applied without asking (safety wins).
 * Returns null when nothing needs to change.
 */
export function refreshPlan(state: EngineState, active: PlanVersion | null, history: PlanVersion[], createdAt: string): PlanUpdate | null {
  if (!active || !active.core) {
    return createInitialPlan(state, createdAt, active ? "Pla regenerat amb el motor @stride/core" : "Pla inicial");
  }
  const prev = active.core;
  const today = state.today;
  const events = detectEvents(state, active, history);
  const safetyChanged = state.safetyKey !== active.safetyKey;
  const rolled = prev.startDate < today;
  // A plan made with older rules is rebuilt once. If the runner undoes it, it stays undone.
  if (prev.engineVersion !== CORE_ENGINE_VERSION && !SAME_PLAN_VERSIONS.includes(prev.engineVersion) && !history.some((v) => v.core?.engineVersion === CORE_ENGINE_VERSION)) {
    return rebuildPlan(state, active, history, createdAt, "Pla refet amb les regles noves", events);
  }
  const pains = painBasis(state.checkIns, today);
  // With a pause beginning or ending, the steps below come first; this one waits for the next load.
  if (!safetyChanged && planNeedsCorrection(active, history, state.inputs.checkins, pains, today)) {
    const fixed = rebuildPlan(state, active, history, createdAt, CORRECTED_PAIN, events);
    return { ...fixed, next: { ...fixed.next, source: "auto" } };
  }
  // SAFE-009: a planned test is not left standing until tomorrow once the runner is not ready for it.
  const testOff = prev.items.some(
    (i) => i.sessionType === "test" && i.date >= today && !i.locked && !i.blockedBySafety && !testReadiness(state.load, state.checkIns, i.date, today).ok,
  );
  // A run logged today already says something about the next days: the plan answers the same day,
  // and a new version is kept only when something really changes.
  const ranToday = state.classified.some((a) => isRunActivity(a) && a.localDate === today);
  const onlyToday = !rolled && !safetyChanged && !testOff && events.length === 0;
  if (onlyToday && !ranToday) return null;

  const overrides = pendingAvailabilityOverrides(active, history, today);
  const input = buildPlanInput(state, { createdAt, overrides, plan: prev });
  const why = onlyToday ? "Pla ajustat a com ha anat la sessió d'avui" : autoReason(events, safetyChanged, rolled, testOff);
  let core: CorePlanVersion;
  let ctx: ValidationContext;
  const lifted = state.recovery.status !== "stop" && restrictionLifted(active.safetyKey, state.safetyKey);
  // The first day back from the heat is only easier than it was: the rest of the plan is the same.
  const same = state.safetyKey === "ok" || state.recovery.reasons.some((x) => x.key === "heat.return");
  const before = lifted && same ? beforePause(active, history, today) : null;
  // The easy week after a short break is over: the next ones are not planned from it.
  if (!lifted && state.recovery.status === "ok" && easyWeekBackOver(input, prev.startDate)) return rebuildPlan(state, active, history, createdAt, "Tornes al volum d'abans dels dies sense córrer", events);
  if (lifted && !before) {
    // Core `replan` never re-adds sessions to days it emptied for safety: rebuild the future.
    const gen = generatePlan({ ...input, priorItems: prev.items.filter((i) => i.date < today && i.date >= addDays(today, -7)) });
    const past = prev.items.filter((i) => i.date < today);
    core = childVersion(prev, gen, [...past, ...gen.items], events, why, createdAt);
    // Not validated against `prev`: core SAFE-006 would read resuming after a hold as
    // "compensation" (see docs/reviews/integration-notes.md). The past is copied verbatim.
    ctx = validationContextFor(state, input, null);
  } else {
    const r = replan({ previous: before ?? prev, events, input, today, createdAt, reason: why });
    core = r.version;
    ctx = r.validationContext;
    if (onlyToday) {
      // What was planned for today stays as it was: it is already done.
      core = { ...core, items: [...core.items.filter((i) => i.date < today), ...prev.items.filter((i) => i.date === today), ...core.items.filter((i) => i.date > today)] };
      if (diffPlans(prev, core, { fromDate: today }).changes.length === 0) return null;
    }
  }
  const basis = lifted && !before ? pains : carriedBasis((before ?? prev).painBasis, pains);
  if (basis) core = { ...core, painBasis: basis };
  const items = toWebItems(core.items, active.items);
  const missedIds = new Set(events.flatMap((e) => (e.type === "missed" ? [e.itemId] : [])));
  for (const i of items) if (missedIds.has(i.id)) i.status = "missed";
  return {
    next: { core, items, reason: why, source: "auto", safetyKey: state.safetyKey },
    diff: diffPlans(prev, core, { fromDate: today }),
    validation: validatePlan(core, ctx),
  };
}

/**
 * Rebuild today/future from current inputs (settings, race or goal changed).
 * Past days are carried verbatim, and so is today once a run is logged: what was done is
 * not replanned. The result is a child version, so it can be undone.
 */
export function rebuildPlan(state: EngineState, active: PlanVersion | null, history: PlanVersion[], createdAt: string, why: string, events: PlanEvent[] = []): PlanUpdate {
  if (!active?.core) {
    const init = createInitialPlan(state, createdAt, why);
    return { ...init, next: { ...init.next, source: "user" } };
  }
  const prev = active.core;
  const today = state.today;
  const done = new Set(active.items.filter((i) => i.date === today && i.status === "done").map((i) => i.id));
  const kept = prev.items.filter((i) => i.date === today && i.kind !== "rest" && done.has(i.id));
  const ranToday = !state.recovery.hold.active && prev.items.some((i) => i.date === today) && (kept.some((i) => i.kind === "run") || state.classified.some((a) => isRunActivity(a) && a.localDate === today));
  const startDate = ranToday ? addDays(today, 1) : today;
  const input = buildPlanInput(state, { startDate, createdAt, overrides: pendingAvailabilityOverrides(active, history, today), plan: prev });
  const gen = generatePlan({ ...input, priorItems: prev.items.filter((i) => i.date < startDate && i.date >= addDays(startDate, -7)) });
  // What was marked as done today stays, even when a pause or the new plan would leave the day empty.
  const future = startDate > today || kept.length === 0 ? gen.items : [...kept, ...gen.items.filter((i) => i.date > today || (i.kind !== "rest" && !kept.some((k) => k.kind === i.kind)))];
  const core = childVersion(prev, { ...gen, startDate: today, painBasis: painBasis(state.checkIns, today) }, [...prev.items.filter((i) => i.date < startDate), ...future], events, why, createdAt);
  const items = toWebItems(core.items, active.items);
  const missed = new Set(events.flatMap((e) => (e.type === "missed" ? [e.itemId] : [])));
  for (const i of items) if (missed.has(i.id)) i.status = "missed";
  return {
    next: { core, items, reason: why, source: "user", safetyKey: state.safetyKey },
    diff: diffPlans(prev, core, { fromDate: today }),
    // A rebuild is not a replan: SAFE-006 (no compensation) vs `prev` does not apply. Past copied verbatim.
    validation: validatePlan(core, validationContextFor(state, input, null)),
  };
}

/** Outline up to race day (HEUR-016): the goal, its checkpoints and its limits. Never a prediction. */
export function seasonOutline(state: EngineState, plan: CorePlanVersion | null = null): SeasonPlan | null {
  return planSeason(buildPlanInput(state, { createdAt: state.inputs.nowIso, plan }), DEFAULT_RULES, {
    underWay: plan?.summary.anchor != null && plan.summary.anchor.setOn < state.today,
    frozen: state.recovery.freezeProgression,
  });
}

/** True when what the runner says about an activity changes what the plan is built on. */
export function planBasisChanged(before: EngineState, after: EngineState): boolean {
  const key = (s: EngineState) => stableStringify({ paces: s.fitness.paceRanges, hard: s.load.lastHardDate, test: s.load.lastMaxTestDate });
  return key(before) !== key(after);
}

/** Diff of the active version against its parent (what the last change did), from `today`. */
export function lastChange(active: PlanVersion | null, history: PlanVersion[], today: ISODate): PlanDiff | null {
  const parentId = active?.core?.parentId;
  if (!active?.core || !parentId) return null;
  const parent = history.find((v) => v.core?.id === parentId);
  return parent?.core ? diffPlans(parent.core, active.core, { fromDate: today }) : null;
}

/* ------------------------------------------------------------------ */
/* User adaptations: preview → validate → apply                       */
/* ------------------------------------------------------------------ */

export type Adaptation =
  | { type: "cant_do"; itemId: string }
  | { type: "soften"; itemId: string }
  | { type: "move"; itemId: string; toDate: ISODate };

export interface AdaptationPreview {
  action: Adaptation;
  next: NewPlanVersion;
  diff: PlanDiff;
  validation: ValidationResult;
  /** Errors introduced by this change (pre-existing ones are not blamed on it). Block apply. */
  issues: Violation[];
  warnings: Violation[];
  /** Items the validator marks as blocked by safety (can never be accepted as is). */
  blockedBySafety: string[];
  reason: string;
}

const vKey = (v: Violation) => `${v.ruleId}|${v.date}|${v.message}`;

function paceContextOf(state: EngineState): { easyPaceSPerKm: number; paces: Partial<Record<PaceZone, Range | null>> } {
  // Mirrors core `paceContext` (not exported).
  const paces: Partial<Record<PaceZone, Range | null>> = {};
  for (const pr of state.fitness.paceRanges) paces[pr.zone] = pr.paceSPerKm;
  const race = toRaceGoal(state.inputs.race);
  const goal = race ? workingPaceRange(racePaceInfo(race, state.fitness.thresholdPaceSPerKm, race.raceDate)) : null;
  if (goal) paces.goal = goal;
  if (paces.easy) return { easyPaceSPerKm: (paces.easy.min + paces.easy.max) / 2, paces };
  const recent = recentEasyPace(state.load);
  if (recent != null) return { easyPaceSPerKm: recent, paces: {} };
  return { easyPaceSPerKm: DEFAULT_RULES.training.fallbackEasyPaceSPerKm, paces: {} };
}

const floor100 = (m: number) => Math.floor(m / 100 + 1e-9) * 100;

function dayAvailability(input: PlanInput, date: LocalDate): CoreDayAvailability {
  return input.availabilityOverrides?.[date] ?? input.availability[coreWeekdayOf(date)];
}

export function previewAdaptation(
  state: EngineState,
  active: PlanVersion,
  history: PlanVersion[],
  action: Adaptation,
  createdAt: string,
): AdaptationPreview | null {
  const prev = active.core;
  if (!prev) return null;
  const today = state.today;
  const target = prev.items.find((i) => i.id === action.itemId);
  if (!target || target.date < today || target.kind === "rest" || target.kind === "race") return null;
  const input = buildPlanInput(state, { createdAt, overrides: pendingAvailabilityOverrides(active, history, today), plan: prev });
  const why = new Map<string, Reason[]>();
  let core: CorePlanVersion;
  let ctx: ValidationContext;
  let label: string;

  if (action.type === "cant_do") {
    label = `No puc: ${target.title} (${target.date})`;
    const day = dayAvailability(input, target.date);
    const availability: CoreDayAvailability = target.kind === "strength" ? { ...day, gymOpen: false } : { windows: [], gymOpen: false };
    const events: PlanEvent[] = [
      { type: "missed", date: target.date, itemId: target.id, note: "L'usuari no pot fer la sessió" },
      { type: "availability_change", date: target.date, availability, note: "No puc" },
    ];
    const r = replan({ previous: prev, events, input, today, createdAt, reason: label });
    core = r.version;
    ctx = r.validationContext;
  } else {
    // Base: the plan as core would keep it today (no events), then a point edit.
    const base = replan({ previous: prev, events: [], input, today, createdAt, reason: "base" });
    ctx = base.validationContext;
    const items = base.version.items.map((i) => structuredClone(i));
    const idx = items.findIndex((i) => i.id === target.id);
    if (idx < 0) return null;
    const cur = items[idx];
    if (action.type === "soften") {
      if (cur.kind !== "run" || !cur.run) return null;
      label = `Més suau: ${cur.title} (${cur.date})`;
      const pc = paceContextOf(state);
      const spec = buildRunSession(cur.phase === "post_race" ? "recovery" : "easy", {
        paces: pc.paces,
        easyPaceSPerKm: pc.easyPaceSPerKm,
        targetDistanceM: floor100((cur.distanceM ?? 0) * RULES.softenFactor),
        maxMinutes: cur.durationMin,
        rules: DEFAULT_RULES,
      });
      const r = reason("user_soften", "Feta més suau a petició teva: rodatge suau i més curt. El volum no es recupera.", "PREF-002");
      if (!spec || spec.estDistanceM < DEFAULT_RULES.training.minRunM) {
        items.splice(idx, 1);
        if (!items.some((i) => i.date === cur.date)) items.push(restCoreItem(cur.date, cur.phase, [r]));
      } else {
        items[idx] = {
          ...cur,
          sessionType: spec.type,
          title: cur.phase === "post_race" ? "Recuperació" : "Rodatge suau",
          durationMin: spec.estDurationMin,
          distanceM: spec.estDistanceM,
          intensity: "easy",
          isHard: false,
          run: spec,
          window: cur.window ? { startMin: cur.window.startMin, endMin: cur.window.startMin + spec.estDurationMin } : null,
          reasons: [...cur.reasons.filter((x) => x.ruleId !== "HEUR-011" && x.key !== "hard_spacing"), r],
        };
      }
      why.set(cur.id, [r]);
    } else {
      const toDate = action.toDate;
      if (toDate < today || toDate === cur.date) return null;
      label = `Moure ${cur.title}: ${cur.date} → ${toDate}`;
      const r = reason("user_move", "Moguda a petició teva.", "PREF-002");
      const fromDate = cur.date;
      const moving = items.filter((i) => i.date === fromDate && i.kind !== "rest" && !i.locked);
      const swapping = items.filter((i) => i.date === toDate && i.kind !== "rest" && !i.locked);
      if (items.some((i) => (i.date === toDate || i.date === fromDate) && (i.locked || i.kind === "race"))) return null;
      const relocate = (i: CorePlanItem, date: LocalDate): CorePlanItem => {
        const win = dayAvailability(input, date).windows[0] ?? null;
        return {
          ...i,
          id: `${date}:${i.kind}`,
          date,
          weekday: coreWeekdayOf(date),
          window: i.window && win ? { startMin: win.startMin, endMin: win.startMin + i.durationMin } : i.window,
          reasons: [...i.reasons, r],
        };
      };
      const rest = items.filter((i) => i.date !== fromDate && i.date !== toDate);
      const moved = [...moving.map((i) => relocate(i, toDate)), ...swapping.map((i) => relocate(i, fromDate))];
      for (const d of [fromDate, toDate]) {
        if (!moved.some((i) => i.date === d)) {
          const phase = items.find((i) => i.date === d)?.phase ?? cur.phase;
          moved.push(restCoreItem(d, phase, [reason("user_move_rest", "Dia lliure després de moure la sessió.", "PREF-002")]));
        }
      }
      items.splice(0, items.length, ...rest, ...moved);
      for (const i of moved) why.set(i.id, [r]);
      for (const i of [...moving, ...swapping]) why.set(i.id, [r]);
    }
    core = recountWeeks(childVersion(prev, base.version, items, [], label, createdAt));
  }

  const diff = diffPlans(prev, core, { fromDate: today, why });
  const validation = validatePlan(core, ctx);
  const baseline = new Set(validatePlan(prev, { ...ctx, previous: null }).errors.map(vKey));
  const issues = validation.errors.filter((v) => !baseline.has(vKey(v)));
  return {
    action,
    next: { core, items: toWebItems(core.items, active.items), reason: label, source: "user", safetyKey: state.safetyKey },
    diff,
    validation,
    issues,
    warnings: validation.warnings,
    blockedBySafety: validation.blockedBySafety,
    reason: label,
  };
}

/* ------------------------------------------------------------------ */
/* Predictions (immutable snapshots)                                   */
/* ------------------------------------------------------------------ */

function materialKey(p: CorePrediction): string {
  const primary = p.contributions.find((c) => c.primary)?.activityId ?? null;
  return stableStringify({
    status: p.status,
    expected: p.expectedTimeS != null ? Math.round(p.expectedTimeS) : null,
    range: p.range ? [Math.round(p.range.fastS), Math.round(p.range.slowS)] : null,
    level: p.confidence.level,
    primary,
    onHold: p.onHold,
    target: p.targetDistanceM,
  });
}

function basisOf(p: CorePrediction): string {
  if (p.status !== "ok") return p.insufficiency[0]?.text ?? "Dades insuficients";
  const src = p.contributions.find((c) => c.primary);
  return src
    ? `Riegel k=${p.exponent} · font: ${(src.distanceM / 1000).toFixed(1)} km (${src.effortKind}), ${src.localDate}`
    : `Riegel k=${p.exponent}`;
}

/**
 * New immutable snapshot when the prediction changed materially or the last one
 * is older than `RULES.snapshotMaxAgeDays`. Returns null otherwise.
 */
export function snapshotIfChanged(state: EngineState, last: PredictionSnapshot | undefined, createdAt: string): PredictionSnapshot | null {
  const p = state.prediction;
  const input = state.predictionInput;
  if (!p || !input) return null;
  const lastCore = last?.core?.prediction;
  const changed = !lastCore || materialKey(lastCore as CorePrediction) !== materialKey(p);
  const stale = !last || coreAddDays(last.createdAt.slice(0, 10), RULES.snapshotMaxAgeDays) <= state.today;
  if (!changed && !stale) return null;
  const snap = createPredictionSnapshot(p, input, { createdAt, reason: !last ? "Primera estimació" : changed ? "Canvi en les dades" : "Revisió periòdica" });
  return toWebSnapshot(snap);
}

export function toWebSnapshot(snap: ReturnType<typeof createPredictionSnapshot>): PredictionSnapshot {
  const p = snap.prediction;
  const ok = p.status === "ok" && p.expectedTimeS != null && p.range != null;
  return {
    id: snap.id,
    createdAt: snap.createdAt,
    distanceM: p.targetDistanceM,
    status: ok ? "ok" : "insufficient",
    estimateSec: ok ? Math.round(p.expectedTimeS as number) : null,
    lowSec: ok ? Math.round(p.range!.fastS) : null,
    highSec: ok ? Math.round(p.range!.slowS) : null,
    confidence: p.confidence.level,
    basis: basisOf(p as CorePrediction),
    engineVersion: snap.engineVersion,
    inputHash: snap.inputHash,
    core: snap,
  };
}

/* ------------------------------------------------------------------ */
/* Performance aggregates (display)                                    */
/* ------------------------------------------------------------------ */

export interface WeekVolume {
  weekStart: ISODate;
  /** null = no running recorded that week ("sense dades"). A week without records is never 0. */
  distanceKm: number | null;
  runs: number;
}

export function weeklyVolume(activities: Activity[], today: ISODate, weeks = 8): WeekVolume[] {
  const runs = activities.filter((a) => a.sport === "run" && a.distanceM != null);
  const current = weekStart(today);
  const out: WeekVolume[] = [];
  for (let i = weeks - 1; i >= 0; i--) {
    const ws = addDays(current, -7 * i);
    const we = addDays(ws, 6);
    const inWeek = runs.filter((a) => {
      const d = a.startLocal.slice(0, 10);
      return d >= ws && d <= we;
    });
    const total = inWeek.reduce((s, a) => s + (a.distanceM as number), 0);
    out.push({ weekStart: ws, distanceKm: inWeek.length ? Math.round(total / 100) / 10 : null, runs: inWeek.length });
  }
  return out;
}

/** Running distance logged this ISO week; null when nothing is logged (unknown ≠ 0). */
export function weekDoneDistanceM(activities: Activity[], today: ISODate): number | null {
  const ws = weekStart(today);
  const we = addDays(ws, 6);
  const runs = activities.filter((a) => a.sport === "run" && a.distanceM != null && a.startLocal.slice(0, 10) >= ws && a.startLocal.slice(0, 10) <= we);
  return runs.length ? runs.reduce((s, a) => s + (a.distanceM as number), 0) : null;
}

export function longestRun(activities: Activity[]): Activity | null {
  return (
    activities
      .filter((a) => a.sport === "run" && a.distanceM != null)
      .sort((a, b) => (b.distanceM as number) - (a.distanceM as number))[0] ?? null
  );
}

export interface CoverageRow {
  key: "rpe7" | "rpe28" | "hr28" | "checkins";
  coverage: MetricCoverage;
}

/** SAFE-007 data coverage per metric, each with its own denominator (core `MetricCoverage`). */
export function coverageRows(state: EngineState): CoverageRow[] {
  const from = addDays(state.today, -27);
  const runs28 = state.classified.filter((a) => (a.sport === "run" || a.sport === "trail_run") && a.localDate && a.localDate >= from && a.localDate <= state.today);
  const withHr = runs28.filter((a) => a.avgHrBpm != null).length;
  return [
    { key: "rpe7", coverage: state.load.sessionRpe.detail7 },
    { key: "rpe28", coverage: state.load.sessionRpe.detail28 },
    { key: "hr28", coverage: metricCoverage(withHr, runs28.length, "curses") },
    { key: "checkins", coverage: state.recovery.checkInCoverage },
  ];
}

/* ------------------------------------------------------------------ */
/* Race Center (web-only: core has no split/GPS helpers)               */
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

