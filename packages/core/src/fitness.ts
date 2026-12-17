import type {
  ActivityKind,
  BestEffort,
  Classification,
  ClassificationContext,
  ClassifiedActivity,
  ConfidenceLevel,
  EffortKind,
  FitnessProfile,
  LocalDate,
  NormalizedActivity,
  ObservedHrMax,
  PaceRange,
  PaceZone,
  Range,
  RawActivity,
  Reason,
  RulesConfig,
  RunWork,
  Sport,
  ValidationFlag,
  WorkEvidence,
} from './types';
import { DEFAULT_RULES, RULE_IDS } from './rules';
import { addDays, diffDays, isLocalDate, localDateTimeToInstant, toLocalDate, weekdayOf } from './dates';
import { HALF_MARATHON_M, normalizeRpe, paceFrom, parseDuration, parsePace, rpeMin, toMeters } from './units';
import { evaluateWorkBlocks, fastWorkS } from './splits';
import { effortTimeS, formEstimate, formThresholdPace, formTimeAt, isFormEvidence, type FormOptions } from './estimate';

const SPORT_MAP: Array<[RegExp, Sport]> = [
  [/trail/, 'trail_run'],
  [/run|jog|cursa|c[oó]rrer|carrera/, 'run'],
  [/ride|bike|bici|cycl|cicl/, 'ride'],
  [/hike|senderisme|excursi|trek/, 'hike'],
  [/walk|camina/, 'walk'],
  [/weight|strength|gym|for[cç]a|fuerza|crossfit|workout/, 'strength'],
];

function mapSport(label: string): Sport {
  const s = label.trim().toLowerCase().replace(/[\s_-]+/g, '');
  for (const [re, sport] of SPORT_MAP) if (re.test(s)) return sport;
  return 'other';
}

function flag(code: ValidationFlag['code'], severity: ValidationFlag['severity'], message: string, field?: string): ValidationFlag {
  return field ? { code, severity, message, field } : { code, severity, message };
}

const isRunSport = (s: Sport) => s === 'run' || s === 'trail_run';

/**
 * Normalize a raw activity into internal units (m, s, bpm, local date in tz) and
 * attach validation flags. Never invents data: anything missing or invalid is `null`.
 * `now` (optional instant) enables the future-date check.
 */
