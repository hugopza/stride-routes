import type { Comeback,
  CheckIn,
  ClassifiedActivity,
  InactivityPeriod,
  MetricCoverage,
  RedFlagSymptom,
  LoadAlert,
  LoadSummary,
  IsoInstant,
  LocalDate,
  PainEpisode,
  PlanItem,
  Reason,
  RecoveryStatus,
  RulesConfig,
  TestReadiness,
  WindowLoad,
} from './types';
import { DEFAULT_RULES, RULE_IDS } from './rules';
import { addDays, diffDays, maxDate } from './dates';
import { formatDistance, rpeMid, rpeMin } from './units';

const isRun = (a: ClassifiedActivity) => a.sport === 'run' || a.sport === 'trail_run';
const minutesOf = (a: ClassifiedActivity): number | null => {
  const t = a.movingTimeS ?? a.elapsedTimeS;
  return t === null ? null : t / 60;
};
const badGps = (a: ClassifiedActivity) => a.flags.some((f) => f.code === 'implausible_pace');

function windowLoad(acts: ClassifiedActivity[], days: number): WindowLoad {
  let runDistanceM = 0;
  let runMinutes = 0;
  let totalMinutes = 0;
  let runCount = 0;
  const active = new Set<string>();
  for (const a of acts) {
    const m = minutesOf(a);
    if (m !== null) totalMinutes += m;
    if (a.localDate) active.add(a.localDate);
    if (isRun(a)) {
      runCount++;
      // An impossible pace means a wrong distance: the time counts, the kilometres do not.
      if (a.distanceM !== null && !badGps(a)) runDistanceM += a.distanceM;
      if (m !== null) runMinutes += m;
    }
  }
  return { days, runDistanceM, runMinutes, totalMinutes, runCount, sessionCount: acts.length, activeDays: active.size };
}

/** SAFE-007: coverage of one metric with its own denominator and an honest label. */
export function metricCoverage(have: number, total: number, unit: string, rules: RulesConfig = DEFAULT_RULES): MetricCoverage {
  const ratio = total > 0 ? have / total : null;
  const status: MetricCoverage['status'] =
    ratio === null ? 'none' : ratio < rules.load.data.minCoverage ? 'insufficient' : ratio < 1 ? 'partial' : 'complete';
  const label =
    status === 'none'
      ? `sense dades (0 ${unit})`
      : status === 'insufficient'
        ? `dades insuficients: ${have}/${total} ${unit}`
        : status === 'partial'
          ? `parcial: ${have}/${total} ${unit}`
          : `complet: ${have}/${total} ${unit}`;
  return { have, total, ratio, status, label };
}

/**
 * HEUR-015 planning ceiling for a single run: longest COMPLETED run of the reference
 * window × (1 + stepPct %). Planned runs never raise the reference. With no completed
 * run there is no baseline (`null`, never 0): a conservative starter distance is used.
 */
export function sessionDistanceCap(longestCompletedM: number | null | undefined, rules: RulesConfig = DEFAULT_RULES): number {
  if (longestCompletedM === null || longestCompletedM === undefined || longestCompletedM <= 0) return rules.load.starterMaxSessionM;
  return longestCompletedM * (1 + rules.training.longRun.stepPct / 100);
}

/**
 * SAFE-002: alert when a session exceeds the longest COMPLETED run of the last 30 days
 * by more than the threshold (strict `>`). Planned sessions never count as exposure.
 * Bands are labelled by distance change, not by inferred severity:
 * level 1 = (threshold, band0], level 2 = (band0, band1], level 3 = > band1.
 * An alert, not a prohibition and not a planning cap. No baseline → informational note.
 * `opts.projectedRefM`: longest earlier PLANNED run, shown only as an "if completed" note.
 */
export function checkSessionSpike(
  plannedDistanceM: number,
  load: Pick<LoadSummary, 'longestRun30d'> & { asOf?: LocalDate },
  rules: RulesConfig = DEFAULT_RULES,
  opts: { projectedRefM?: number | null; breakSince?: LocalDate | null } = {},
): LoadAlert | null {
  const cfg = rules.load.sessionSpike;
  const longest = load.longestRun30d?.distanceM ?? null;
  if (longest === null || longest <= 0) {
    return {
      code: 'no_recent_data',
      severity: 'info',
      ruleId: RULE_IDS.sessionSpike,
      heuristic: true,
      text: `Sense cap cursa completada en ${cfg.windowDays} dies: no hi ha referència recent. Comença amb una sessió curta i prudent.`,
      params: { plannedDistanceM, longestM: null },
    };
  }
  const overPct = (plannedDistanceM / longest - 1) * 100;
  if (overPct <= cfg.thresholdPct + 1e-9) return null;
  const level: 1 | 2 | 3 = overPct > cfg.bandUpperPct[1] + 1e-9 ? 3 : overPct > cfg.bandUpperPct[0] + 1e-9 ? 2 : 1;
  const band =
    level === 3 ? `>+${cfg.bandUpperPct[1]} %` : level === 2 ? `+${cfg.bandUpperPct[0]}–${cfg.bandUpperPct[1]} %` : `+${cfg.thresholdPct}–${cfg.bandUpperPct[0]} %`;
  const refDate = load.longestRun30d?.localDate ?? null;
  const stale =
    refDate !== null &&
    ((opts.breakSince !== null && opts.breakSince !== undefined && refDate < opts.breakSince) ||
      (load.asOf !== undefined && diffDays(load.asOf, refDate) > cfg.staleRefDays));
  const projected = opts.projectedRefM ?? null;
  const projectedPct = projected !== null && projected > longest ? Number(((plannedDistanceM / projected - 1) * 100).toFixed(1)) : null;
  return {
    code: 'session_distance_spike',
    severity: 'warning',
    ruleId: RULE_IDS.sessionSpike,
    heuristic: true,
    level,
    text:
      `Sessió de ${formatDistance(plannedDistanceM)}: ${band} respecte a la teva cursa completada més llarga dels últims ${cfg.windowDays} dies (${formatDistance(longest)}, +${overPct.toFixed(1)} %). ` +
      'En una cohort gran de corredors, les sessions molt més llargues que la més llarga dels 30 dies anteriors es van associar amb més lesions per sobrecàrrega. És un avís, no una prohibició, i no s’aplica igual a tothom.' +
      (projectedPct !== null ? ` Si completes abans les curses planificades, seria ${projectedPct >= 0 ? '+' : ''}${projectedPct} % respecte a la més llarga d’aquestes.` : '') +
      (stale ? ' La cursa de referència no és recent o és anterior a una aturada.' : ''),
    params: { plannedDistanceM, longestM: longest, overPct: Number(overPct.toFixed(1)), level, band, stale: stale ? 1 : 0, projectedRefM: projected, projectedPct },
  };
}

/**
 * Load summary as of a local date (inclusive). Windows are calendar days in the
 * user's timezone, so DST changes do not shift them. Activities after `asOf` are ignored.
 * Descriptive trends only: no acute:chronic ratio and no injury-risk claim (SAFE-003).
 */
/**
 * A run without distance is not a day of zero metres: for the seven-day cap alone it counts as its
 * minutes at the runner's own recent pace. Totals and averages keep it as unknown.
 */
function withUnknownDistance(runs: ClassifiedActivity[], known: Record<LocalDate, number>, sPerM: number | null): Record<LocalDate, number> {
  if (sPerM === null) return known;
  const out = { ...known };
  for (const a of runs) {
    const t = a.movingTimeS ?? a.elapsedTimeS;
    if (a.distanceM === null && t !== null) out[a.localDate as string] = (out[a.localDate as string] ?? 0) + Math.round(t / sPerM);
  }
  return out;
}

