import type {
  Intensity,
  PaceZone,
  Range,
  Reason,
  RulesConfig,
  RunBlock,
  RunSessionSpec,
  RunSessionType,
  StrengthExercise,
  StrengthTemplate,
  TrainingPreferences,
  WeeklyAvailability,
} from './types';
import { DEFAULT_RULES } from './rules';

interface BlockTemplate {
  reps: number;
  workMin?: number;
  workDistanceM?: number;
  zone: PaceZone;
  recoveryMin: number;
  recoveryType: 'jog' | 'walk' | 'none';
}

export interface RunSessionTemplate {
  type: RunSessionType;
  title: string;
  intensity: Intensity;
  /** Demanding session (counts for hard-day spacing). */
  isHard: boolean;
  continuous: boolean;
  warmupMin: number;
  cooldownMin: number;
  /** Ordered from fullest to shortest; the builder picks the first that fits the limits. */
  variants: BlockTemplate[][];
  rpe: Range;
  purpose: Reason;
  shortening: Reason;
  adaptations: Reason[];
}

const t = (key: string, text: string): Reason => ({ key, text });
const reps = (n: number, workMin: number, recoveryMin: number, zone: PaceZone): BlockTemplate[] => [
  { reps: n, workMin, zone, recoveryMin, recoveryType: 'jog' },
];
const COMMON_ADAPT: Reason[] = [
  t('adapt.heat', 'Amb calor, vent o desnivell: guia’t per RPE, no pel ritme.'),
  t('adapt.fatigue', 'Si les cames no responen a l’escalfament, converteix-la en rodatge suau.'),
];