export function normalizeActivity(
  raw: RawActivity,
  rules: RulesConfig = DEFAULT_RULES,
  now?: string,
): NormalizedActivity {
  const flags: ValidationFlag[] = [];
  const timezone = raw.timezone ?? rules.timezone;
  const sport = mapSport(raw.sport);

  // ── date
  let startInstant: string | null = null;
  let localDate: LocalDate | null = null;
  const dateOnly: boolean = isLocalDate(raw.start);
  if (dateOnly) {
    localDate = raw.start;
    startInstant = localDateTimeToInstant(raw.start, 12 * 60, timezone);
  } else {
    const ms = Date.parse(raw.start);
    const hasZone = /(?:z|[+-]\d{2}:?\d{2})$/i.test(raw.start.trim());
    if (Number.isNaN(ms) || !hasZone) {
      flags.push(flag('invalid_date', 'error', 'Data invàlida o sense zona horària explícita.', 'start'));
    } else {
      startInstant = new Date(ms).toISOString();
      localDate = toLocalDate(ms, timezone);
    }
  }
  if (startInstant && now && Date.parse(startInstant) > Date.parse(now)) {
    flags.push(flag('future_date', 'warning', 'L’activitat té una data futura.', 'start'));
  }

  // ── distance
  let distanceM: number | null = null;
  if (raw.distance !== null && raw.distance !== undefined) {
    const v = raw.distance.value;
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
      flags.push(flag('invalid_distance', 'error', 'Distància no vàlida.', 'distance'));
    } else {
      distanceM = toMeters(v, raw.distance.unit);
    }
  }

  // ── times
  const parseTime = (v: number | string | null | undefined, field: string): number | null => {
    if (v === null || v === undefined) return null;
    const s = parseDuration(v);
    if (s === null || s <= 0) {
      flags.push(flag('invalid_duration', 'error', 'Durada no vàlida.', field));
      return null;
    }
    return s;
  };
  let movingTimeS = parseTime(raw.movingTime, 'movingTime');
  const elapsedTimeS = parseTime(raw.elapsedTime, 'elapsedTime');
  if (movingTimeS === null && raw.avgPace && distanceM !== null) {
    const pace = parsePace(raw.avgPace.value, raw.avgPace.per);
    if (pace !== null) movingTimeS = (distanceM / 1000) * pace;
    else flags.push(flag('invalid_duration', 'error', 'Ritme no vàlid.', 'avgPace'));
  }
  let pausedTimeS: number | null = null;
  if (movingTimeS !== null && elapsedTimeS !== null) {
    if (movingTimeS > elapsedTimeS + 1) {
      flags.push(flag('moving_exceeds_elapsed', 'warning', 'El temps en moviment supera el temps total.', 'movingTime'));
    } else {
      pausedTimeS = Math.max(0, elapsedTimeS - movingTimeS);
      if (elapsedTimeS > 0 && pausedTimeS / elapsedTimeS > rules.fitness.plausibility.longPauseRatio) {
        flags.push(flag('long_pauses', 'info', 'Pauses llargues: el ritme en moviment no és comparable amb un esforç continu.'));
      }
    }
  }
  const effectiveTime = movingTimeS ?? elapsedTimeS;

  // ── HR
  const p = rules.fitness.plausibility;
  const cleanHr = (v: number | null | undefined, field: string): number | null => {
    if (v === null || v === undefined) return null;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < p.minHrBpm || v > p.maxHrBpm) {
      flags.push(flag('implausible_hr', 'warning', 'Freqüència cardíaca poc plausible; s’ignora.', field));
      return null;
    }
    return v;
  };
  const avgHrBpm = cleanHr(raw.avgHr, 'avgHr');
  const maxHrBpm = cleanHr(raw.maxHr, 'maxHr');
  if (avgHrBpm !== null && maxHrBpm !== null && avgHrBpm > maxHrBpm) {
    flags.push(flag('avg_hr_above_max_hr', 'warning', 'La FC mitjana supera la FC màxima registrada.', 'avgHr'));
  }

  // ── RPE
  const rpe = normalizeRpe(raw.rpe);
  if (raw.rpe !== null && raw.rpe !== undefined && rpe === null) {
    flags.push(flag('invalid_rpe', 'warning', 'RPE fora del rang 1–10; es tracta com a desconegut.', 'rpe'));
  }

  // ── pace
  const paceSPerKm = paceFrom(distanceM, effectiveTime);
  const avgSpeedMps = distanceM !== null && effectiveTime !== null ? distanceM / effectiveTime : null;
  if (isRunSport(sport) && paceSPerKm !== null) {
    if (paceSPerKm < p.minRunPaceSPerKm || paceSPerKm > p.maxRunPaceSPerKm) {
      flags.push(flag('implausible_pace', 'warning', 'Ritme poc plausible per a una cursa a peu; revisa distància i temps.'));
    }
  }

  // ── missing fields (informative; never filled in)
  const distanceSport = sport !== 'strength' && sport !== 'other';
  if (distanceSport && distanceM === null && !flags.some((f) => f.code === 'invalid_distance')) {
    flags.push(flag('missing_distance', 'info', 'Falta la distància.', 'distance'));
  }
  if (effectiveTime === null && !flags.some((f) => f.code === 'invalid_duration')) {
    flags.push(flag('missing_duration', 'info', 'Falta la durada.', 'movingTime'));
  }
  if (avgHrBpm === null && distanceSport) flags.push(flag('missing_hr', 'info', 'Sense freqüència cardíaca.', 'avgHr'));
  if (rpe === null) flags.push(flag('missing_rpe', 'info', 'RPE desconegut (no s’assumeix cap valor).', 'rpe'));

  return {
    fatiguedContext: raw.fatiguedContext === true,
    stoppedEarly: raw.stoppedEarly === true,
    id: raw.id,
    source: raw.source,
    externalId: raw.externalId ?? null,
    sport,
    startInstant,
    ...(dateOnly ? { hourUnknown: true as const } : {}),
    timezone,
    localDate,
    weekday: localDate ? weekdayOf(localDate) : null,
    distanceM,
    movingTimeS,
    elapsedTimeS,
    pausedTimeS,
    avgSpeedMps,
    paceSPerKm,
    avgHrBpm,
    maxHrBpm,
    elevationGainM:
      typeof raw.elevationGainM === 'number' && Number.isFinite(raw.elevationGainM) && raw.elevationGainM >= 0
        ? raw.elevationGainM
        : null,
    rpe,
    // An effort stopped early is not a finished race or test, whatever was declared.
    declaredKind: raw.stoppedEarly && raw.declaredKind === 'test' ? 'quality' : (raw.declaredKind ?? null),
    declaredEffort: raw.stoppedEarly && raw.declaredEffort === 'max_test' ? 'controlled' : (raw.declaredEffort ?? null),
    isEstimate: raw.isEstimate === true,
    isOfficialRace: raw.isOfficialRace === true && raw.stoppedEarly !== true,
    muscleGroups: raw.muscleGroups ? [...raw.muscleGroups] : [],
    legsLoad: raw.legsLoad ?? null,
    notes: raw.notes ?? null,
    flags,
  };
}

