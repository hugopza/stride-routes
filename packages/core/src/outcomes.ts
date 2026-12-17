import type { Assimilation, CheckIn, ClassifiedActivity, LocalDate, PlanItem, Reason, RulesConfig, SessionOutcome, SessionStatus, SessionType } from './types';
import { DEFAULT_RULES, RULE_IDS } from './rules';
import { addDays, diffDays } from './dates';
import { SESSION_LIBRARY, buildRunSession } from './library';
import type { WorkBlocksResult } from './splits';
import { isKeyRun, minEasyM, shortenKey, shortestWorkMin, withSpec, workMinutes, type RebuildContext } from './rolling';
import { rpeMid } from './units';

/** Key session that says something about the next one: tests measure, they are not judged here. */
const isKey = (i: PlanItem) => isKeyRun(i) && i.sessionType !== 'test';
const isRun = (a: ClassifiedActivity) => a.sport === 'run' || a.sport === 'trail_run';

export interface AssessInput {
  items: PlanItem[];
  activities: ClassifiedActivity[];
  checkIns?: CheckIn[] | null;
  asOf: LocalDate;
  /** `evaluateWorkBlocks` per activity id, when the run has its detail. */
  blocks?: Record<string, WorkBlocksResult | null | undefined>;
  /** Effort of the work blocks alone per activity id, when the runner gave it. The effort of the whole run is another thing. */
  blockRpe?: Record<string, number | null | undefined>;
}

/**
 * HEUR-021: how each hard session of the last weeks went. Only facts count: what was run,
 * the effort the runner gave, the work blocks when they can be read, and pain that day. With
 * none of them the answer is `unknown`, which is neither a success nor a failure.
 * Today counts as soon as there is a run; without one the day is not over yet.
 */
export function assessSessions(input: AssessInput, rules: RulesConfig = DEFAULT_RULES): SessionOutcome[] {
  const O = rules.training.outcomes;
  const { asOf } = input;
  const from = addDays(asOf, -O.lookbackDays);
  const planned = input.items.filter((i) => i.kind === 'run' && i.run && i.date >= from && i.date <= asOf && (isKey(i) || i.sessionType === 'long'));
  const runs = input.activities.filter((a) => isRun(a) && a.localDate !== null);
  const taken = new Set<string>();
  const out: SessionOutcome[] = [];
  for (const i of planned.slice().sort((a, b) => a.date.localeCompare(b.date))) {
    const size = (a: ClassifiedActivity) => Math.abs((a.distanceM ?? 0) - (i.distanceM ?? 0));
    const same = runs.filter((a) => a.localDate === i.date && !taken.has(a.id)).sort((a, b) => Number(b.classification.isHard) - Number(a.classification.isHard) || size(a) - size(b))[0];
    // Done a day late: only a run that was clearly a hard one, on a day with no other plan for it.
    const next = addDays(i.date, 1);
    const late = same || next > asOf || input.items.some((x) => x.kind === 'run' && x.date === next) ? undefined : runs.find((a) => a.localDate === next && !taken.has(a.id) && a.classification.isHard);
    const a = same ?? late ?? null;
    // Pain explains the session only when it was not there before: a paused session is not judged.
    const pain = (input.checkIns ?? []).some((c) => c.date === (a?.localDate ?? i.date) && c.pain && (c.pain.severity ?? 1) > 0);
    if (a) taken.add(a.id);
    else if (i.blockedBySafety === true || i.date === asOf) continue;
    // Cut short by a discomfort the runner has set aside: it says nothing about the work.
    if (a && (input.checkIns ?? []).some((c) => c.date === a.localDate && c.hadPainSetAside) && cutShort(i, a, O)) continue;
    const status: SessionStatus = a === null ? (pain ? 'paused_for_pain' : 'not_recorded') : judge(i, a, pain, input.blocks?.[a.id] ?? null, input.blockRpe?.[a.id] ?? null, O);
    out.push({ itemId: i.id, date: a?.localDate ?? i.date, sessionType: i.sessionType as SessionType, isKey: isKey(i), status, workMin: Math.round(workMinutes(i) * 10) / 10, activityId: a?.id ?? null });
  }
  return out.map((o, n) => (o.isKey && o.activityId !== null ? { ...o, assimilated: assimilation(o, out.slice(n + 1).find((x) => x.isKey) ?? null, input, rules) } : o));
}

