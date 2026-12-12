import type {
  CheckIn,
  ClassifiedActivity,
  InactivityPeriod,
  MetricCoverage,
  RedFlagSymptom,
  LoadAlert,
  LoadSummary,
  LocalDate,
  PainEpisode,
  Reason,
  RecoveryStatus,
  RulesConfig,
  WindowLoad,
} from './types';
import { DEFAULT_RULES, RULE_IDS } from './rules';
import { addDays, diffDays, maxDate } from './dates';
import { formatDistance, rpeMid } from './units';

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
      if (a.distanceM !== null) runDistanceM += a.distanceM;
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
export function computeLoad(
  activities: ClassifiedActivity[],
  asOf: LocalDate,
  rules: RulesConfig = DEFAULT_RULES,
  /** User confirmations: a day without activities is `noData`, never rest, unless confirmed here. */
  opts: { confirmedRestDays?: LocalDate[]; confirmedInactivity?: InactivityPeriod[] } = {},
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
      if (isRun(a) && !badGps(a) && a.distanceM !== null && (best === null || a.distanceM > best.distanceM)) {
        best = { distanceM: a.distanceM, activityId: a.id, localDate: a.localDate as LocalDate };
      }
    }
    return best;
  };
  const longestRun30d = longestIn(rules.load.sessionSpike.windowDays);

  // Usual week and usual long run: the two highest of the last four rolling weeks.
  const weekly: Array<{ totalM: number; longestM: number }> = [0, 1, 2, 3].map((w) => {
    const to = addDays(asOf, -7 * w);
    const from = addDays(to, -6);
    const ds = dated.filter((a) => isRun(a) && a.distanceM !== null && (a.localDate as string) >= from && (a.localDate as string) <= to);
    const ok = ds.filter((a) => !badGps(a)).map((a) => a.distanceM as number);
    return { totalM: ds.reduce((s, a) => s + (a.distanceM as number), 0), longestM: ok.length > 0 ? Math.max(...ok) : 0 };
  });
  const top2 = (xs: number[]) => xs.slice().sort((a, b) => b - a).slice(0, 2).reduce((s, x) => s + x, 0) / 2;
  const peakOf = (xs: number[]) => Math.min(Math.max(...xs), top2(xs) * (1 + rules.training.weeklyGrowthTargetPct));
  const usualLong = top2(weekly.map((w) => w.longestM));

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
  const unknownGap = trailingNoData >= rules.load.data.gapDays;

  let paceDist = 0;
  let paceTime = 0;
  for (const a of w28) {
    const t = a.movingTimeS ?? a.elapsedTimeS;
    if (isRun(a) && a.distanceM !== null && t !== null && !badGps(a)) {
      paceDist += a.distanceM;
      paceTime += t;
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
    note('gap', `${trailingNoData} dies sense dades: no corries o falten dades? El buit s’indica, no s’omple ni es considera descans.`, { days: trailingNoData });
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

  const alerts: LoadAlert[] = [];
  if (w28.length === 0) {
    alerts.push({ code: 'no_recent_data', severity: 'info', ruleId: RULE_IDS.sessionSpike, heuristic: true, text: 'Sense dades recents: el pla comença amb volum prudent.' });
  }

  const dates = (acts: ClassifiedActivity[]) => acts.map((a) => a.localDate);
  return {
    asOf,
    last7,
    last28,
    weeklyAvgRunDistanceM: last28.runDistanceM / 4,
    usualWeeklyRunDistanceM: Math.max(last28.runDistanceM / 4, top2(weekly.map((w) => w.totalM))),
    usualLongRunM: usualLong > 0 ? usualLong : null,
    peakWeeklyRunDistanceM: Math.max(last28.runDistanceM / 4, peakOf(weekly.map((w) => w.totalM))),
    peakLongRunM: usualLong > 0 ? peakOf(weekly.map((w) => w.longestM)) : null,
    longestRun30d,
    longestRun42dM: longestIn(42)?.distanceM ?? null,
    weeksWithRuns8,
    lastRunDate,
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
  /** Reports of a site that belong together with `c` (gaps ≤ persistentDays). */
  episode: (site: string, c: CheckIn) => CheckIn[];
}

const siteKey = (location: string) => location.trim().toLowerCase();

/** What the pain reports amount to. `all`: sorted, up to the evaluation date. */
function painView(all: CheckIn[], P: RulesConfig['load']['pain']): PainView {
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
  return { bySite, stops, recheck, sev, tierS, unknownOnly, resolved, episode };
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
      reviewFrom: lastStop ? addDays(lastStop.date, Math.max(1, Math.ceil(P.stopReviewHours / 24))) : null,
      goneSince: gone?.date ?? null,
    });
  }
  return out;
}