export function normalizeActivities(raws: RawActivity[], rules: RulesConfig = DEFAULT_RULES, now?: string): NormalizedActivity[] {
  return raws.map((r) => normalizeActivity(r, rules, now));
}

function levelOf(confidence: number): ConfidenceLevel {
  return confidence >= 0.8 ? 'high' : confidence >= 0.6 ? 'medium' : 'low';
}

const r = (key: string, text: string, params?: Reason['params']): Reason =>
  params ? { key, text, ruleId: RULE_IDS.classification, params } : { key, text, ruleId: RULE_IDS.classification };

/**
 * Classify an activity. Declared kinds always win. Heuristics combine pace relative
 * to a reference threshold pace, HR relative to the *observed* max and RPE.
 * `needsConfirmation` is raised only when the ambiguity is material (recent run
 * whose easy/hard status would change load, plan spacing or predictions).
 */
export function classifyActivity(
  a: NormalizedActivity,
  ctx: ClassificationContext = {},
  rules: RulesConfig = DEFAULT_RULES,
): Classification {
  const c = rules.fitness.classification;
  const reasons: Reason[] = [];
  const lowRpe = rpeMin(a.rpe);
  const rpeHard = lowRpe !== null && lowRpe >= c.hardRpeMin;

  const done = (
    kind: ActivityKind,
    confidence: number,
    effortKind: EffortKind | null,
    opts: { ambiguous?: boolean; question?: Reason } = {},
  ): Classification => {
    // Hard day: quality, test, long run, a run at hard RPE, or heavy lower-body strength.
    // Upper-body strength is never a hard day for running-recovery purposes.
    const isHard =
      kind === 'quality' ||
      kind === 'test' ||
      kind === 'long' ||
      (rpeHard && isRunSport(a.sport)) ||
      (kind === 'strength' && a.legsLoad === 'heavy');
    const recent =
      ctx.asOf && a.localDate ? Math.abs(diffDays(ctx.asOf, a.localDate)) <= c.materialWindowDays : true;
    const needsConfirmation = Boolean(opts.ambiguous) && confidence < c.confirmBelowConfidence && recent;
    return {
      kind,
      confidence,
      confidenceLevel: levelOf(confidence),
      effortKind,
      effortDeclared: a.declaredKind !== null || a.declaredEffort !== null || a.isOfficialRace,
      isHard,
      ...(ctx.work?.mixed ? { mixedPace: true as const } : {}),
      needsConfirmation,
      question: needsConfirmation
        ? (opts.question ?? r('confirm.kind', 'Aquesta sessió va ser suau o exigent? Afecta la càrrega i el pla.'))
        : null,
      reasons,
    };
  };

  const effortFromDeclared = (kind: ActivityKind): EffortKind | null => {
    if (a.isEstimate) return 'estimate';
    if (a.declaredEffort) return a.declaredEffort;
    if (kind === 'test') return 'max_test';
    if (kind === 'quality') return 'controlled';
    return null;
  };

  // 1. Declared by the user.
  if (a.declaredKind) {
    reasons.push(r('declared', 'Tipus declarat per l’usuari.'));
    return done(a.declaredKind, 1, effortFromDeclared(a.declaredKind));
  }
  if (a.declaredEffort === 'max_test' && isRunSport(a.sport) && !a.isEstimate) {
    reasons.push(r('declared_max_test', 'Declarat com a test màxim.'));
    return done('test', 1, 'max_test');
  }

  // 2. Non-running sports.
  if (a.sport === 'strength') return done('strength', 0.95, null);
  if (a.sport === 'ride') return done('bike', 0.95, null);
  if (a.sport === 'trail_run') {
    reasons.push(r('sport_trail', 'Registrada com a trail.'));
    return done('trail', 0.9, a.isEstimate ? 'estimate' : (a.declaredEffort ?? null));
  }
  const gainPerKm =
    a.elevationGainM !== null && a.distanceM !== null && a.distanceM > 0 ? a.elevationGainM / (a.distanceM / 1000) : null;
  if (a.sport === 'hike' || a.sport === 'walk') {
    if (gainPerKm !== null && gainPerKm >= c.hikeTrailGainMPerKm) {
      reasons.push(r('hike_elevation', 'Excursió amb desnivell alt: es compta com a muntanya.', { gainPerKm: Math.round(gainPerKm) }));
      return done('trail', 0.7, null);
    }
    return done('walk', 0.9, null);
  }
  if (a.sport !== 'run') return done('unknown', 0.3, null);

  // 3. Runs.
  const effortBase: EffortKind | null = a.isEstimate ? 'estimate' : (a.declaredEffort ?? null);
  if (a.isOfficialRace) {
    reasons.push(r('official_race', 'Resultat oficial de cursa.'));
    return done('test', 0.95, a.isEstimate ? 'estimate' : 'max_test');
  }
  if (gainPerKm !== null && gainPerKm >= c.trailGainMPerKm) {
    reasons.push(r('run_elevation', 'Desnivell alt: ritme no comparable amb pla.', { gainPerKm: Math.round(gainPerKm) }));
    return done('trail', 0.7, effortBase);
  }

  // Evidence, each in {-1 easy, 0 neutral, +1 hard} with a weight.
  let hard = 0;
  let easy = 0;
  let evidence = 0;
  if (a.paceSPerKm !== null && ctx.thresholdPaceSPerKm) {
    const factor = a.paceSPerKm / ctx.thresholdPaceSPerKm;
    evidence++;
    if (factor <= c.qualityPaceFactorMax) {
      hard += 1;
      reasons.push(r('pace_fast', 'Ritme proper o més ràpid que el llindar de referència.', { factor: Number(factor.toFixed(2)) }));
    } else if (factor >= c.easyPaceFactorMin) {
      easy += 1;
      reasons.push(r('pace_easy', 'Ritme clarament més lent que el llindar de referència.', { factor: Number(factor.toFixed(2)) }));
    } else {
      reasons.push(r('pace_between', 'Ritme intermedi: no és clarament suau ni de qualitat.', { factor: Number(factor.toFixed(2)) }));
    }
  }
  if (a.avgHrBpm !== null && ctx.observedHrMaxBpm) {
    const frac = a.avgHrBpm / ctx.observedHrMaxBpm;
    evidence++;
    if (frac >= c.qualityHrFractionMin) {
      hard += 1;
      reasons.push(r('hr_high', 'FC mitjana alta respecte a la màxima observada (no és la FC màxima real).', { fraction: Number(frac.toFixed(2)) }));
    } else if (frac <= c.easyHrFractionMax) {
      easy += 1;
      reasons.push(r('hr_low', 'FC mitjana baixa respecte a la màxima observada.', { fraction: Number(frac.toFixed(2)) }));
    } else {
      reasons.push(r('hr_between', 'FC intermèdia.', { fraction: Number(frac.toFixed(2)) }));
    }
  }
  if (lowRpe !== null) {
    evidence++;
    if (lowRpe >= c.hardRpeMin) {
      hard += 1.5;
      reasons.push(r('rpe_high', 'RPE alt.', { rpe: lowRpe }));
    } else if (lowRpe <= 4) {
      easy += 1.5;
      reasons.push(r('rpe_low', 'RPE baix.', { rpe: lowRpe }));
    }
  }

  const minutes = (a.movingTimeS ?? a.elapsedTimeS ?? 0) / 60;
  const isLongByShare =
    a.distanceM !== null &&
    ctx.longestRecentRunM !== null &&
    ctx.longestRecentRunM !== undefined &&
    ctx.longestRecentRunM > 0 &&
    a.distanceM >= ctx.longestRecentRunM * c.longRunShareOfLongest &&
    minutes >= c.longRunMinMin * 0.75;
  const isLong = minutes >= c.longRunMinMin || isLongByShare;

  // An average that mixes paces is not read as a controlled effort.
  const guessed = effortBase ?? (ctx.work?.mixed ? null : 'controlled');

  // Possible undeclared max test: very high RPE. Material for predictions → ask.
  if (lowRpe !== null && lowRpe >= c.testRpeMin) {
    reasons.push(r('maybe_test', 'RPE molt alt sense declaració de test.'));
    return done('quality', 0.55, guessed, {
      ambiguous: true,
      question: r('confirm.max_test', 'Va ser un test a màxim esforç? Canvia la predicció de marca.'),
    });
  }

  // What was run inside it says more than the average of warm-up, work and rests together. That
  // average is no evidence of form either, so there is no effort kind unless the runner gave one.
  if (ctx.work && ctx.work.evidence !== 'none') {
    reasons.push(
      ctx.work.evidence === 'planned'
        ? r('work_planned', 'Hi havia una sessió de ritme i la mitjana hi encaixa.')
        : r('work_inside', 'Dins de la sortida hi ha trams a ritme de llindar o més ràpids.'),
    );
    return done(isLong && ctx.work.evidence === 'stretches' ? 'long' : 'quality', ctx.work.evidence === 'planned' ? 0.65 : 0.85, effortBase);
  }

  if (hard > 0 && easy === 0) {
    const conf = Math.min(0.9, 0.55 + 0.15 * hard);
    if (isLong) reasons.push(r('long_but_hard', 'Tirada llarga però no suau: no s’assumeix fàcil.'));
    return done('quality', conf, guessed, { ambiguous: evidence < 2 });
  }
  if (easy > 0 && hard === 0) {
    const conf = Math.min(0.9, 0.55 + 0.15 * easy);
    if (isLong) {
      reasons.push(r('long_easy', 'Durada/distància de tirada llarga a intensitat suau.'));
      return done('long', conf, effortBase);
    }
    return done('easy', conf, effortBase, { ambiguous: evidence < 2 && conf < c.confirmBelowConfidence });
  }
  if (hard > 0 && easy > 0) {
    reasons.push(r('conflicting', 'Senyals contradictoris entre ritme, FC i RPE.'));
    return done(hard >= easy ? 'quality' : isLong ? 'long' : 'easy', 0.45, effortBase, { ambiguous: true });
  }
  // No decisive evidence.
  if (isLong) {
    reasons.push(r('long_unknown_intensity', 'Tirada llarga per durada; intensitat no confirmada.'));
    return done('long', 0.55, effortBase, { ambiguous: evidence > 0 });
  }
  if (evidence > 0) {
    reasons.push(r('steady_ambiguous', 'Intensitat intermèdia: un rodatge ràpid no es compta com a suau sense confirmar.'));
    return done('unknown', 0.4, effortBase, { ambiguous: true });
  }
  reasons.push(r('no_evidence', 'Sense referències (ritme llindar, FC o RPE) per classificar.'));
  return done('unknown', 0.3, effortBase, { ambiguous: a.distanceM !== null && a.distanceM >= 3000 });
}

