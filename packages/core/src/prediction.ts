import type {
  BacktestCase,
  BacktestResult,
  ClassifiedActivity,
  ConfidenceCriterion,
  ConfidenceLevel,
  EffortKind,
  IntermediateTarget,
  IsoInstant,
  LocalDate,
  Prediction,
  PredictionContribution,
  PredictionInput,
  PredictionKind,
  PredictionScenario,
  PredictionSnapshot,
  Reason,
  RulesConfig,
  ScenarioName,
} from './types';
import { DEFAULT_RULES, RULE_IDS } from './rules';
import { diffDays } from './dates';
import { clone, deepFreeze, hashString, stableStringify } from './hash';
import { formatDistance, formatDuration } from './units';
import { ENGINE_VERSION } from './version';

/**
 * Riegel theoretical equivalent: T2 = T1 × (D2 / D1)^k (HEUR-001).
 * Throws on non-positive inputs or an exponent outside the allowed range (1.01–1.15).
 */
export function riegel(t1S: number, d1M: number, d2M: number, k: number = DEFAULT_RULES.prediction.riegelK): number {
  if (!(t1S > 0) || !(d1M > 0) || !(d2M > 0)) throw new Error('riegel: time and distances must be positive');
  const { min, max } = DEFAULT_RULES.prediction.kRange;
  if (!(k >= min && k <= max)) throw new Error(`riegel: exponent ${k} outside allowed range ${min}–${max}`);
  return t1S * Math.pow(d2M / d1M, k);
}

/** Like `riegel`, but returns `null` instead of throwing on invalid input. */
export function riegelOrNull(t1S: number | null | undefined, d1M: number | null | undefined, d2M: number | null | undefined, k?: number): number | null {
  try {
    return riegel(t1S as number, d1M as number, d2M as number, k);
  } catch {
    return null;
  }
}

/**
 * Time needed at `atDistanceM` to be Riegel-equivalent to `targetTimeS` at `targetDistanceM`.
 * (Same formula applied from the target back to the other distance.)
 */
export function riegelRequiredTime(
  targetTimeS: number,
  targetDistanceM: number,
  atDistanceM: number,
  k: number = DEFAULT_RULES.prediction.riegelK,
): number {
  return riegel(targetTimeS, targetDistanceM, atDistanceM, k);
}

interface Candidate {
  activityId: string;
  localDate: LocalDate;
  distanceM: number;
  timeS: number;
  effortKind: EffortKind;
  isOfficialRace: boolean;
  declared: boolean;
}

/**
 * Time that represents an effort (only with `trainingEvidence: 'floor'`). Races and tests are
 * timed on the clock. In a training run a short stop (a traffic light) is ignored; with longer
 * stops the whole time counts, because the rest helped.
 */
function effortTimeS(a: ClassifiedActivity, rules: RulesConfig): number | null {
  const elapsed = a.elapsedTimeS ?? a.movingTimeS;
  if (a.classification.effortKind === 'max_test' || a.movingTimeS === null || elapsed === null) return elapsed;
  const stopPct = ((elapsed - a.movingTimeS) / elapsed) * 100;
  return stopPct >= 0 && stopPct <= rules.prediction.floor.shortStopPct ? a.movingTimeS : elapsed;
}

function candidates(input: PredictionInput, rules: RulesConfig): Candidate[] {
  const p = rules.prediction;
  const out: Candidate[] = [];
  for (const a of input.efforts) {
    const ek = a.classification.effortKind;
    // Tests and races are timed on the clock: elapsed first.
    const time = p.trainingEvidence === 'floor' ? effortTimeS(a, rules) : (a.elapsedTimeS ?? a.movingTimeS);
    if (!ek || a.localDate === null || a.distanceM === null || time === null) continue;
    if (a.sport !== 'run') continue;
    if (a.localDate > input.asOf) continue; // never use the future
    if (a.fatiguedContext) continue; // SAFE-005: fatigued key result is ineligible
    if (diffDays(input.asOf, a.localDate) > p.maxAgeDays) continue;
    if (a.distanceM < p.minSourceDistanceM) continue;
    if (a.flags.some((f) => f.code === 'implausible_pace' || f.severity === 'error')) continue;
    out.push({ activityId: a.id, localDate: a.localDate, distanceM: a.distanceM, timeS: time, effortKind: ek, isOfficialRace: a.isOfficialRace, declared: a.classification.effortDeclared });
  }
  return out;
}

