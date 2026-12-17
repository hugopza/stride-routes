import type {
  CheckIn,
  DayAvailability,
  LoadSummary,
  LocalDate,
  PlanChange,
  PlanDiff,
  PlanEvent,
  PlanHistory,
  PlanInput,
  PlanItem,
  PlanPhase,
  PlanVersion,
  Reason,
  ReplanInput,
  ReplanResult,
  RulesConfig,
  RunSessionType,
  TimeWindow,
} from './types';
import { DEFAULT_RULES, RULE_IDS } from './rules';
import { addDays, diffDays, maxDate } from './dates';
import { clone, stableStringify } from './hash';
import { SESSION_LIBRARY, buildRunSession } from './library';
import { evaluateRecovery, sessionDistanceCap, hasFastWork, suspendedBySafety, testReadiness } from './load';
import {
  anchorFor,
  availabilityFor,
  busyOf,
  cleanWindows,
  findSlot,
  generatePlan,
  isHighIntensity,
  lightenLegs,
  planSeason,
  maxFreeMinutes,
  paceContext,
  phaseForDate,
  planId,
  reason,
  restItem,
  runItem,
  sortItems,
  strengthWindows,
  summarize,
} from './training';
import { startingWeeklyM } from './season';
import { fitRolling, startsAnew, withPaces, minEasyM } from './rolling';
import { applyOutcomes, growthHeldUntil } from './outcomes';
import { ENGINE_VERSION } from './version';

/** Notes about one planned week (with its dates in `params`). */
const WEEK_NOTES = new Set(['run_days_short', 'gym_below_min']);
const floor100 = (m: number) => Math.floor(m / 100 + 1e-9) * 100;
const isHardItem = (i: PlanItem) => i.isHard || (i.kind === 'strength' && i.legsLoad === 'heavy');

/**
 * New plan version from the previous one plus events. Point adjustments only:
 * - items dated before `today` are carried over verbatim (the past is never rewritten);
 * - locked future items are preserved verbatim;
 * - unlocked future items are kept unless an event or a safety rule requires a change;
 * - missed volume is never added to later sessions (SAFE-006);
 * - when about a week is left, the horizon is extended to `today + 13` with a new week.
 * Returns the version, a diff (what changed and why) and a validation context.
 */