/**
 * What was run inside a run. With its detail: the planned blocks, or stretches at about threshold or
 * faster, on purpose or not. Without it, a key session planned for that day is taken as done when
 * the average is as quick as that session gives; otherwise nobody knows what was inside.
 */
function runWork(a: NormalizedActivity, all: NormalizedActivity[], e: ClassificationContext & WorkEvidence, rules: RulesConfig): RunWork | null {
  if (a.sport !== 'run' || a.localDate === null) return null;
  const c = rules.fitness.classification;
  const W = c.work;
  const plan = e.planned?.[a.localDate];
  const sections = e.details?.[a.id]?.sections ?? [];
  if (sections.length > 0) {
    const blocks = plan ? evaluateWorkBlocks(plan, { sections }) : null;
    if (blocks?.status === 'matched' && blocks.blocks.filter((b) => b.verdict !== 'slower').length >= blocks.planned * W.minBlocksShare) return { evidence: 'blocks', mixed: true };
    const fast = e.thresholdPaceSPerKm ? fastWorkS(sections, e.thresholdPaceSPerKm * c.qualityPaceFactorMax, W) : 0;
    return { evidence: fast >= W.hardS ? 'stretches' : 'none', mixed: fast >= W.mixedS || blocks?.status === 'matched' };
  }
  if (!plan) return null;
  // Another run of the same day may be the session: the one that looks more like it.
  const off = (x: NormalizedActivity) => Math.abs((x.distanceM ?? 0) - plan.estDistanceM);
  const same = all.filter((x) => x.sport === 'run' && x.localDate === a.localDate);
  if (same.some((x) => x.id !== a.id && (off(x) < off(a) || (off(x) === off(a) && x.id < a.id)))) return null;
  const average = (plan.estDurationMin * 60) / (plan.estDistanceM / 1000);
  const rpe = rpeMin(a.rpe);
  const done =
    !a.stoppedEarly &&
    a.paceSPerKm !== null &&
    a.distanceM !== null &&
    a.distanceM >= plan.estDistanceM * W.minDistanceShare &&
    a.paceSPerKm <= average * (1 + W.averageMargin) &&
    (rpe === null || rpe > W.jogRpe);
  return { evidence: done ? 'planned' : 'none', mixed: true };
}

