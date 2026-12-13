import type { LoadSummary, LocalDate, PaceZone, PlanItem, Range, Reason, RulesConfig, RunSessionSpec } from './types';
import { DEFAULT_RULES, RULE_IDS } from './rules';
import { addDays, diffDays } from './dates';
import { SESSION_LIBRARY, buildRunSession } from './library';
import { formatDistance } from './units';

/** Metres per day: what was run, then what is planned. */
export type DaySeries = (date: LocalDate) => number;

/**
 * Done before `today`, planned from then on; today counts whichever is larger. Days between the
 * last one the load knows about and today are not zero, they are unknown: what was planned counts.
 */
export function loadSeries(load: Pick<LoadSummary, 'runByDate' | 'asOf'>, items: PlanItem[], today: LocalDate): DaySeries {
  const planned = new Map<LocalDate, number>();
  for (const i of items) if (i.kind === 'run' && (i.date >= today || i.date > load.asOf) && i.blockedBySafety !== true) planned.set(i.date, (planned.get(i.date) ?? 0) + (i.distanceM ?? 0));
  return (d) => (d >= today || d > load.asOf ? Math.max(load.runByDate[d] ?? 0, planned.get(d) ?? 0) : (load.runByDate[d] ?? 0));
}

const sum7 = (s: DaySeries, end: LocalDate) => {
  let t = 0;
  for (let k = 0; k < 7; k++) t += s(addDays(end, -k));
  return t;
};

/**
 * HEUR-018: most metres the seven days ending on `end` may hold: +20 % or +1.5 km over the
 * best of the four windows before them. A runner who has just started (nothing in the four
 * weeks before the first run) has no full window to compare with yet: the first week may reach
 * the starter volume, and the second one is compared with the first.
 */
export function rollingCapM(series: DaySeries, end: LocalDate, rules: RulesConfig = DEFAULT_RULES): number {
  const R = rules.training.rolling;
  let ref = 0;
  for (let w = 1; w <= R.compareWindows; w++) ref = Math.max(ref, sum7(series, addDays(end, -7 * w)));
  let first: LocalDate | null = null;
  let empty = 0;
  // Start of the current stretch of running, going back.
  for (let k = 0; k < 14 + 28; k++) {
    const d = addDays(end, -k);
    if (series(d) > 0) {
      first = d;
      empty = 0;
    } else if (++empty >= 28) break;
  }
  const since = first === null ? 0 : diffDays(end, first);
  if (since < 7) return Math.max(rules.training.starterWeeklyM, ref * (1 + R.maxPct / 100), ref + R.minStepM);
  if (since < 14) ref = Math.max(ref, sum7(series, addDays(first as LocalDate, 6)));
  return Math.max(ref * (1 + R.maxPct / 100), ref + R.minStepM);
}

export const windowM = sum7;

/** The runner is in the first two weeks after nothing at all: there is no level to measure yet. */
export function isNewcomer(load: Pick<LoadSummary, 'runByDate'>, today: LocalDate): boolean {
  const dates = Object.keys(load.runByDate).filter((d) => d < today && (load.runByDate[d] ?? 0) > 0).sort();
  let first: LocalDate | null = null;
  for (const d of dates) if (first === null || diffDays(d, dates[dates.indexOf(d) - 1] as LocalDate) >= 28) first = d;
  return first === null || diffDays(today, dates[dates.length - 1] as LocalDate) >= 28 || diffDays(today, first) < 14;
}

/** Most metres in seven days, among the four weeks before `today`. */
export function bestRecentWindowM(load: Pick<LoadSummary, 'runByDate'>, today: LocalDate): number {
  const done: DaySeries = (d) => load.runByDate[d] ?? 0;
  return Math.max(...[1, 8, 15, 22].map((k) => sum7(done, addDays(today, -k))));
}

/**
 * Volume a plan may start from at least: the starter week, reached one step at a time. In the
 * first four weeks after a break the weeks before it still tell whether the runner was there
 * already: having begun the starter week does not make it smaller. The rolling cap still rules.
 */
export function starterLevelM(load: Pick<LoadSummary, 'runByDate' | 'comeback'>, recentM: number, today: LocalDate, rules: RulesConfig = DEFAULT_RULES): number {
  const T = rules.training;
  const c = load.comeback;
  const before = c && c.firstAfter !== null && diffDays(today, c.firstAfter) < 28 ? c.beforeWeeklyM : 0;
  return recentM <= 0 || isNewcomer(load, today) ? T.starterWeeklyM : Math.min(T.starterWeeklyM, Math.max(recentM, before, bestRecentWindowM(load, today)) + T.rolling.minStepM);
}

