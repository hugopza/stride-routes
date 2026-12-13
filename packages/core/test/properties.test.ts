import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { generatePlan } from '../src/training';
import { replan } from '../src/versions';
import { validatePlan } from '../src/validator';
import { computeLoad } from '../src/load';
import { addDays, diffDays, WEEKDAYS } from '../src/dates';
import { stableStringify } from '../src/hash';
import type { CheckIn, DayAvailability, PlanEvent, PlanInput, TimeWindow, TrainingPreferences, WeeklyAvailability, Weekday } from '../src/types';
import { CREATED_AT, classify, syntheticHistory } from './fixtures';

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
/** Fixed seed: the same cases on every run. A failure prints its own seed and path; replay it with FC_SEED. */
const SEED = Number(env.FC_SEED ?? 20310301);
const RUNS = Number(env.FC_RUNS ?? 300);

// ── arbitraries: synthetic profiles only
const windowArb: fc.Arbitrary<TimeWindow> = fc
  .tuple(fc.integer({ min: 5 * 12, max: 21 * 12 }), fc.integer({ min: 3, max: 60 }))
  .map(([start, len]) => ({ startMin: start * 5, endMin: Math.min(1440, start * 5 + len * 5) }));

const dayArb: fc.Arbitrary<DayAvailability> = fc.oneof(
  { weight: 1, arbitrary: fc.constant<DayAvailability>({ windows: [], gymOpen: true }) },
  {
    weight: 6,
    arbitrary: fc.record({
      windows: fc.array(windowArb, { minLength: 1, maxLength: 2 }).map((ws) => {
        const sorted = [...ws].sort((a, b) => a.startMin - b.startMin);
        const out: TimeWindow[] = [];
        for (const w of sorted) {
          const last = out[out.length - 1];
          if (!last || w.startMin >= last.endMin + 30) out.push(w);
        }
        return out;
      }),
      gymOpen: fc.boolean(),
      gymWindows: fc.option(fc.array(windowArb, { minLength: 1, maxLength: 1 }), { nil: undefined }),
    }),
  },
);

const availabilityArb: fc.Arbitrary<WeeklyAvailability> = fc
  .array(dayArb, { minLength: 7, maxLength: 7 })
  .map((days) => Object.fromEntries(WEEKDAYS.map((w, i) => [w, days[i]])) as WeeklyAvailability);

const weekdayArb: fc.Arbitrary<Weekday> = fc.constantFrom(...WEEKDAYS);

const prefsArb: fc.Arbitrary<TrainingPreferences> = fc.record({
  longRunWeekday: weekdayArb,
  qualityWeekday: fc.option(weekdayArb, { nil: undefined }),
  runDaysPerWeek: fc.constantFrom({ min: 2, max: 3 }, { min: 3, max: 3 }, { min: 3, max: 4 }, { min: 4, max: 5 }, { min: 1, max: 1 }),
  gymSessionsPerWeek: fc.constantFrom({ min: 0, max: 0 }, { min: 2, max: 3 }, { min: 4, max: 5 }, { min: 5, max: 5 }),
  allowDoubles: fc.boolean(),
  allowTests: fc.boolean(),
});

const historyArb = fc.record({
  weeks: fc.integer({ min: 0, max: 8 }),
  weeklyKm: fc.integer({ min: 4, max: 80 }),
  runsPerWeek: fc.integer({ min: 1, max: 4 }),
  easyPace: fc.constantFrom('4:40', '5:30', '6:15', '7:30'),
  test: fc.option(fc.record({ daysAgo: fc.integer({ min: 1, max: 60 }), km: fc.constantFrom(5, 10), time: fc.constantFrom('19:30', '24:00', '48:00') }), { nil: undefined }),
  gapDays: fc.constantFrom(0, 0, 0, 3, 9, 20),
});

