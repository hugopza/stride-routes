import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  HALF_MARATHON_M,
  formatDistance,
  formatDuration,
  formatPace,
  fromMeters,
  normalizeRpe,
  paceFrom,
  paceOn,
  paceToSpeed,
  parseDuration,
  parsePace,
  pauseStats,
  roundTo,
  rpeMax,
  rpeMid,
  rpeMin,
  speedToPace,
  timeFromPace,
  toMeters,
} from '../src/units';

describe('units: durations', () => {
  it('parses mm:ss and h:mm:ss', () => {
    expect(parseDuration('20:00')).toBe(1200);
    expect(parseDuration('1:30:00')).toBe(5400);
    expect(parseDuration('44:00')).toBe(2640);
    expect(parseDuration('0:59')).toBe(59);
    expect(parseDuration('41:41.9')).toBeCloseTo(2501.9, 6);
    expect(parseDuration('90')).toBe(90);
    expect(parseDuration(125)).toBe(125);
  });
  it('parses alternative notations', () => {
    expect(parseDuration('1h30m05s')).toBe(5405);
    expect(parseDuration('45min')).toBe(2700);
    expect(parseDuration(`4'15"`)).toBe(255);
  });
  it('rejects invalid input with null (never 0)', () => {
    for (const bad of ['', 'abc', '1:75', '1:60:00', '1:2:3:4', '-5', null, undefined, NaN, -1]) {
      expect(parseDuration(bad as never)).toBeNull();
    }
  });
  it('formats m:ss below one hour and h:mm:ss above', () => {
    expect(formatDuration(1200)).toBe('20:00');
    expect(formatDuration(5400)).toBe('1:30:00');
    expect(formatDuration(59)).toBe('0:59');
    expect(formatDuration(3599.6)).toBe('1:00:00');
    expect(formatDuration(1200, { forceHours: true })).toBe('0:20:00');
    expect(formatDuration(null)).toBe('–');
  });
  it('rounding rules: nearest for predictions, down for required times', () => {
    expect(formatDuration(2501.92)).toBe('41:42');
    expect(formatDuration(2447.42, { round: 'down' })).toBe('40:47');
    expect(formatDuration(2447.99, { round: 'down' })).toBe('40:47');
    expect(formatDuration(2447.01, { round: 'up' })).toBe('40:48');
    expect(roundTo(2.5)).toBe(3);
    expect(roundTo(1234, 100, 'down')).toBe(1200);
    expect(roundTo(1200.0000000001, 100, 'up')).toBe(1200);
  });
  it('format/parse round-trips for whole seconds', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 99 * 3600 }), (s) => {
        expect(parseDuration(formatDuration(s))).toBe(s);
      }),
    );
  });
});

describe('units: pace, speed, distance', () => {
  it('parses and formats pace', () => {
    expect(parsePace('4:15')).toBe(255);
    expect(parsePace('4:15/km')).toBe(255);
    expect(parsePace('5:28 min/km')).toBe(328);
    expect(parsePace('6:26/mi')).toBeCloseTo((386 * 1000) / 1609.344, 6);
    expect(parsePace('0:00')).toBeNull();
    expect(formatPace(255)).toBe('4:15/km');
    expect(formatPace(255.96)).toBe('4:16/km');
    expect(formatPace(255, { suffix: false })).toBe('4:15');
    expect(formatPace(240, { per: 'mi' })).toBe('6:26/mi');
    expect(formatPace(null)).toBe('–');
  });
  it('goal pace for a 1:30:00 half marathon is 4:15.95/km', () => {
    const pace = paceFrom(HALF_MARATHON_M, 5400) as number;
    expect(pace).toBeCloseTo(255.954, 3);
    expect(formatPace(pace, { round: 'down' })).toBe('4:15/km');
    expect(timeFromPace(HALF_MARATHON_M, pace)).toBeCloseTo(5400, 9);
  });
  it('converts m/s and s/km both ways', () => {
    expect(paceToSpeed(240)).toBeCloseTo(4.1667, 4);
    expect(speedToPace(paceToSpeed(300))).toBeCloseTo(300, 9);
    fc.assert(fc.property(fc.double({ min: 120, max: 1200, noNaN: true }), (p) => Math.abs(speedToPace(paceToSpeed(p)) - p) < 1e-9));
  });
  it('converts distances', () => {
    expect(toMeters(10, 'km')).toBe(10000);
    expect(toMeters(1, 'mi')).toBeCloseTo(1609.344, 6);
    expect(fromMeters(21097.5, 'km')).toBeCloseTo(21.0975, 6);
    expect(formatDistance(21097.5)).toBe('21.1 km');
    expect(formatDistance(800)).toBe('800 m');
    expect(formatDistance(null)).toBe('–');
  });
  it('missing inputs give null pace, not 0 or Infinity', () => {
    expect(paceFrom(null, 1200)).toBeNull();
    expect(paceFrom(5000, null)).toBeNull();
    expect(paceFrom(0, 1200)).toBeNull();
  });
});

describe('units: moving vs elapsed', () => {
  it('computes pause stats', () => {
    expect(pauseStats(3000, 3600)).toEqual({ movingTimeS: 3000, elapsedTimeS: 3600, pausedTimeS: 600, pauseRatio: 600 / 3600 });
    expect(pauseStats(3000, null).pausedTimeS).toBeNull();
    expect(pauseStats(3700, 3600).pausedTimeS).toBeNull();
  });
  it('training pace uses moving time, test pace uses elapsed time', () => {
    const a = { distanceM: 10000, movingTimeS: 3000, elapsedTimeS: 3300 };
    expect(paceOn(a, 'moving')).toBe(300);
    expect(paceOn(a, 'elapsed')).toBe(330);
    expect(paceOn({ distanceM: 10000, movingTimeS: null, elapsedTimeS: 3300 }, 'moving')).toBe(330);
  });
});

describe('units: RPE', () => {
  it('accepts values and ranges, rejects out-of-scale values (SAFE-007 unknown RPE is not zero)', () => {
    expect(normalizeRpe(7)).toBe(7);
    expect(normalizeRpe({ min: 6, max: 7 })).toEqual({ min: 6, max: 7 });
    expect(normalizeRpe({ min: 7, max: 7 })).toBe(7);
    expect(normalizeRpe(0)).toBeNull();
    expect(normalizeRpe(11)).toBeNull();
    expect(normalizeRpe({ min: 8, max: 6 })).toBeNull();
    expect(normalizeRpe(null)).toBeNull();
    expect(normalizeRpe(undefined)).toBeNull();
  });
  it('range helpers', () => {
    expect(rpeMid({ min: 6, max: 8 })).toBe(7);
    expect(rpeMin({ min: 6, max: 8 })).toBe(6);
    expect(rpeMax({ min: 6, max: 8 })).toBe(8);
    expect(rpeMid(null)).toBeNull();
  });
});
