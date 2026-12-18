import { describe, expect, it } from 'vitest';
import { addDays } from '../src/dates';
import { rollingCapM } from '../src/rolling';
import { TODAY } from './fixtures';

/*
 * 0.6.2: one easy run missed, or done a day late, is not a step back. Fictional runner B: Monday
 * key session, Wednesday easy run, Friday long run; 6 + 5 + 10 km a week for four weeks.
 */
const MON = TODAY;
const weekOf = (mon: string, wed = 2, f = 1): Array<[string, number]> => [[mon, 6000 * f], [addDays(mon, wed), 5000 * f], [addDays(mon, 4), 10000 * f]];
/** Four weeks back from a break: each one a little more, the last one at 21 km. */
const fullWeeks = (n: number) => Array.from({ length: n }, (_, w) => weekOf(addDays(MON, -7 * (n - w)), 2, 1 - 0.05 * (n - 1 - w))).flat();
const seriesOf = (runs: Array<[string, number]>) => {
  const m = new Map<string, number>();
  for (const [d, x] of runs) m.set(d, (m.get(d) ?? 0) + x);
  return (d: string) => m.get(d) ?? 0;
};

describe('HEUR-018: the cap compares with the best seven days really run', () => {
  const full = seriesOf([...fullWeeks(4), ...weekOf(MON)]);
  const moved = seriesOf([...fullWeeks(4), ...weekOf(MON, 3)]); // Wednesday's run done on Thursday
  const missed = seriesOf([...fullWeeks(4), ...weekOf(MON).filter(([d]) => d !== addDays(MON, 2))]);
  // The seven days from the Thursday after the late run: the windows ending exactly 7, 14, 21 and 28
  // days before them all miss a run, the week before does not.
  const end = addDays(MON, 3 + 6);
  const fullCap = rollingCapM(full, end);

  it('a run done a day late, or missed, does not lower the cap of the next week', () => {
    expect(fullCap).toBe(21000 * 1.2);
    expect(rollingCapM(moved, end)).toBe(fullCap);
    expect(rollingCapM(missed, end)).toBe(fullCap);
  });
  it('the cap itself stays: a week run all at once still compares with the best week', () => {
    // Real load counts as it was run: 28 km in two days make those seven days the best ones.
    const big = seriesOf([...fullWeeks(4), [MON, 14000], [addDays(MON, 1), 14000]]);
    expect(rollingCapM(big, addDays(MON, 7 + 6))).toBe((5000 + 10000 + 28000) * 1.2);
    expect(rollingCapM(seriesOf(fullWeeks(4)), addDays(MON, 6))).toBe(21000 * 1.2);
  });
});