const checkInArb = (start: string): fc.Arbitrary<CheckIn> =>
  fc.record({
    date: fc.integer({ min: -9, max: 0 }).map((d) => addDays(start, d)),
    sleepHours: fc.option(fc.integer({ min: 3, max: 10 }), { nil: null }),
    fatigue: fc.option(fc.integer({ min: 1, max: 5 }), { nil: null }),
    legFatigue: fc.option(fc.integer({ min: 1, max: 5 }), { nil: null }),
    pain: fc.option(
      fc.record({
        location: fc.constantFrom('genoll', 'turmell', 'maluc'),
        severity: fc.option(fc.integer({ min: 0, max: 10 }), { nil: null }),
        persistent: fc.boolean(),
        worsening: fc.boolean(),
        altersGait: fc.boolean(),
        risesDuringRun: fc.boolean(),
        swelling: fc.option(fc.boolean(), { nil: undefined, freq: 6 }),
      }),
      { nil: null, freq: 4 },
    ),
    symptoms: fc.option(fc.constantFrom(['chest_pain' as const], ['confusion' as const], ['palpitations' as const, 'dizziness' as const]), { nil: undefined, freq: 12 }),
    // rules v0.2.0: illness, heat, clearance and return-path attestations
    illnessSymptoms: fc.option(fc.constantFrom(['fever' as const], ['head_cold' as const], ['chills' as const, 'body_aches' as const]), { nil: undefined, freq: 8 }),
    heatSymptoms: fc.option(fc.boolean(), { nil: undefined, freq: 8 }),
    heatReturn: fc.option(fc.record({ symptomFree: fc.option(fc.boolean()), conditionsOk: fc.option(fc.boolean()) }), { nil: undefined, freq: 3 }),
    symptomFree: fc.option(fc.boolean(), { nil: undefined, freq: 4 }),
    walkingPainFree: fc.option(fc.boolean(), { nil: undefined, freq: 3 }),
    painFreeRun: fc.option(fc.boolean(), { nil: undefined, freq: 3 }),
    medicalClearance: fc.option(fc.boolean(), { nil: undefined, freq: 10 }),
  });

const scenarioArb = fc
  .record({
    startOffset: fc.integer({ min: 0, max: 400 }),
    availability: availabilityArb,
    preferences: prefsArb,
    history: historyArb,
    raceInDays: fc.option(fc.integer({ min: -6, max: 130 }), { nil: null, freq: 6 }),
    overrideDay: fc.option(fc.tuple(fc.integer({ min: 0, max: 13 }), dayArb), { nil: undefined }),
  })
  .chain((base) => {
    const start = addDays('2031-01-01', base.startOffset);
    return fc.record({ base: fc.constant(base), start: fc.constant(start), checkIns: fc.array(checkInArb(start), { maxLength: 4 }) });
  });

type Scenario = typeof scenarioArb extends fc.Arbitrary<infer T> ? T : never;

function toInput({ base, start, checkIns }: Scenario): PlanInput {
  const asOf = addDays(start, -1 - base.history.gapDays);
  const raws = base.history.weeks === 0 ? [] : syntheticHistory(asOf, { weeks: base.history.weeks, weeklyKm: base.history.weeklyKm, runsPerWeek: base.history.runsPerWeek, easyPace: base.history.easyPace, withTest: base.history.test });
  const load = computeLoad(classify(raws, addDays(start, -1)), addDays(start, -1));
  return {
    startDate: start,
    createdAt: CREATED_AT,
    goal: base.raceInDays === null ? null : { raceDate: addDays(start, base.raceInDays), distanceM: 21097.5, targetTimeS: 6000 },
    availability: base.availability,
    availabilityOverrides: base.overrideDay ? { [addDays(start, base.overrideDay[0])]: base.overrideDay[1] } : undefined,
    preferences: base.preferences,
    load,
    checkIns,
  };
}

const describeViolations = (vs: { ruleId: string; date: string | null; message: string }[]) => vs.map((v) => `${v.ruleId} ${v.date} ${v.message}`);