/**
 * Recovery status from check-ins, as of a local date (later check-ins are ignored).
 * Day granularity: hour parameters are rounded up to whole days.
 *
 * Safety holds (suspend ALL exercise, including easy and locked sessions; no
 * acknowledgement, lock or config clears them, only the rule's own clearance):
 * - SAFE-001 Tier R / SAFE-008 Branch E: red-flag symptom (even an old or retroactive
 *   one) with no later ATTESTED medical clearance.
 * - SAFE-008 Branch I: systemic illness until a later check-in attests being
 *   symptom-free ≥ illnessSymptomFreeHours after the last report; then an easy-only,
 *   shortened return of illnessReturnDays.
 * - SAFE-008 Branch H: heat-exhaustion symptoms → no exercise the same day, easy the next.
 *
 * SAFE-001 Tier S (stop-now, independent of the pain score: altered gait always
 * triggers): all running suspended until a re-check ≥ stopReviewHours later reports
 * pain-free walking; then short easy test runs until returnPainFreeRuns are pain-free.
 * SAFE-001 Tier P (persistent/worsening): professional evaluation recommended, no
 * quality, no progression; easy running allowed when Tier S is not met.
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
  const dayCeil = (hours: number) => Math.max(1, Math.ceil(hours / 24));

  // ── Tier R / Branch E: cleared only by a later attested medical clearance
  const lastClearance = maxDate(...all.filter((c) => c.medicalClearance === true).map((c) => c.date));
  let suppressFluidAdvice = false;
  for (const c of all) {
    if (lastClearance !== null && c.date <= lastClearance) continue;
    for (const s of c.symptoms ?? []) {
      if (P.redFlagSymptoms.includes(s)) {
        if (FLUID_SENSITIVE.includes(s)) suppressFluidAdvice = true;
        redFlags.push({ key: `symptom.${s}`, ruleId: RULE_IDS.redFlagStop, text: `Símptoma d’alerta registrat el ${c.date}: ${SYMPTOM_TEXT[s] ?? s}.`, params: { date: c.date } });
      }
    }
  }
  const clearanceRequired = redFlags.length > 0;

  // ── SAFE-008 Branch I: systemic illness
  const systemic = (c: CheckIn) => (c.illnessSymptoms ?? []).some((x) => x !== 'head_cold');
  const lastIll = maxDate(...all.filter(systemic).map((c) => c.date));
  let illnessHold = false;
  if (lastIll !== null) {
    const clear = all.find((c) => c.symptomFree === true && diffDays(c.date, lastIll) >= dayCeil(I.illnessSymptomFreeHours));
    if (!clear) {
      illnessHold = true;
      reasons.push({ key: 'illness.hold', ruleId: RULE_IDS.illnessHold, text: `Símptomes de malaltia sistèmica el ${lastIll}: tot l’exercici queda suspès fins a ${I.illnessSymptomFreeHours} h sense símptomes (sense antitèrmics).`, params: { date: lastIll } });
    } else {
      const until = addDays(clear.date, I.illnessReturnDays - 1);
      if (until >= asOf) {
        noHardUntil = maxDate(noHardUntil, until);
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
  // ── SAFE-008 Branch H: heat exhaustion → no same-day return, easy only the next day
  for (const c of all) {
    if (c.heatSymptoms !== true || addDays(c.date, 1) < asOf) continue;
    if (c.date >= asOf) noExerciseUntil = maxDate(noExerciseUntil, c.date);
    noHardUntil = maxDate(noHardUntil, addDays(c.date, 1));
    reasons.push({ key: 'heat.exhaustion', ruleId: RULE_IDS.illnessHold, text: `Símptomes d’esgotament per calor el ${c.date}: atura’t i refresca’t; cap exercici el mateix dia i només suau l’endemà si no hi ha símptomes.`, params: { date: c.date } });
  }

  // ── SAFE-001 Tier S: musculoskeletal stop-now
  const { bySite, stops, recheck, sev, unknownOnly, resolved, episode } = painView(all, P);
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
      const okRuns = all.filter((c) => c.date >= recheck.date && c.painFreeRun === true).length;
      if (okRuns < P.returnPainFreeRuns) {
        maxRunMinutes = P.returnTestRunMin;
        qualityPaused = true;
        freeze = true;
        reduceLegsUntil = maxDate(reduceLegsUntil, addDays(asOf, L.checkInLookbackDays));
        reasons.push({ key: 'pain.return', ruleId: RULE_IDS.painNoHard, text: `Retorn després de dolor: rodatges suaus de com a màxim ${P.returnTestRunMin} min, amb dolor ≤ ${P.returnMaxPainNrs}/10 i sense coixesa (${okRuns}/${P.returnPainFreeRuns} completats). Qualitat i tests en pausa.`, params: { okRuns } });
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
    if (all.filter((c) => c.date > last.date && c.painFreeRun === true).length >= P.returnPainFreeRuns) continue;
    // Otherwise active only while the last report is recent (absence of a report is not absence of pain,
    // but an old report with no follow-up does not freeze the plan forever).
    if (diffDays(asOf, last.date) > P.persistentDays) continue;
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
    if (flagged || rising || consecutive >= P.persistentSessions || spanDays >= P.persistentDays || painDays >= P.persistentDays) {
      evaluationRecommended = true;
      freeze = true;
      noHardUntil = maxDate(noHardUntil, addDays(last.date, P.persistentDays));
      reduceLegsUntil = maxDate(reduceLegsUntil, addDays(last.date, P.persistentDays));
      const why = rising || list.some((c) => c.pain?.worsening) ? 'empitjora' : 'persisteix';
      redFlags.push({ key: 'pain.persistent', ruleId: RULE_IDS.redFlagStop, text: `Dolor (${last.pain?.location ?? site}) que ${why} (últim registre: ${last.date}).`, params: { date: last.date, consecutive, spanDays } });
    }
  }

  // ── subjective poor recovery (a trend signal, not a diagnosis)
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
  const holdActive = clearanceRequired || illnessHold;
  const cautious =
    !holdActive &&
    (noExerciseUntil !== null || noHardUntil !== null || reduceLegsUntil !== null || evaluationRecommended || runningSuspended || qualityPaused || durationFactor < 1);
  const days = new Set(recent.map((c) => c.date));
  return {
    asOf,
    status: holdActive ? 'stop' : cautious ? 'caution' : 'ok',
    hold: {
      active: holdActive,
      kind: clearanceRequired ? 'red_flag' : illnessHold ? 'illness' : null,
      ruleId: clearanceRequired ? RULE_IDS.redFlagStop : illnessHold ? RULE_IDS.illnessHold : null,
      suppressFluidAdvice,
    },
    redFlags,
    advice,
    reasons,
    clearanceRequired,
    runningSuspended,
    qualityPaused,
    maxRunMinutes,
    durationFactor,
    limitsUntil,
    noExerciseUntil,
    evaluationRecommended,
    freezeProgression: holdActive || freeze,
    restUntil,
    noHardUntil,
    reduceLegsUntil,
    volumeFactor: holdActive ? 0 : cautious ? L.cautionVolumeFactor : 1,
    checkInCoverage: metricCoverage(days.size, L.checkInLookbackDays, 'dies', rules),
    missingCheckInDays: L.checkInLookbackDays - days.size,
    penalizedForMissing: false,
  };
}