/**
 * SAFE-002 ahead of time: longest completed run that will still be inside the window on `date`.
 * A long run from before a break counts today and not two weeks from now.
 */
export function longestStillCounting(load: Pick<LoadSummary, 'longestRun30d' | 'runByDate'>, date: LocalDate, rules: RulesConfig = DEFAULT_RULES): number | null {
  const longest = load.longestRun30d;
  if (!longest) return null;
  const from = addDays(date, -(rules.load.sessionSpike.windowDays - 1));
  if (longest.localDate >= from) return longest.distanceM;
  const m = Math.max(0, ...Object.entries(load.runByDate).filter(([d]) => d >= from && d < date).map(([, x]) => x));
  return m > 0 ? Math.min(m, longest.distanceM) : null;
}

/** Running distance a plan asked for, by day, from its first day on. */
export interface PlannedDistance {
  from: LocalDate;
  byDate: Record<LocalDate, number>;
}

export function plannedDistance(items: PlanItem[]): PlannedDistance | null {
  const byDate: Record<LocalDate, number> = {};
  let from: LocalDate | null = null;
  for (const i of items) {
    if (from === null || i.date < from) from = i.date;
    if ((i.kind === 'run' || i.kind === 'race') && i.blockedBySafety !== true) byDate[i.date] = (byDate[i.date] ?? 0) + (i.distanceM ?? 0);
  }
  return from === null ? null : { from, byDate };
}

/**
 * HEUR-022: the last break of a week or more without a run, with the level before it and the one
 * reached since. The empty days belong to the break: they say nothing about the weeks run since.
 */
function comebackOf(runs: ClassifiedActivity[], asOf: LocalDate, rules: RulesConfig, credited: (from: LocalDate, to: LocalDate, doneM: number) => number): Comeback | null {
  const R = rules.training.return;
  const byDate = new Map<LocalDate, number>();
  for (const a of runs) byDate.set(a.localDate as string, (byDate.get(a.localDate as string) ?? 0) + (a.distanceM as number));
  const dates = [...byDate.keys()].sort();
  const weekM = (end: LocalDate) => Array.from({ length: 7 }, (_, k) => byDate.get(addDays(end, -k)) ?? 0).reduce((a, m) => a + m, 0);
  const mean2 = (xs: number[]) => {
    const top = xs.slice().sort((a, b) => b - a).slice(0, 2);
    return top.length > 0 ? top.reduce((a, m) => a + m, 0) / top.length : 0;
  };
  for (let i = dates.length - 1; i >= 0; i--) {
    const lastBefore = dates[i] as LocalDate;
    if (diffDays(asOf, lastBefore) > R.lookbackDays) return null;
    const firstAfter = dates[i + 1] ?? null;
    const off = firstAfter ? diffDays(firstAfter, lastBefore) - 1 : diffDays(asOf, lastBefore);
    if (off < R.disruptionDays) continue;
    const beforeWeeklyM = mean2([0, 1, 2, 3].map((w) => weekM(addDays(lastBefore, -7 * w))));
    if (firstAfter === null) return { lastBefore, firstAfter, beforeWeeklyM, sinceWeeklyM: 0 };
    const known = Math.min(4, Math.ceil((diffDays(asOf, firstAfter) + 1) / 7));
    const weeks = Array.from({ length: known }, (_, w) => {
      const end = addDays(asOf, -7 * w);
      return credited(addDays(end, -6), end, Array.from({ length: 7 }, (_, k) => addDays(end, -k)).filter((d) => d >= firstAfter).reduce((a, d) => a + (byDate.get(d) ?? 0), 0));
    });
    // The same guard as without a break: one big week among small ones is not a level, unless it is one of the last two.
    const level = Math.max((weeks.reduce((a, m) => a + m, 0) / known) * rules.training.startMeanFactor, weeks[0] ?? 0, weeks[1] ?? 0);
    return { lastBefore, firstAfter, beforeWeeklyM, sinceWeeklyM: Math.min(level, Math.max(...weeks), mean2(weeks) * (1 + rules.training.weeklyGrowthTargetPct)) };
  }
  return null;
}

