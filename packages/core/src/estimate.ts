import type { ClassifiedActivity, InactivityPeriod, LocalDate, RulesConfig } from './types';
import { DEFAULT_RULES } from './rules';
import { addDays, diffDays, maxDate } from './dates';

/**
 * One estimate of current form, used by the paces and by the race prediction (HEUR-002).
 *
 * The whole history is read in order, so the value changes only when something happens: a mark,
 * agreeing training, a confirmed break or several comparable runs that cost more. Time passing,
 * or an old activity leaving a window, never moves it; it only widens the range.
 */
export interface FormEstimate {
  /** Equivalent effort: `timeS` over `distanceM`. Other distances follow from the exponent. */
  timeS: number;
  distanceM: number;
  basis: 'measured' | 'marks' | 'training' | 'estimate';
  /** Activity that set the value. */
  primaryId: string;
  /** Every activity that has moved it. */
  usedIds: string[];
  lastEvidenceDate: LocalDate;
  /** A mark more than `fullDropPct` worse that only counted in part until something confirms it. */
  pending: { activityId: string; timeS: number; distanceM: number } | null;
  /** Extra width of the slow end, in %. */
  slowExtraPct: number;
  reasons: Array<'mark' | 'worse_mark_part' | 'worse_mark_confirmed' | 'training' | 'confirmed_break' | 'comparable_runs'>;
  /** A controlled run would settle what the data only suggests. */
  askControl: boolean;
}

export interface FormOptions {
  /** A real mark at this distance rules alone for a while. Efforts too far from it are left out. */
  targetDistanceM?: number | null;
  confirmedInactivity?: InactivityPeriod[];
  /** Days with illness, heat or marked fatigue: those runs say nothing about form. */
  excludeDates?: LocalDate[];
  /**
   * Start of the plan. The hard runs up to that day form the reading it starts from, as good as the
   * best of them; from then on form only goes up with a mark or with several runs that agree.
   */
  startedOn?: LocalDate | null;
}

/** Time for a training run (short stops ignored) or a mark (timed on the clock). */
export function effortTimeS(a: ClassifiedActivity, rules: RulesConfig = DEFAULT_RULES): number | null {
  const elapsed = a.elapsedTimeS ?? a.movingTimeS;
  if (a.classification.effortKind === 'max_test' || a.movingTimeS === null || elapsed === null) return elapsed;
  const stopPct = ((elapsed - a.movingTimeS) / elapsed) * 100;
  return stopPct >= 0 && stopPct <= rules.prediction.training.shortStopPct ? a.movingTimeS : elapsed;
}

/** A run that can say something about form. A stopped effort never does on its own. */
export function isFormEvidence(a: ClassifiedActivity, asOf: LocalDate, rules: RulesConfig = DEFAULT_RULES): boolean {
  return (
    a.classification.effortKind !== null &&
    a.sport === 'run' &&
    a.localDate !== null &&
    a.localDate <= asOf &&
    a.distanceM !== null &&
    a.distanceM >= rules.prediction.minSourceDistanceM &&
    effortTimeS(a, rules) !== null &&
    !a.fatiguedContext &&
    !a.flags.some((f) => f.code === 'implausible_pace' || f.severity === 'error')
  );
}

interface Effort {
  id: string;
  date: LocalDate;
  d: number;
  t: number;
  kind: 'max_test' | 'controlled' | 'estimate';
}

const median = (xs: number[]) => {
  const s = xs.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
};

export function formTimeAt(est: Pick<FormEstimate, 'timeS' | 'distanceM'>, distanceM: number, rules: RulesConfig = DEFAULT_RULES): number {
  return est.timeS * Math.pow(distanceM / est.distanceM, rules.prediction.riegelK);
}

/** Pace that could be held for `thresholdEffortSeconds`. */
export function formThresholdPace(est: Pick<FormEstimate, 'timeS' | 'distanceM'>, rules: RulesConfig = DEFAULT_RULES): number {
  const s = rules.fitness.zones.thresholdEffortSeconds;
  const d = est.distanceM * Math.pow(s / est.timeS, 1 / rules.prediction.riegelK);
  return s / (d / 1000);
}