export function replan(args: ReplanInput, rules: RulesConfig = DEFAULT_RULES): ReplanResult {
  const { previous, events, createdAt } = args;
  const T = rules.training;
  const horizon = Math.max(1, Math.round(args.input.horizonDays ?? T.horizonDays));
  const today = args.today < previous.startDate ? previous.startDate : args.today;
  // The window is extended a whole week at a time: a week planned as a unit keeps its long
  // run, key session and easy days, which adding single days would not.
  const fullEnd = addDays(today, horizon - 1);
  const daysLeft = diffDays(previous.endDate, today) + 1;
  const end = daysLeft >= Math.min(T.extendBelowDays, horizon) && previous.endDate <= fullEnd ? previous.endDate : fullEnd;
  const span = diffDays(end, today) + 1;

  // ── effective input: merge events
  const overrides: Record<LocalDate, DayAvailability> = { ...(args.input.availabilityOverrides ?? {}) };
  const checkIns: CheckIn[] = [...(args.input.checkIns ?? [])];
  const load: LoadSummary = clone(args.input.load);
  const externalHard = new Map<LocalDate, { high: boolean }>();
  const changedAvailability = new Set<LocalDate>();
  for (const ev of events) {
    if (ev.type === 'availability_change') {
      overrides[ev.date] = ev.availability;
      changedAvailability.add(ev.date);
    } else if (ev.type === 'poor_recovery') {
      const ci: CheckIn = ev.checkIn ?? { date: ev.date, fatigue: 5 };
      if (!checkIns.some((c) => c.date === ci.date && stableStringify(c) === stableStringify(ci))) checkIns.push(ci);
    } else if (ev.type === 'extra') {
      const a = ev.activity;
      const high = a.effortKind === 'max_test' || a.kind === 'test';
      const hard = high || a.isHard === true || a.kind === 'quality' || a.kind === 'long';
      if (hard) {
        externalHard.set(ev.date, { high: high || (externalHard.get(ev.date)?.high ?? false) });
        load.lastHardDate = maxDate(load.lastHardDate, ev.date);
      }
      if (a.effortKind === 'max_test') {
        load.lastMaxTestDate = maxDate(load.lastMaxTestDate, ev.date);
        load.lastAllOutDate = maxDate(load.lastAllOutDate, ev.date);
      }
      if (a.legsLoad === 'heavy') load.lastHeavyLegsDate = maxDate(load.lastHeavyLegsDate, ev.date);
      // Only what is known to be a run: a bike ride or an unknown sport never sets the longest run.
      const isRun = a.kind === 'easy' || a.kind === 'long' || a.kind === 'quality' || a.kind === 'test' || a.kind === 'trail';
      if (isRun && !load.runDates.includes(ev.date)) load.runDates = [...load.runDates, ev.date].sort();
      if (isRun && a.distanceM && !load.runByDate[ev.date]) load.runByDate = { ...load.runByDate, [ev.date]: a.distanceM };
      if (isRun && a.distanceM && (load.longestRun30d === null || a.distanceM > load.longestRun30d.distanceM)) {
        load.longestRun30d = { distanceM: a.distanceM, activityId: `extra:${ev.date}`, localDate: ev.date };
      }
    }
  }
  if (load.lastHardDate && !externalHard.has(load.lastHardDate)) externalHard.set(load.lastHardDate, { high: false });
  if (load.lastMaxTestDate) externalHard.set(load.lastMaxTestDate, { high: true });

  const effectiveInput: PlanInput = {
    ...args.input,
    startDate: today,
    createdAt,
    availabilityOverrides: overrides,
    checkIns,
    load,
    lockedItems: [],
    priorItems: [],
    anchor: args.input.anchor ?? previous.summary.anchor ?? null,
  };
  const goal = effectiveInput.goal ?? null;
  const baseWeekly = startingWeeklyM(load, load.unknownGap === true, true, anchorFor(effectiveInput), today);
  const recovery = evaluateRecovery(checkIns, today, rules, { runDates: load.runDates, runStarts: load.runStarts });
  const pc = paceContext(effectiveInput.fitness, load, rules, goal);
  const season = planSeason(effectiveInput, rules, { underWay: true, conservative: load.unknownGap === true, frozen: recovery.freezeProgression });
  const phaseWeekly = season?.peakWeeklyM ?? baseWeekly;
  const ctx = { paces: pc.paces, easyPaceSPerKm: pc.easyPaceSPerKm, rules };
  const usualRunMin = load.last28.runCount > 0 && load.last28.runMinutes > 0 ? load.last28.runMinutes / load.last28.runCount : T.return.sparseStartRunMin;
  const why = new Map<string, Reason[]>();
  const addWhy = (id: string, r: Reason) => why.set(id, [...(why.get(id) ?? []), r]);
  const advisories: Reason[] = [];
  const notes: Reason[] = [];

  const past = previous.items.filter((i) => i.date < today);
  let future: PlanItem[];

  const keptRaw = previous.items.filter((i) => i.date >= today && i.date <= end);
  if (recovery.status === 'stop' || keptRaw.length === 0) {
    const gen = generatePlan(effectiveInput, rules);
    future = gen.items;
    advisories.push(...gen.advisories);
    notes.push(...gen.summary.notes);
    if (recovery.status === 'stop') {
      const holdRule = recovery.hold.ruleId ?? RULE_IDS.redFlagStop;
      for (const i of keptRaw) {
        if (i.kind === 'rest' || i.kind === 'race') continue;
        if (i.locked) {
          // Locks never override a safety hold: the session is kept but shown as suspended.
          future.push({ ...i, blockedBySafety: true });
          addWhy(i.id, reason('locked_suspended', 'Sessió bloquejada suspesa per una suspensió de seguretat.', holdRule));
        } else {
          addWhy(i.id, reason('stop_safety_hold', 'Sessió retirada: suspensió de seguretat activa.', holdRule));
        }
      }
    }
  } else {
    if (recovery.status === 'caution') advisories.push(...recovery.advice, ...recovery.reasons);
    // Locked items keep their identity; everything else is cloned before any edit.
    let work: PlanItem[] = keptRaw.filter((i) => i.kind !== 'rest').map((i) => (i.locked ? i : clone(i)));

    // Notes about weeks still ahead stay: nothing here re-plans those weeks.
    notes.push(...previous.summary.notes.filter((n) => WEEK_NOTES.has(n.key) && String(n.params?.to ?? '') >= today));

    // HEUR-022: runs made very short counting on an earlier one that was then missed. After four
    // weeks without running the first one sets the measure: the season starts again from one of
    // the usual length.
    const firstM = Math.max(minEasyM(0, pc.easyPaceSPerKm, rules) - 100, T.starterWeeklyM / 4);
    for (const i of work.filter((x) => x.kind === 'run').sort((a, b) => a.date.localeCompare(b.date))) {
      if (i.locked || i.sessionType !== 'easy' || (i.distanceM ?? 0) >= firstM || !startsAnew(load, i.date) || !work.some((x) => x.kind === 'run' && x.date > i.date && !changedAvailability.has(x.date) && (x.distanceM ?? 0) >= firstM)) break;
      work = work.filter((x) => x !== i);
      addWhy(i.id, reason('rolling_cap', 'Sortida massa curta per tornar a començar: es comença amb la següent.', RULE_IDS.rebaseline));
    }

    // ── horizon extension
    const prevEnd = previous.endDate < end ? previous.endDate : end;
    const extDays = diffDays(end, prevEnd);
    if (extDays > 0) {
      const gen = generatePlan(
        {
          ...effectiveInput,
          // New days are planned inside their whole week: what is already planned counts as
          // context, so weekly volume, long run and key session keep their rhythm.
          keepUntil: prevEnd,
          lockedItems: work.filter((i) => i.kind !== 'race').map((i) => clone(i)),
          priorItems: previous.items.filter((i) => i.date >= addDays(today, -T.tests.intervalDays) && i.date < today),
        },
        rules,
      );
      for (const i of gen.items) {
        if (i.kind === 'rest' || i.date <= prevEnd) continue;
        work.push(i);
        addWhy(i.id, reason('horizon_extended', 'Setmana nova afegida al pla.', RULE_IDS.pastImmutable));
      }
      notes.push(...gen.summary.notes);
    }

    const itemsOn = (date: LocalDate) => work.filter((i) => i.date === date);
    const remove = (item: PlanItem, r: Reason) => {
      work = work.filter((i) => i !== item);
      addWhy(item.id, r);
    };
    const replace = (item: PlanItem, next: PlanItem, r: Reason) => {
      next.reasons = [...next.reasons, r];
      work = work.map((i) => (i === item ? next : i));
      addWhy(item.id, r);
    };
    /** Easy version of a run, never longer or further than the original. */
    const toEasy = (item: PlanItem, r: Reason, factor = 1, maxM = Infinity, maxMin = Infinity): void => {
      const target = floor100(Math.min((item.distanceM ?? 0) * factor, maxM));
      const type: RunSessionType = item.phase === 'post_race' ? 'recovery' : 'easy';
      const spec =
        target >= T.minRunM
          ? buildRunSession(type, { paces: pc.paces, easyPaceSPerKm: pc.easyPaceSPerKm, targetDistanceM: target, maxMinutes: Math.min(item.durationMin, maxMin), rules })
          : null;
      if (!spec) {
        remove(item, r);
        return;
      }
      const window: TimeWindow | null = item.window ? { startMin: item.window.startMin, endMin: item.window.startMin + spec.estDurationMin } : null;
      const next = runItem(item.date, item.phase, spec, window, item.reasons.filter((x) => x.ruleId !== RULE_IDS.oneQualityPerWeek && x.key !== 'hard_spacing'));
      replace(item, next, r);
    };
    const lighten = (item: PlanItem, r: Reason): void => {
      if (!item.strength || item.legsLoad === 'none' || item.legsLoad === 'light') return;
      const exercises = lightenLegs(item.strength.exercises);
      replace(item, { ...item, legsLoad: 'light', strength: { ...item.strength, legsLoad: 'light', exercises } }, r);
    };

    /** The first of these test distances that fits where `item` is. */
    const testThatFits = (distances: number[], item: PlanItem) => {
      for (const testDistanceM of distances) {
        for (const around of [{}, T.shortWarmup]) {
          const spec = buildRunSession('test', { paces: pc.paces, easyPaceSPerKm: pc.easyPaceSPerKm, maxMinutes: item.durationMin, maxDistanceM: item.distanceM ?? 0, testDistanceM, ...around, rules });
          if (spec) return spec;
        }
      }
      return null;
    };

    // ── events: missed sessions are simply not compensated
    for (const ev of events) {
      if (ev.type === 'missed') {
        notes.push(reason('missed_no_compensation', `Sessió perduda (${ev.date}): no es recupera ni se suma el volum a altres dies.`, RULE_IDS.noCompensation, { itemId: ev.itemId }));
      }
    }

    // ── events: availability changes → refit that day's unlocked items
    for (const date of [...changedAvailability].sort()) {
      if (date < today || date > end) continue;
      const avail = availabilityFor(effectiveInput, date);
      const windows = cleanWindows(avail.windows);
      const gymWins = strengthWindows(avail);
      const r = reason('availability_change', 'Canvi de disponibilitat aquest dia.', RULE_IDS.availability);
      const busy: TimeWindow[] = busyOf(itemsOn(date).filter((i) => i.locked));
      for (const item of itemsOn(date).filter((i) => !i.locked && i.kind === 'run')) {
        const free = Math.floor(maxFreeMinutes(windows, busy));
        if (free >= item.durationMin) {
          const w = findSlot(windows, item.durationMin, busy) as TimeWindow;
          if (stableStringify(w) !== stableStringify(item.window)) replace(item, { ...item, window: w }, r);
          busy.push(w);
          continue;
        }
        if (free < T.minRunMinutes) {
          remove(item, reason('availability_removed', 'Sessió retirada: ja no hi ha temps disponible aquest dia. No es recupera en un altre dia.', RULE_IDS.noCompensation));
          continue;
        }
        const tpl = item.run ? SESSION_LIBRARY[item.run.type] : null;
        let spec = tpl && !tpl.continuous
          ? buildRunSession(tpl.type, { paces: pc.paces, easyPaceSPerKm: pc.easyPaceSPerKm, maxMinutes: free, maxDistanceM: item.distanceM ?? Infinity, rules })
          : null;
        if (!spec) {
          const type: RunSessionType = tpl && tpl.continuous ? tpl.type : 'easy';
          spec = buildRunSession(type, { paces: pc.paces, easyPaceSPerKm: pc.easyPaceSPerKm, targetDistanceM: floor100(item.distanceM ?? 0), maxMinutes: free, rules });
        }
        if (!spec || spec.estDistanceM < T.minRunM) {
          remove(item, reason('availability_removed', 'Sessió retirada: ja no hi ha temps disponible aquest dia. No es recupera en un altre dia.', RULE_IDS.noCompensation));
          continue;
        }
        const w = findSlot(windows, spec.estDurationMin, busy) as TimeWindow;
        replace(item, runItem(item.date, item.phase, spec, w, item.reasons), reason('availability_shortened', 'Sessió escurçada per encaixar en la nova disponibilitat.', RULE_IDS.availability));
        busy.push(w);
      }
      for (const item of itemsOn(date).filter((i) => !i.locked && i.kind === 'strength')) {
        const free = Math.floor(maxFreeMinutes(gymWins, busy) / 5) * 5;
        const duration = Math.min(item.durationMin, free);
        if (duration < T.strength.minMinutes) {
          remove(item, reason('availability_removed_strength', 'Sessió de força retirada: gimnàs tancat o sense temps aquest dia.', RULE_IDS.availability));
          continue;
        }
        const w = findSlot(gymWins, duration, busy) as TimeWindow;
        if (duration !== item.durationMin || stableStringify(w) !== stableStringify(item.window)) {
          const strength = item.strength ? { ...item.strength, estDurationMin: duration } : null;
          replace(item, { ...item, durationMin: duration, window: w, strength }, duration < item.durationMin ? reason('availability_shortened', 'Sessió escurçada per encaixar en la nova disponibilitat.', RULE_IDS.availability) : r);
        }
        busy.push(w);
      }
    }

    // ── safety repair on unlocked future items
    const unlockedRuns = () => work.filter((i) => !i.locked && i.kind === 'run').sort((a, b) => a.date.localeCompare(b.date));

    // SAFE-001: acute pain → no running; no hard sessions while flagged
    if (recovery.noExerciseUntil !== null) {
      for (const i of work.filter((x) => !x.locked && x.date <= (recovery.noExerciseUntil as LocalDate))) {
        remove(i, reason('heat_no_same_day', 'Sessió retirada: cap exercici el mateix dia d’uns símptomes d’esgotament per calor.', RULE_IDS.illnessHold));
      }
    }
    if (recovery.runningSuspended) {
      // Paused, not deleted: the same sessions come back if the return does not need others.
      for (const i of unlockedRuns()) addWhy(i.id, reason('pain_stop', 'Sessió en pausa: córrer queda suspès fins a la revisió del dolor.', RULE_IDS.painNoHard));
    }
    const noHardUntil = maxDate(recovery.qualityPaused ? end : null, recovery.noHardUntil, load.lastMaxTestDate ? addDays(load.lastMaxTestDate, T.tests.recoveryDays) : null);
    if (noHardUntil !== null) {
      for (const i of unlockedRuns()) {
        if (i.date <= noHardUntil && (i.isHard || i.intensity !== 'easy')) {
          const fromTest = recovery.noHardUntil === null || i.date > recovery.noHardUntil;
          toEasy(
            i,
            fromTest
              ? reason('after_max_test', 'Convertida en rodatge suau: recuperació després d’un test màxim.', RULE_IDS.recoveryAfterTest)
              : reason('recovery_no_hard', 'Convertida en rodatge suau i escurçada: recuperació pobra o dolor registrat.', RULE_IDS.painNoHard),
            fromTest ? 0.8 : rules.load.cautionVolumeFactor,
          );
        }
      }
    }
    // SAFE-001 mild pain: the key session waits for a clean answer; the long run is easy running.
    if (recovery.intensityPaused) {
      for (const i of unlockedRuns()) {
        if (i.sessionType === 'test') toEasy(i, reason('test_not_ready', 'Rodatge suau en lloc del test: no ens has dit si la molèstia ha passat.', RULE_IDS.testGate), 0.8);
        else if (i.sessionType === 'long' && hasFastWork(i)) {
          // The long run stays, without its race-pace finish.
          const spec = buildRunSession('long', { paces: pc.paces, easyPaceSPerKm: pc.easyPaceSPerKm, targetDistanceM: floor100(i.distanceM ?? 0), maxMinutes: i.window ? Math.max(i.durationMin, i.window.endMin - i.window.startMin) : i.durationMin, rules });
          const r = reason('mild_pain_easy', 'Tirada llarga tota suau: tens una molèstia lleu.', RULE_IDS.painNoHard);
          if (spec) replace(i, { ...i, run: spec, distanceM: spec.estDistanceM, durationMin: spec.estDurationMin, window: i.window ? { startMin: i.window.startMin, endMin: i.window.startMin + spec.estDurationMin } : null }, r);
          else toEasy(i, r);
        } else if ((i.isHard || hasFastWork(i)) && i.sessionType !== 'long') toEasy(i, reason('mild_pain_easy', 'Convertida en rodatge suau: tens una molèstia lleu. Quan ens diguis que ja no et fa mal, tornen les sessions de ritme.', RULE_IDS.painNoHard));
      }
    }
    // HEUR-022: a week or more without a run. What is already planned is only ever cut, never made longer.
    if (load.unknownGap || (load.daysSinceLastRun ?? 0) >= rules.load.data.gapDays) {
      const soon = unlockedRuns().filter((i) => diffDays(i.date, today) < 7);
      // Never below a run worth doing: otherwise someone coming back would be left without any.
      // Seven days can hold a run more than a week of this plan: that one does not make the others shorter.
      const n = Math.max(1, Math.min(soon.length, previous.summary.runDaysPerWeek));
      const maxM = Math.max(minEasyM(0, pc.easyPaceSPerKm, rules), load.weeklyAvgRunDistanceM / n, T.starterWeeklyM / Math.max(3, n));
      for (const i of soon) {
        if (i.reasons.some((r) => r.key === 'gap_easy')) continue; // already answered: it does not shrink again every day
        if (i.isHard || i.intensity !== 'easy' || (i.distanceM ?? 0) > maxM) toEasy(i, reason('gap_easy', 'Suau i més curta: fa dies que no hi ha cap sortida registrada.', RULE_IDS.rebaseline), 1, maxM);
      }
    }
    if (recovery.maxRunMinutes !== null || recovery.durationFactor < 1) {
      const usual = usualRunMin;
      for (const i of unlockedRuns()) {
        let m = recovery.maxRunMinutes ?? Infinity;
        if (recovery.durationFactor < 1 && recovery.limitsUntil !== null && i.date <= recovery.limitsUntil) m = Math.min(m, Math.max(T.minRunMinutes, Math.floor(usual * recovery.durationFactor)));
        if (i.durationMin > m) toEasy(i, reason('return_short_run', 'Rodatge escurçat: retorn progressiu després de dolor o malaltia.', recovery.maxRunMinutes !== null ? RULE_IDS.painNoHard : RULE_IDS.illnessHold), 1, Infinity, m);
      }
    }
    if (recovery.reduceLegsUntil !== null) {
      for (const i of work.filter((x) => !x.locked && x.kind === 'strength')) {
        if (i.date <= recovery.reduceLegsUntil) lighten(i, reason('legs_light_recovery', 'Cames en versió lleugera: cames carregades o dolor.', RULE_IDS.painNoHard));
      }
    }

    // New paces (a test, a better session) reach what is already planned: same work and distance.
    // Paces only follow the fitness profile, so a day that just goes by changes nothing.
    for (const i of unlockedRuns()) {
      // The only evidence behind the paces may turn out to be something else once its detail arrives.
      const gone = args.input.fitness != null && args.input.fitness.paceRanges.every((p) => p.paceSPerKm === null);
      if (!i.run || i.date < today || (pc.source !== 'fitness' && !gone)) continue;
      const next = withPaces(i.run, pc.paces, gone);
      if (next) replace(i, { ...i, run: next, durationMin: i.durationMin, reasons: i.reasons.filter((r) => r.key !== 'paces_updated') }, reason('paces_updated', gone ? 'Ara no hi ha prou dades per donar-te un ritme: fes-ho per sensacions; la feina i la distància no canvien.' : 'Ritmes actualitzats amb la teva forma d’ara; la feina i la distància no canvien.', RULE_IDS.paceRanges));
    }

    // HEUR-021: the next key session answers to how the last one went, the same day it is known.
    const touched = (before: PlanItem, _after: PlanItem | null, r: Reason) => addWhy(before.id, r);
    work = applyOutcomes(work, { outcomes: args.input.outcomes ?? null, today, weeklyM: baseWeekly, ctx, onChange: touched });

    // SAFE-004: spacing between hard sessions (including logged extras)
    const startMin = (i: PlanItem) => i.window?.startMin ?? 12 * 60;
    for (let guard = 0; guard < 40; guard++) {
      interface H {
        date: LocalDate;
        startMin: number;
        endMin: number;
        high: boolean;
        item: PlanItem | null;
      }
      const hs: H[] = [];
      for (const [date, v] of externalHard) hs.push({ date, startMin: 12 * 60, endMin: 12 * 60, high: v.high, item: null });
      for (const i of work) {
        if (isHardItem(i)) hs.push({ date: i.date, startMin: startMin(i), endMin: startMin(i) + (i.window ? i.durationMin : 0), high: isHighIntensity(i), item: i });
      }
      hs.sort((a, b) => a.date.localeCompare(b.date) || a.startMin - b.startMin);
      let fixed = false;
      for (let x = 0; x < hs.length && !fixed; x++) {
        for (let y = x + 1; y < hs.length && !fixed; y++) {
          const A = hs[x] as H;
          const B = hs[y] as H;
          const dd = diffDays(B.date, A.date);
          if (dd === 0 && !(A.item && B.item)) continue;
          if (dd > 3) break;
          const hours = dd * 24 + (B.startMin - A.endMin) / 60;
          const need = A.high ? T.spacing.minHoursAfterHighIntensity : T.spacing.minHoursBetweenHard;
          if (dd > 1 && hours >= need) continue;
          const r = reason('hard_spacing_repair', 'Convertida en rodatge suau per mantenir la separació entre sessions exigents.', RULE_IDS.noConsecutiveHard);
          const pick = B.item && !B.item.locked && B.item.kind === 'run' ? B.item : A.item && !A.item.locked && A.item.kind === 'run' && A.item.date >= today ? A.item : null;
          if (pick) {
            toEasy(pick, r, 0.9);
            fixed = true;
          }
        }
      }
      if (!fixed) break;
    }

    // The test before the race-specific weeks was not done: one more chance, in place of the next
    // key session and never longer than it.
    if (goal && goal.distanceM >= T.season.blocksFromM && effectiveInput.preferences.allowTests !== false && recovery.status === 'ok') {
      const St = T.season.test;
      const opens = addDays(goal.raceDate, -(St.weekStartsDaysBefore + 6));
      const closes = addDays(goal.raceDate, -(St.retryDays - 6));
      const missed = previous.items.some((i) => i.date >= opens && i.date < today && i.kind === 'run' && (i.sessionType === 'test' || i.reasons.some((r) => r.ruleId === RULE_IDS.testGate)));
      const measured = load.lastMaxTestDate !== null && load.lastMaxTestDate >= addDays(opens, -7);
      // Offered twice and left twice: the weeks that remain are for race-pace work.
      const left = previous.items.filter((i) => i.date >= opens && i.date < today && i.kind === 'run' && i.sessionType === 'test').length;
      const next = unlockedRuns().find((i) => i.isHard && i.sessionType !== 'long' && i.date > today);
      if (missed && left < 2 && !measured && next && next.sessionType !== 'test' && next.date <= closes && !unlockedRuns().some((i) => i.sessionType === 'test') && testReadiness(load, checkIns, next.date, today, rules).ok) {
        const spec = testThatFits([St.distanceM, T.tests.distanceM], next);
        if (spec) replace(next, runItem(next.date, next.phase, spec, next.window ? { startMin: next.window.startMin, endMin: next.window.startMin + spec.estDurationMin } : null, next.reasons.filter((r) => r.ruleId === RULE_IDS.phases)), reason('test_retry', 'Test en lloc de la sessió de ritme: el que tocava no es va fer i ajuda a ajustar els ritmes de les últimes setmanes.', RULE_IDS.testGate));
      }
    }

    // SAFE-009: a max test only for a runner who is ready; the alternative is an easy run.
    for (const i of unlockedRuns()) {
      if (i.sessionType !== 'test') continue;
      const gate = testReadiness(load, checkIns, i.date, today, rules);
      if (!gate.ok) toEasy(i, reason('test_not_ready', `Rodatge suau en lloc del test: ${gate.missing.map((m) => m.text).join('; ')}.`, RULE_IDS.testGate), 0.8);
    }

    // SAFE-005: no test within 48 h after heavy legs; no moderate legs right before a hard run
    const heavyDates = new Set<LocalDate>();
    if (load.lastHeavyLegsDate) heavyDates.add(load.lastHeavyLegsDate);
    for (const i of work) if (i.kind === 'strength' && i.legsLoad === 'heavy') heavyDates.add(i.date);
    const blockDays = Math.ceil(T.strength.keyAfterHeavyLegsHours / 24);
    for (const i of unlockedRuns()) {
      if (i.sessionType !== 'test') continue;
      for (let k = 0; k <= blockDays; k++) {
        if (heavyDates.has(addDays(i.date, -k))) {
          toEasy(i, reason('test_after_heavy_legs', 'Test retirat: massa a prop d’una sessió pesada de cames. Es farà quan toqui descansat.', RULE_IDS.noTestAfterLegs), 0.8);
          break;
        }
      }
    }
    for (const s of work.filter((x) => !x.locked && x.kind === 'strength' && x.legsLoad === 'moderate')) {
      const hardNear = work.some((i) => (i.kind === 'run' || i.kind === 'race') && i.isHard && (i.date === s.date || i.date === addDays(s.date, 1)));
      if (hardNear) lighten(s, reason('legs_light_before_hard', 'Cames en versió lleugera: hi ha una sessió exigent el mateix dia o l’endemà.', RULE_IDS.heavyLegsBeforeHard));
    }

    // SAFE-002: no planned spike vs the projected longest run
    // HEUR-015: one step over the longest COMPLETED run. Only a long run may also count on an
    // earlier long run still ahead; the day that one is cut or missed, this one comes back down.
    const longest = load.longestRun30d?.distanceM ?? 0;
    let aheadM = 0;
    for (const i of work.filter((x) => x.kind === 'run' || x.kind === 'race').sort((a, b) => a.date.localeCompare(b.date))) {
      const cap = sessionDistanceCap((i.sessionType === 'long' ? Math.max(longest, aheadM) : longest) || null, rules);
      if (i.sessionType === 'long' && i.kind === 'run' && i.distanceM !== null) aheadM = Math.max(aheadM, Math.min(i.distanceM, i.locked ? i.distanceM : cap));
      if (i.kind === 'run' && !i.locked && i.distanceM !== null && i.distanceM > cap + rules.validator.distanceToleranceM) {
        const r = reason('spike_cap', 'Distància reduïda: superava en més d’un 10 % la sessió més llarga realment feta en 30 dies. No es compensa el volum perdut.', RULE_IDS.sessionSpike);
        const tpl = i.run ? SESSION_LIBRARY[i.run.type] : null;
        if (tpl && tpl.continuous) {
          const spec = buildRunSession(tpl.type, { paces: pc.paces, easyPaceSPerKm: pc.easyPaceSPerKm, targetDistanceM: floor100(cap), maxMinutes: i.durationMin, minMinutes: T.rolling.splitMinutes, rules });
          if (spec && spec.estDistanceM >= T.minRunM) {
            const w = i.window ? { startMin: i.window.startMin, endMin: i.window.startMin + spec.estDurationMin } : null;
            replace(i, runItem(i.date, i.phase, spec, w, i.reasons), r);
          } else remove(i, r);
        } else {
          const spec = tpl ? buildRunSession(tpl.type, { paces: pc.paces, easyPaceSPerKm: pc.easyPaceSPerKm, maxMinutes: i.durationMin, maxDistanceM: cap, rules }) : null;
          if (spec && tpl) {
            const w = i.window ? { startMin: i.window.startMin, endMin: i.window.startMin + spec.estDurationMin } : null;
            replace(i, runItem(i.date, i.phase, spec, w, i.reasons), r);
          } else {
            toEasy(i, r, 1, cap);
          }
        }
        continue;
      }
    }

    // SAFE-001 / SAFE-008: the race and locked sessions are kept, suspended while the stop lasts.
    const withSafety = (i: PlanItem): PlanItem => {
      const held = suspendedBySafety(recovery, i, usualRunMin);
      if (held === (i.blockedBySafety === true)) return i;
      const { blockedBySafety: _, ...free } = i;
      return held ? { ...i, blockedBySafety: true } : free;
    };
    // Before the cap: what comes back from a pause counts again.
    work = work.map(withSafety);

    // HEUR-018: no seven days in a row above the cap, with what has really been run.
    const underCap = () => {
      if (!recovery.runningSuspended) work = fitRolling(work, { load, past, today, end, weeklyM: baseWeekly, ctx, holdUntil: growthHeldUntil(args.input.outcomes, today, rules), onChange: touched });
    };
    underCap();

    // HEUR-013: a real rest day in every rolling 7 days
    for (let guard = 0; guard < 14; guard++) {
      let violationStart: number | null = null;
      for (let s = 0; s + 6 < span; s++) {
        let hasRest = false;
        for (let k = 0; k < 7; k++) if (itemsOn(addDays(today, s + k)).length === 0) hasRest = true;
        if (!hasRest) {
          violationStart = s;
          break;
        }
      }
      if (violationStart === null) break;
      const value = (date: LocalDate): number => {
        const its = itemsOn(date);
        if (its.some((i) => i.locked || i.kind === 'race')) return Infinity;
        if (its.every((i) => i.kind === 'strength')) return 1;
        if (its.some((i) => i.isHard)) return 4;
        return its.length > 1 ? 3 : 2;
      };
      let best: LocalDate | null = null;
      for (let k = 6; k >= 0; k--) {
        const date = addDays(today, violationStart + k);
        if (value(date) < (best ? value(best) : Infinity)) best = date;
      }
      if (!best) {
        notes.push(reason('no_rest_possible', 'No s’ha pogut garantir un dia de descans: sessions bloquejades cada dia.', RULE_IDS.realRestDay));
        break;
      }
      for (const i of itemsOn(best)) remove(i, reason('rest_restored', 'Sessió retirada per garantir un dia de descans real cada 7 dies.', RULE_IDS.realRestDay));
      // The days taken out were part of what the next weeks are compared with.
      underCap();
    }

    work = work.map(withSafety);

    // ── fill rest days
    future = [...work];
    for (let d = 0; d < span; d++) {
      const date = addDays(today, d);
      if (future.some((i) => i.date === date)) continue;
      const prevRest = keptRaw.find((i) => i.date === date && i.kind === 'rest');
      future.push(
        prevRest ??
          // The block of that day does not change because it is now a rest day.
          restItem(date, previous.items.find((i) => i.date === date)?.phase ?? phaseForDate(date, goal, phaseWeekly, rules), [reason('rest_after_replan', 'Dia de descans després de replanificar: el volum perdut no es recupera.', RULE_IDS.noCompensation)]),
      );
    }
  }

  sortItems(future);
  // A block that has begun does not go back: a week added later may see the taper a day or two longer.
  const order: PlanPhase[] = ['base', 'aerobic_development', 'specific', 'taper', 'post_race'];
  let reached = 0;
  future = future.map((i) => {
    reached = Math.max(reached, order.indexOf(i.phase));
    return order.indexOf(i.phase) < reached ? { ...i, phase: order[reached] as PlanPhase } : i;
  });
  const items = [...past, ...future];
  const runDays = previous.summary.runDaysPerWeek;
  const summary = { ...summarize(future, today, span, goal, baseWeekly, runDays, notes, rules, phaseWeekly), anchor: anchorFor(effectiveInput, load.unknownGap === true, true) };
  const version: PlanVersion = {
    id: planId(previous.version + 1, items, createdAt),
    version: previous.version + 1,
    parentId: previous.id,
    createdAt,
    engineVersion: ENGINE_VERSION,
    rulesVersion: rules.version,
    timezone: previous.timezone,
    startDate: today,
    endDate: end,
    items,
    summary,
    advisories,
    events: clone(events),
    reason: args.reason ?? (events.length ? events.map((e) => e.type).join('+') : 'rolling_update'),
  };
  const diff = diffPlans(previous, version, { fromDate: today, why });
  return {
    version,
    diff,
    effectiveInput,
    validationContext: {
      availability: effectiveInput.availability,
      availabilityOverrides: overrides,
      preferences: effectiveInput.preferences,
      goal,
      load,
      checkIns,
      today,
      previous,
      externalHardDates: [...externalHard.keys()].sort(),
    },
  };
}