/**
 * How the body took a key session, apart from having done it: answers and pain of the next days,
 * effort and heart rate of the next easy run against the usual ones, and the next key session.
 * A single weak sign is a normal day after hard work: it decides nothing.
 */
function assimilation(o: SessionOutcome, next: SessionOutcome | null, input: AssessInput, rules: RulesConfig): Assimilation {
  const R = rules.training.outcomes.response;
  const C = rules.prediction.comparable;
  const { asOf } = input;
  let good = false;
  let weak = 0;
  const answers = (input.checkIns ?? []).filter((c) => c.date >= o.date && c.date <= addDays(o.date, R.days) && c.date <= asOf && (next === null || c.date < next.date));
  if (answers.some((c) => c.pain && (c.pain.severity ?? 1) > 0)) return 'no';
  if (next && (next.status === 'failed' || next.status === 'cut_short' || next.status === 'paused_for_pain')) return 'no';
  const L = rules.load;
  const poor = (c: CheckIn) => (c.fatigue ?? 0) >= L.poorRecoveryFatigueMin || (c.legFatigue ?? 0) >= L.poorRecoveryLegFatigueMin || (c.mood ?? 5) <= 2;
  weak += new Set(answers.filter(poor).map((c) => c.date)).size;
  good ||= answers.some((c) => c.date > o.date && (c.mood ?? 0) >= R.goodMood && !poor(c)) || next?.status === 'done';
  const easy = input.activities.filter((a) => isRun(a) && a.localDate !== null && (a.classification.kind === 'easy' || a.classification.kind === 'long') && !a.classification.mixedPace);
  const after = easy.filter((a) => (a.localDate as string) > o.date && (a.localDate as string) <= addDays(o.date, R.easyRunDays) && (a.localDate as string) <= asOf && (next === null || (a.localDate as string) < next.date)).sort((a, b) => (a.localDate as string).localeCompare(b.localDate as string))[0];
  if (after) {
    const felt = rpeMid(after.rpe);
    if (felt !== null) {
      if (felt >= R.easyRpeHigh) weak++;
      else if (felt <= rules.fitness.zones.rpe.easy.max) good = true;
    }
    // Heartbeats per kilometre, only at a heart rate like the usual one: slower on purpose says nothing.
    const beats = (a: ClassifiedActivity) => (a.avgHrBpm !== null && a.paceSPerKm !== null && (a.movingTimeS ?? 0) >= C.minMinutes * 60 ? { cost: a.avgHrBpm * a.paceSPerKm, hr: a.avgHrBpm } : null);
    const base = easy.filter((a) => (a.localDate as string) < o.date && diffDays(o.date, a.localDate as LocalDate) <= R.baselineDays).map(beats).filter((b): b is { cost: number; hr: number } => b !== null);
    const now = beats(after);
    if (now && base.length >= R.baselineRuns) {
      const mid = (xs: number[]) => xs.sort((a, b) => a - b)[xs.length >> 1] as number;
      const dearer = (now.cost / mid(base.map((b) => b.cost)) - 1) * 100;
      if (dearer >= C.slowerPct && now.hr >= mid(base.map((b) => b.hr)) * C.sameHrShare) weak++;
      else if (dearer <= C.slowerPct / 2) good = true;
    }
  }
  return weak >= R.weakSigns ? 'no' : good && weak === 0 ? 'yes' : 'unknown';
}

/**
 * A key session was not assimilated: weekly volume takes no step up until this date. A later one
 * that was ends it; a later one nobody knows about does not.
 */