/**
 * Classify a list chronologically. The context evolves using only *earlier*
 * activities (observed HR max, longest run in the previous 30 days), so there is
 * no look-ahead. `ctx.thresholdPaceSPerKm` is used as given.
 */
export function classifyActivities(
  activities: NormalizedActivity[],
  ctx: ClassificationContext & WorkEvidence = {},
  rules: RulesConfig = DEFAULT_RULES,
): ClassifiedActivity[] {
  const order = activities
    .map((a, i) => ({ a, i }))
    .sort((x, y) => (x.a.startInstant ?? '').localeCompare(y.a.startInstant ?? '') || x.i - y.i);
  const out = new Array<ClassifiedActivity>(activities.length);
  let observedMax: number | null = ctx.observedHrMaxBpm ?? null;
  const priorRuns: Array<{ date: LocalDate; distanceM: number }> = [];
  for (const { a, i } of order) {
    let longest: number | null = ctx.longestRecentRunM ?? null;
    if (a.localDate) {
      const from = addDays(a.localDate, -rules.load.sessionSpike.windowDays);
      for (const pr of priorRuns) {
        if (pr.date >= from && pr.date < a.localDate && (longest === null || pr.distanceM > longest)) longest = pr.distanceM;
      }
    }
    const classification = classifyActivity(a, { ...ctx, observedHrMaxBpm: observedMax, longestRecentRunM: longest, work: runWork(a, activities, ctx, rules) }, rules);
    out[i] = { ...a, classification };
    const hr = a.maxHrBpm ?? a.avgHrBpm;
    if (hr !== null && (observedMax === null || hr > observedMax)) observedMax = hr;
    if (isRunSport(a.sport) && a.localDate && a.distanceM !== null) priorRuns.push({ date: a.localDate, distanceM: a.distanceM });
  }
  return out;
}