export function computeLoad(
  activities: ClassifiedActivity[],
  asOf: LocalDate,
  rules: RulesConfig = DEFAULT_RULES,
  /** User confirmations: a day without activities is `noData`, never rest, unless confirmed here. */
  opts: { confirmedRestDays?: LocalDate[]; confirmedInactivity?: InactivityPeriod[]; /** What was planned: running more than that is real load, but it does not set a higher level for the next weeks by itself. */ planned?: PlannedDistance | null } = {},
): LoadSummary {
  const dated = activities.filter((a) => a.localDate !== null && a.localDate <= asOf);
  const inWindow = (days: number) => {
    const from = addDays(asOf, -(days - 1));
    return dated.filter((a) => (a.localDate as string) >= from);
  };
  const w7 = inWindow(7);
  const w28 = inWindow(28);

  // Longest run reference: runs only (walks, hikes, rides excluded), bad GPS excluded.
  const longestIn = (days: number) => {
    let best: LoadSummary['longestRun30d'] = null;
    for (const a of inWindow(days)) {
      if (isRun(a) && !badGps(a) && a.distanceM !== null && (best === null || a.distanceM > best.distanceM || (a.distanceM === best.distanceM && (a.localDate as string) > best.localDate))) {
        best = { distanceM: a.distanceM, activityId: a.id, localDate: a.localDate as LocalDate };
      }
    }
    return best;
  };
  const longestRun30d = longestIn(rules.load.sessionSpike.windowDays);

  const longestTrained = inWindow(42).reduce<number | null>((m, a) => (isRun(a) && !badGps(a) && !a.isOfficialRace && a.distanceM !== null ? Math.max(m ?? 0, a.distanceM) : m), null);
  const plannedIn = (from: LocalDate, to: LocalDate) => Object.entries(opts.planned?.byDate ?? {}).filter(([d]) => d >= from && d <= to);
  /** A week above its plan counts as the week planned. Keeping it up for four weeks does raise the level. */
  const credited = (from: LocalDate, to: LocalDate, doneM: number) => (opts.planned && from >= opts.planned.from ? Math.min(doneM, plannedIn(from, to).reduce((s, [, m]) => s + m, 0)) : doneM);
  // Usual week and usual long run: the two highest of the last four rolling weeks.
  const weekly: Array<{ totalM: number; longestM: number; doneM: number }> = [0, 1, 2, 3].map((w) => {
    const to = addDays(asOf, -7 * w);
    const from = addDays(to, -6);
    const ds = dated.filter((a) => isRun(a) && !badGps(a) && a.distanceM !== null && (a.localDate as string) >= from && (a.localDate as string) <= to);
    // A race is not training volume: it counts as much as the longest training run around it.
    const trained = longestTrained ?? Infinity;
    const volume = (a: ClassifiedActivity) => (a.isOfficialRace ? Math.min(a.distanceM as number, trained) : (a.distanceM as number));
    const longest = ds.length > 0 ? Math.max(...ds.map((a) => a.distanceM as number)) : 0;
    const asked = opts.planned && from >= opts.planned.from ? Math.max(0, ...plannedIn(from, to).map(([, m]) => m)) : Infinity;
    const doneM = ds.reduce((s, a) => s + volume(a), 0);
    return { totalM: credited(from, to, doneM), longestM: Math.min(longest, asked), doneM };
  });
  const top2 = (xs: number[]) => xs.slice().sort((a, b) => b - a).slice(0, 2).reduce((s, x) => s + x, 0) / 2;
  const peakOf = (xs: number[]) => Math.min(Math.max(...xs), top2(xs) * (1 + rules.training.weeklyGrowthTargetPct));
  const usualLong = top2(weekly.map((w) => w.longestM));
  // One big week among small ones is not a level: the start stays near the mean of the known weeks.
  const firstRun = dated.filter((a) => isRun(a)).reduce<LocalDate | null>((m, a) => (m === null || (a.localDate as string) < m ? (a.localDate as string) : m), null);
  const knownWeeks = firstRun === null ? 4 : Math.min(4, Math.max(1, Math.ceil((diffDays(asOf, firstRun) + 1) / 7)));
  const startCap = (weekly.reduce((s, w) => s + w.totalM, 0) / knownWeeks) * rules.training.startMeanFactor;

  const srpe = (acts: ClassifiedActivity[]) => {
    let load: number | null = null;
    let withRpe = 0;
    for (const a of acts) {
      const m = minutesOf(a);
      const rpe = rpeMid(a.rpe);
      if (m !== null && rpe !== null) {
        load = (load ?? 0) + m * rpe;
        withRpe++;
      }
    }
    const detail = metricCoverage(withRpe, acts.length, 'sessions', rules);
    // Below minimum coverage the metric is null (insufficient); the partial sum is kept apart and labelled.
    const usable = detail.status === 'partial' || detail.status === 'complete';
    return { load: usable ? load : null, partial: load, coverage: detail.ratio, detail };
  };
  const s7 = srpe(w7);
  const s28 = srpe(w28);

  const hardDates = (acts: ClassifiedActivity[]) =>
    new Set(acts.filter((a) => a.classification.isHard).map((a) => a.localDate as string));
  const isLegs = (a: ClassifiedActivity) =>
    a.classification.kind === 'strength' && (a.muscleGroups.includes('legs') || (a.legsLoad !== null && a.legsLoad !== 'none'));
  const isHeavyLegs = (a: ClassifiedActivity) => a.classification.kind === 'strength' && a.legsLoad === 'heavy';

  const last7 = windowLoad(w7, 7);
  const last28 = windowLoad(w28, 28);
  const daysWithoutActivity7 = 7 - last7.activeDays;
  const activeDates = new Set(dated.map((a) => a.localDate as string));
  const confirmed = (d: LocalDate) =>
    (opts.confirmedRestDays ?? []).includes(d) || (opts.confirmedInactivity ?? []).some((p) => d >= p.from && d <= p.to);
  let restDays7 = 0;
  for (let i = 0; i < 7; i++) {
    const d = addDays(asOf, -i);
    if (!activeDates.has(d) && confirmed(d)) restDays7++;
  }
  const noDataDays7 = daysWithoutActivity7 - restDays7;
  // trailing run of unconfirmed days without any data
  let trailingNoData = 0;
  if (dated.length > 0) {
    for (let d = asOf; !activeDates.has(d) && !confirmed(d) && trailingNoData < 400; d = addDays(d, -1)) trailingNoData++;
  }
  // Cycling or gym every day says nothing about running: the runner is asked all the same.
  let trailingNoRun = 0;
  if (dated.some(isRun)) {
    const ran = new Set(dated.filter(isRun).map((a) => a.localDate as string));
    for (let d = asOf; !ran.has(d) && !confirmed(d) && trailingNoRun < 400; d = addDays(d, -1)) trailingNoRun++;
  }
  const gapDays = Math.max(trailingNoData, trailingNoRun);
  const unknownGap = gapDays >= rules.load.data.gapDays;

  let paceDist = 0;
  let paceTime = 0;
  /** Every run, to turn minutes into metres; the two pairs below say what pace to run at. */
  let allDist = 0;
  let allTime = 0;
  let easyDist = 0;
  let easyTime = 0;
  for (const a of w28) {
    const t = a.movingTimeS ?? a.elapsedTimeS;
    if (isRun(a) && a.distanceM !== null && t !== null && !badGps(a)) {
      allDist += a.distanceM;
      allTime += t;
      if (a.classification.mixedPace) continue;
      paceDist += a.distanceM;
      paceTime += t;
      if ((a.classification.kind === 'easy' || a.classification.kind === 'long')) {
        easyDist += a.distanceM;
        easyTime += t;
      }
    }
  }

  let weeksWithRuns8 = 0;
  for (let w = 0; w < 8; w++) {
    const to = addDays(asOf, -7 * w);
    const from = addDays(to, -6);
    if (dated.some((a) => isRun(a) && (a.localDate as string) >= from && (a.localDate as string) <= to)) weeksWithRuns8++;
  }
  const runs = dated.filter(isRun);
  const lastRunDate = maxDate(...runs.map((a) => a.localDate));
  const comeback = comebackOf(dated.filter((a) => isRun(a) && !badGps(a) && a.distanceM !== null), asOf, rules, credited);
  const runByDate: Record<LocalDate, number> = {};
  for (const a of runs) if (a.distanceM !== null && !badGps(a)) runByDate[a.localDate as string] = (runByDate[a.localDate as string] ?? 0) + a.distanceM;

  const runStarts: Record<LocalDate, IsoInstant[]> = {};
  for (const d of new Set(runs.map((a) => a.localDate as string))) {
    const that = runs.filter((a) => a.localDate === d);
    // A run written down with its day only is placed at noon: its hour is not known.
    if (that.every((a) => a.startInstant !== null && a.hourUnknown !== true)) runStarts[d] = that.map((a) => a.startInstant as IsoInstant);
  }

  const dataNotes: Reason[] = [];
  const note = (key: string, text: string, params?: Reason['params']) =>
    dataNotes.push(params ? { key, text, ruleId: RULE_IDS.missingData, params } : { key, text, ruleId: RULE_IDS.missingData });
  if (w28.length === 0) {
    note('no_data_28d', 'Sense activitats registrades en 28 dies: no es pot saber si hi ha hagut descans o falten dades.');
  } else {
    const first = dated.reduce((m, a) => ((a.localDate as string) < m ? (a.localDate as string) : m), asOf);
    if (diffDays(asOf, first) < 27) {
      note('partial_history', 'Historial de menys de 28 dies: les mitjanes setmanals poden infraestimar el volum real.');
    }
  }
  if (unknownGap) {
    note('gap', `${gapDays} dies sense ${trailingNoData === gapDays ? 'dades' : 'cap cursa registrada'}: no corries o falten dades? El buit s’indica, no s’omple ni es considera descans.`, { days: gapDays });
  }
  const noDur = w28.filter((a) => minutesOf(a) === null).length;
  if (noDur > 0) note('missing_duration', `${noDur} sessió/ns sense durada: no compten en minuts ni en càrrega sRPE.`, { count: noDur });
  if (s28.coverage !== null && s28.coverage < 1) {
    const withRpe = Math.round(s28.coverage * w28.length);
    note(
      'rpe_coverage',
      s28.coverage < rules.load.data.minCoverage
        ? `Càrrega sRPE amb dades insuficients: només ${withRpe}/${w28.length} sessions tenen RPE (l’RPE desconegut no s’assumeix).`
        : `Càrrega sRPE calculada amb ${withRpe}/${w28.length} sessions amb RPE (l’RPE desconegut no s’assumeix).`,
      { coverage: s28.coverage },
    );
  }
  note('rest_not_confirmed', 'Els dies sense activitat registrada no es consideren descans confirmat.');

  // One week far above its plan does not raise the level through the mean either; four of them do.
  const meanM = Math.max((last28.runDistanceM - weekly.reduce((s, w) => s + w.doneM - w.totalM, 0)) / 4, Math.min(last28.runDistanceM / 4, ...weekly.map((w) => w.doneM)));
  const alerts: LoadAlert[] = [];
  if (w28.length === 0) {
    alerts.push({ code: 'no_recent_data', severity: 'info', ruleId: RULE_IDS.sessionSpike, heuristic: true, text: 'Sense dades recents: el pla comença amb volum prudent.' });
  }

  const dates = (acts: ClassifiedActivity[]) => acts.map((a) => a.localDate);
  const allOut = (a: ClassifiedActivity) =>
    a.classification.effortKind === 'max_test' || (a.stoppedEarly && a.classification.isHard) || (rpeMin(a.rpe) ?? 0) >= rules.training.tests.gate.allOutRpeMin;
  return {
    asOf,
    last7,
    last28,
    weeklyAvgRunDistanceM: last28.runDistanceM / 4,
    usualWeeklyRunDistanceM: Math.max(meanM, Math.min(startCap, top2(weekly.map((w) => w.totalM)))),
    usualLongRunM: usualLong > 0 ? usualLong : null,
    peakWeeklyRunDistanceM: Math.max(meanM, Math.min(Math.max(startCap, weekly[0]?.totalM ?? 0, weekly[1]?.totalM ?? 0), peakOf(weekly.map((w) => w.totalM)))),
    bestWeeklyRunDistanceM: Math.max(meanM, peakOf(weekly.map((w) => w.totalM))),
    comeback,
    peakLongRunM: usualLong > 0 ? peakOf(weekly.map((w) => w.longestM)) : null,
    longestRun30d,
    longestRun42dM: longestIn(42)?.distanceM ?? null,
    weeksWithRuns8,
    lastRunDate,
    runDates: [...new Set(runs.map((a) => a.localDate as string))].sort(),
    runStarts,
    runByDate: withUnknownDistance(runs, runByDate, easyDist > 0 ? easyTime / easyDist : allDist > 0 ? allTime / allDist : null),
    lastAllOutDate: maxDate(...dates(runs.filter(allOut))),
    sessionRpe: {
      load7: s7.load,
      load28: s28.load,
      coverage7: s7.coverage,
      coverage28: s28.coverage,
      partial7: s7.partial,
      partial28: s28.partial,
      detail7: s7.detail,
      detail28: s28.detail,
    },
    hardDays7: hardDates(w7).size,
    hardDays28: hardDates(w28).size,
    daysWithoutActivity7,
    restDays7,
    noDataDays7,
    unknownGap,
    daysSinceLastRun: lastRunDate === null ? null : diffDays(asOf, lastRunDate),
    legStrengthSessions7: w7.filter(isLegs).length,
    legStrengthSessions28: w28.filter(isLegs).length,
    strengthSessions7: w7.filter((a) => a.classification.kind === 'strength').length,
    lastHardDate: maxDate(...dates(dated.filter((a) => a.classification.isHard))),
    lastMaxTestDate: maxDate(...dates(dated.filter((a) => a.classification.effortKind === 'max_test'))),
    lastHeavyLegsDate: maxDate(...dates(dated.filter(isHeavyLegs))),
    avgRunPaceSPerKm28: paceDist > 0 ? paceTime / (paceDist / 1000) : null,
    easyRunPaceSPerKm28: easyDist > 0 ? easyTime / (easyDist / 1000) : null,
    dataNotes,
    alerts,
    rulesVersion: rules.version,
  };
}