/** Weekly totals added up again after sessions were edited by hand. Phases and notes stay. */
export function recountWeeks(plan: PlanVersion, rules: RulesConfig = DEFAULT_RULES): PlanVersion {
  const { weeks } = plan.summary;
  const first = weeks[0];
  const last = weeks[weeks.length - 1];
  if (!first || !last) return plan;
  const span = diffDays(last.endDate, first.startDate) + 1;
  const again = summarize(plan.items, first.startDate, span, null, plan.summary.baseWeeklyDistanceM, plan.summary.runDaysPerWeek, [], rules).weeks;
  return { ...plan, summary: { ...plan.summary, weeks: weeks.map((w, i) => ({ ...w, ...again[i], phase: w.phase })) } };
}

const DIFF_FIELDS: Array<keyof PlanItem> = ['sessionType', 'title', 'durationMin', 'distanceM', 'intensity', 'isHard', 'legsLoad', 'window', 'locked', 'optional', 'run', 'strength', 'blockedBySafety'];

/**
 * What changed between two versions, and why. Rest days are not listed (a removed
 * session implies rest). Only dates on/after `fromDate` (default: `next.startDate`).
 */
export function diffPlans(
  prev: PlanVersion,
  next: PlanVersion,
  opts: { fromDate?: LocalDate; why?: Map<string, Reason[]> } = {},
): PlanDiff {
  const from = opts.fromDate ?? next.startDate;
  const a = new Map(prev.items.filter((i) => i.date >= from && i.kind !== 'rest').map((i) => [i.id, i]));
  const b = new Map(next.items.filter((i) => i.date >= from && i.kind !== 'rest').map((i) => [i.id, i]));
  const changes: PlanChange[] = [];
  const extra = (id: string) => opts.why?.get(id) ?? [];
  const uniq = (rs: Reason[]) => rs.filter((r, i) => rs.findIndex((x) => x.key === r.key) === i);
  for (const [id, before] of a) {
    const after = b.get(id);
    if (!after) {
      // Days that simply fell out of the new horizon are not "removed".
      if (before.date > next.endDate) continue;
      const w = extra(id);
      changes.push({ type: 'removed', date: before.date, itemId: id, before, after: null, fields: [], why: w.length ? uniq(w) : [reason('removed', 'Sessió retirada en replanificar.', RULE_IDS.noCompensation)] });
      continue;
    }
    const fields = DIFF_FIELDS.filter((f) => stableStringify(before[f]) !== stableStringify(after[f])).map(String);
    if (fields.length === 0) continue;
    const beforeKeys = new Set(before.reasons.map((r) => r.key));
    const w = uniq([...extra(id), ...after.reasons.filter((r) => !beforeKeys.has(r.key))]);
    changes.push({ type: 'modified', date: after.date, itemId: id, before, after, fields, why: w.length ? w : [reason('adjusted', 'Sessió ajustada en replanificar.')] });
  }
  for (const [id, after] of b) {
    if (a.has(id)) continue;
    const w = extra(id);
    changes.push({
      type: 'added',
      date: after.date,
      itemId: id,
      before: null,
      after,
      fields: [],
      why: w.length ? uniq(w) : after.date > prev.endDate ? [reason('horizon_extended', 'Setmana nova afegida al pla.')] : after.reasons.slice(0, 2),
    });
  }
  changes.sort((x, y) => x.date.localeCompare(y.date) || x.itemId.localeCompare(y.itemId));
  const key = (i: PlanItem | null) => i !== null && (i.isHard || i.kind === 'race' || i.sessionType === 'test' || i.sessionType === 'long');
  const bigVolume = (c: PlanChange) =>
    c.before?.distanceM && c.after?.distanceM ? Math.abs(c.after.distanceM - c.before.distanceM) / c.before.distanceM > 0.1 : false;
  // PREF-002: changes to quality, long, test, race or volume (> 10 %) need explicit acceptance.
  const important = changes.some((c) => (c.type !== 'added' || c.after!.date <= prev.endDate) && (key(c.before) || key(c.after) || bigVolume(c)));
  const label = { added: 'Afegida', removed: 'Retirada', modified: 'Modificada' } as const;
  const summary = changes.map((c) => `${c.date} · ${label[c.type]}: ${(c.after ?? c.before)?.title ?? c.itemId} — ${c.why.map((r) => r.text).join(' ')}`);
  return { fromVersionId: prev.id, toVersionId: next.id, changes, important, summary };
}