/** Keep one record per real activity: same local date, sport, distance (±2 %) and time (±2 %). Manual wins, provenance kept. */
export function dedupeActivities<T extends NormalizedActivity>(activities: T[]): { kept: T[]; duplicates: Array<{ keptId: string; droppedId: string }> } {
  const rank = { manual: 0, intervals: 1, strava: 2, demo: 3 } as const;
  const sorted = [...activities].sort((a, b) => rank[a.source] - rank[b.source]);
  const kept: T[] = [];
  const duplicates: Array<{ keptId: string; droppedId: string }> = [];
  const close = (x: number | null, y: number | null) =>
    x !== null && y !== null && Math.abs(x - y) <= 0.02 * Math.max(x, y);
  // Two runs of one device that start an hour apart are two runs, even when they look the same.
  const apart = (x: T, y: T) =>
    x.source === y.source && x.startInstant !== null && y.startInstant !== null && Math.abs(Date.parse(x.startInstant) - Date.parse(y.startInstant)) >= 60 * 60 * 1000;
  for (const a of sorted) {
    const twin = kept.find(
      (k) =>
        k.id !== a.id &&
        !apart(k, a) &&
        k.localDate !== null &&
        k.localDate === a.localDate &&
        k.sport === a.sport &&
        close(k.distanceM, a.distanceM) &&
        (close(k.movingTimeS ?? k.elapsedTimeS, a.movingTimeS ?? a.elapsedTimeS) ||
          (k.movingTimeS ?? k.elapsedTimeS) === null ||
          (a.movingTimeS ?? a.elapsedTimeS) === null),
    );
    if (twin) duplicates.push({ keptId: twin.id, droppedId: a.id });
    else kept.push(a);
  }
  const order = new Map(activities.map((a, i) => [a.id, i]));
  kept.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  return { kept, duplicates };
}