describe('property: generator output always passes the validator safety rules', () => {
  it('random synthetic profiles, availabilities, levels, check-ins and race dates', () => {
    fc.assert(
      fc.property(scenarioArb, (sc) => {
        const input = toInput(sc);
        const plan = generatePlan(input);
        const result = validatePlan(plan, { ...input });
        expect(describeViolations(result.errors).join(' | ')).toBe('');
        // the generator must not create session-distance spikes either (SAFE-002 alert)
        expect(describeViolations(result.warnings.filter((w) => w.ruleId === 'SAFE-002')).join(' | ')).toBe('');
        // structural invariants
        expect(plan.items.length).toBeGreaterThanOrEqual(14);
        for (let d = 0; d < 14; d++) expect(plan.items.some((i) => i.date === addDays(input.startDate, d))).toBe(true);
        expect(new Set(plan.items.map((i) => i.id)).size).toBe(plan.items.length);
        for (const i of plan.items) expect(i.reasons.length).toBeGreaterThan(0);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it('is deterministic: same input → identical plan', () => {
    fc.assert(
      fc.property(scenarioArb, (sc) => {
        const input = toInput(sc);
        expect(stableStringify(generatePlan(input))).toBe(stableStringify(generatePlan(input)));
      }),
      { numRuns: 50, seed: SEED },
    );
  });

  it('never plans more weekly distance than progression from assimilated volume allows, nor intensity before base', () => {
    fc.assert(
      fc.property(scenarioArb, (sc) => {
        const input = toInput(sc);
        const plan = generatePlan(input);
        const ref = Math.max(input.load.usualWeeklyRunDistanceM, 9000);
        plan.summary.weeks.forEach((w, idx) => {
          expect(w.runDistanceM).toBeLessThanOrEqual(ref * Math.pow(1.1, idx + 1) + 1);
          if (w.intensityShare && w.runCount >= 3) expect(w.intensityShare.low).toBeGreaterThanOrEqual(0.7);
          expect(w.hardCount).toBeLessThanOrEqual(3);
        });
        if (input.load.usualWeeklyRunDistanceM < 15000) {
          expect(plan.items.some((i) => i.kind === 'run' && i.isHard && i.sessionType !== 'long')).toBe(false);
        }
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });
});

const eventsArb = (today: string): fc.Arbitrary<PlanEvent[]> =>
  fc.array(
    fc.oneof(
      fc.record({ type: fc.constant('missed' as const), date: fc.constant(addDays(today, -1)), itemId: fc.constant(`${addDays(today, -1)}:run`) }),
      fc.record({
        type: fc.constant('extra' as const),
        date: fc.integer({ min: -2, max: 0 }).map((d) => addDays(today, d)),
        activity: fc.record({
          kind: fc.constantFrom('easy' as const, 'quality' as const, 'test' as const, 'long' as const, 'strength' as const),
          distanceM: fc.option(fc.integer({ min: 2000, max: 25000 }), { nil: null }),
          effortKind: fc.option(fc.constant('max_test' as const), { nil: null }),
          legsLoad: fc.option(fc.constantFrom('heavy' as const, 'light' as const), { nil: null }),
        }),
      }),
      fc.record({ type: fc.constant('poor_recovery' as const), date: fc.constant(today) }),
      fc.record({ type: fc.constant('availability_change' as const), date: fc.integer({ min: 0, max: 13 }).map((d) => addDays(today, d)), availability: dayArb }),
    ),
    { maxLength: 4 },
  );

describe('property: replanned versions stay safe and never rewrite the past', () => {
  it('random events on random plans', () => {
    fc.assert(
      fc.property(
        scenarioArb.chain((sc) => {
          const offset = fc.integer({ min: 0, max: 16 });
          return offset.chain((o) => fc.record({ sc: fc.constant(sc), offset: fc.constant(o), events: eventsArb(addDays(sc.start, o)), lock: fc.boolean() }));
        }),
        ({ sc, offset, events, lock }) => {
          const input = toInput(sc);
          const v1 = generatePlan(input);
          const today = addDays(input.startDate, offset);
          // optionally lock the first future run
          const previous = lock
            ? { ...v1, items: v1.items.map((i) => (i.kind === 'run' && i.date >= today && i === v1.items.find((x) => x.kind === 'run' && x.date >= today) ? { ...i, locked: true } : i)) }
            : v1;
          const { version, diff, validationContext } = replan({ previous, events, input, today, createdAt: '2031-06-01T00:00:00Z' });
          const result = validatePlan(version, validationContext);
          // Locked sessions are never changed automatically; conflicts they cause are reported, not "fixed".
          const lockedIds = new Set(version.items.filter((i) => i.locked && i.kind !== 'race').map((i) => i.id));
          const errors = result.errors.filter((e) => !e.itemIds.some((id) => lockedIds.has(id)) && !(lockedIds.size > 0 && e.ruleId === 'HEUR-013'));
          expect(describeViolations(errors).join(' | ')).toBe('');
          // past untouched, by identity
          for (const p of previous.items.filter((i) => i.date < today)) expect(version.items).toContain(p);
          // locked preserved unless a red flag suspends everything
          expect(result.errors.filter((e) => e.ruleId === 'PREF-002')).toEqual([]);
          // horizon covered
          expect(version.startDate).toBe(today);
          // extended a whole week at a time: never less than a week ahead, never more than two
          const ahead = diffDays(version.endDate, today);
          expect(ahead).toBeGreaterThanOrEqual(7);
          expect(ahead).toBeLessThanOrEqual(13);
          for (let d = 0; d <= ahead; d++) expect(version.items.some((i) => i.date === addDays(today, d))).toBe(true);
          // every change is explained
          for (const c of diff.changes) expect(c.why.length).toBeGreaterThan(0);
          expect(version.parentId).toBe(previous.id);
        },
      ),
      { numRuns: RUNS, seed: SEED },
    );
  });
});

/**
 * Cases that once failed, kept apart from the random ones so that they always run.
 * Race on the day of heat symptoms: generator seeds 3 and 6 with 1,500 cases (before 0.4.0).
 */
describe('regression: a stop and a race never disagree', () => {
  const stops: Record<string, (date: string) => CheckIn> = {
    heat: (date) => ({ date, heatSymptoms: true }),
    'pain 4/10': (date) => ({ date, pain: { location: 'genoll', severity: 4 } }),
    'pain without a level': (date) => ({ date, pain: { location: 'genoll' } }),
    'altered gait': (date) => ({ date, pain: { location: 'genoll', severity: 1, altersGait: true } }),
    'chest pain': (date) => ({ date, symptoms: ['chest_pain'] }),
  };
  const cases = Object.keys(stops).flatMap((stop) => [0, 1, 3].flatMap((raceIn) => [2, 5].map((weeks) => ({ stop, raceIn, weeks }))));

  it.each(cases)('$stop, race in $raceIn days, $weeks weeks of history', ({ stop, raceIn, weeks }) => {
    const start = '2031-11-29';
    const history = syntheticHistory(addDays(start, -1), { weeks, weeklyKm: weeks === 2 ? 4 : 18, runsPerWeek: weeks === 2 ? 2 : 3, easyPace: '6:15' });
    const input: PlanInput = {
      startDate: start,
      createdAt: CREATED_AT,
      goal: { raceDate: addDays(start, raceIn), distanceM: 21097.5, targetTimeS: 6000 },
      availability: Object.fromEntries(WEEKDAYS.map((w) => [w, { windows: [{ startMin: 420, endMin: 600 }], gymOpen: true }])) as WeeklyAvailability,
      preferences: { longRunWeekday: 'sat', qualityWeekday: 'tue', runDaysPerWeek: { min: 3, max: 4 }, gymSessionsPerWeek: { min: 1, max: 2 }, allowDoubles: false },
      load: computeLoad(classify(history, addDays(start, -1)), addDays(start, -1)),
      checkIns: [],
    };
    const checkIns = [stops[stop]!(start)];
    const fresh = generatePlan({ ...input, checkIns });
    expect(describeViolations(validatePlan(fresh, { ...input, checkIns }).errors)).toEqual([]);
    const r = replan({ previous: generatePlan(input), events: [], today: start, createdAt: CREATED_AT, input: { ...input, checkIns } });
    expect(describeViolations(validatePlan(r.version, r.validationContext).errors)).toEqual([]);
    const race = (p: typeof fresh) => p.items.find((i) => i.kind === 'race');
    expect(race(fresh)).toBeDefined();
    expect(race(r.version)?.blockedBySafety).toBe(race(fresh)?.blockedBySafety);
    expect(race(fresh)?.blockedBySafety === true).toBe(true); // the heat waits for the runner's answers too
  });
});