/** Shortest easy run worth doing, in metres: 25 min once there is enough weekly volume (HEUR-019). */
export function minEasyM(weeklyM: number, easyPaceSPerKm: number, rules: RulesConfig = DEFAULT_RULES): number {
  const T = rules.training;
  const byTime = (min: number) => Math.ceil((min * 60 * 1000) / easyPaceSPerKm / 100) * 100;
  return weeklyM >= T.easy.minMinutesFromWeeklyM ? Math.max(T.minRunM, byTime(T.easy.minMinutes)) : Math.max(T.minRunM, byTime(T.minRunMinutes));
}

export interface RebuildContext {
  paces: Partial<Record<PaceZone, Range | null>>;
  easyPaceSPerKm: number;
  rules: RulesConfig;
}

/** Same item with another session: keeps its place, its day and its reasons. */
export function withSpec(item: PlanItem, spec: RunSessionSpec, why: Reason): PlanItem {
  const tpl = SESSION_LIBRARY[spec.type];
  const asEasy = spec.type !== item.sessionType;
  return {
    ...item,
    sessionType: spec.type,
    title: asEasy ? tpl.title : item.title,
    intensity: tpl.intensity,
    isHard: tpl.isHard,
    durationMin: spec.estDurationMin,
    distanceM: spec.estDistanceM,
    window: item.window ? { startMin: item.window.startMin, endMin: item.window.startMin + spec.estDurationMin } : null,
    run: spec,
    reasons: [...item.reasons.filter((r) => r.key !== why.key && !(asEasy && (r.ruleId === RULE_IDS.oneQualityPerWeek || r.key === 'hard_spacing'))), why],
  };
}

/** The same session with the paces of today, or null when none moves 1 % or more. */
export function withPaces(spec: RunSessionSpec, paces: Partial<Record<PaceZone, Range | null>>): RunSessionSpec | null {
  let moved = false;
  const now = (zone: PaceZone, old: Range | null): Range | null => {
    const p = paces[zone] ?? null;
    if (!p || (old && Math.abs((p.min + p.max) / (old.min + old.max) - 1) < 0.01)) return old;
    moved = true;
    return p;
  };
  const main = SESSION_LIBRARY[spec.type].continuous ? (spec.blocks[0]?.zone ?? 'easy') : null;
  const blocks = spec.blocks.map((b) => ({ ...b, paceSPerKm: b.paceSPerKm === null && b.zone === 'test' ? null : now(b.zone, b.paceSPerKm) }));
  const paceSPerKm = main ? (blocks[0]?.paceSPerKm ?? spec.paceSPerKm) : spec.paceSPerKm;
  return moved ? { ...spec, blocks, paceSPerKm } : null;
}

const floor100 = (m: number) => Math.floor(m / 100 + 1e-9) * 100;
export const workMinutes = (i: PlanItem): number => (i.run ? i.run.intensityMinutes.moderate + i.run.intensityMinutes.high : 0);
export const isKeyRun = (i: PlanItem): boolean => i.kind === 'run' && i.run !== null && !SESSION_LIBRARY[i.run.type].continuous;

/** Minutes of work of the shortest version of a session. */
export function shortestWorkMin(item: PlanItem): number {
  if (!item.run) return 0;
  const work = SESSION_LIBRARY[item.run.type].variants.map((v) => v.reduce((a, b) => a + (b.zone === 'easy' ? 0 : b.reps * (b.workMin ?? 0)), 0));
  return work.length > 0 ? Math.min(...work) : 0;
}

/** A shorter version of a key session, with less work or a shorter warm-up. Never a longer one. */
export function shortenKey(item: PlanItem, limits: { maxDistanceM?: number; maxWorkMin?: number }, ctx: RebuildContext): RunSessionSpec | null {
  if (!item.run) return null;
  const type = item.run.type;
  const work = workMinutes(item);
  const maxWork = Math.min(work, limits.maxWorkMin ?? Infinity);
  const maxRep = Math.max(0, ...item.run.blocks.map((b) => b.workMin ?? 0));
  const goal = item.run.blocks.some((b) => b.zone === 'goal');
  const testM = type === 'test' ? (item.run.blocks[0]?.workDistanceM ?? undefined) : undefined;
  const S = ctx.rules.training.shortWarmup;
  const make = (warmupMin: number, cooldownMin: number) =>
    buildRunSession(type, {
      paces: ctx.paces,
      easyPaceSPerKm: ctx.easyPaceSPerKm,
      maxMinutes: item.durationMin,
      maxDistanceM: Math.min(item.distanceM ?? Infinity, limits.maxDistanceM ?? Infinity),
      ...(type === 'test' ? {} : { maxWorkMin: maxWork }),
      ...(maxRep > 0 && goal ? { maxRepMin: maxRep } : {}),
      ...(goal ? { raceZone: 'goal' as const } : {}),
      ...(testM ? { testDistanceM: testM } : {}),
      warmupMin,
      cooldownMin,
      rules: ctx.rules,
    });
  const full = make(item.run.warmupMin, item.run.cooldownMin);
  if (SESSION_LIBRARY[type].warmupMin <= S.warmupMin) return full;
  const brief = make(Math.min(S.warmupMin, item.run.warmupMin), Math.min(S.cooldownMin, item.run.cooldownMin));
  const w = (s: RunSessionSpec | null) => (s ? s.intensityMinutes.moderate + s.intensityMinutes.high : -1);
  return w(brief) > w(full) ? brief : full;
}

