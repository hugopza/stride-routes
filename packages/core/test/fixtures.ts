/**
 * Synthetic, fictional fixtures only. Users A and B and the level profiles below
 * are invented for tests; none of this is real training data.
 */
import type {
  ClassifiedActivity,
  DayAvailability,
  LoadSummary,
  LocalDate,
  PlanInput,
  RawActivity,
  TrainingPreferences,
  WeeklyAvailability,
} from '../src/types';
import { addDays } from '../src/dates';
import { classifyActivities, normalizeActivities } from '../src/fitness';
import { computeLoad } from '../src/load';
import { DEFAULT_STRENGTH_SPLIT } from '../src/library';

export const TODAY: LocalDate = '2031-03-03'; // a Monday, far from any real data
export const CREATED_AT = '2031-03-03T07:00:00Z';

const evening: DayAvailability = { windows: [{ startMin: 18 * 60, endMin: 21 * 60 }], gymOpen: true };

/** User A: evenings on weekdays, Saturday morning gym, gym closed on Sunday. */
export const AVAIL_A: WeeklyAvailability = {
  mon: evening,
  tue: evening,
  wed: evening,
  thu: evening,
  fri: evening,
  sat: { windows: [{ startMin: 9 * 60, endMin: 14 * 60 }], gymOpen: true, gymWindows: [{ startMin: 8 * 60, endMin: 14 * 60 }] },
  sun: { windows: [{ startMin: 9 * 60, endMin: 13 * 60 }], gymOpen: false },
};

/** User B: early mornings, no time on Wednesday, no gym at weekends. */
export const AVAIL_B: WeeklyAvailability = {
  mon: { windows: [{ startMin: 6 * 60, endMin: 7 * 60 + 30 }], gymOpen: true },
  tue: { windows: [{ startMin: 6 * 60, endMin: 7 * 60 + 30 }], gymOpen: true },
  wed: { windows: [], gymOpen: true },
  thu: { windows: [{ startMin: 6 * 60, endMin: 7 * 60 + 30 }, { startMin: 19 * 60, endMin: 20 * 60 }], gymOpen: true },
  fri: { windows: [{ startMin: 6 * 60, endMin: 7 * 60 }], gymOpen: true },
  sat: { windows: [{ startMin: 8 * 60, endMin: 12 * 60 }], gymOpen: false },
  sun: { windows: [{ startMin: 8 * 60, endMin: 11 * 60 }], gymOpen: false },
};

export const PREFS_A: TrainingPreferences = {
  longRunWeekday: 'fri',
  qualityWeekday: 'tue',
  runDaysPerWeek: { min: 3, max: 4 },
  gymSessionsPerWeek: { min: 4, max: 5 },
  strengthSplit: DEFAULT_STRENGTH_SPLIT,
  muscleFrequencyTargets: { chest: 2 },
  allowDoubles: true,
  allowTests: true,
};

export const PREFS_B: TrainingPreferences = {
  longRunWeekday: 'sun',
  runDaysPerWeek: { min: 3, max: 3 },
  gymSessionsPerWeek: { min: 2, max: 3 },
  allowDoubles: false,
  allowTests: false,
};

let seq = 0;
export function run(
  date: LocalDate,
  km: number,
  pace: string,
  extra: Partial<RawActivity> = {},
): RawActivity {
  seq++;
  return {
    id: extra.id ?? `syn-${date}-${seq}`,
    source: 'demo',
    sport: 'Run',
    start: date,
    distance: { value: km, unit: 'km' },
    avgPace: { value: pace, per: 'km' },
    ...extra,
  };
}

export function strength(date: LocalDate, extra: Partial<RawActivity> = {}): RawActivity {
  seq++;
  return { id: extra.id ?? `syn-s-${date}-${seq}`, source: 'demo', sport: 'WeightTraining', start: date, movingTime: 3600, ...extra };
}

export function classify(raws: RawActivity[], asOf: LocalDate = TODAY, thresholdPaceSPerKm: number | null = null): ClassifiedActivity[] {
  return classifyActivities(normalizeActivities(raws), { asOf, thresholdPaceSPerKm });
}

/**
 * Synthetic history: `weeks` weeks before `asOf` with `runsPerWeek` runs.
 * `weeklyKm` is spread as one long run (40 %) and equal easy runs.
 */
export function syntheticHistory(
  asOf: LocalDate,
  opts: { weeks: number; weeklyKm: number; runsPerWeek: number; easyPace?: string; withTest?: { daysAgo: number; km: number; time: string } },
): RawActivity[] {
  const out: RawActivity[] = [];
  const pace = opts.easyPace ?? '6:00';
  for (let w = 0; w < opts.weeks; w++) {
    const weekEnd = addDays(asOf, -1 - 7 * w);
    const longKm = opts.runsPerWeek > 1 ? opts.weeklyKm * 0.4 : opts.weeklyKm;
    const easyKm = opts.runsPerWeek > 1 ? (opts.weeklyKm - longKm) / (opts.runsPerWeek - 1) : 0;
    // long run 3 days before the end of the week, easy runs spread before it
    out.push(run(addDays(weekEnd, -2), Number(longKm.toFixed(2)), pace, { declaredKind: 'long', rpe: 4 }));
    for (let r = 0; r < opts.runsPerWeek - 1; r++) {
      const back = [4, 0, 5][r % 3] as number; // all inside the same 7-day bucket
      out.push(run(addDays(weekEnd, -back), Number(easyKm.toFixed(2)), pace, { declaredKind: 'easy', rpe: 3 }));
    }
  }
  if (opts.withTest) {
    out.push(
      run(addDays(asOf, -opts.withTest.daysAgo), opts.withTest.km, '0:00', {
        avgPace: null,
        movingTime: opts.withTest.time,
        elapsedTime: opts.withTest.time,
        declaredKind: 'test',
        declaredEffort: 'max_test',
        rpe: 10,
        maxHr: 190,
        avgHr: 181,
      }),
    );
  }
  return out;
}

export type Level = 'beginner' | 'novice' | 'intermediate' | 'advanced';

export function levelHistory(level: Level, asOf: LocalDate = TODAY): RawActivity[] {
  switch (level) {
    case 'beginner':
      return [];
    case 'novice':
      return syntheticHistory(asOf, { weeks: 5, weeklyKm: 12, runsPerWeek: 2, easyPace: '6:45' });
    case 'intermediate':
      return syntheticHistory(asOf, { weeks: 8, weeklyKm: 28, runsPerWeek: 3, easyPace: '5:40', withTest: { daysAgo: 12, km: 5, time: '22:30' } });
    case 'advanced':
      return syntheticHistory(asOf, { weeks: 8, weeklyKm: 55, runsPerWeek: 4, easyPace: '4:50', withTest: { daysAgo: 20, km: 10, time: '38:30' } });
  }
}

export function loadFor(level: Level, asOf: LocalDate = TODAY): LoadSummary {
  return computeLoad(classify(levelHistory(level, asOf), asOf), asOf);
}

export function planInput(overrides: Partial<PlanInput> = {}, level: Level = 'intermediate'): PlanInput {
  const startDate = overrides.startDate ?? TODAY;
  return {
    startDate,
    createdAt: CREATED_AT,
    goal: { raceDate: addDays(startDate, 80), distanceM: 21097.5, targetTimeS: 5400, name: 'Mitja sintètica' },
    availability: AVAIL_A,
    preferences: PREFS_A,
    load: loadFor(level, addDays(startDate, -1)),
    checkIns: [],
    ...overrides,
  };
}