const SYMPTOM_TEXT: Record<string, string> = {
  chest_pain: 'dolor o pressió al pit',
  dizziness: 'mareig marcat',
  fainting: 'desmai o quasi desmai',
  unusual_breathlessness: 'ofec que no cedeix amb el repòs',
  palpitations: 'palpitacions',
  confusion: 'confusió o desorientació',
  seizure: 'convulsions',
  collapse: 'col·lapse',
};
/** SAFE-008 Branch E: heat stroke and hyponatremia cannot be told apart → no fluid advice. */
const FLUID_SENSITIVE: RedFlagSymptom[] = ['confusion', 'collapse', 'seizure', 'fainting'];

interface PainView {
  bySite: Map<string, CheckIn[]>;
  /** Reports that meet Tier S and still count. */
  stops: CheckIn[];
  recheck: CheckIn | undefined;
  sev: (c: CheckIn) => number;
  tierS: (c: CheckIn) => boolean;
  unknownOnly: (c: CheckIn) => boolean;
  /** First "it is gone" for a site later than a date. */
  resolved: (site: string, after: LocalDate, minDays?: number) => CheckIn | undefined;
  /** Got worse (said so, or rising over three reports) and nobody has said since that it is gone. */
  worseOpen: (site: string) => boolean;
  /** Reports of a site that belong together with `c` (gaps ≤ persistentDays). */
  episode: (site: string, c: CheckIn) => CheckIn[];
}

export const siteKey = (location: string) => location.trim().toLowerCase();

/** What the pain reports amount to. `all`: sorted, up to the evaluation date. */
export function painView(all: CheckIn[], P: RulesConfig['load']['pain']): PainView {
  const reviewDays = Math.max(1, Math.ceil(P.stopReviewHours / 24));
  const sev = (c: CheckIn): number => (c.pain ? (c.pain.severity ?? P.acutePainNrs) : 0);
  const flagged = (c: CheckIn): boolean => {
    const p = c.pain;
    return !!p && (p.altersGait === true || p.cannotBearWeight === true || p.risesDuringRun === true || p.swelling === true || p.numbness === true);
  };
  const tierS = (c: CheckIn): boolean => !!c.pain && (flagged(c) || sev(c) >= P.acutePainNrs);
  const unknownOnly = (c: CheckIn): boolean => !!c.pain && (c.pain.severity ?? null) === null && !flagged(c) && c.pain.worsening !== true && c.pain.persistent !== true;
  const bySite = new Map<string, CheckIn[]>();
  for (const c of all) {
    if (!c.pain || !(sev(c) > 0 || tierS(c))) continue;
    const site = siteKey(c.pain.location);
    bySite.set(site, [...(bySite.get(site) ?? []), c]);
  }
  const resolved: PainView['resolved'] = (site, after, minDays = 1) => all.find((c) => diffDays(c.date, after) >= minDays && (c.painResolved ?? []).some((l) => siteKey(l) === site));
  const worseOpen: PainView['worseOpen'] = (site) => {
    const open = (bySite.get(site) ?? []).filter((c) => resolved(site, c.date) === undefined);
    const [a, b, c] = open.slice(-3).map(sev);
    return open.some((x) => x.pain?.worsening === true) || (a !== undefined && b !== undefined && c !== undefined && a < b && b < c);
  };
  const episode: PainView['episode'] = (site, c) => {
    const list = bySite.get(site) ?? [];
    const i = list.indexOf(c);
    let [a, b] = [i, i];
    while (a > 0 && diffDays((list[a] as CheckIn).date, (list[a - 1] as CheckIn).date) <= P.persistentDays) a--;
    while (b < list.length - 1 && diffDays((list[b + 1] as CheckIn).date, (list[b] as CheckIn).date) <= P.persistentDays) b++;
    return list.slice(a, b + 1);
  };
  /** No level was given and nothing else was wrong: gone at the re-check time closes it. */
  const dismissed = (c: CheckIn): boolean => {
    if (!unknownOnly(c)) return false;
    const site = siteKey((c.pain as NonNullable<CheckIn['pain']>).location);
    const last = [...episode(site, c)].reverse().find(unknownOnly) as CheckIn;
    return episode(site, c).every((x) => unknownOnly(x) || (!tierS(x) && x.pain?.worsening !== true)) && resolved(site, last.date, reviewDays) !== undefined;
  };
  const stops = all.filter((c) => tierS(c) && !dismissed(c));
  const lastS = stops[stops.length - 1];
  const recheck = lastS && all.find((c) => c.walkingPainFree === true && !tierS(c) && diffDays(c.date, lastS.date) >= reviewDays);
  return { bySite, stops, recheck, sev, tierS, unknownOnly, resolved, worseOpen, episode };
}