function intermediateTargets(input: PredictionInput, rules: RulesConfig): IntermediateTarget[] {
  const out: IntermediateTarget[] = [];
  const k = rules.prediction.riegelK;
  if (input.goalTimeS && input.goalTimeS > 0) {
    for (const d of rules.prediction.intermediateDistancesM) {
      if (Math.abs(d - input.targetDistanceM) / input.targetDistanceM < 0.02) continue;
      const t = riegelRequiredTime(input.goalTimeS, input.targetDistanceM, d, k);
      out.push({
        key: `equivalent_${Math.round(d)}`,
        distanceM: d,
        timeS: t,
        paceSPerKm: t / (d / 1000),
        text: `Marca equivalent (Riegel k=${k}) a ${formatDistance(d, { decimals: d % 1000 === 0 ? 0 : 1 })}: ${formatDuration(t, { round: 'down' })}. És una equivalència teòrica, no una garantia.`,
      });
    }
  }
  return out;
}

const assumption = (key: string, text: string): Reason => ({ key, text, ruleId: RULE_IDS.riegel });
const scenarioAssumption = (key: string, text: string): Reason => ({ key, text, ruleId: RULE_IDS.predictionScenarios });

/**
 * Deterministic race-time prediction (HEUR-002 pipeline).
 *
 * 1. Eligibility: valid data, real effort kind, distance ≥ minSourceDistanceM, age ≤
 *    maxAgeDays, not `fatiguedContext`, distance ratio ≤ maxDistanceRatio. An effort
 *    excluded only by ratio is listed as `exploratory` and never used.
 * 2. Ranking: kind (official race > max test > controlled > estimate), distance-ratio
 *    closeness, recency.
 * 3. Selection: the top-ranked effort is the selected source (`primary`). If another
 *    eligible equivalent is more than `disagreementPct` slower, the slower one is the
 *    estimate shown and the reason is given. No blending, no hidden factors.
 * 4. Safety gate: with `safetyHoldActive` the card is `onHold` and no test is suggested.
 * Bounds (HEUR-004) differ only in the Riegel exponent and are labelled by resulting
 * time; never probabilities. Confidence (HEUR-003) is data coverage of the selected source.
 */
