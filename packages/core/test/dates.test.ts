import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  addDays,
  dateRange,
  daysUntil,
  diffDays,
  isLocalDate,
  localDateTimeToInstant,
  localDayLengthHours,
  startOfLocalDay,
  toLocalDate,
  tzOffsetMinutes,
  weekdayOf,
} from '../src/dates';
import { normalizeActivity } from '../src/fitness';
import { computeLoad } from '../src/load';
import { classify, run } from './fixtures';

describe('dates: Europe/Madrid basics', () => {
  it('validates local dates', () => {
    expect(isLocalDate('2031-02-28')).toBe(true);
    expect(isLocalDate('2031-02-30')).toBe(false);
    expect(isLocalDate('2031-2-3')).toBe(false);
    expect(isLocalDate('2031-03-03T10:00:00Z')).toBe(false);
  });
  it('calendar arithmetic', () => {
    expect(addDays('2031-12-31', 1)).toBe('2032-01-01');
    expect(addDays('2032-03-01', -1)).toBe('2032-02-29');
    expect(diffDays('2031-03-10', '2031-03-03')).toBe(7);
    expect(weekdayOf('2031-03-03')).toBe('mon');
    expect(weekdayOf('2026-03-29')).toBe('sun');
    expect(dateRange('2031-03-30', 3)).toEqual(['2031-03-30', '2031-03-31', '2031-04-01']);
  });
  it('offsets: CET +60, CEST +120', () => {
    expect(tzOffsetMinutes('2026-01-15T12:00:00Z')).toBe(60);
    expect(tzOffsetMinutes('2026-07-15T12:00:00Z')).toBe(120);
    expect(tzOffsetMinutes('2026-07-15T12:00:00Z', 'UTC')).toBe(0);
  });
  it('addDays/diffDays are inverse for any date', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 20000 }), fc.integer({ min: -800, max: 800 }), (base, delta) => {
        const d = addDays('2000-01-01', base);
        expect(diffDays(addDays(d, delta), d)).toBe(delta);
      }),
    );
  });
});