function scale(pace: number, f: Range): Range {
  return { min: pace * f.min, max: pace * f.max };
}

/**
 * Revisable pace/RPE ranges from the single form estimate (HEUR-002), the one the prediction uses. No age-based HR zones.
 * The highest HR seen is reported as "observed", never as the true maximum.
 * Only activities on or before `asOf` are used.
 */
export function deriveFitnessProfile(
  activities: ClassifiedActivity[],
  asOf: LocalDate,
  rules: RulesConfig = DEFAULT_RULES,
  opts: FormOptions = {},
): FitnessProfile {
  const z = rules.fitness.zones;
  const past = activities.filter((a) => a.localDate !== null && a.localDate <= asOf);
  const notes: Reason[] = [];

  let observedHrMax: ObservedHrMax | null = null;
  for (const a of past) {
    const hr = a.maxHrBpm ?? a.avgHrBpm;
    if (hr !== null && (observedHrMax === null || hr > observedHrMax.bpm)) {
      observedHrMax = { bpm: hr, kind: 'observed', activityId: a.id, localDate: a.localDate as LocalDate };
    }
  }
  if (observedHrMax) {
    notes.push({ key: 'hrmax_observed', ruleId: RULE_IDS.paceRanges, text: 'FC màxima observada: és el valor més alt registrat, no la FC màxima real. No se’n deriven zones.' });
  }

  // The goal distance first, so that paces and prediction rest on the same value; without any
  // effort close enough to it, whatever there is still sets the paces.
  const est = formEstimate(past, asOf, rules, opts) ?? (opts.targetDistanceM ? formEstimate(past, asOf, rules, { ...opts, targetDistanceM: null }) : null);
  const bestEfforts: BestEffort[] = [];
  for (const a of past) {
    if (!isFormEvidence(a, asOf, rules) || (diffDays(asOf, a.localDate as LocalDate) > rules.prediction.maxAgeDays && a.id !== est?.primaryId)) continue;
    const time = effortTimeS(a, rules) as number;
    const distanceM = a.distanceM as number;
    bestEfforts.push({
      activityId: a.id,
      localDate: a.localDate as LocalDate,
      distanceM,
      timeS: time,
      paceSPerKm: time / (distanceM / 1000),
      effortKind: a.classification.effortKind as EffortKind,
      source: a.source,
      isOfficialRace: a.isOfficialRace,
    });
  }
  // The effort behind the paces first; then by kind and equivalent pace.
  const kindRank: Record<EffortKind, number> = { max_test: 0, controlled: 1, estimate: 2 };
  bestEfforts.sort((a, b) => Number(b.activityId === est?.primaryId) - Number(a.activityId === est?.primaryId) || kindRank[a.effortKind] - kindRank[b.effortKind] || formThresholdPace(a, rules) - formThresholdPace(b, rules));
  const basis = bestEfforts.find((e) => e.activityId === est?.primaryId) ?? null;

  const zones: Array<Exclude<PaceZone, 'goal'>> = ['easy', 'steady', 'threshold', 'interval', 'hm', 'test'];
  let thresholdPaceSPerKm: number | null = null;
  let paceRanges: PaceRange[];
  let confidence: ConfidenceLevel = 'low';
  if (!basis || !est) {
    paceRanges = zones.map((zone) => ({ zone, paceSPerKm: null, rpe: z.rpe[zone], revisable: true as const }));
    notes.push({ key: 'no_basis', ruleId: RULE_IDS.paceRanges, text: 'Sense esforços de referència recents: es prescriu per RPE fins que hi hagi un test o sessió controlada.' });
  } else {
    const thr = formThresholdPace(est, rules);
    thresholdPaceSPerKm = thr;
    const eq = (d: number) => formTimeAt(est, d, rules) / (d / 1000);
    const pace5k = eq(5000);
    const paceHm = eq(HALF_MARATHON_M);
    const byZone: Record<Exclude<PaceZone, 'goal'>, Range> = {
      easy: scale(thr, z.easyFactor),
      steady: scale(thr, z.steadyFactor),
      threshold: scale(thr, z.thresholdFactor),
      interval: scale(pace5k, z.intervalFactor),
      hm: scale(paceHm, z.hmFactor),
      test: { min: pace5k * 0.98, max: pace5k * 1.02 },
    };
    paceRanges = zones.map((zone) => ({ zone, paceSPerKm: byZone[zone], rpe: z.rpe[zone], revisable: true as const }));
    const age = diffDays(asOf, basis.localDate);
    if (basis.effortKind === 'max_test') {
      confidence = age <= rules.prediction.confidence.highMaxAgeDays ? 'high' : 'medium';
    } else {
      confidence = 'low';
      notes.push({
        key: basis.effortKind === 'estimate' ? 'basis_estimate' : 'basis_controlled',
        ruleId: RULE_IDS.paceRanges,
        text:
          basis.effortKind === 'estimate'
            ? 'Rangs basats en una estimació, no en un esforç real: orientatius.'
            : 'Rangs basats en una sessió controlada (no màxima): probablement conservadors. Es revisaran amb un test.',
      });
    }
    notes.push({ key: 'revisable', ruleId: RULE_IDS.paceRanges, text: 'Rangs revisables: es recalculen amb cada nou esforç de referència. Una sola sessió no demostra millora.' });
  }

  return {
    asOf,
    observedHrMax,
    bestEfforts,
    basis,
    thresholdPaceSPerKm,
    paceRanges,
    confidence,
    notes,
    rulesVersion: rules.version,
  };
}