/**
 * HEUR-018: no seven days in a row above the cap. What gives way, in order: easy running down
 * to its minimum, part of the long run, a shorter key session, an easy run, and only at the end
 * what is left. Locked sessions and days already run are never touched, and nothing grows.
 */
export function fitRolling(
  items: PlanItem[],
  o: { load: Pick<LoadSummary, 'runByDate' | 'asOf'>; /** Days before `today`, for those the load does not cover. */ past?: PlanItem[]; /** Volume the plan wants for the seven days ending on a date. */ targetM?: (end: LocalDate) => number; today: LocalDate; from?: LocalDate; end: LocalDate; weeklyM: number; ctx: RebuildContext; onChange?: (before: PlanItem, after: PlanItem | null, why: Reason) => void },
): PlanItem[] {
  const { ctx, today, end } = o;
  const { rules } = ctx;
  const R = rules.training.rolling;
  const from = o.from ?? today;
  const easyMin = minEasyM(o.weeklyM, ctx.easyPaceSPerKm, rules);
  const past = (o.past ?? []).filter((i) => i.date < today);
  let out = items.slice();
  const changed = new Map<string, Reason>();
  const why = (cap: number): Reason => ({
    key: 'rolling_cap',
    ruleId: RULE_IDS.rollingLoad,
    text: `Ajustada perquè cap període de 7 dies passi de ${formatDistance(cap)}: com a màxim un ${R.maxPct} % o ${formatDistance(R.minStepM)} més que el millor dels quatre anteriors.`,
  });
  const apply = (item: PlanItem, next: PlanItem | null, r: Reason) => {
    out = next ? out.map((i) => (i === item ? next : i)) : out.filter((i) => i !== item);
    changed.set(item.id, r);
  };
  const cont = (item: PlanItem, targetM: number): RunSessionSpec | null => {
    if (!item.run) return null;
    const goalMin = item.sessionType === 'long' ? item.run.intensityMinutes.moderate : 0;
    const s = buildRunSession(item.run.type, { paces: ctx.paces, easyPaceSPerKm: ctx.easyPaceSPerKm, targetDistanceM: floor100(targetM), maxMinutes: item.durationMin, goalFinishMin: goalMin, rules });
    return s && s.estDistanceM < (item.distanceM ?? 0) ? s : null;
  };
  for (let d = from; d <= end; d = addDays(d, 1)) {
    for (let guard = 0; guard < 30; guard++) {
      const series = loadSeries(o.load, [...past, ...out], today);
      const cap = Math.min(rollingCapM(series, d, rules), o.targetM?.(d) ?? Infinity);
      const over = sum7(series, d) - cap;
      if (over <= rules.validator.distanceToleranceM) break;
      const r = why(cap);
      const inWin = out.filter((i) => i.kind === 'run' && !i.locked && i.blockedBySafety !== true && i.run && i.date >= from && i.date > addDays(d, -7) && i.date <= d && !(i.date === today && (o.load.runByDate[today] ?? 0) > 0));
      const easies = inWin.filter((i) => SESSION_LIBRARY[i.run!.type].continuous && i.sessionType !== 'long').sort((a, b) => (b.distanceM ?? 0) - (a.distanceM ?? 0) || b.date.localeCompare(a.date));
      const longs = inWin.filter((i) => i.sessionType === 'long').sort((a, b) => b.date.localeCompare(a.date));
      const keys = inWin.filter((i) => isKeyRun(i)).sort((a, b) => b.date.localeCompare(a.date));
      const tryCont = (item: PlanItem | undefined, floorM: number): boolean => {
        if (!item || (item.distanceM ?? 0) <= floorM + 1) return false;
        const s = cont(item, Math.max(floorM, (item.distanceM ?? 0) - Math.ceil(over / 100) * 100));
        if (!s) return false;
        apply(item, withSpec(item, s, r), r);
        return true;
      };
      if (tryCont(easies.find((e) => (e.distanceM ?? 0) > easyMin + 1), easyMin)) continue;
      const original = (i: PlanItem) => items.find((x) => x.id === i.id)?.distanceM ?? i.distanceM ?? 0;
      const long = longs.find((l) => (l.distanceM ?? 0) > Math.max(original(l) * R.longKeepShare, easyMin) + 100);
      if (tryCont(long, long ? Math.max(original(long) * R.longKeepShare, easyMin) : 0)) continue;
      const tryKey = (minShare: number): boolean => {
        for (const key of keys) {
          const first = items.find((x) => x.id === key.id) ?? key;
          const s = shortenKey(key, { maxDistanceM: (key.distanceM ?? 0) - Math.min(over, 100) }, ctx);
          if (!s || s.estDistanceM >= (key.distanceM ?? 0)) continue;
          if (s.type !== 'test' && s.intensityMinutes.moderate + s.intensityMinutes.high < workMinutes(first) * minShare) continue;
          apply(key, withSpec(key, s, r), r);
          return true;
        }
        return false;
      };
      if (tryKey(R.keyKeepShare)) continue;
      // In a week under the starter volume, two or three short runs are worth more than a long run on
      // its own, which would look like another gap the next week: the long run gives way first.
      if (cap < rules.training.starterWeeklyM && easies.length > 0 && tryCont(longs.find((l) => (l.distanceM ?? 0) > easyMin + 100), easyMin)) continue;
      // The shortest goes; between equals, the later one: the first run after a gap is the one that starts things again.
      const spare = easies.slice().sort((a, b) => (a.distanceM ?? 0) - (b.distanceM ?? 0) || b.date.localeCompare(a.date))[0];
      if (spare) {
        apply(spare, null, r);
        continue;
      }
      if (tryKey(0)) continue;
      if (tryCont(longs.find((l) => (l.distanceM ?? 0) > easyMin + 100), easyMin)) continue;
      const last = keys[0] ?? longs[0];
      if (!last) break; // only locked sessions and past days are left
      const easySpec = buildRunSession('easy', { paces: ctx.paces, easyPaceSPerKm: ctx.easyPaceSPerKm, targetDistanceM: floor100(Math.max(0, (last.distanceM ?? 0) - over)), maxMinutes: last.durationMin, rules });
      const fits = easySpec && easySpec.estDistanceM >= Math.min(easyMin, rules.training.minRunM) && easySpec.type !== last.sessionType;
      apply(last, fits ? withSpec(last, easySpec, r) : null, r);
    }
  }
  if (changed.size === 0) return out;

  // Trimming day by day may take more than needed: give back what fits under every window.
  const capAt = (series: DaySeries, d: LocalDate) => Math.min(rollingCapM(series, d, rules), o.targetM?.(d) ?? Infinity) + rules.validator.distanceToleranceM;
  const fits = (list: PlanItem[], before: PlanItem[]) => {
    const now = loadSeries(o.load, [...past, ...list], today);
    const was = loadSeries(o.load, [...past, ...before], today);
    for (let d = from; d <= end; d = addDays(d, 1)) {
      const w = sum7(now, d);
      // A window that was already over because of fixed days must not get any worse.
      if (w > capAt(now, d) && w > sum7(was, d) + 1e-6) return false;
      if (w > capAt(now, d) && capAt(was, d) >= sum7(was, d)) return false;
    }
    return true;
  };
  const rank = (i: PlanItem) => (isKeyRun(i) ? 0 : i.sessionType === 'long' ? 1 : 2);
  for (const orig of items.filter((i) => changed.has(i.id)).sort((a, b) => rank(a) - rank(b) || a.date.localeCompare(b.date))) {
    const cur = out.find((i) => i.id === orig.id) ?? null;
    const r = changed.get(orig.id) as Reason;
    const size = (i: PlanItem | null) => (i ? (i.distanceM ?? 0) : 0);
    const low = Math.max(size(cur), cur ? 0 : easyMin);
    const full = size(orig);
    for (let k = 0; k <= 8; k++) {
      const m = full - ((full - low) * k) / 8;
      if (cur && m <= size(cur) + 50) break;
      let next: PlanItem | null;
      if (k === 0) next = orig;
      else if (SESSION_LIBRARY[(orig.run as RunSessionSpec).type].continuous) {
        const s = cont(orig, m);
        next = s ? withSpec(orig, s, r) : null;
      } else {
        const s = shortenKey(orig, { maxDistanceM: m }, ctx);
        next = s && s.type === orig.run?.type ? withSpec(orig, s, r) : null;
      }
      if (!next || (cur && size(next) <= size(cur))) continue;
      const list = cur ? out.map((i) => (i === cur ? (next as PlanItem) : i)) : [...out, next].sort((a, b) => a.date.localeCompare(b.date));
      if (!fits(list, out)) continue;
      out = list;
      break;
    }
  }
  for (const orig of items) {
    const now = out.find((i) => i.id === orig.id) ?? null;
    if (now !== orig) o.onChange?.(orig, now, changed.get(orig.id) as Reason);
  }
  return out;
}