// ───────────────────────────── history / undo ─────────────────────────────

export function createHistory(initial: PlanVersion): PlanHistory {
  return { versions: [initial], currentId: initial.id, undone: [] };
}

/** Append a version and make it current. Versions are never deleted. */
export function appendVersion(history: PlanHistory, version: PlanVersion): PlanHistory {
  if (history.versions.some((v) => v.id === version.id)) return { ...history, currentId: version.id, undone: [] };
  return { versions: [...history.versions, version], currentId: version.id, undone: [] };
}

export function currentVersion(history: PlanHistory): PlanVersion {
  const v = history.versions.find((x) => x.id === history.currentId);
  if (!v) throw new Error(`Plan history is corrupt: current version ${history.currentId} not found`);
  return v;
}

/** Revert to the parent of the current version. No-op on the first version. Nothing is deleted. */
export function undo(history: PlanHistory): PlanHistory {
  const cur = currentVersion(history);
  if (cur.parentId === null || !history.versions.some((v) => v.id === cur.parentId)) return history;
  return { versions: history.versions, currentId: cur.parentId, undone: [...history.undone, cur.id] };
}

/** Re-apply the most recently undone version. */
export function redo(history: PlanHistory): PlanHistory {
  const id = history.undone[history.undone.length - 1];
  if (id === undefined) return history;
  return { versions: history.versions, currentId: id, undone: history.undone.slice(0, -1) };
}

export type { PlanEvent };