export function predict(input: PredictionInput, rulesIn: RulesConfig = DEFAULT_RULES): Prediction {
  // Proposal switched off by default: a wider distance limit for training evidence.
  const floorMode = rulesIn.prediction.trainingEvidence === 'floor';
  const rules: RulesConfig = floorMode
    ? { ...rulesIn, prediction: { ...rulesIn.prediction, maxDistanceRatio: rulesIn.prediction.floor.maxDistanceRatio } }
    : rulesIn;
  const p = rules.prediction;
  for (const k of [p.riegelK, p.kLow, p.kHigh]) {
    if (!(k >= p.kRange.min && k <= p.kRange.max)) throw new Error(`predict: exponent ${k} outside allowed range`);
  }
  if (!(p.kLow <= p.riegelK && p.riegelK <= p.kHigh)) {
    throw new Error('predict: exponents must satisfy kLow ≤ riegelK ≤ kHigh');
  }
  const onHold = input.safetyHoldActive === true;
  const target = input.targetDistanceM;
  const raceDate = input.raceDate ?? null;
  const base = {
    targetDistanceM: target,
    asOf: input.asOf,
    raceDate,
    exponent: p.riegelK,
    engineVersion: ENGINE_VERSION,
    rulesVersion: rules.version,
  };
  const targets = intermediateTargets(input, rules);
  const cands = candidates(input, rules);

  const insufficient = (contribs: PredictionContribution[]): Prediction => {
    const insufficiency: Reason[] = [
      {
        key: contribs.length > 0 ? 'only_exploratory_efforts' : 'no_qualifying_effort',
        ruleId: RULE_IDS.predictionConfidence,
        text:
          contribs.length > 0
            ? `Dades insuficients: els esforços disponibles són massa lluny de la distància objectiu (ràtio > ${p.maxDistanceRatio}). Es mostren només com a càlcul exploratori, sense nivell de confiança.`
            : `Dades insuficients: no hi ha cap esforç elegible (cursa, test o sessió controlada, sense fatiga prèvia) dels últims ${p.maxAgeDays} dies amb distància i temps. No es mostra cap temps.`,
      },
    ];
    const suggestion: IntermediateTarget[] = onHold
      ? []
      : [
      {
        key: 'do_reference_effort',
        distanceM: rules.training.tests.distanceM,
        timeS: null,
        paceSPerKm: null,
        text: `Objectiu intermedi: fer un test o una sessió controlada de ${formatDistance(rules.training.tests.distanceM, { decimals: 0 })} quan la càrrega ho permeti.`,
      },
        ];
    const next: IntermediateTarget[] = [...suggestion, ...targets];
    if (onHold) insufficiency.push({ key: 'on_hold', ruleId: RULE_IDS.predictionSource, text: 'Predicció en pausa mentre hi hagi una suspensió de seguretat activa: no es proposa cap test.' });
    return {
      ...base,
      status: 'insufficient',
      kind: 'current_form_estimate',
      expectedTimeS: null,
      extrapolationExceeded: contribs.length > 0,
      onHold,
      range: null,
      scenarios: [],
      measured: null,
      confidence: { level: 'low', criteria: [], reasons: insufficiency.map((i) => i.text) },
      contributions: contribs,
      assumptions: [],
      goalGapS: null,
      intermediateTargets: next,
      insufficiency,
    };
  };
  if (cands.length === 0) return insufficient([]);

  // ── rank candidates
  const kindRank = (c: { effortKind: EffortKind; isOfficialRace: boolean }) =>
    c.effortKind === 'estimate' ? 3 : c.effortKind === 'controlled' ? 2 : c.isOfficialRace ? 0 : 1;
  const contributions: PredictionContribution[] = cands.map((c) => {
    const ageDays = diffDays(input.asOf, c.localDate);
    const quality = p.qualityWeights[c.effortKind];
    const recency = Math.pow(0.5, ageDays / p.recencyHalfLifeDays);
    const logRatio = Math.abs(Math.log(target / c.distanceM));
    const proximity = 1 / (1 + logRatio);
    const measured = Math.abs(c.distanceM - target) / target <= p.measuredDistanceTolerancePct;
    return {
      activityId: c.activityId,
      localDate: c.localDate,
      distanceM: c.distanceM,
      timeS: c.timeS,
      effortKind: c.effortKind,
      kind: measured ? ('measured' as const) : ('theoretical_equivalent' as const),
      equivalentTimeS: c.timeS * Math.pow(target / c.distanceM, p.riegelK),
      factors: { quality, recency, proximity },
      score: quality * recency * proximity,
      ageDays,
      isOfficialRace: c.isOfficialRace,
      extrapolationExceeded: Math.exp(logRatio) > p.maxDistanceRatio + 1e-9,
      exploratory: Math.exp(logRatio) > p.maxDistanceRatio + 1e-9,
      primary: false,
    };
  });
  contributions.sort(
    (a, b) =>
      Number(a.exploratory) - Number(b.exploratory) ||
      kindRank(a) - kindRank(b) ||
      b.factors.proximity - a.factors.proximity ||
      a.ageDays - b.ageDays ||
      a.equivalentTimeS - b.equivalentTimeS ||
      a.activityId.localeCompare(b.activityId),
  );
  const eligible = contributions.filter((c) => !c.exploratory);
  if (eligible.length === 0) return insufficient(contributions);
  // Selected source: top-ranked eligible effort. Confidence is computed on it.
  let selected = eligible[0] as PredictionContribution;
  // Floor mode: without a race or test, training runs only show what the runner can do at
  // least. Among the runs close to the best one, the closest distance is the source.
  const training = floorMode ? eligible.filter((c) => c.effortKind === 'controlled') : [];
  const quickest = (list: PredictionContribution[]) => list.reduce<PredictionContribution | null>((m, c) => (m === null || c.equivalentTimeS < m.equivalentTimeS ? c : m), null);
  // Runs much shorter than the target widen the fast end, but decide only when there is nothing longer.
  const ratioOf = (c: PredictionContribution) => Math.max(target / c.distanceM, c.distanceM / target);
  const near = training.filter((c) => ratioOf(c) <= rulesIn.prediction.maxDistanceRatio);
  const pool = near.length > 0 ? near : training;
  const fastestTraining = quickest(pool);
  const trainingOnly = floorMode && selected.effortKind === 'controlled' && fastestTraining !== null;
  const cluster = trainingOnly ? pool.filter((c) => c.equivalentTimeS <= (fastestTraining as PredictionContribution).equivalentTimeS * (1 + p.floor.clusterPct / 100)) : [];
  if (trainingOnly) selected = cluster[0] as PredictionContribution; // `eligible` is sorted by distance closeness
  selected.primary = true;
  // A secondary eligible equivalent slower by more than disagreementPct → the slower one is shown.
  let primary = selected;
  for (const c of eligible) {
    if (floorMode && c.effortKind !== 'max_test') continue; // never a ceiling
    if ((c.equivalentTimeS - selected.equivalentTimeS) / selected.equivalentTimeS > p.disagreementPct / 100 && c.equivalentTimeS > primary.equivalentTimeS) {
      primary = c;
    }
  }
  const disagreement: PredictionContribution | null = primary === selected ? null : primary;

  // ── scenarios (exponent only)
  const ratio = target / primary.distanceM;
  const tK = (k: number) => primary.timeS * Math.pow(ratio, k);
  // Between the two ends of the evidence, not simply the fastest run.
  const anchor = trainingOnly ? (fastestTraining as PredictionContribution) : primary;
  const expected = trainingOnly ? Math.sqrt(primary.equivalentTimeS * anchor.equivalentTimeS) : tK(p.riegelK);
  const candA = tK(p.kLow);
  const candB = tK(p.kHigh);
  const v = p.dayToDayVariationPct;
  const weak = trainingOnly && cluster.length < 2 ? p.floor.weakSpreadPct / 100 : 0;
  const anchorFast = floorMode ? Math.min(Infinity, ...training.map((c) => c.equivalentTimeS * Math.pow(ratioOf(c), p.kLow - p.riegelK))) : Infinity;
  const fast = Math.min(candA, candB, expected, anchorFast) * (1 - v - weak);
  const slow = Math.max(candA, candB, expected) * (1 + v + weak);
  const fastK = candA <= candB ? p.kLow : p.kHigh;
  const slowK = candA <= candB ? p.kHigh : p.kLow;
  const scenarioKind: PredictionKind = raceDate && raceDate > input.asOf ? 'conditional_projection' : 'current_form_estimate';
  const horizon =
    scenarioKind === 'conditional_projection'
      ? 'Projecció condicional per al dia de cursa: parteix de la forma actual, sense suposar millores.'
      : 'Estimació de la forma actual.';
  const conditional = scenarioAssumption('conditional', 'Condicionat a l’adherència al pla i a la recuperació.');
  const mk = (name: ScenarioName, timeS: number, exponent: number, assumptions: Reason[]): PredictionScenario => ({
    name,
    bound: name === 'conservative' ? 'slower' : name === 'optimistic' ? 'faster' : 'expected',
    kind: scenarioKind,
    timeS,
    paceSPerKm: timeS / (target / 1000),
    exponent,
    assumptions: [scenarioAssumption('horizon', horizon), conditional, ...assumptions],
  });
  const varNote: Reason[] =
    v > 0 ? [scenarioAssumption('variation', `Variació del dia de ±${(v * 100).toFixed(1)} % (supòsit configurable, no una probabilitat).`)] : [];
  const scenarios: PredictionScenario[] = [
    mk('conservative', slow, slowK, [
      scenarioAssumption('k_conservative', `Exponent de Riegel ${slowK}: la resistència no acompanya del tot l’extrapolació de distància.`),
      scenarioAssumption('adherence_partial', 'Adherència irregular al pla o recuperació pobra.'),
      ...varNote,
    ]),
    mk('expected', expected, p.riegelK, [
      scenarioAssumption('k_baseline', `Exponent de Riegel ${p.riegelK} (base configurable).`),
      scenarioAssumption('adherence_ok', 'Es manté la forma actual amb adherència normal i volum suficient per a la distància.'),
    ]),
    mk('optimistic', fast, fastK, [
      scenarioAssumption('k_optimistic', `Exponent de Riegel ${fastK}: bona base aeròbica i tirades llargues suficients.`),
      scenarioAssumption('adherence_full', 'Adherència completa, bona recuperació i bon dia.'),
      ...varNote,
    ]),
  ];

  // ── measured mark at target distance (best one)
  const measuredAll = contributions.filter((c) => c.kind === 'measured' && c.effortKind !== 'estimate');
  const bestMeasured = measuredAll.slice().sort((a, b) => a.timeS - b.timeS)[0];

  // ── confidence: explicit data-coverage criteria (not a probability)
  const cc = p.confidence;
  const selRatio = target / selected.distanceM;
  const distRatio = Math.max(selRatio, 1 / selRatio);
  const disruptionDays = rules.training.return.disruptionDays;
  const brokeSince = (input.confirmedInactivity ?? []).some(
    (b) => b.to >= selected.localDate && b.from <= input.asOf && diffDays(b.to < input.asOf ? b.to : input.asOf, b.from > selected.localDate ? b.from : selected.localDate) + 1 >= disruptionDays,
  );
  const weeks = input.load ? input.load.weeksWithRuns8 : null;
  const longest = input.load ? input.load.longestRun42dM : null;
  const isMax = selected.effortKind === 'max_test';
  const guessed = floorMode && cands.find((c) => c.activityId === selected.activityId)?.declared === false;
  const isReal = selected.effortKind !== 'estimate' && !guessed;
  const pct = (n: number) => `${Math.round(n)} %`;
  const crit = (id: string, met: boolean, yes: string, no: string): ConfidenceCriterion => ({ id, met, text: met ? yes : no });
  const criteria: ConfidenceCriterion[] = [
    crit(
      'high.source',
      isMax && selected.ageDays <= cc.highMaxAgeDays && distRatio <= cc.highMaxRatio,
      `Font seleccionada: cursa o test dels últims ${cc.highMaxAgeDays} dies a una distància propera (ràtio ${distRatio.toFixed(2)} ≤ ${cc.highMaxRatio}).`,
      `Cal una cursa o test dels últims ${cc.highMaxAgeDays} dies amb ràtio de distància ≤ ${cc.highMaxRatio} (font seleccionada: ${selected.effortKind}, fa ${selected.ageDays} dies, ràtio ${distRatio.toFixed(2)}).`,
    ),
    crit(
      'high.weeks_with_data',
      weeks !== null && weeks >= cc.highWeeksWithData,
      `Dades de cursa en ${weeks}/8 de les últimes setmanes (≥ ${cc.highWeeksWithData}).`,
      weeks === null ? 'Sense resum de càrrega: no es pot comprovar la continuïtat de dades.' : `Dades de cursa només en ${weeks}/8 setmanes (calen ≥ ${cc.highWeeksWithData}).`,
    ),
    crit(
      'high.long_run',
      longest !== null && longest >= (cc.highLongRunPct / 100) * target,
      `Tirada més llarga (42 dies) ≥ ${pct(cc.highLongRunPct)} de la distància objectiu.`,
      longest === null ? 'Sense tirada llarga registrada en 42 dies.' : `Tirada més llarga (42 dies) < ${pct(cc.highLongRunPct)} de la distància objectiu.`,
    ),
    crit(
      'high.no_safety_flag',
      !onHold,
      'Sense suspensió de seguretat activa.',
      'Hi ha una suspensió de seguretat activa (símptoma d’alerta o malaltia).',
    ),
    crit(
      'medium.source',
      isReal && selected.ageDays <= cc.mediumMaxAgeDays,
      `Font seleccionada: esforç real (cursa, test o sessió controlada) dels últims ${cc.mediumMaxAgeDays} dies.`,
      isReal ? `Esforç massa antic (fa ${selected.ageDays} dies, límit ${cc.mediumMaxAgeDays}).` : 'La font és una estimació (p. ex. millor esforç GPS), no un esforç real.',
    ),
    crit(
      'medium.weeks_with_data',
      weeks !== null && weeks >= cc.mediumWeeksWithData,
      `Dades de cursa en ≥ ${cc.mediumWeeksWithData} de les últimes 8 setmanes.`,
      weeks === null ? 'Sense resum de càrrega.' : `Dades de cursa en menys de ${cc.mediumWeeksWithData} de les últimes 8 setmanes.`,
    ),
  ];
  const met = (prefix: string) => criteria.filter((c) => c.id.startsWith(prefix)).every((c) => c.met);
  const coverageLevel: ConfidenceLevel = met('high.') && met('medium.') ? 'high' : met('medium.') ? 'medium' : 'low';
  // A confirmed break since the source date caps confidence one level below the coverage level.
  criteria.push(
    crit(
      'break.none_since_source',
      !brokeSince,
      `Sense aturada confirmada de ≥ ${disruptionDays} dies des de l’esforç de referència.`,
      `Aturada confirmada de ≥ ${disruptionDays} dies des de l’esforç de referència: la confiança baixa un nivell.`,
    ),
  );
  const level: ConfidenceLevel = !brokeSince ? coverageLevel : coverageLevel === 'high' ? 'medium' : 'low';
  const reasons = [
    'La confiança descriu la cobertura de dades, no una probabilitat.',
    ...criteria.map((c) => `${c.met ? '✓' : '✗'} ${c.text}`),
  ];

  const assumptions: Reason[] = [
    assumption('model', `Model de Riegel T2 = T1 × (D2/D1)^k amb k = ${p.riegelK}. Tendeix a ser optimista en corredors populars quan s’extrapola a distàncies més llargues.`),
    assumption('primary_source', `Font seleccionada: ${formatDistance(selected.distanceM)} en ${formatDuration(selected.timeS)} (${selected.effortKind}) de fa ${selected.ageDays} dies.`),
    assumption('no_probabilities', 'Els escenaris són supòsits explícits; no s’hi assignen probabilitats.'),
    assumption('not_a_promise', 'Cap predicció és una promesa de marca.'),
  ];
  if (disagreement) {
    assumptions.push({
      key: 'conservative_source',
      ruleId: RULE_IDS.predictionSource,
      text: `Un altre esforç elegible (${formatDistance(disagreement.distanceM)} en ${formatDuration(disagreement.timeS)}, fa ${disagreement.ageDays} dies) dona un equivalent més d’un ${p.disagreementPct} % més lent que la font seleccionada: es mostra l’estimació més lenta i es llisten totes dues.`,
    });
  }
  if (contributions.some((c) => c.exploratory)) {
    assumptions.push({
      key: 'exploratory_excluded',
      ruleId: RULE_IDS.predictionSource,
      text: `Hi ha esforços a més de ${p.maxDistanceRatio}× de la distància objectiu: es mostren només com a càlcul exploratori i no entren a l’estimació.`,
    });
  }
  if (onHold) {
    assumptions.push({ key: 'on_hold', ruleId: RULE_IDS.predictionSource, text: 'Predicció en pausa mentre hi hagi una suspensió de seguretat activa: no es proposa cap test.' });
  }
  if (target > 30000) {
    assumptions.push(assumption('marathon_warning', 'Per a marató, Riegel infraestima el temps de molts corredors populars.'));
  }
  if (primary.kind === 'theoretical_equivalent') {
    assumptions.push(assumption('theoretical', 'És un equivalent teòric: no s’ha mesurat cap marca a la distància objectiu.'));
  }

  return {
    ...base,
    status: 'ok',
    kind: primary.kind === 'measured' && scenarioKind !== 'conditional_projection' ? 'measured' : scenarioKind,
    expectedTimeS: expected,
    extrapolationExceeded: false,
    onHold,
    range: { fastS: fast, slowS: slow },
    scenarios,
    measured: bestMeasured
      ? { activityId: bestMeasured.activityId, timeS: bestMeasured.timeS, localDate: bestMeasured.localDate }
      : null,
    confidence: { level, criteria, reasons },
    contributions,
    assumptions,
    goalGapS: input.goalTimeS ? expected - input.goalTimeS : null,
    intermediateTargets: targets,
    insufficiency: [],
  };
}