/**
 * SAFE-005: a key effort (test, time trial, race) that started less than
 * `keyAfterHeavyLegsHours` after a heavy lower-body session is marked
 * `fatiguedContext = true` and becomes ineligible for prediction (HEUR-002).
 * Uses instants (end → start) when both are known; with dates only, the same or the
 * next calendar day counts as fatigued. Returns new objects; inputs are not mutated.
 */
export function markFatiguedEfforts<T extends ClassifiedActivity>(activities: T[], rules: RulesConfig = DEFAULT_RULES): T[] {
  const hours = rules.training.strength.keyAfterHeavyLegsHours;
  const heavy = activities.filter((a) => a.classification.kind === 'strength' && a.legsLoad === 'heavy' && a.localDate !== null);
  if (heavy.length === 0) return activities;
  return activities.map((a) => {
    const key = a.classification.effortKind === 'max_test' || a.classification.kind === 'test';
    if (!key || a.fatiguedContext || a.localDate === null) return a;
    const fatigued = heavy.some((h) => {
      if (h.id === a.id) return false;
      if (h.startInstant !== null && a.startInstant !== null) {
        const end = Date.parse(h.startInstant) + (h.elapsedTimeS ?? h.movingTimeS ?? 0) * 1000;
        const gapH = (Date.parse(a.startInstant) - end) / 3_600_000;
        return gapH > -24 && gapH < hours;
      }
      const dd = diffDays(a.localDate as LocalDate, h.localDate as LocalDate);
      return dd >= 0 && dd < Math.ceil(hours / 24);
    });
    return fatigued ? { ...a, fatiguedContext: true } : a;
  });
}