/** Pain still open as of a date, one per site. Silence never closes one: the caller decides for how long to ask. */
export function openPainEpisodes(checkIns: CheckIn[] | null | undefined, asOf: LocalDate, rules: RulesConfig = DEFAULT_RULES): PainEpisode[] {
  const P = rules.load.pain;
  const all = (checkIns ?? []).filter((c) => c.date <= asOf).sort((a, b) => a.date.localeCompare(b.date));
  const v = painView(all, P);
  const out: PainEpisode[] = [];
  for (const [site, list] of v.bySite) {
    const last = list[list.length - 1] as CheckIn;
    const episode = v.episode(site, last);
    const stops = v.recheck ? [] : v.stops.filter((c) => c.pain && siteKey(c.pain.location) === site);
    const lastStop = stops[stops.length - 1];
    const gone = v.resolved(site, last.date);
    if (!lastStop) {
      // Nothing to stop for: what the runner says is enough. After a re-check, so is the re-check.
      const recheckedSite = v.recheck && v.recheck.date > last.date && episode.some((c) => v.stops.includes(c));
      if (gone || recheckedSite) continue;
    }
    out.push({
      location: last.pain?.location ?? site,
      startDate: (episode[0] as CheckIn).date,
      lastDate: last.date,
      lastSeverity: last.pain?.severity ?? null,
      painDays: new Set(episode.map((c) => c.date)).size,
      stop: lastStop !== undefined,
      unknownLevel: stops.length > 0 && stops.every(v.unknownOnly) && episode.every((c) => c.pain?.worsening !== true),
      worsening: v.worseOpen(site),
      reviewFrom: lastStop ? addDays(lastStop.date, Math.max(1, Math.ceil(P.stopReviewHours / 24))) : null,
      goneSince: gone?.date ?? null,
    });
  }
  return out;
}

/** More than a head cold. */
const systemic = (c: CheckIn) => (c.illnessSymptoms ?? []).some((x) => x !== 'head_cold');

/** SAFE-008 Branch I: the last day with a systemic illness and the answer that ends its stop. `all`: sorted by date. */
export function illnessClearance(all: CheckIn[], rules: RulesConfig): { lastIll: LocalDate; illAt: number; clear: CheckIn | undefined } | null {
  const I = rules.load.illness;
  const lastIll = maxDate(...all.filter(systemic).map((c) => c.date));
  if (lastIll === null) return null;
  // With both times known the hours count, not the calendar: ten minutes past midnight is not a day.
  // The check-in has a local date and a UTC time: 14 hours of difference at most, or it was told later.
  const toldThatDay = (c: CheckIn) => {
    const t = Date.parse(c.at ?? '') - Date.parse(`${c.date}T00:00:00Z`);
    return t >= -14 * 3_600_000 && t < 38 * 3_600_000;
  };
  const illAt = Math.max(...all.filter((c) => systemic(c) && c.date === lastIll && toldThatDay(c)).map((c) => Date.parse(c.at as string)));
  const tooSoon = (c: CheckIn) => Number.isFinite(illAt) && Boolean(c.at) && Date.parse(c.at as string) - illAt < I.illnessSymptomFreeHours * 3_600_000;
  const clear = all.find((c) => c.symptomFree === true && diffDays(c.date, lastIll) >= Math.max(1, Math.ceil(I.illnessSymptomFreeHours / 24)) && !tooSoon(c));
  return { lastIll, illAt, clear };
}

/**
 * Recovery status from check-ins, as of a local date (later check-ins are ignored).
 * Day granularity: hour parameters are rounded up to whole days.
 *
 * Safety holds (suspend ALL exercise, including easy and locked sessions; no
 * acknowledgement, lock or config clears them, only the rule's own clearance):
 * - SAFE-001 Tier R / SAFE-008 Branch E: red-flag symptom (even an old or retroactive
 *   one) with no ATTESTED medical clearance recorded after it. Same day and unknown order: held.
 * - SAFE-008 Branch I: systemic illness until a later check-in attests being
 *   symptom-free ≥ illnessSymptomFreeHours after the last report; then an easy-only,
 *   shortened return of illnessReturnDays.
 * - SAFE-008 Branch H: heat-exhaustion symptoms, never the same day, until `heatReturn` says there
 *   are no symptoms left and, for that very day, that the conditions allow running; that day is easy
 *   and short, and a run on it ends the pause. Otherwise the conditions are asked again the next day.
 *
 * SAFE-001 Tier S (stop-now, independent of the pain score: altered gait always
 * triggers): all running suspended until a re-check ≥ stopReviewHours later reports
 * pain-free walking; then short easy test runs until returnPainFreeRuns are pain-free: different
 * days, each with the runner's word and, when `opts.runDates` is given, a recorded run.
 * SAFE-001 Tier P (persistent/worsening): professional evaluation recommended, no
 * quality, no progression; easy running allowed when Tier S is not met. Once it got worse,
 * silence does not end it: only "it is gone" or the pain-free runs do.
 * A missing pain score is treated as at/above the threshold. Never a diagnosis.
 * "It is gone" (painResolved) closes a site with no restriction only when nothing in that
 * episode met Tier S or was worsening. If the only Tier S reason was the missing score, it
 * closes too, but not before stopReviewHours. Otherwise the return path above applies.
 *
 * HEUR-031 / SAFE-007: a recent check-in with marked fatigue postpones hard sessions;
 * missing check-ins are only counted (coverage) and never penalize.
 */