export function formEstimate(activities: ClassifiedActivity[], asOf: LocalDate, rules: RulesConfig = DEFAULT_RULES, opts: FormOptions = {}): FormEstimate | null {
  const P = rules.prediction;
  const k = P.riegelK;
  const target = opts.targetDistanceM ?? null;
  const ref = target ?? 10000;
  const past = activities.filter((a) => a.localDate !== null && a.localDate <= asOf);

  // After a very long time without a single run the old form says nothing about the new one.
  const runDays = [...new Set(past.filter((a) => a.sport === 'run' || a.sport === 'trail_run').map((a) => a.localDate as LocalDate))].sort();
  let since: LocalDate | null = null;
  for (let i = 1; i < runDays.length; i++) if (diffDays(runDays[i] as LocalDate, runDays[i - 1] as LocalDate) >= P.restartGapDays) since = runDays[i] as LocalDate;

  const efforts: Effort[] = [];
  const seen = new Set<string>();
  for (const a of past
    .filter((x) => isFormEvidence(x, asOf, rules) && !x.stoppedEarly && (since === null || (x.localDate as LocalDate) >= since))
    .sort((x, y) => (x.localDate as string).localeCompare(y.localDate as string) || x.id.localeCompare(y.id))) {
    const d = a.distanceM as number;
    if (target !== null && Math.max(target / d, d / target) > P.maxDistanceRatio + 1e-9) continue;
    const t = effortTimeS(a, rules) as number;
    // The same run from two sources counts once.
    const twin = efforts.some((e) => e.date === a.localDate && Math.abs(e.d - d) <= 0.02 * d && Math.abs(e.t - t) <= 0.02 * t);
    if (seen.has(a.id) || twin) continue;
    seen.add(a.id);
    efforts.push({ id: a.id, date: a.localDate as LocalDate, d, t, kind: a.classification.effortKind as Effort['kind'] });
  }
  // A mark that gets old takes nothing away from someone who keeps running: the value stays and the
  // range widens. It ends with a long time without running, or when it is really old.
  const newest = efforts[efforts.length - 1];
  const stopped = runDays.length === 0 || diffDays(asOf, runDays[runDays.length - 1] as LocalDate) > P.keepWhileRunningDays;
  if (!newest || diffDays(asOf, newest.date) > (stopped ? P.maxAgeDays : P.keepDays)) return null;

  const toRef = (e: { t: number; d: number }, kk = k) => e.t * Math.pow(ref / e.d, kk);
  let s: FormEstimate | null = null;
  let measuredUntil: LocalDate | null = null;
  let steppedDown = false;
  let lastMark: LocalDate | null = null;
  /** Day form was seen to go down: what was run before it does not bring it back up. */
  let dropped: LocalDate | null = null;
  const training: Effort[] = [];
  const value = () => toRef({ t: (s as FormEstimate).timeS, d: (s as FormEstimate).distanceM });
  const scale = (f: number) => {
    if (s) s.timeS *= f;
  };
  const set = (e: Effort, basis: FormEstimate['basis'], why: FormEstimate['reasons'][number]) => {
    s = { timeS: e.t, distanceM: e.d, basis, primaryId: e.id, usedIds: [...(s?.usedIds ?? []), e.id], lastEvidenceDate: e.date, pending: null, slowExtraPct: 0, reasons: [...(s?.reasons ?? []), why], askControl: false };
  };

  // Easy runs at a known heart rate: heartbeats per kilometre, the lower the fitter.
  const off = new Set(opts.excludeDates ?? []);
  const C = P.comparable;
  const comparable = past
    .filter(
      (a) =>
        a.sport === 'run' &&
        (a.classification.kind === 'easy' || a.classification.kind === 'long') &&
        !a.classification.mixedPace &&
        !a.stoppedEarly &&
        a.avgHrBpm !== null &&
        a.paceSPerKm !== null &&
        (a.movingTimeS ?? 0) >= C.minMinutes * 60 &&
        !a.flags.some((f) => f.code === 'implausible_pace' || f.code === 'long_pauses') &&
        (a.elevationGainM === null || a.distanceM === null || a.elevationGainM / (a.distanceM / 1000) <= C.maxGainMPerKm) &&
        !off.has(a.localDate as string),
    )
    .map((a) => ({ id: a.id, date: a.localDate as LocalDate, cost: ((a.paceSPerKm as number) / 60) * (a.avgHrBpm as number), hr: a.avgHrBpm as number }));
  /** Comparable runs that cost clearly more, on enough days to rule out one tired week. */
  const costlier = (on: LocalDate, after: LocalDate | null): { pct: number; ids: string[] } | null => {
    const from = addDays(on, -C.windowDays);
    const recent = comparable.filter((c) => c.date > from && c.date <= on && (after === null || c.date > after));
    const before = comparable.filter((c) => c.date <= from && c.date > addDays(from, -C.baselineDays));
    if (recent.length < C.runs || before.length < C.runs) return null;
    const base = median(before.map((c) => c.cost));
    // Going slower on purpose also costs more beats per kilometre, but at a lower heart rate: that says nothing about form.
    const usualHr = median(before.map((c) => c.hr));
    const bad = recent.map((c) => ({ ...c, pct: (c.cost / base - 1) * 100 })).filter((c) => c.pct >= C.slowerPct && c.hr >= usualHr * C.sameHrShare);
    const days = [...new Set(bad.map((c) => c.date))].sort();
    if (days.length < C.runs || bad.length * 2 <= recent.length) return null;
    if (diffDays(days[days.length - 1] as LocalDate, days[0] as LocalDate) < C.minSpanDays) return null;
    return { pct: median(bad.map((c) => c.pct)), ids: bad.map((c) => c.id) };
  };

  /**
   * What several hard runs on different days agree on (`training.agreeRuns` of them over at least
   * `agreeSpanDays`): the slowest of the best ones, so every one of them is as good. Against a mark
   * that still holds, a stricter exponent keeps a quick short run from counting as a race.
   */
  const consistent = (on: LocalDate, distanceM: number, after: LocalDate | null, strict: boolean): { x: Effort; v: number } | null => {
    const best = new Map<LocalDate, { x: Effort; v: number }>();
    for (const x of training) {
      if (diffDays(on, x.date) > P.training.windowDays || (after !== null && x.date <= after)) continue;
      const v = Math.max(x.t * Math.pow(distanceM / x.d, k), strict ? x.t * Math.pow(distanceM / x.d, P.training.floorK) : 0);
      if (v < (best.get(x.date)?.v ?? Infinity)) best.set(x.date, { x, v });
    }
    const rows = [...best.values()].sort((a, b) => a.v - b.v);
    for (let n = P.training.agreeRuns; n <= rows.length; n++) {
      const days = rows.slice(0, n).map((r) => r.x.date).sort();
      if (diffDays(days[n - 1] as LocalDate, days[0] as LocalDate) >= P.training.agreeSpanDays) return rows[n - 1] as { x: Effort; v: number };
    }
    return null;
  };

  const breaks = (opts.confirmedInactivity ?? []).filter((b) => b.to <= asOf && diffDays(b.to, b.from) + 1 > P.break.freeDays);
  type Ev = { date: LocalDate; order: number; run: () => void };
  const events: Ev[] = [];
  for (const b of breaks) {
    events.push({
      date: b.to,
      order: 0,
      run: () => {
        if (!s || s.lastEvidenceDate >= b.to) return;
        scale(1 + Math.min(P.break.maxPct, (diffDays(b.to, b.from) + 1 - P.break.freeDays) * P.break.pctPerDay) / 100);
        s.reasons.push('confirmed_break');
        dropped = b.to;
      },
    });
  }
  const confirmedSince = (date: LocalDate, after: LocalDate) => breaks.some((b) => b.to > after && b.to <= date) || costlier(date, after) !== null;
  for (const e of efforts) {
    events.push({
      date: e.date,
      order: 1,
      run: () => {
        if (e.kind === 'max_test') {
          const real = target !== null && Math.abs(e.d - target) / target <= P.measuredDistanceTolerancePct;
          if (!real && measuredUntil !== null && e.date <= measuredUntil) return;
          if (real) measuredUntil = addDays(e.date, P.measuredDays);
          const marks = s !== null && (s.basis === 'marks' || s.basis === 'measured');
          const now = toRef(e);
          steppedDown = false;
          lastMark = e.date;
          if (real || !marks) return set(e, real ? 'measured' : 'marks', 'mark');
          const prev = s as FormEstimate;
          // A second look at a worse mark settles it: the first one now counts in full.
          const held = prev.pending !== null && now > value() ? toRef({ t: prev.pending.timeS, d: prev.pending.distanceM }) : null;
          const limit = (held ?? value()) * (1 + P.mark.fullDropPct / 100);
          if (now <= limit * (1 + 1e-9)) return set(e, 'marks', held !== null ? 'worse_mark_confirmed' : 'mark');
          if (confirmedSince(e.date, prev.lastEvidenceDate)) return set(e, 'marks', 'worse_mark_confirmed');
          const part = limit + (now - limit) * P.mark.firstShare;
          set(e, 'marks', 'worse_mark_part');
          scale(part / now);
          (s as unknown as FormEstimate).pending = { activityId: e.id, timeS: e.t, distanceM: e.d };
          (s as unknown as FormEstimate).askControl = true;
          return;
        }
        if (e.kind === 'estimate') {
          // A GPS estimate only serves while there is nothing better.
          if (s === null || (s.basis === 'estimate' && toRef(e) < value())) set(e, 'estimate', 'training');
          return;
        }
        training.push(e);
        if (measuredUntil !== null && e.date <= measuredUntil) return;
        // An old mark no longer says what training is worth: from then on training counts as it does
        // without one, and like there it can only improve the value.
        const oldMark = s !== null && (s.basis === 'marks' || s.basis === 'measured') && lastMark !== null && diffDays(e.date, lastMark) > P.maxAgeDays;
        if (s === null || s.basis === 'training' || s.basis === 'estimate' || oldMark) {
          // Training shows what the runner can do at least: between the fastest one and, of those
          // close to it, the one nearest to the distance.
          // Once there is a value, one good day does not move it: it takes several, on different days.
          const starting = opts.startedOn ? e.date <= opts.startedOn : !oldMark && diffDays(e.date, (training[0] as Effort).date) <= P.training.startDays;
          if (s !== null && s.basis !== 'estimate' && !starting) {
            const agreed = consistent(e.date, ref, s.basis === 'training' ? dropped : maxDate(dropped, s.lastEvidenceDate), false);
            if (agreed && agreed.v < value() - 1e-9) {
              set(agreed.x, 'training', 'training');
              scale(agreed.v / toRef(agreed.x));
            }
            return;
          }
          const pool = training.filter((x) => diffDays(e.date, x.date) <= P.maxAgeDays && (dropped === null || x.date > dropped));
          if (pool.length === 0) return;
          const fastest = pool.reduce((m, x) => (toRef(x) < toRef(m) ? x : m));
          const ratio = (x: Effort) => Math.max(ref / x.d, x.d / ref);
          const near = pool.filter((x) => toRef(x) <= toRef(fastest) * (1 + P.training.clusterPct / 100)).sort((a, b) => ratio(a) - ratio(b))[0] as Effort;
          const v = Math.sqrt(toRef(fastest) * toRef(near));
          if (s === null || s.basis === 'estimate' || v < value() - 1e-9) {
            set(near, 'training', 'training');
            scale(v / toRef(near));
          }
          return;
        }
        // With a mark, training can only improve it, and only when several runs agree.
        const cur = s as FormEstimate;
        const second = consistent(e.date, cur.distanceM, maxDate(dropped, cur.lastEvidenceDate), true);
        // While a worse mark waits, agreeing training also limits how bad it can turn out to be.
        if (second && cur.pending) {
          const shown = second.v * Math.pow(cur.pending.distanceM / cur.distanceM, k);
          if (shown < cur.pending.timeS) cur.pending = { ...cur.pending, timeS: shown };
        }
        if (second && second.v < cur.timeS - 1e-9) {
          const at = cur.distanceM;
          set(second.x, 'marks', 'training');
          (s as FormEstimate).timeS = second.v;
          (s as FormEstimate).distanceM = at;
        }
      },
    });
  }
  for (const c of comparable) {
    events.push({
      date: c.date,
      order: 2,
      run: () => {
        if (!s || steppedDown || (measuredUntil !== null && c.date <= measuredUntil)) return;
        const bad = costlier(c.date, s.lastEvidenceDate);
        if (!bad) return;
        if (s.pending) {
          const p: { activityId: string; timeS: number; distanceM: number } = s.pending;
          s.timeS = p.timeS;
          s.distanceM = p.distanceM;
          s.pending = null;
          s.reasons.push('worse_mark_confirmed');
        } else {
          scale(1 + Math.min(C.maxPct, bad.pct / 2) / 100);
          s.reasons.push('comparable_runs');
        }
        dropped = c.date;
        s.askControl = true;
        s.usedIds.push(...bad.ids);
        steppedDown = true; // once, until a mark says more
      },
    });
  }
  events.sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order);
  for (const ev of events) ev.run();
  const out = s as FormEstimate | null;
  if (!out) return null;

  // What is not known widens the slow end; it never moves the value.
  const age = diffDays(asOf, out.lastEvidenceDate);
  const stale = Math.min(P.stale.maxPct, (Math.max(0, age - P.stale.freeDays) / 14) * P.stale.pctPer14Days);
  const lastRun = runDays[runDays.length - 1];
  const silent = lastRun ? diffDays(asOf, lastRun) - P.break.freeDays : 0;
  const quiet = silent > 0 ? Math.min(P.break.maxPct, silent * P.break.pctPerDay) : 0;
  const pend = out.pending ? (formTimeAt({ timeS: out.pending.timeS, distanceM: out.pending.distanceM }, out.distanceM, rules) / out.timeS - 1) * 100 : 0;
  return { ...out, slowExtraPct: Math.max(stale, quiet, pend), askControl: out.askControl || quiet > 0 };
}