describe('dates: DST boundaries in Europe/Madrid', () => {
  // 2026: clocks go forward on Sunday 29 March (02:00 → 03:00) and back on Sunday 25 October (03:00 → 02:00).
  it('last Sunday of March: 23-hour day', () => {
    expect(weekdayOf('2026-03-29')).toBe('sun');
    expect(localDayLengthHours('2026-03-29')).toBe(23);
    expect(localDayLengthHours('2026-03-28')).toBe(24);
    expect(startOfLocalDay('2026-03-29')).toBe('2026-03-28T23:00:00.000Z');
    expect(startOfLocalDay('2026-03-30')).toBe('2026-03-29T22:00:00.000Z');
  });
  it('last Sunday of October: 25-hour day', () => {
    expect(weekdayOf('2026-10-25')).toBe('sun');
    expect(localDayLengthHours('2026-10-25')).toBe(25);
    expect(startOfLocalDay('2026-10-25')).toBe('2026-10-24T22:00:00.000Z');
    expect(startOfLocalDay('2026-10-26')).toBe('2026-10-25T23:00:00.000Z');
  });
  it('instants around the March change map to the right local date', () => {
    expect(toLocalDate('2026-03-28T22:59:59Z')).toBe('2026-03-28'); // 23:59 CET
    expect(toLocalDate('2026-03-28T23:00:00Z')).toBe('2026-03-29'); // 00:00 CET
    expect(toLocalDate('2026-03-29T00:59:59Z')).toBe('2026-03-29'); // 01:59 CET
    expect(toLocalDate('2026-03-29T01:00:00Z')).toBe('2026-03-29'); // 03:00 CEST
    expect(toLocalDate('2026-03-29T21:59:59Z')).toBe('2026-03-29'); // 23:59 CEST
    expect(toLocalDate('2026-03-29T22:00:00Z')).toBe('2026-03-30'); // 00:00 CEST
  });
  it('instants around the October change map to the right local date', () => {
    expect(toLocalDate('2026-10-24T21:59:59Z')).toBe('2026-10-24');
    expect(toLocalDate('2026-10-24T22:00:00Z')).toBe('2026-10-25'); // 00:00 CEST
    expect(toLocalDate('2026-10-25T00:30:00Z')).toBe('2026-10-25'); // 02:30 CEST (first pass)
    expect(toLocalDate('2026-10-25T01:30:00Z')).toBe('2026-10-25'); // 02:30 CET (second pass)
    expect(toLocalDate('2026-10-25T22:59:59Z')).toBe('2026-10-25'); // 23:59 CET
    expect(toLocalDate('2026-10-25T23:00:00Z')).toBe('2026-10-26');
  });
  it('wall-clock times: skipped hour moves forward, repeated hour takes the first pass', () => {
    expect(localDateTimeToInstant('2026-03-29', 2 * 60 + 30)).toBe('2026-03-29T01:30:00.000Z'); // 02:30 does not exist → 03:30 CEST
    expect(localDateTimeToInstant('2026-03-29', 12 * 60)).toBe('2026-03-29T10:00:00.000Z');
    expect(localDateTimeToInstant('2026-10-25', 2 * 60 + 30)).toBe('2026-10-25T00:30:00.000Z');
    expect(localDateTimeToInstant('2026-10-25', 12 * 60)).toBe('2026-10-25T11:00:00.000Z');
  });
  it('calendar-day arithmetic is not shifted by DST', () => {
    expect(addDays('2026-03-28', 1)).toBe('2026-03-29');
    expect(addDays('2026-03-29', 1)).toBe('2026-03-30');
    expect(diffDays('2026-03-30', '2026-03-28')).toBe(2);
    expect(addDays('2026-10-25', 1)).toBe('2026-10-26');
    expect(diffDays('2026-10-26', '2026-10-24')).toBe(2);
  });
  it('race countdown is computed in local days', () => {
    expect(daysUntil('2026-03-30', '2026-03-28T22:30:00Z')).toBe(2); // 23:30 local on the 28th
    expect(daysUntil('2026-03-30', '2026-03-28T23:30:00Z')).toBe(1); // 00:30 local on the 29th
    expect(daysUntil('2026-10-26', '2026-10-25T22:30:00Z')).toBe(1); // 23:30 CET on the 25th
  });
  it('late-evening activities land on the correct local day across both changes', () => {
    const march = normalizeActivity({ id: 'a', source: 'demo', sport: 'Run', start: '2026-03-28T23:30:00Z', distance: { value: 5, unit: 'km' }, movingTime: 1500 });
    expect(march.localDate).toBe('2026-03-29');
    expect(march.weekday).toBe('sun');
    const october = normalizeActivity({ id: 'b', source: 'demo', sport: 'Run', start: '2026-10-25T22:30:00Z', distance: { value: 5, unit: 'km' }, movingTime: 1500 });
    expect(october.localDate).toBe('2026-10-25');
    const dateOnly = normalizeActivity({ id: 'c', source: 'demo', sport: 'Run', start: '2026-10-25', distance: { value: 5, unit: 'km' }, movingTime: 1500 });
    expect(dateOnly.localDate).toBe('2026-10-25');
    expect(dateOnly.startInstant).toBe('2026-10-25T11:00:00.000Z');
  });
  it('7-day load windows spanning a DST change count exactly 7 calendar days', () => {
    for (const asOf of ['2026-03-31', '2026-10-27']) {
      const acts = classify(
        [0, 1, 2, 3, 4, 5, 6, 7].map((back) => run(addDays(asOf, -back), 5, '6:00', { id: `d${back}` })),
        asOf,
      );
      const load = computeLoad(acts, asOf);
      expect(load.last7.runCount).toBe(7);
      expect(load.last7.runDistanceM).toBe(35000);
      expect(load.daysWithoutActivity7).toBe(0);
    }
  });
});