export function growthHeldUntil(outcomes: SessionOutcome[] | null | undefined, today: LocalDate, rules: RulesConfig = DEFAULT_RULES): LocalDate | null {
  const last = (outcomes ?? []).filter((x) => x.isKey && x.date <= today && (x.assimilated === 'yes' || x.assimilated === 'no')).sort((a, b) => a.date.localeCompare(b.date)).pop();
  const until = last?.assimilated === 'no' ? addDays(last.date, rules.training.outcomes.response.holdDays) : null;
  return until !== null && until >= today ? until : null;
}

/** Short of the plan in distance AND in time: running slower to the same time is not cutting it short. */
const cutShort = (i: PlanItem, a: ClassifiedActivity, O: RulesConfig['training']['outcomes']) => a.stoppedEarly || (a.distanceM !== null && i.distanceM !== null && a.distanceM < i.distanceM * O.cutShortShare && !(SESSION_LIBRARY[i.run?.type ?? 'easy'].continuous && a.movingTimeS !== null && i.durationMin > 0 && a.movingTimeS >= i.durationMin * 60 * O.cutShortShare));

function judge(i: PlanItem, a: ClassifiedActivity, pain: boolean, blocks: WorkBlocksResult | null, blockRpe: number | null, O: RulesConfig['training']['outcomes']): SessionStatus {
  const rpe = a.rpe === null ? null : rpeMid(a.rpe);
  const short = cutShort(i, a, O);
  if (pain && (short || a.stoppedEarly)) return 'paused_for_pain';
  if ((rpe !== null && rpe >= O.failedRpe) || (blockRpe !== null && blockRpe >= O.failedRpe)) return 'failed';
  if (blocks?.status === 'matched') {
    const slow = blocks.blocks.filter((b) => b.verdict === 'slower').length;
    if (slow * 2 >= blocks.planned) return 'failed';
  }
  if (short) return 'cut_short';
  if (blockRpe !== null) return blockRpe >= O.borderlineRpe || (rpe !== null && rpe >= O.borderlineRpe) ? 'borderline' : blockRpe <= O.easyRpe ? 'unknown' : 'done';
  // As easy as a jog and nothing in the run says it was faster: the planned work was probably not done.
  if (rpe !== null && rpe <= O.easyRpe && !a.classification.isHard && blocks?.status !== 'matched') return 'unknown';
  if (rpe !== null) return rpe >= O.borderlineRpe ? 'borderline' : 'done';
  if (blocks?.status === 'matched' && blocks.blocks.length >= blocks.planned && blocks.blocks.every((b) => b.verdict === 'in' || b.verdict === 'faster')) return 'done';
  return 'unknown';
}

const BACK: Reason = { key: 'after_pain_dose', ruleId: RULE_IDS.sessionOutcome, text: 'Primera sessió de ritme curta: fa poc que has tingut una molèstia. Si va bé, la següent ja puja.' };

const TEXT: Partial<Record<SessionStatus, string>> = {
  failed: 'l’última sessió de ritme va ser massa exigent',
  paused_for_pain: 'l’última sessió de ritme es va aturar per dolor',
  cut_short: 'l’última sessió de ritme va quedar a mitges',
  borderline: 'l’última sessió de ritme va anar al límit',
  not_recorded: 'l’última sessió de ritme no consta com a feta',
};

/**
 * HEUR-021: the next key session answers to the last one at once. Failed or stopped by pain:
 * less work. Cut short, at the limit or not recorded: the same work again at most. Completed:
 * a limited step over what has been handled. Two failures in a row ease the next seven days.
 * Sessions are only ever reduced here, and doing it twice changes nothing.
 */