export function evaluateRecovery(
  checkIns: CheckIn[] | null | undefined,
  asOf: LocalDate,
  rules: RulesConfig = DEFAULT_RULES,
  opts: { runDates?: LocalDate[]; runStarts?: Record<LocalDate, IsoInstant[]> } = {},
): RecoveryStatus {
  const L = rules.load;
  const P = L.pain;
  const I = L.illness;
  const all = (checkIns ?? []).filter((c) => c.date <= asOf).sort((a, b) => a.date.localeCompare(b.date));
  const from = addDays(asOf, -(L.checkInLookbackDays - 1));
  const recent = all.filter((c) => c.date >= from);
  const redFlags: Reason[] = [];
  const reasons: Reason[] = [];
  const advice: Reason[] = [];
  let restUntil: LocalDate | null = null;
  let noHardUntil: LocalDate | null = null;
  let reduceLegsUntil: LocalDate | null = null;
  let noExerciseUntil: LocalDate | null = null;
  let limitsUntil: LocalDate | null = null;
  let maxRunMinutes: number | null = null;
  let durationFactor = 1;
  let evaluationRecommended = false;
  let freeze = false;
  let runningSuspended = false;
  let qualityPaused = false;
  let raceHoldUntil: LocalDate | null = null;
  const dayCeil = (hours: number) => Math.max(1, Math.ceil(hours / 24));

  // ── Tier R / Branch E: cleared only by a later attested medical clearance
  const clearances = all.filter((c) => c.medicalClearance === true);
  const clearedAfter = (c: CheckIn) =>
    clearances.some((k) => k !== c && k.date >= c.date && (k.at && c.at ? Date.parse(k.at) > Date.parse(c.at) : k.date > c.date));
  let suppressFluidAdvice = false;
  for (const c of all) {
    if (clearedAfter(c)) continue;
    for (const s of c.symptoms ?? []) {
      if (P.redFlagSymptoms.includes(s)) {
        if (FLUID_SENSITIVE.includes(s)) suppressFluidAdvice = true;
        redFlags.push({ key: `symptom.${s}`, ruleId: RULE_IDS.redFlagStop, text: `Símptoma d’alerta registrat el ${c.date}: ${SYMPTOM_TEXT[s] ?? s}.`, params: { date: c.date } });
      }
    }
  }
  const clearanceRequired = redFlags.length > 0;

  // ── SAFE-008 Branch I: systemic illness
  const illness = illnessClearance(all, rules);
  let illnessHold = false;
  if (illness !== null) {
    const { lastIll, illAt, clear } = illness;
    if (!clear) {
      illnessHold = true;
      reasons.push({ key: 'illness.hold', ruleId: RULE_IDS.illnessHold, text: `Símptomes de malaltia sistèmica el ${lastIll}: tot l’exercici queda suspès fins a ${I.illnessSymptomFreeHours} h sense símptomes (sense antitèrmics).`, params: { date: lastIll, at: Number.isFinite(illAt) ? new Date(illAt).toISOString() : null } });
    } else {
      const until = addDays(clear.date, I.illnessReturnDays - 1);
      if (until >= asOf) {
        noHardUntil = maxDate(noHardUntil, until);
        raceHoldUntil = maxDate(raceHoldUntil, until);
        limitsUntil = maxDate(limitsUntil, until);
        durationFactor = Math.min(durationFactor, I.illnessReturnDurationPct / 100);
        reasons.push({ key: 'illness.return', ruleId: RULE_IDS.illnessHold, text: `Retorn després de malaltia: ${I.illnessReturnDays} dies només suaus i a ≤ ${I.illnessReturnDurationPct} % de la durada habitual, sense qualitat ni tests.`, params: { until } });
      }
    }
  }
  // mild head cold only: easy and shorter, no quality, until reported resolved
  const lastCold = [...recent].reverse().find((c) => (c.illnessSymptoms ?? []).length > 0 && !systemic(c));
  if (lastCold && !all.some((c) => c.date > lastCold.date && c.symptomFree === true)) {
    const until = addDays(asOf, I.illnessReturnDays - 1);
    noHardUntil = maxDate(noHardUntil, until);
    limitsUntil = maxDate(limitsUntil, until);
    durationFactor = Math.min(durationFactor, I.illnessReturnDurationPct / 100);
    reasons.push({ key: 'illness.mild', ruleId: RULE_IDS.illnessHold, text: 'Refredat lleu sense febre: només rodatges suaus i més curts, sense qualitat ni tests, fins que es resolgui.', params: { date: lastCold.date } });
  }
  // ── SAFE-008 Branch H: heat exhaustion. Nothing ends it but the runner: no symptoms left, and
  // conditions that allow running. The first lasts until told otherwise; the weather changes every
  // day, so the second counts for its own day only. One run on a confirmed day closes it.
  const lastHeat = maxDate(...all.filter((c) => c.heatSymptoms === true).map((c) => c.date));
  let heatHold = false;
  if (lastHeat !== null) {
    const time = (c: CheckIn) => (c.at ? Date.parse(c.at) || 0 : 0);
    const answers = all.filter((c) => c.heatReturn && c.date > lastHeat).sort((a, b) => a.date.localeCompare(b.date) || time(a) - time(b));
    const last = <T>(xs: T[]): T | null => (xs.length > 0 ? (xs[xs.length - 1] as T) : null);
    // null is an answer too ("I do not know"); undefined is a question not answered that time.
    const wellOn = (d: LocalDate, by = Infinity) => last(answers.filter((c) => c.date <= d && time(c) <= by && c.heatReturn?.symptomFree !== undefined))?.heatReturn?.symptomFree ?? null;
    const coolOn = (d: LocalDate, by = Infinity) => last(answers.filter((c) => c.date === d && time(c) <= by && c.heatReturn?.conditionsOk !== undefined))?.heatReturn?.conditionsOk ?? null;
    const ready = (d: LocalDate, by?: number) => wellOn(d, by) === true && coolOn(d, by) === true;
    // A run before the answers was not the first one back. Without its hour, the day is enough.
    const back = [...new Set(answers.map((c) => c.date))].find((d) => d < asOf && opts.runDates?.includes(d) && (opts.runStarts?.[d]?.some((x) => ready(d, Date.parse(x))) ?? ready(d)));
    if (back === undefined && !ready(asOf)) {
      heatHold = true;
      if (lastHeat >= asOf) noExerciseUntil = maxDate(noExerciseUntil, lastHeat);
      reasons.push({
        key: 'heat.exhaustion',
        ruleId: RULE_IDS.illnessHold,
        text: `Símptomes d’esgotament per calor el ${lastHeat}: tot queda en pausa fins que diguis que ja no tens símptomes i que les condicions permeten córrer. Mai el mateix dia.`,
        params: { date: lastHeat, symptomFree: wellOn(asOf), conditionsOk: coolOn(asOf) },
      });
    } else if (back === undefined) {
      noHardUntil = maxDate(noHardUntil, asOf);
      raceHoldUntil = maxDate(raceHoldUntil, asOf);
      limitsUntil = maxDate(limitsUntil, asOf);
      durationFactor = Math.min(durationFactor, I.illnessReturnDurationPct / 100);
      reasons.push({ key: 'heat.return', ruleId: RULE_IDS.illnessHold, text: `Primera sortida després dels símptomes per calor del ${lastHeat}: només suau i més curta. La confirmació de les condicions val per a avui.`, params: { date: lastHeat } });
    }
  }

  // ── SAFE-001 Tier S: musculoskeletal stop-now
  const { bySite, stops, recheck, sev, tierS, unknownOnly, resolved, worseOpen, episode } = painView(all, P);
  /** Different days from `first` on with a pain-free run and no contrary report about that site. */
  const painFreeRunDays = (site: string, first: LocalDate): number => {
    const sore = new Set((bySite.get(site) ?? []).filter((c) => tierS(c) || sev(c) > P.returnMaxPainNrs).map((c) => c.date));
    return new Set(all.filter((c) => c.painFreeRun === true && c.date >= first && !sore.has(c.date) && (!opts.runDates || opts.runDates.includes(c.date))).map((c) => c.date)).size;
  };
  const lastS = stops[stops.length - 1];
  if (lastS) {
    const pain = lastS.pain as NonNullable<CheckIn['pain']>;
    const reviewDays = dayCeil(P.stopReviewHours);
    if (!recheck) {
      runningSuspended = true;
      freeze = true;
      reduceLegsUntil = maxDate(reduceLegsUntil, addDays(asOf, L.checkInLookbackDays));
      reasons.push({ key: 'pain.stop', ruleId: RULE_IDS.painNoHard, text: `Dolor ${pain.severity != null ? `${pain.severity}/10 ` : 'sense nivell indicat '}(${pain.location}) el ${lastS.date} amb criteri d’aturada: atura la sessió; córrer queda suspès fins a la revisió de les ${P.stopReviewHours} h.`, params: { date: lastS.date, severity: pain.severity ?? null, unknownOnly: unknownOnly(lastS) } });
      advice.push({ key: 'stop_session_acute_pain', ruleId: RULE_IDS.painNoHard, text: 'Atura la sessió ara. No es reprèn la cursa fins que caminar i la vida diària siguin sense dolor i sense coixesa.' });
      if (pain.cannotBearWeight === true || pain.swelling === true || pain.numbness === true || pain.worsening === true) {
        advice.push({ key: 'seek_prompt_assessment', ruleId: RULE_IDS.painNoHard, text: 'Es recomana una valoració professional avui o demà. Això no és un diagnòstic.' });
      }
      if (diffDays(asOf, lastS.date) >= reviewDays) {
        advice.push({ key: 'pain_recheck', ruleId: RULE_IDS.painNoHard, text: 'Revisió: camines sense dolor i sense coixesa? Si no, o si està igual o pitjor, la cursa continua suspesa i es recomana valoració professional.' });
      }
    } else {
      const okRuns = painFreeRunDays(siteKey(pain.location), recheck.date);
      if (okRuns < P.returnPainFreeRuns) {
        maxRunMinutes = P.returnTestRunMin;
        qualityPaused = true;
        freeze = true;
        reduceLegsUntil = maxDate(reduceLegsUntil, addDays(asOf, L.checkInLookbackDays));
        reasons.push({ key: 'pain.return', ruleId: RULE_IDS.painNoHard, text: `Retorn després de dolor: rodatges suaus de com a màxim ${P.returnTestRunMin} min, amb dolor ≤ ${P.returnMaxPainNrs}/10 i sense coixesa (${okRuns}/${P.returnPainFreeRuns} completats; compten les sortides registrades, en dies diferents). Qualitat i tests en pausa.`, params: { okRuns } });
      }
    }
  }

  // ── SAFE-001 Tier P: persistent or worsening pain, per site
  for (const [site, list] of bySite) {
    const last = list[list.length - 1] as CheckIn;
    // Gone, and it never met Tier S nor got worse: nothing left to protect.
    const current = episode(site, last);
    if (resolved(site, last.date) && current.every((c) => !stops.includes(c) && c.pain?.worsening !== true)) continue;
    // The freeze ends when the user reports resolution: consecutive pain-free runs.
    if (painFreeRunDays(site, addDays(last.date, 1)) >= P.returnPainFreeRuns) continue;
    const worse = worseOpen(site);
    // Otherwise active only while the last report is recent: an old report with no follow-up does not
    // freeze the plan forever. A pain that got worse is the exception: it waits for an answer.
    if (!worse && diffDays(asOf, last.date) > P.persistentDays) continue;
    let consecutive = 0;
    for (let i = all.length - 1; i >= 0; i--) {
      const c = all[i] as CheckIn;
      if (c.date > last.date) continue;
      // The daily question is not a session: it neither adds to the count nor breaks it.
      if (c.pain?.followUp === true) continue;
      if (c.pain && siteKey(c.pain.location) === site) consecutive++;
      else break;
    }
    let episodeStart = last.date;
    for (let i = list.length - 2; i >= 0; i--) {
      const c = list[i] as CheckIn;
      if (diffDays(episodeStart, c.date) <= P.persistentDays) episodeStart = c.date;
      else break;
    }
    const tail = list.slice(-3);
    const rising = tail.length === 3 && sev(tail[0] as CheckIn) < sev(tail[1] as CheckIn) && sev(tail[1] as CheckIn) < sev(tail[2] as CheckIn);
    const flagged = list.some((c) => diffDays(asOf, c.date) <= P.persistentDays && (c.pain?.persistent === true || c.pain?.worsening === true));
    const spanDays = diffDays(last.date, episodeStart);
    const painDays = new Set(current.map((c) => c.date)).size;
    if (worse) qualityPaused = true;
    if (worse || flagged || rising || consecutive >= P.persistentSessions || spanDays >= P.persistentDays || painDays >= P.persistentDays) {
      evaluationRecommended = true;
      freeze = true;
      noHardUntil = maxDate(noHardUntil, addDays(last.date, P.persistentDays));
      reduceLegsUntil = maxDate(reduceLegsUntil, addDays(last.date, P.persistentDays));
      const why = worse || rising || list.some((c) => c.pain?.worsening) ? 'empitjora' : 'persisteix';
      redFlags.push({ key: 'pain.persistent', ruleId: RULE_IDS.redFlagStop, text: `Dolor (${last.pain?.location ?? site}) que ${why} (últim registre: ${last.date}).`, params: { date: last.date, consecutive, spanDays } });
    }
  }

  // ── SAFE-001 mild pain: no new intensity until a clean answer. Silence is not one: it neither
  // expires nor stops the easy running.
  const mildPainSites = openPainEpisodes(all, asOf, rules)
    .filter((e) => !e.stop && painFreeRunDays(siteKey(e.location), addDays(e.lastDate, 1)) === 0)
    .map((e) => e.location);
  const intensityPaused = mildPainSites.length > 0;
  if (intensityPaused) {
    reasons.push({ key: 'pain.mild', ruleId: RULE_IDS.painNoHard, text: `Molèstia lleu sense resposta neta encara (${mildPainSites.join(', ')}): pots fer rodatges suaus, però cap sèrie, ritme ni test fins que ens diguis que ja no et fa mal.`, params: { sites: mildPainSites.length } });
  }

  // ── subjective poor recovery (a trend signal, not a diagnosis)
  const protectedUntil = maxDate(noHardUntil, reduceLegsUntil);
  for (const c of recent) {
    const poorFatigue = c.fatigue !== null && c.fatigue !== undefined && c.fatigue >= L.poorRecoveryFatigueMin;
    const poorLegs = c.legFatigue !== null && c.legFatigue !== undefined && c.legFatigue >= L.poorRecoveryLegFatigueMin;
    const poorSleep = c.sleepHours !== null && c.sleepHours !== undefined && c.sleepHours <= L.poorRecoverySleepHoursMax;
    if (poorFatigue || poorLegs || (poorSleep && (c.fatigue ?? 0) >= 3)) {
      const until = addDays(c.date, L.poorRecoveryNoHardDays);
      if (until < asOf) continue;
      noHardUntil = maxDate(noHardUntil, until);
      if (poorLegs) reduceLegsUntil = maxDate(reduceLegsUntil, addDays(until, 1));
      reasons.push({
        key: poorLegs ? 'recovery.legs' : 'recovery.poor',
        ruleId: RULE_IDS.subjectiveTrends,
        text: poorLegs
          ? `Cames carregades el ${c.date}: es redueix la força de cames i s’ajornen les sessions exigents.`
          : `Recuperació pobra el ${c.date}: s’ajornen les sessions exigents ${L.poorRecoveryNoHardDays} dies.`,
        params: { date: c.date },
      });
    }
  }

  if (clearanceRequired) {
    advice.unshift({
      key: 'stop_and_seek_urgent_evaluation',
      ruleId: RULE_IDS.redFlagStop,
      text: `Atura l’exercici ara. Si els símptomes són greus o no cedeixen en pocs minuts, truca al ${P.emergencyNumber} ara. Totes les sessions queden suspeses, també les suaus i les bloquejades, fins que confirmis que un professional sanitari t’ha valorat i t’ha donat l’alta. Acceptar aquest missatge no aixeca la suspensió. Això no és un diagnòstic.`,
      params: { emergencyNumber: P.emergencyNumber },
    });
    if (suppressFluidAdvice) {
      advice.push({ key: 'no_fluid_advice', ruleId: RULE_IDS.illnessHold, text: 'No es mostra cap consell de begudes ni electròlits: amb aquests símptomes beure pot empitjorar alguns quadres. Cal atenció mèdica.' });
    }
  }
  if (illnessHold) {
    advice.push({ key: 'illness_rest', ruleId: RULE_IDS.illnessHold, text: 'Malaltia amb símptomes sistèmics: descansa. El pla es reprèn quan confirmis que fa prou hores que no tens símptomes. Dolor al pit, palpitacions o ofec desproporcionat: atenció mèdica.' });
  }
  if (evaluationRecommended) {
    advice.push({
      key: 'seek_professional_evaluation',
      ruleId: RULE_IDS.redFlagStop,
      text: 'Dolor persistent o que empitjora: es recomana fer-te valorar per un professional sanitari. Sense qualitat, tests ni progressió de volum fins que ho resolguis. Això no és un diagnòstic.',
    });
  }

  const active = (d: LocalDate | null) => (d !== null && d >= asOf ? d : null);
  noExerciseUntil = active(noExerciseUntil);
  restUntil = noExerciseUntil;
  noHardUntil = active(noHardUntil);
  reduceLegsUntil = active(reduceLegsUntil);
  limitsUntil = active(limitsUntil);
  if (limitsUntil === null && maxRunMinutes === null) durationFactor = 1;
  const holdActive = clearanceRequired || illnessHold || heatHold;
  raceHoldUntil = active(raceHoldUntil);
  const softened =
    !holdActive &&
    (noExerciseUntil !== null || noHardUntil !== null || reduceLegsUntil !== null || evaluationRecommended || runningSuspended || qualityPaused || durationFactor < 1);
  // Only tired: nothing above asked for caution, neither before this block nor in any other way.
  const onlyTired =
    softened && !intensityPaused && !freeze && active(protectedUntil) === null && noExerciseUntil === null && raceHoldUntil === null && limitsUntil === null && maxRunMinutes === null && !evaluationRecommended && !runningSuspended && !qualityPaused && durationFactor >= 1;
  const cautious = softened || (!holdActive && intensityPaused);
  const days = new Set(recent.map((c) => c.date));
  return {
    asOf,
    status: holdActive ? 'stop' : cautious ? 'caution' : 'ok',
    hold: {
      active: holdActive,
      kind: clearanceRequired ? 'red_flag' : illnessHold ? 'illness' : heatHold ? 'heat' : null,
      ruleId: clearanceRequired ? RULE_IDS.redFlagStop : illnessHold || heatHold ? RULE_IDS.illnessHold : null,
      suppressFluidAdvice,
    },
    redFlags,
    advice,
    reasons,
    clearanceRequired,
    runningSuspended,
    qualityPaused,
    intensityPaused,
    mildPainSites,
    raceHoldUntil,
    maxRunMinutes,
    durationFactor,
    limitsUntil,
    noExerciseUntil,
    evaluationRecommended,
    freezeProgression: holdActive || freeze,
    restUntil,
    noHardUntil,
    reduceLegsUntil,
    volumeFactor: holdActive ? 0 : softened ? L.cautionVolumeFactor : 1,
    tiredUntil: onlyTired ? maxDate(noHardUntil, reduceLegsUntil) : null,
    checkInCoverage: metricCoverage(days.size, L.checkInLookbackDays, 'dies', rules),
    missingCheckInDays: L.checkInLookbackDays - days.size,
    penalizedForMissing: false,
  };
}