/** Session library: structure, purpose, shortening criteria and adaptations per type. */
export const SESSION_LIBRARY: Record<RunSessionType, RunSessionTemplate> = {
  easy: {
    type: 'easy',
    title: 'Rodatge suau',
    intensity: 'easy',
    isHard: false,
    continuous: true,
    warmupMin: 0,
    cooldownMin: 0,
    variants: [],
    rpe: { min: 2, max: 4 },
    purpose: t('purpose.easy', 'Volum aeròbic a baixa intensitat: has de poder parlar amb frases senceres.'),
    shortening: t('shorten.easy', 'Si vas just de temps o cansat, retalla fins a 20–25 min; no l’acceleris.'),
    adaptations: [t('adapt.easy_pace', 'Un rodatge ràpid no és un rodatge suau: si dubtes, més lent.')],
  },
  recovery: {
    type: 'recovery',
    title: 'Rodatge de recuperació',
    intensity: 'easy',
    isHard: false,
    continuous: true,
    warmupMin: 0,
    cooldownMin: 0,
    variants: [],
    rpe: { min: 2, max: 3 },
    purpose: t('purpose.recovery', 'Moure les cames sense afegir fatiga.'),
    shortening: t('shorten.recovery', 'Es pot substituir per caminar o per descans.'),
    adaptations: [t('adapt.recovery_skip', 'Si hi ha dolor o molta fatiga, descansa.')],
  },
  long: {
    type: 'long',
    title: 'Tirada llarga suau',
    intensity: 'easy',
    isHard: true,
    continuous: true,
    warmupMin: 0,
    cooldownMin: 0,
    variants: [],
    rpe: { min: 3, max: 4 },
    purpose: t('purpose.long', 'Resistència específica per a la distància, a ritme suau.'),
    shortening: t('shorten.long', 'Retalla el final (fins a un 25 %) abans que forçar el ritme; no la recuperis un altre dia.'),
    adaptations: [
      t('adapt.long_fuel', 'Per sobre de 75–90 min, practica hidratació i avituallament.'),
      ...COMMON_ADAPT,
    ],
  },
  tempo: {
    type: 'tempo',
    title: 'Tempo / llindar',
    intensity: 'hard',
    isHard: true,
    continuous: false,
    warmupMin: 15,
    cooldownMin: 10,
    variants: [reps(4, 8, 2, 'threshold'), reps(2, 15, 3, 'threshold'), reps(3, 10, 2, 'threshold'), reps(3, 8, 2, 'threshold'), reps(2, 10, 2, 'threshold'), reps(2, 8, 2, 'threshold'), reps(2, 6, 2, 'threshold')],
    rpe: { min: 6, max: 7 },
    purpose: t('purpose.tempo', 'Millorar el ritme sostenible prop del llindar, de forma controlada (no és un test).'),
    shortening: t('shorten.tempo', 'Treu una repetició o escurça els blocs; mantén escalfament i tornada a la calma.'),
    adaptations: COMMON_ADAPT,
  },
  intervals: {
    type: 'intervals',
    title: 'Intervals',
    intensity: 'hard',
    isHard: true,
    continuous: false,
    warmupMin: 15,
    cooldownMin: 10,
    variants: [reps(6, 3, 2, 'interval'), reps(5, 3, 2, 'interval'), reps(4, 3, 2, 'interval'), reps(6, 2, 2, 'interval'), reps(4, 2, 2, 'interval')],
    rpe: { min: 8, max: 9 },
    purpose: t('purpose.intervals', 'Estímul d’alta intensitat en dosi petita; l’última repetició ha de sortir igual que la primera.'),
    shortening: t('shorten.intervals', 'Treu repeticions abans que retallar les recuperacions.'),
    adaptations: COMMON_ADAPT,
  },
  progressive: {
    type: 'progressive',
    title: 'Rodatge progressiu',
    intensity: 'moderate',
    isHard: true,
    continuous: false,
    warmupMin: 0,
    cooldownMin: 5,
    variants: [
      [
        { reps: 1, workMin: 25, zone: 'easy', recoveryMin: 0, recoveryType: 'none' },
        { reps: 1, workMin: 12, zone: 'steady', recoveryMin: 0, recoveryType: 'none' },
        { reps: 1, workMin: 8, zone: 'threshold', recoveryMin: 0, recoveryType: 'none' },
      ],
      [
        { reps: 1, workMin: 20, zone: 'easy', recoveryMin: 0, recoveryType: 'none' },
        { reps: 1, workMin: 10, zone: 'steady', recoveryMin: 0, recoveryType: 'none' },
        { reps: 1, workMin: 8, zone: 'threshold', recoveryMin: 0, recoveryType: 'none' },
      ],
      [
        { reps: 1, workMin: 18, zone: 'easy', recoveryMin: 0, recoveryType: 'none' },
        { reps: 1, workMin: 10, zone: 'steady', recoveryMin: 0, recoveryType: 'none' },
        { reps: 1, workMin: 5, zone: 'threshold', recoveryMin: 0, recoveryType: 'none' },
      ],
      [
        { reps: 1, workMin: 15, zone: 'easy', recoveryMin: 0, recoveryType: 'none' },
        { reps: 1, workMin: 8, zone: 'steady', recoveryMin: 0, recoveryType: 'none' },
        { reps: 1, workMin: 4, zone: 'threshold', recoveryMin: 0, recoveryType: 'none' },
      ],
    ],
    rpe: { min: 4, max: 7 },
    purpose: t('purpose.progressive', 'Acabar més ràpid del que comences sense arribar a esforç màxim.'),
    shortening: t('shorten.progressive', 'Escurça el tram suau inicial; el tram final no ha de superar RPE 7.'),
    adaptations: COMMON_ADAPT,
  },
  hm_specific: {
    type: 'hm_specific',
    title: 'Específic de mitja marató',
    intensity: 'hard',
    isHard: true,
    continuous: false,
    warmupMin: 15,
    cooldownMin: 10,
    variants: [reps(3, 15, 3, 'hm'), reps(2, 15, 3, 'hm'), reps(3, 10, 2, 'hm'), reps(2, 10, 2, 'hm'), reps(2, 8, 2, 'hm')],
    rpe: { min: 6, max: 7 },
    purpose: t('purpose.hm_specific', 'Acumular temps a ritme actual de mitja marató i practicar-ne el pacing.'),
    shortening: t('shorten.hm_specific', 'Treu un bloc; el ritme és el de la forma actual, no el de l’objectiu.'),
    adaptations: COMMON_ADAPT,
  },
  goal_pace: {
    type: 'goal_pace',
    title: 'Ritme de cursa',
    intensity: 'hard',
    isHard: true,
    continuous: false,
    warmupMin: 15,
    cooldownMin: 10,
    variants: [
      reps(3, 15, 3, 'goal'),
      reps(4, 10, 2, 'goal'),
      reps(3, 12, 3, 'goal'),
      reps(2, 15, 3, 'goal'),
      reps(3, 10, 2, 'goal'),
      reps(4, 7, 2, 'goal'),
      reps(5, 5, 2, 'goal'),
      reps(3, 8, 2, 'goal'),
      reps(4, 5, 2, 'goal'),
      reps(5, 3, 2, 'goal'),
      reps(3, 5, 2, 'goal'),
      reps(4, 3, 2, 'goal'),
      reps(6, 2, 2, 'goal'),
      reps(5, 2, 2, 'goal'),
      reps(8, 1, 2, 'goal'),
      reps(6, 1, 2, 'goal'),
    ],
    rpe: { min: 6, max: 8 },
    purpose: t('purpose.goal_pace', 'Acostumar el cos al ritme de la cursa, amb una mica més de temps cada cop.'),
    shortening: t('shorten.goal_pace', 'Treu un bloc abans que córrer més ràpid els altres.'),
    adaptations: [t('adapt.goal_pace_stop', 'Si passes de RPE 8 o el ritme cau, deixa els blocs i acaba suau: és informació útil, no un fracàs.'), ...COMMON_ADAPT],
  },
  test: {
    type: 'test',
    title: 'Test',
    intensity: 'hard',
    isHard: true,
    continuous: false,
    warmupMin: 15,
    cooldownMin: 10,
    variants: [[{ reps: 1, workDistanceM: 5000, zone: 'test', recoveryMin: 0, recoveryType: 'none' }]],
    rpe: { min: 9, max: 10 },
    purpose: t('purpose.test', 'Mesurar la forma actual per recalcular ritmes i predicció.'),
    shortening: t('shorten.test', 'Si no arribes descansat, ajorna el test: no es força ni s’endarrereix un descans per fer-lo.'),
    adaptations: [t('adapt.test_conditions', 'Terreny pla i condicions comparables; registra el temps total (no en moviment).')],
  },
  taper: {
    type: 'taper',
    title: 'Sessió d’afinament',
    intensity: 'moderate',
    isHard: false,
    continuous: false,
    warmupMin: 10,
    cooldownMin: 10,
    variants: [reps(4, 3, 2, 'hm'), reps(3, 3, 2, 'hm'), reps(3, 2, 2, 'hm')],
    rpe: { min: 5, max: 6 },
    purpose: t('purpose.taper', 'Mantenir l’estímul de ritme amb molt poc volum abans de la cursa.'),
    shortening: t('shorten.taper', 'Si hi ha qualsevol fatiga, fes només el rodatge suau.'),
    adaptations: COMMON_ADAPT,
  },
};