export function applyOutcomes(
  items: PlanItem[],
  o: { outcomes?: SessionOutcome[] | null; /** Last day with pain. */ painOn?: LocalDate | null; today: LocalDate; weeklyM: number; ctx: RebuildContext; /** New plan: work of the first key session when nothing is known about earlier ones. */ firstWorkMin?: number; onChange?: (before: PlanItem, after: PlanItem | null, why: Reason) => void },
): PlanItem[] {
  const { today, ctx } = o;
  const O = ctx.rules.training.outcomes;
  const keys = (o.outcomes ?? []).filter((x) => x.isKey && x.date <= today && diffDays(today, x.date) <= O.lookbackDays).sort((a, b) => a.date.localeCompare(b.date));
  const last = keys[keys.length - 1];
  // Back from a pain and no key session since: the first one is short, whatever was planned.
  const { afterPainDays } = ctx.rules.training.season;
  const painOn = o.painOn && diffDays(today, o.painOn) <= afterPainDays ? o.painOn : null;
  const firstBack = painOn !== null && !keys.some((k) => k.date > painOn && (k.status === 'done' || k.status === 'borderline'));
  if (!last && o.firstWorkMin === undefined && !firstBack) return items;
  let out = items.slice();
  const put = (item: PlanItem, next: PlanItem | null, why: Reason) => {
    out = next ? out.map((i) => (i === item ? next : i)) : out.filter((i) => i !== item);
    o.onChange?.(item, next, why);
  };
  const done = new Set(keys.filter((k) => k.date === today).map((k) => k.itemId));
  const open = () => out.filter((i) => i.kind === 'run' && i.run && !i.locked && i.date >= today && !done.has(i.id) && i.blockedBySafety !== true).sort((a, b) => a.date.localeCompare(b.date));
  const step = (m: number) => m + Math.max(O.maxStepMin, (m * O.maxStepPct) / 100);

  if (!last) {
    // Nothing known yet: start low and go up from what is already planned.
    const fixed = out.filter((i) => isKey(i) && i.locked && i.date >= today).map(workMinutes);
    let limit = fixed.length > 0 ? step(Math.max(...fixed)) : firstBack ? Math.min(O.minKeyMin, o.firstWorkMin ?? Infinity) : (o.firstWorkMin as number);
    const why: Reason = firstBack && fixed.length === 0 ? BACK : { key: 'dose_step', ruleId: RULE_IDS.sessionOutcome, text: 'La feina a ritme comença baixa i puja a poc a poc.' };
    for (const i of open().filter(isKey)) {
      const work = workMinutes(i);
      const spec = work > limit ? shortenKey(i, { maxWorkMin: limit }, ctx) : null;
      if (spec) put(i, withSpec(i, spec, why), why);
      limit = step(Math.min(work, limit));
    }
    return out;
  }

  // ── two in a row
  const prev = keys[keys.length - 2];
  const bad = (x?: SessionOutcome) => x?.status === 'failed' || x?.status === 'cut_short';
  const easing = bad(last) && bad(prev) && (last.status === 'failed' || prev?.status === 'failed');
  const easeUntil = addDays(last.date, O.easeDays);
  if (easing) {
    const why: Reason = { key: 'ease_week', ruleId: RULE_IDS.sessionOutcome, text: 'Més suau: les dues últimes sessions de ritme no han sortit. Uns dies amb menys càrrega ajuden a assimilar-les.' };
    const easyMin = minEasyM(o.weeklyM, ctx.easyPaceSPerKm, ctx.rules);
    for (const i of open()) {
      if (i.date > easeUntil || i.reasons.some((r) => r.key === why.key) || !i.run) continue;
      if (i.sessionType === 'test' || SESSION_LIBRARY[i.run.type].continuous) {
        const d = i.distanceM ?? 0;
        const type = i.sessionType === 'test' ? 'easy' : i.run.type;
        const spec = buildRunSession(type, { paces: ctx.paces, easyPaceSPerKm: ctx.easyPaceSPerKm, targetDistanceM: Math.floor(Math.max(d * O.easeVolumeFactor, Math.min(d, easyMin)) / 100) * 100, maxMinutes: i.durationMin, rules: ctx.rules });
        if (spec && spec.estDistanceM < d) put(i, withSpec(i, spec, why), why);
      }
    }
  }

  // ── dose of the next key sessions
  const base = last.workMin;
  // Work without a result counts for one step over what was known before it at most, however long it
  // was planned, and the next dose does not pass that step either.
  let known: number | null = null;
  let before: number | null = null;
  for (const k of keys) {
    if (k.status !== 'done' && k.status !== 'borderline' && k.status !== 'unknown') continue;
    before = known;
    known = Math.max(known ?? 0, k.status === 'unknown' && known !== null ? Math.min(k.workMin, step(known)) : k.workMin);
  }
  const handled = known ?? 0;
  const reduced = last.status === 'failed' || last.status === 'paused_for_pain';
  const less = Math.max(base * O.reduceFactor, Math.min(base, O.minKeyMin));
  // Without a result there is no proof the work was handled: half a step.
  let limit = easing ? base * O.easeKeyFactor : reduced ? less : last.status === 'done' ? (last.assimilated === 'no' ? handled : step(handled)) : last.status === 'unknown' ? Math.min((handled + step(handled)) / 2, before === null ? Infinity : step(before)) : base;
  const held = firstBack && limit > O.minKeyMin;
  if (held) limit = O.minKeyMin;
  let answered = !reduced;
  let resumed = !easing;
  // Sessions that are already fixed (the week before, when a new one is added) are steps too.
  const fixed = out.filter((i) => i.kind === 'run' && i.run && i.locked && i.date >= today && !done.has(i.id) && i.blockedBySafety !== true && isKey(i));
  for (const i of [...open().filter(isKey), ...fixed].sort((a, b) => a.date.localeCompare(b.date))) {
    const work = workMinutes(i);
    if (i.locked) {
      limit = Math.max(limit, step(Math.min(work, limit)));
      continue;
    }
    // The easing lasts some days, not until the next good session: then key work comes back, reduced.
    const eased = easing && i.date <= easeUntil;
    if (!eased && !resumed) {
      resumed = true;
      limit = Math.max(limit, less);
    }
    // Less than the failed session may still be more than its own share: the next one always gives
    // way, once, unless it is already the shortest there is.
    if (!answered && !eased) {
      answered = true;
      if (!i.reasons.some((r) => r.key === 'after_outcome' && r.params?.of === last.itemId)) limit = Math.min(limit, Math.max(work * O.reduceFactor, Math.min(work, O.minKeyMin)));
    }
    if (work > limit + 1e-9) {
      const said = TEXT[last.status] ?? (last.assimilated === 'no' ? 'el cos encara no ha assimilat l’última sessió de ritme' : undefined);
      const why: Reason = eased
        ? { key: 'ease_week', ruleId: RULE_IDS.sessionOutcome, text: 'Més suau: les dues últimes sessions de ritme no han sortit. Uns dies amb menys càrrega ajuden a assimilar-les.' }
        : said
          ? { key: 'after_outcome', ruleId: RULE_IDS.sessionOutcome, text: `${reduced ? 'Menys feina' : 'Sense augmentar la feina'}: ${said}.`, params: { of: last.itemId } }
          : held ? BACK : { key: 'dose_step', ruleId: RULE_IDS.sessionOutcome, text: 'La feina a ritme puja a poc a poc des del que has fet fins ara.' };
      // The shortest version when even that is above the limit: one easier session, not none.
      const spec = (eased && limit < O.minKeyMin ? null : shortenKey(i, { maxWorkMin: limit }, ctx)) ?? (eased ? null : shortenKey(i, { maxWorkMin: shortestWorkMin(i) }, ctx));
      if (spec && workMinutes({ ...i, run: spec }) >= work) continue;
      if (spec) put(i, withSpec(i, spec, why), why);
      else {
        const easy = buildRunSession('easy', { paces: ctx.paces, easyPaceSPerKm: ctx.easyPaceSPerKm, targetDistanceM: Math.floor(((i.distanceM ?? 0) * O.reduceFactor) / 100) * 100, maxMinutes: i.durationMin, rules: ctx.rules });
        put(i, easy ? withSpec(i, easy, why) : null, why);
      }
      limit = step(Math.min(work, limit));
    } else limit = Math.max(limit, step(work));
  }
  return out;
}