/** Faster running inside a run, whatever the session is called: short taper blocks, or the race-pace end of a long run. */
export function hasFastWork(i: Pick<PlanItem, 'kind' | 'sessionType'> & Partial<Pick<PlanItem, 'run'>>): boolean {
  return i.kind === 'run' && Boolean(i.run) && (i.run?.intensityMinutes.moderate ?? 0) + (i.run?.intensityMinutes.high ?? 0) > 0;
}

/**
 * What a protection keeps paused, the race and locked sessions included. SAFE-001 Tier S: every
 * run. SAFE-008 heat: the whole day. Each thing comes back on its own criteria: the hard runs and
 * the race when the return after a severe or worsening pain is complete, the key session of a mild
 * pain with a clean answer, the race and any locked hard session after the easy days that follow
 * an illness or the heat. Sessions that are not locked have already been made easy and short.
 */
export function suspendedBySafety(
  r: Pick<RecoveryStatus, 'runningSuspended' | 'noExerciseUntil' | 'qualityPaused' | 'intensityPaused' | 'raceHoldUntil'> & Partial<Pick<RecoveryStatus, 'maxRunMinutes' | 'durationFactor' | 'limitsUntil'>>,
  i: Pick<PlanItem, 'kind' | 'date' | 'isHard' | 'sessionType'> & Partial<Pick<PlanItem, 'durationMin' | 'run'>>,
  /** Usual minutes of a run, for the limits that are a share of it. */
  usualRunMin: number | null = null,
): boolean {
  if (i.kind === 'rest') return false;
  if (r.noExerciseUntil !== null && i.date <= r.noExerciseUntil) return true;
  if (i.kind === 'strength') return false;
  if (r.runningSuspended) return true;
  if (i.kind === 'race') return r.qualityPaused || (r.raceHoldUntil !== null && i.date <= r.raceHoldUntil);
  const returning = r.raceHoldUntil !== null && i.date <= r.raceHoldUntil;
  if (i.isHard && (r.qualityPaused || returning || (r.intensityPaused && i.sessionType !== 'long'))) return true;
  // Short blocks (taper, strides) are not a hard session, but they are faster running all the same.
  if (hasFastWork(i) && (r.qualityPaused || returning || r.intensityPaused)) return true;
  const minutes = i.durationMin ?? 0;
  if (r.maxRunMinutes != null && minutes > r.maxRunMinutes) return true;
  return returning && usualRunMin !== null && (r.durationFactor ?? 1) < 1 && minutes > Math.max(DEFAULT_RULES.training.minRunMinutes, Math.ceil(usualRunMin * (r.durationFactor as number)));
}