export interface BuildRunSessionOptions {
  /** Pace range per zone from the fitness profile; `null`/missing → RPE-only prescription. */
  paces?: Partial<Record<PaceZone, Range | null>>;
  /** Easy pace (s/km) used to estimate distance/duration. */
  easyPaceSPerKm: number;
  /** For continuous sessions: desired distance. */
  targetDistanceM?: number;
  maxMinutes?: number;
  /** Shortest continuous run that may be built, instead of `minRunMinutes`. */
  minMinutes?: number;
  maxDistanceM?: number;
  /** Cap on minutes above low intensity. */
  maxNonLowMinutes?: number;
  /** Longest repetition and total work for structured sessions (goal-pace progression). */
  maxRepMin?: number;
  maxWorkMin?: number;
  /** Replace the template's warm-up and cool-down (short versions for little time or volume). */
  warmupMin?: number;
  cooldownMin?: number;
  /** Use goal pace where the template says half-marathon pace (taper). */
  raceZone?: 'goal';
  /** Long run only: minutes at goal pace near the end (HEUR-012). */
  goalFinishMin?: number;
  /** Distance of the test effort (defaults to rules). */
  testDistanceM?: number;
  rules?: RulesConfig;
}

const mid = (r: Range) => (r.min + r.max) / 2;