/**
 * Immutable record of a prediction: id, timestamp, hash of the inputs, summary,
 * engine and rules versions, and the reason it was taken. Deep-frozen.
 * `createdAt` is supplied by the caller (the engine never reads the clock).
 */
export function createPredictionSnapshot(
  prediction: Prediction,
  input: PredictionInput,
  meta: { createdAt: IsoInstant; reason: string },
): PredictionSnapshot {
  const efforts = input.efforts
    .map((a) => ({
      id: a.id,
      date: a.localDate,
      distanceM: a.distanceM,
      movingTimeS: a.movingTimeS,
      elapsedTimeS: a.elapsedTimeS,
      effortKind: a.classification.effortKind,
      source: a.source,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const inputHash = hashString(
    stableStringify({
      efforts,
      targetDistanceM: input.targetDistanceM,
      asOf: input.asOf,
      goalTimeS: input.goalTimeS ?? null,
      raceDate: input.raceDate ?? null,
      load: input.load
        ? { longest: input.load.longestRun30d?.distanceM ?? null, weekly: input.load.weeklyAvgRunDistanceM }
        : null,
      engineVersion: prediction.engineVersion,
      rulesVersion: prediction.rulesVersion,
      exponent: prediction.exponent,
    }),
  );
  const primary = prediction.contributions.find((c) => c.primary) ?? null;
  const snapshot: PredictionSnapshot = {
    id: `pred_${hashString(`${inputHash}|${meta.createdAt}|${meta.reason}`)}`,
    createdAt: meta.createdAt,
    inputHash,
    inputsSummary: {
      targetDistanceM: input.targetDistanceM,
      asOf: input.asOf,
      raceDate: input.raceDate ?? null,
      goalTimeS: input.goalTimeS ?? null,
      effortCount: prediction.contributions.length,
      effortIds: prediction.contributions.map((c) => c.activityId),
      primaryEffortId: primary ? primary.activityId : null,
      exponent: prediction.exponent,
    },
    engineVersion: prediction.engineVersion,
    rulesVersion: prediction.rulesVersion,
    reason: meta.reason,
    prediction: clone(prediction),
  };
  return deepFreeze(snapshot);
}

/**
 * Walk-forward backtest. Every max-test effort is a ground-truth case; it is
 * predicted using only efforts dated strictly before it (no temporal leakage).
 * Use on synthetic or user-owned data with real ground truth only.
 */
export function backtest(efforts: ClassifiedActivity[], rules: RulesConfig = DEFAULT_RULES): BacktestResult {
  const usable = efforts
    .filter((a) => a.localDate !== null)
    .slice()
    .sort((a, b) => (a.localDate as string).localeCompare(b.localDate as string) || a.id.localeCompare(b.id));
  const cases: BacktestCase[] = [];
  for (const truth of usable) {
    const time = truth.elapsedTimeS ?? truth.movingTimeS;
    if (truth.classification.effortKind !== 'max_test' || truth.distanceM === null || time === null) continue;
    const date = truth.localDate as LocalDate;
    const prior = usable.filter((a) => (a.localDate as string) < date);
    const prediction = predict({ efforts: prior, targetDistanceM: truth.distanceM, asOf: date }, rules);
    const predicted = prediction.expectedTimeS;
    cases.push({
      activityId: truth.id,
      localDate: date,
      distanceM: truth.distanceM,
      actualTimeS: time,
      predictedTimeS: predicted,
      errorS: predicted === null ? null : predicted - time,
      usedEffortIds: prediction.contributions.map((c) => c.activityId),
      insideRange: prediction.range ? time >= prediction.range.fastS && time <= prediction.range.slowS : null,
    });
  }
  const scored = cases.filter((c) => c.errorS !== null);
  const n = scored.length;
  const sum = (f: (c: BacktestCase) => number) => scored.reduce((acc, c) => acc + f(c), 0);
  return {
    n,
    skipped: cases.length - n,
    maeS: n ? sum((c) => Math.abs(c.errorS as number)) / n : null,
    biasS: n ? sum((c) => c.errorS as number) / n : null,
    mapePct: n ? (sum((c) => Math.abs(c.errorS as number) / c.actualTimeS) / n) * 100 : null,
    rangeCoverage: n ? scored.filter((c) => c.insideRange === true).length / n : null,
    cases,
  };
}
