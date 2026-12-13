import { describe, expect, it } from 'vitest';
import { evaluateRecovery, openPainEpisodes } from '../src/load';
import { addDays } from '../src/dates';
import type { CheckIn, PainReport } from '../src/types';

/* SAFE-001: following a pain until it is gone. Synthetic data only. Day 0 = first report. */
const D = '2031-03-03';
const day = (n: number) => addDays(D, n);
const pain = (n: number, severity: number | null, extra: Partial<PainReport> = {}): CheckIn => ({ date: day(n), pain: { location: 'genoll', severity, ...(n > 0 ? { followUp: true } : {}), ...extra } });
const gone = (n: number, site = 'genoll', extra: Partial<CheckIn> = {}): CheckIn => ({ date: day(n), painResolved: [site], ...extra });
const status = (list: CheckIn[], n: number) => evaluateRecovery(list, day(n));
const open = (list: CheckIn[], n: number) => openPainEpisodes(list, day(n));

describe('SAFE-001 pain followed day by day', () => {
  it('mild and gone the next day: only new intensity waits until then, and the episode closes', () => {
    const list = [pain(0, 2), gone(1)];
    expect(status(list, 0)).toMatchObject({ status: 'caution', intensityPaused: true, runningSuspended: false, qualityPaused: false, volumeFactor: 1 });
    expect(open(list, 0)).toMatchObject([{ location: 'genoll', lastSeverity: 2, stop: false, unknownLevel: false, reviewFrom: null, goneSince: null }]);
    expect(status(list, 1).status).toBe('ok');
    expect(open(list, 1)).toEqual([]);
  });

  it('mild for 5 days is tier P on the fifth day, not before: the daily question is not a session', () => {
    const list = [0, 1, 2, 3, 4].map((n) => pain(n, 2));
    for (const n of [0, 1, 2, 3]) expect(status(list, n).evaluationRecommended).toBe(false);
    expect(status(list, 4)).toMatchObject({ evaluationRecommended: true, freezeProgression: true, runningSuspended: false });
    expect(open(list, 4)).toMatchObject([{ startDate: day(0), lastDate: day(4), painDays: 5, stop: false }]);
    // Reported again on three runs in a row: as before, three sessions are enough.
    expect(status([0, 1, 2].map((n) => pain(n, 2, { followUp: false })), 2).evaluationRecommended).toBe(true);
  });

  it('tier P without any stop criterion ends when it is gone; without an answer it does not', () => {
    const list = [0, 1, 2, 3, 4].map((n) => pain(n, 2));
    expect(status([...list, gone(5)], 5).status).toBe('ok');
    expect(status(list, 5).freezeProgression).toBe(true);
  });

  it('worse on day 2 is never closed as mild', () => {
    const worse = [pain(0, 2), pain(1, 3, { worsening: true })];
    expect(status(worse, 1)).toMatchObject({ evaluationRecommended: true, runningSuspended: false });
    expect(status([...worse, gone(2)], 2).freezeProgression).toBe(true);
    const acute = [pain(0, 2), pain(1, 6, { worsening: true })];
    expect(status(acute, 1).runningSuspended).toBe(true);
    expect(status([...acute, gone(2)], 2).runningSuspended).toBe(true);
  });

  it('tier S then gone: the re-check at 48 h and the return path are unchanged', () => {
    const s = pain(0, 6);
    expect(status([s, gone(1)], 1).runningSuspended).toBe(true);
    expect(open([s, gone(1)], 1)).toMatchObject([{ stop: true, unknownLevel: false, reviewFrom: day(2), goneSince: day(1) }]);
    // "Gone" alone is not the re-check, however late.
    expect(status([s, gone(9)], 9).runningSuspended).toBe(true);
    // Too early to count.
    expect(status([s, gone(1, 'genoll', { walkingPainFree: true })], 3).runningSuspended).toBe(true);
    const back = [s, gone(2, 'genoll', { walkingPainFree: true })];
    expect(status(back, 2)).toMatchObject({ runningSuspended: false, maxRunMinutes: 20, qualityPaused: true });
    expect(open(back, 2)).toEqual([]);
    for (const flag of [{ altersGait: true }, { cannotBearWeight: true }, { swelling: true }, { numbness: true }]) {
      expect(status([pain(0, 1, flag), gone(5)], 5).runningSuspended).toBe(true);
    }
  });

  it('pain-free runs alone never close a tier S episode', () => {
    const runs = [1, 2, 3, 4].map((n): CheckIn => ({ date: day(n), painFreeRun: true }));
    expect(status([pain(0, 6), ...runs], 5).runningSuspended).toBe(true);
    expect(open([pain(0, 6), ...runs], 5)).toHaveLength(1);
  });

  it('no level: the conservative rule holds until it is gone at the re-check time, then nothing is left', () => {
    const s = pain(0, null);
    for (const n of [0, 1, 2, 9]) expect(status([s], n).runningSuspended).toBe(true);
    expect(open([s], 3)).toMatchObject([{ stop: true, unknownLevel: true, reviewFrom: day(2), lastSeverity: null }]);
    expect(status([s, gone(1)], 1).runningSuspended).toBe(true);
    expect(status([s, gone(1)], 4).runningSuspended).toBe(true);
    expect(status([s, gone(3)], 3)).toMatchObject({ status: 'ok', maxRunMinutes: null, qualityPaused: false });
    expect(open([s, gone(3)], 3)).toEqual([]);
    // The walking re-check alone keeps meaning what it meant: the return path.
    expect(status([s, { date: day(3), walkingPainFree: true }], 3).maxRunMinutes).toBe(20);
  });

  it('no level at first but a stop criterion later: not closed by "gone"', () => {
    expect(status([pain(0, null), pain(1, 5), gone(3)], 3).runningSuspended).toBe(true);
    expect(status([pain(0, null), pain(1, 2, { worsening: true }), gone(4)], 4).runningSuspended).toBe(true);
    expect(status([pain(0, null), pain(1, 2), gone(3)], 3).runningSuspended).toBe(false);
  });

  it('unanswered for a week: silence is not recovery', () => {
    expect(status([pain(0, 6)], 7).runningSuspended).toBe(true);
    expect(open([pain(0, 2)], 7)).toMatchObject([{ stop: false, lastDate: day(0) }]);
    expect(status([pain(0, 2)], 7)).toMatchObject({ intensityPaused: true, qualityPaused: false, runningSuspended: false, freezeProgression: false });
  });

  it('two sites: closing one leaves the other', () => {
    const list = [pain(0, 2), pain(0, 5, { location: 'Turmell' })];
    expect(open(list, 1).map((e) => [e.location, e.stop])).toEqual([['genoll', false], ['Turmell', true]]);
    const one = [...list, gone(1)];
    expect(open(one, 1).map((e) => e.location)).toEqual(['Turmell']);
    expect(status(one, 1).runningSuspended).toBe(true);
    // An unknown level at one site cannot be closed by the other one.
    const unknown = [pain(0, null), pain(0, 2, { location: 'turmell' }), gone(3, 'turmell')];
    expect(status(unknown, 3).runningSuspended).toBe(true);
  });

  it('a pain that comes back after "gone" counts again', () => {
    expect(status([pain(0, 2), gone(1), pain(2, 5)], 2).runningSuspended).toBe(true);
    expect(open([pain(0, 2), gone(1), pain(2, 2)], 2)).toMatchObject([{ lastDate: day(2), goneSince: null }]);
  });

  it('red flags are not touched by "gone"', () => {
    expect(status([{ date: D, symptoms: ['chest_pain'] }, gone(3)], 3).hold.kind).toBe('red_flag');
  });
});