/**
 * SAFE-009: is the runner ready for a max test on `date`, as known on `today`? Until the day
 * before, only what no longer can change counts and the test is `provisional`.
 */
export function testReadiness(
  load: Pick<LoadSummary, 'runDates' | 'lastAllOutDate'>,
  checkIns: CheckIn[] | null | undefined,
  date: LocalDate,
  today: LocalDate,
  rules: RulesConfig = DEFAULT_RULES,
): TestReadiness {
  const G = rules.training.tests.gate;
  const missing: Reason[] = [];
  const need = (key: string, text: string) => missing.push({ key, text, ruleId: RULE_IDS.testGate });
  const provisional = diffDays(date, today) > 1;
  const known = (checkIns ?? []).filter((c) => c.date <= today).sort((a, b) => a.date.localeCompare(b.date));
  const lastPain = maxDate(...[...painView(known, rules.load.pain).bySite.values()].flat().map((c) => c.date));
  const runs = load.runDates.filter((d) => d <= today && d < date);
  // Already run that day: what was done is not judged again.
  if (date <= today && load.runDates.includes(date)) return { ok: true, provisional: false, missing };
  if (lastPain !== null && diffDays(date, lastPain) < G.painFreeDays) need('test_gate_pain', `fa menys de ${G.painFreeDays} dies de l’última molèstia`);
  if (load.lastAllOutDate !== null && diffDays(date, load.lastAllOutDate) < G.daysBetweenAllOut) need('test_gate_all_out', `fa menys de ${G.daysBetweenAllOut} dies de l’últim esforç màxim`);
  if (!provisional) {
    if (lastPain !== null && diffDays(date, lastPain) <= G.askPainWithinDays && runs.filter((d) => d > lastPain).length < G.painFreeRuns) {
      need('test_gate_clean_runs', `encara no has fet ${G.painFreeRuns} sortides després de la molèstia`);
    }
    if (runs.filter((d) => diffDays(date, d) <= 7).length < G.runsIn7Days) need('test_gate_few_runs', `has fet menys de ${G.runsIn7Days} sortides en 7 dies`);
    if (openPainEpisodes(known, today, rules).some((e) => diffDays(date, e.lastDate) <= G.askPainWithinDays)) need('test_gate_unanswered', 'no ens has dit si la molèstia ha passat');
  }
  return { ok: missing.length === 0, provisional, missing };
}