/**
 * Build a concrete session from the library within the given limits.
 * Returns `null` when not even the shortest variant fits.
 */
export function buildRunSession(type: RunSessionType, opts: BuildRunSessionOptions): RunSessionSpec | null {
  const rules = opts.rules ?? DEFAULT_RULES;
  const tpl = SESSION_LIBRARY[type];
  const easyPace = opts.easyPaceSPerKm;
  const maxMinutes = opts.maxMinutes ?? Infinity;
  const maxDistanceM = opts.maxDistanceM ?? Infinity;
  const zoneRange = (zone: PaceZone): Range | null => opts.paces?.[zone] ?? null;
  const zonePace = (zone: PaceZone): number => {
    const range = zoneRange(zone);
    if (range) return mid(range);
    return easyPace * rules.training.fallbackPaceRatios[zone];
  };
  const zoneRpe = (zone: PaceZone): Range => rules.fitness.zones.rpe[zone];
  const bucket = (zone: PaceZone): 'low' | 'moderate' | 'high' =>
    zone === 'easy' ? 'low' : zone === 'interval' || zone === 'test' ? 'high' : 'moderate';
  const zoneOf = (zone: PaceZone): PaceZone => (zone === 'hm' && opts.raceZone ? opts.raceZone : zone);

  if (tpl.continuous) {
    const want = opts.targetDistanceM ?? maxDistanceM;
    const byTime = (Math.floor(maxMinutes) * 60) / easyPace * 1000;
    const distance = Math.min(want, maxDistanceM, byTime);
    if (!Number.isFinite(distance) || distance <= 0) return null;
    const minutes = (distance / 1000) * easyPace / 60;
    const durationMin = Math.min(Math.ceil(minutes - 1e-9), Math.floor(maxMinutes));
    if (durationMin < (opts.minMinutes ?? rules.training.minRunMinutes)) return null;
    const rpe = tpl.rpe;
    const goalMin = type === 'long' ? Math.round(opts.goalFinishMin ?? 0) : 0;
    const goalRange = zoneRange('goal');
    if (goalMin >= 5 && goalRange) {
      // Easy start, goal pace near the end, ten easy minutes to finish. Same distance.
      const tail = 10;
      const head = Math.round((((distance - (goalMin * 60 * 1000) / mid(goalRange)) / 1000) * easyPace) / 60) - tail;
      const total = head + goalMin + tail;
      if (head >= tail && total <= maxMinutes) {
        const easyBlock = (workMin: number): RunBlock => ({ reps: 1, workMin, workDistanceM: null, zone: 'easy', paceSPerKm: zoneRange('easy'), rpe, recoveryMin: 0, recoveryType: 'none' });
        return {
          type,
          warmupMin: 0,
          blocks: [easyBlock(head), { ...easyBlock(goalMin), zone: 'goal', paceSPerKm: goalRange, rpe: zoneRpe('goal') }, easyBlock(tail)],
          cooldownMin: 0,
          estDistanceM: Math.round(distance),
          estDurationMin: total,
          paceSPerKm: zoneRange('easy'),
          rpe: { min: rpe.min, max: zoneRpe('goal').max },
          purpose: tpl.purpose,
          shortening: t('shorten.long_goal', 'Si arribes cansat, fes tota la tirada suau i deixa el tram a ritme objectiu.'),
          adaptations: tpl.adaptations,
          intensityMinutes: { low: head + tail, moderate: goalMin, high: 0 },
        };
      }
    }
    return {
      type,
      warmupMin: 0,
      blocks: [
        {
          reps: 1,
          workMin: durationMin,
          workDistanceM: Math.round(distance),
          zone: 'easy',
          paceSPerKm: zoneRange('easy'),
          rpe,
          recoveryMin: 0,
          recoveryType: 'none',
        },
      ],
      cooldownMin: 0,
      estDistanceM: Math.round(distance),
      estDurationMin: durationMin,
      paceSPerKm: zoneRange('easy'),
      rpe,
      purpose: tpl.purpose,
      shortening: tpl.shortening,
      adaptations: tpl.adaptations,
      intensityMinutes: { low: durationMin, moderate: 0, high: 0 },
    };
  }

  const warmupMin = opts.warmupMin ?? tpl.warmupMin;
  const cooldownMin = opts.cooldownMin ?? tpl.cooldownMin;
  for (const variant of tpl.variants) {
    let minutes = warmupMin + cooldownMin;
    let distance = ((warmupMin + cooldownMin) * 60) / easyPace * 1000;
    const im = { low: warmupMin + cooldownMin, moderate: 0, high: 0 };
    const blocks: RunBlock[] = [];
    for (const raw of variant) {
      const b = { ...raw, zone: zoneOf(raw.zone) };
      const pace = zonePace(b.zone);
      const workDistanceM = type === 'test' ? (opts.testDistanceM ?? rules.training.tests.distanceM) : (b.workDistanceM ?? null);
      const distBased = workDistanceM !== null;
      const workMin = distBased ? ((workDistanceM as number) / 1000) * pace / 60 : (b.workMin as number);
      const recTotal = b.recoveryMin * Math.max(0, b.reps - 1);
      minutes += b.reps * workMin + recTotal;
      distance += ((b.reps * workMin * 60) / pace) * 1000 + ((recTotal * 60) / easyPace) * 1000 * (b.recoveryType === 'walk' ? 0.5 : 1);
      im[bucket(b.zone)] += b.reps * workMin;
      im.low += recTotal;
      blocks.push({
        reps: b.reps,
        workMin: distBased ? null : (b.workMin as number),
        workDistanceM: distBased ? (workDistanceM as number) : null,
        zone: b.zone,
        paceSPerKm: zoneRange(b.zone),
        rpe: zoneRpe(b.zone),
        recoveryMin: b.recoveryMin,
        recoveryType: b.recoveryType,
      });
    }
    const durationMin = Math.ceil(minutes - 1e-9);
    const nonLow = im.moderate + im.high;
    if (durationMin > maxMinutes) continue;
    if (distance > maxDistanceM) continue;
    if (opts.maxRepMin !== undefined && blocks.some((b) => (b.workMin ?? 0) > (opts.maxRepMin as number))) continue;
    if (opts.maxWorkMin !== undefined && nonLow > opts.maxWorkMin + 1e-9) continue;
    if (opts.maxNonLowMinutes !== undefined && nonLow > opts.maxNonLowMinutes + 1e-9) continue;
    return {
      type,
      warmupMin,
      blocks,
      cooldownMin,
      estDistanceM: Math.round(distance),
      estDurationMin: durationMin,
      paceSPerKm: zoneRange('easy'),
      rpe: tpl.rpe,
      purpose: tpl.purpose,
      shortening: tpl.shortening,
      adaptations: tpl.adaptations,
      intensityMinutes: { low: round1(im.low), moderate: round1(im.moderate), high: round1(im.high) },
    };
  }
  return null;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

const ex = (name: string, muscleGroup: StrengthExercise['muscleGroup'], sets: number, min: number, max: number, rir: number, notes?: string): StrengthExercise =>
  notes ? { name, muscleGroup, sets, reps: { min, max }, rir, loadKg: null, notes } : { name, muscleGroup, sets, reps: { min, max }, rir, loadKg: null };

/**
 * Default strength split (configurable through `TrainingPreferences.strengthSplit`).
 * Ordered by priority: with 4 sessions/week the first four are used. Chest appears twice.
 * Loads are optional: prescription is by reps and RIR. Legs avoid failure.
 */
export const DEFAULT_STRENGTH_SPLIT: StrengthTemplate[] = [
  {
    key: 'chest_triceps',
    title: 'Pit i tríceps',
    muscleGroups: ['chest', 'arms'],
    legsLoad: 'none',
    preferredWeekday: 'mon',
    durationMin: 60,
    exercises: [
      ex('Press de banca', 'chest', 4, 5, 8, 2),
      ex('Press inclinat amb manuelles', 'chest', 3, 8, 12, 2),
      ex('Fons o creuaments de politja', 'chest', 3, 10, 15, 1),
      ex('Extensió de tríceps en politja', 'arms', 3, 10, 15, 1),
      ex('Press francès', 'arms', 2, 8, 12, 2),
    ],
  },
  {
    key: 'legs_core',
    title: 'Cames i core (controlat)',
    muscleGroups: ['legs', 'core'],
    legsLoad: 'moderate',
    preferredWeekday: 'wed',
    durationMin: 60,
    exercises: [
      ex('Esquat', 'legs', 3, 8, 10, 3, 'Lluny de la fallada; sense buscar rècords.'),
      ex('Pes mort romanès', 'legs', 3, 8, 10, 3),
      ex('Zancada búlgara', 'legs', 2, 8, 10, 3),
      ex('Elevació de bessons', 'legs', 3, 10, 15, 3),
      ex('Planxa', 'core', 3, 30, 60, 2, 'Segons.'),
      ex('Pallof press', 'core', 2, 10, 12, 2),
    ],
  },
  {
    key: 'chest_shoulders',
    title: 'Pit i espatlla',
    muscleGroups: ['chest', 'shoulders'],
    legsLoad: 'none',
    preferredWeekday: 'thu',
    durationMin: 60,
    exercises: [
      ex('Press inclinat amb barra', 'chest', 4, 6, 10, 2),
      ex('Press de banca amb manuelles', 'chest', 3, 8, 12, 2),
      ex('Press militar', 'shoulders', 3, 6, 10, 2),
      ex('Elevacions laterals', 'shoulders', 3, 12, 15, 1),
      ex('Face pull', 'shoulders', 2, 12, 15, 2),
    ],
  },
  {
    key: 'back_biceps_core',
    title: 'Esquena, bíceps i core',
    muscleGroups: ['back', 'arms', 'core'],
    legsLoad: 'none',
    preferredWeekday: 'sat',
    durationMin: 60,
    exercises: [
      ex('Dominades', 'back', 4, 5, 10, 2),
      ex('Rem amb barra', 'back', 3, 6, 10, 2),
      ex('Jalons al pit', 'back', 2, 10, 12, 2),
      ex('Curl de bíceps', 'arms', 3, 8, 12, 1),
      ex('Elevació de cames penjat', 'core', 3, 8, 12, 2),
    ],
  },
  {
    key: 'shoulders_arms',
    title: 'Espatlla i braços',
    muscleGroups: ['shoulders', 'arms'],
    legsLoad: 'none',
    durationMin: 45,
    exercises: [
      ex('Press d’espatlla amb manuelles', 'shoulders', 3, 8, 12, 2),
      ex('Elevacions laterals', 'shoulders', 3, 12, 15, 1),
      ex('Curl martell', 'arms', 3, 10, 12, 1),
      ex('Extensió de tríceps sobre el cap', 'arms', 3, 10, 12, 1),
    ],
  },
];

const part = (key: string, exercises: number[], sets?: number) => {
  const tpl = DEFAULT_STRENGTH_SPLIT.find((t) => t.key === key) as StrengthTemplate;
  return exercises.map((i) => ({ ...(tpl.exercises[i] as StrengthExercise), ...(sets ? { sets } : {}) }));
};

/**
 * Built-in split for the sessions a week really holds: every muscle group is trained and, from
 * two sessions on, chest twice. Legs stay as maintenance, far from failure. With four or more
 * the full split is used. No weekday preferences: the planner puts each one where it fits.
 */
export function strengthSplitFor(sessions: number): StrengthTemplate[] {
  if (sessions >= 4) return DEFAULT_STRENGTH_SPLIT;
  const tpl = (key: string, title: string, muscleGroups: StrengthTemplate['muscleGroups'], legsLoad: StrengthTemplate['legsLoad'], exercises: StrengthExercise[]): StrengthTemplate => ({ key, title, muscleGroups, legsLoad, durationMin: 60, exercises });
  if (sessions === 3) {
    return [
      tpl('chest_back', 'Pit i esquena', ['chest', 'back'], 'none', [...part('chest_triceps', [0, 1]), ...part('back_biceps_core', [0, 1, 2])]),
      tpl('legs_core_light', 'Cames i core (manteniment)', ['legs', 'core'], 'moderate', part('legs_core', [0, 1, 3, 4, 5])),
      tpl('chest_shoulders_arms', 'Pit, espatlla i braços', ['chest', 'shoulders', 'arms'], 'none', [...part('chest_shoulders', [0, 2, 3]), ...part('back_biceps_core', [3]), ...part('chest_triceps', [3])]),
    ];
  }
  if (sessions === 2) {
    return [
      tpl('upper_core', 'Pit, espatlla, braços i core', ['chest', 'shoulders', 'arms', 'core'], 'none', [...part('chest_triceps', [0]), ...part('chest_shoulders', [2]), ...part('back_biceps_core', [3]), ...part('chest_triceps', [3]), ...part('legs_core', [4])]),
      tpl('legs_back_chest', 'Cames, esquena i pit', ['legs', 'back', 'chest'], 'moderate', [...part('legs_core', [0, 1], 2), ...part('back_biceps_core', [1]), ...part('chest_shoulders', [1]), ...part('legs_core', [3], 2)]),
    ];
  }
  return [
    tpl('full_body', 'Cos sencer', ['legs', 'chest', 'back', 'shoulders', 'arms', 'core'], 'moderate', [...part('chest_triceps', [0], 3), ...part('back_biceps_core', [1]), ...part('legs_core', [0, 3], 2), ...part('chest_shoulders', [2], 2), ...part('back_biceps_core', [3], 2), ...part('legs_core', [4], 2)]),
  ];
}

const allDay = { windows: [{ startMin: 7 * 60, endMin: 22 * 60 }], gymOpen: true };

/** Neutral default: every day 07:00–22:00, gym open. Real availability comes from the user. */
export const DEFAULT_AVAILABILITY: WeeklyAvailability = {
  mon: allDay,
  tue: allDay,
  wed: allDay,
  thu: allDay,
  fri: allDay,
  sat: allDay,
  sun: allDay,
};

export const DEFAULT_PREFERENCES: TrainingPreferences = {
  longRunWeekday: 'sun',
  runDaysPerWeek: { min: 3, max: 4 },
  gymSessionsPerWeek: { min: 4, max: 5 },
  strengthSplit: DEFAULT_STRENGTH_SPLIT,
  muscleFrequencyTargets: { chest: 2, legs: 1, back: 1, shoulders: 1, arms: 1, core: 1 },
  allowDoubles: true,
  allowTests: true,
};
