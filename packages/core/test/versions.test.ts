import { describe, expect, it } from 'vitest';
import { generatePlan } from '../src/training';
import { appendVersion, createHistory, currentVersion, diffPlans, redo, replan, undo } from '../src/versions';
import { validatePlan } from '../src/validator';
import { addDays } from '../src/dates';
import type { PlanEvent, PlanItem, PlanVersion, ReplanResult } from '../src/types';
import { TODAY, planInput } from './fixtures';

const LATER = '2031-03-06T07:00:00Z';
const input = planInput();
const v1 = generatePlan(input);
const day = (n: number) => addDays(TODAY, n);
const runs = (p: PlanVersion, from = TODAY) => p.items.filter((i) => i.kind === 'run' && i.date >= from);
const km = (p: PlanVersion, from: string, to: string) => p.items.filter((i) => i.kind === 'run' && i.date >= from && i.date <= to).reduce((a, i) => a + (i.distanceM ?? 0), 0);
const go = (events: PlanEvent[], today = day(3), previous: PlanVersion = v1, over: Partial<typeof input> = {}): ReplanResult =>
  replan({ previous, events, input: { ...input, ...over }, today, createdAt: LATER });
const safe = (r: ReplanResult) => expect(validatePlan(r.version, r.validationContext).errors.map((e) => `${e.ruleId} ${e.date} ${e.message}`)).toEqual([]);

describe('versions: replanning never rewrites the past', () => {
  it('a replan with no events keeps the past identical and adds a whole week when one is left', () => {
    expect(go([]).version.endDate).toBe(v1.endDate); // more than a week left: nothing to add yet
    const r = go([], day(7));
    expect(r.version).toMatchObject({ version: 2, parentId: v1.id, startDate: day(7), endDate: day(20), createdAt: LATER });
    expect(r.version.id).not.toBe(v1.id);
    const past = v1.items.filter((i) => i.date < day(3));
    for (const p of past) expect(r.version.items.find((i) => i.id === p.id)).toBe(p); // same object: untouched
    // the still-planned future is not reshuffled either
    // (except a long run that counted on one that the data does not show: HEUR-015)
    const provisional = (i?: PlanItem | null) => i?.reasons.some((x) => x.key === 'long_provisional') === true;
    for (const p of v1.items.filter((i) => i.date >= day(3) && i.kind !== 'rest')) {
      const now = r.version.items.find((i) => i.id === p.id)!;
      if (provisional(p)) expect(now.distanceM!).toBeLessThanOrEqual(p.distanceM!);
      else expect(now).toEqual(p);
    }
    expect(r.version.items.some((i) => i.date > v1.endDate)).toBe(true);
    expect(r.diff.changes.every((c) => c.date > v1.endDate || c.before?.kind === 'rest' || c.after?.kind === 'rest' || provisional(c.before))).toBe(true);
    safe(r);
  });
  it('v1 itself is never mutated', () => {
    const frozen = JSON.stringify(v1);
    go([{ type: 'missed', date: day(1), itemId: `${day(1)}:run` }, { type: 'poor_recovery', date: day(3), checkIn: { date: day(3), fatigue: 5, legFatigue: 5 } }]);
    expect(JSON.stringify(v1)).toBe(frozen);
  });
  it('the validator rejects a version that rewrites a past day', () => {
    const r = go([]);
    const tampered: PlanVersion = { ...r.version, items: r.version.items.map((i) => (i.id === `${TODAY}:run` ? { ...i, distanceM: 9999 } : i)) };
    const v = validatePlan(tampered, r.validationContext);
    expect(v.errors.some((e) => e.ruleId === 'PREF-002' && e.date === TODAY)).toBe(true);
  });
});

describe('versions: events', () => {
  it('SAFE-006 does not add missed km: a missed quality session is not compensated', () => {
    const missedId = `${day(1)}:run`;
    const r = go([{ type: 'missed', date: day(1), itemId: missedId }]);
    expect(r.version.events).toHaveLength(1);
    expect(r.version.summary.notes.some((n) => n.key === 'missed_no_compensation')).toBe(true);
    // remaining days of the original horizon carry no more distance than before
    expect(km(r.version, day(3), v1.endDate)).toBeLessThanOrEqual(km(v1, day(3), v1.endDate));
    for (const p of v1.items.filter((i) => i.kind === 'run' && i.date >= day(3))) {
      const cur = r.version.items.find((i) => i.id === p.id);
      if (cur) expect(cur.distanceM!).toBeLessThanOrEqual(p.distanceM!);
    }
    // no second quality session appears in the first week to make up for it
    expect(r.version.items.filter((i) => i.kind === 'run' && i.isHard && i.sessionType !== 'long' && i.date >= day(3) && i.date <= day(6))).toEqual([]);
    safe(r);
  });
  it('the validator flags compensation when a replanned session grows', () => {
    const r = go([{ type: 'missed', date: day(1), itemId: `${day(1)}:run` }]);
    const target = r.version.items.find((i) => i.kind === 'run' && i.date >= day(3) && i.date <= v1.endDate)!;
    const grown: PlanVersion = { ...r.version, items: r.version.items.map((i) => (i === target ? { ...i, distanceM: i.distanceM! + 8000 } : i)) };
    expect(validatePlan(grown, r.validationContext).errors.some((e) => e.ruleId === 'SAFE-006')).toBe(true);
  });
  it('extra hard activity (unexpected max test): the next hard sessions become easy, with the reason in the diff', () => {
    // long run is planned on day 4 (Friday); an unplanned max test happens on day 3
    const r = go([{ type: 'extra', date: day(3), activity: { kind: 'test', distanceM: 5000, effortKind: 'max_test', isHard: true } }], day(4));
    const fri = r.version.items.find((i) => i.id === `${day(4)}:run`);
    expect(fri === undefined || fri.isHard === false).toBe(true);
    const change = r.diff.changes.find((c) => c.itemId === `${day(4)}:run`)!;
    expect(change.type === 'modified' || change.type === 'removed').toBe(true);
    expect(change.why.length).toBeGreaterThan(0);
    expect(change.why[0]!.text.length).toBeGreaterThan(10);
    expect(r.diff.important).toBe(true);
    for (const i of r.version.items.filter((x) => x.date >= day(4) && x.date <= day(5))) expect(i.isHard).toBe(false);
    safe(r);
  });
  it('poor recovery: hard sessions in the window become easy and shorter, never longer', () => {
    const r = go([{ type: 'poor_recovery', date: day(3), checkIn: { date: day(3), fatigue: 5 } }]);
    const before = v1.items.find((i) => i.id === `${day(4)}:run`)!;
    const after = r.version.items.find((i) => i.id === `${day(4)}:run`);
    expect(before.isHard).toBe(true);
    if (after) {
      expect(after.isHard).toBe(false);
      expect(after.distanceM!).toBeLessThanOrEqual(before.distanceM!);
      expect(after.durationMin).toBeLessThanOrEqual(before.durationMin);
    }
    expect(r.version.advisories.some((a) => a.key === 'recovery.poor')).toBe(true);
    expect(r.diff.changes.find((c) => c.itemId === before.id)!.why.some((w) => w.ruleId === 'SAFE-001' || w.ruleId === 'HEUR-031')).toBe(true);
    safe(r);
  });
  it('availability change: a day that becomes unavailable loses its sessions; nothing is piled on other days', () => {
    const r = go([{ type: 'availability_change', date: day(4), availability: { windows: [], gymOpen: false } }]);
    expect(r.version.items.filter((i) => i.date === day(4)).map((i) => i.kind)).toEqual(['rest']);
    expect(r.diff.changes.some((c) => c.itemId === `${day(4)}:run` && c.type === 'removed')).toBe(true);
    expect(r.effectiveInput.availabilityOverrides?.[day(4)]).toEqual({ windows: [], gymOpen: false });
    expect(km(r.version, day(3), v1.endDate)).toBeLessThan(km(v1, day(3), v1.endDate));
    safe(r);
  });
  it('availability change: a shorter window shortens the session instead of overflowing', () => {
    const r = go([{ type: 'availability_change', date: day(4), availability: { windows: [{ startMin: 420, endMin: 450 }], gymOpen: true } }]);
    for (const i of r.version.items.filter((x) => x.date === day(4) && x.kind !== 'rest')) {
      expect(i.window!.startMin).toBeGreaterThanOrEqual(420);
      expect(i.window!.endMin).toBeLessThanOrEqual(450);
    }
    safe(r);
  });
  it('PREF-002 locked session unchanged by replanning', () => {
    const locked: PlanVersion = { ...v1, items: v1.items.map((i) => (i.id === `${day(4)}:run` ? { ...i, locked: true } : i)) };
    const item = locked.items.find((i) => i.id === `${day(4)}:run`)!;
    const r = go([{ type: 'poor_recovery', date: day(3), checkIn: { date: day(3), fatigue: 5 } }], day(3), locked);
    expect(r.version.items.find((i) => i.id === item.id)).toBe(item);
    // the validator still reports the safety conflict on the locked session and it cannot be accepted
    const v = validatePlan(r.version, r.validationContext);
    expect(v.errors.some((e) => e.ruleId === 'SAFE-001' && e.itemIds.includes(item.id))).toBe(true);
    expect(v.blockedBySafety).toContain(item.id);
    expect(v.errors.find((e) => e.itemIds.includes(item.id))!.explanation).toContain('no pot acceptar');
  });
  it('PREF-002 lock acceptance cannot clear SAFE hold or constraint: red flag suspends locked sessions', () => {
    const locked: PlanVersion = { ...v1, items: v1.items.map((i) => (i.id === `${day(4)}:run` ? { ...i, locked: true } : i)) };
    const r = go([{ type: 'poor_recovery', date: day(3), checkIn: { date: day(3), symptoms: ['chest_pain'] } }], day(3), locked);
    const future = r.version.items.filter((i) => i.date >= day(3));
    expect(future.filter((i) => i.blockedBySafety !== true).every((i) => i.kind === 'rest')).toBe(true);
    expect(future.find((i) => i.id === `${day(4)}:run`)).toMatchObject({ locked: true, blockedBySafety: true });
    expect(r.version.advisories[0]!.key).toBe('stop_and_seek_urgent_evaluation');
    expect(r.diff.important).toBe(true);
    const v = validatePlan(r.version, r.validationContext);
    expect(v.errors).toEqual([]);
    expect(v.blockedBySafety).toEqual([`${day(4)}:run`]);
    // past days stay as they were
    for (const p of v1.items.filter((i) => i.date < day(3))) expect(r.version.items.find((i) => i.id === p.id)).toEqual(p);
  });
  it('SAFE-002 revalidates after skipped session: planned runs never count as exposure', () => {
    // hand-made ambitious plan: 15.4 km on day 2 and 16.9 km on day 6 with a 14.0 km completed longest
    const load = { ...input.load, longestRun30d: { distanceM: 14000, activityId: 'x', localDate: day(-3) } };
    const mk = (d: number, m: number): PlanItem => ({ ...v1.items.find((i) => i.sessionType === 'easy')!, id: `${day(d)}:run`, date: day(d), weekday: v1.items.find((i) => i.date === day(d))!.weekday, distanceM: m });
    const plan: PlanVersion = { ...v1, items: [mk(2, 15400), mk(6, 16900)] };
    const alerts = (p: PlanVersion) => validatePlan(p, { ...input, load }).violations.filter((x) => x.ruleId === 'SAFE-002');
    const before = alerts(plan);
    expect(before.map((a) => a.date)).toEqual([day(6)]); // day 2 is exactly +10 %: no alert
    expect(before[0]!.severity).toBe('info');
    expect(before[0]!.message).toContain('+10–30 %');
    expect(before[0]!.explanation).toContain('+9.7 %'); // projectedRef note: "if you complete the earlier planned runs"
    // skipping day 2 changes nothing for day 6: still +20.7 % vs the completed reference
    const after = alerts({ ...plan, items: [mk(6, 16900)] });
    expect(after.map((a) => a.date)).toEqual([day(6)]);
    expect(after[0]!.explanation).toContain('+20.7 %');
    expect(after[0]!.explanation).not.toContain('Si completes');
  });
});

describe('versions: diff and history', () => {
  it('diff lists what changed and why; identical plans have no changes', () => {
    expect(diffPlans(v1, v1)).toMatchObject({ fromVersionId: v1.id, toVersionId: v1.id, changes: [], important: false });
    const r = go([{ type: 'availability_change', date: day(4), availability: { windows: [], gymOpen: false } }]);
    const d = r.diff;
    expect(d.fromVersionId).toBe(v1.id);
    expect(d.toVersionId).toBe(r.version.id);
    const removed = d.changes.find((c) => c.itemId === `${day(4)}:run`)!;
    expect(removed).toMatchObject({ type: 'removed', date: day(4), after: null });
    expect(removed.before!.sessionType).toBe('long');
    expect(removed.why.map((w) => w.key)).toContain('availability_removed');
    expect(removed.why[0]!.text.length).toBeGreaterThan(10);
    expect(d.important).toBe(true); // a long run was removed → needs explicit acceptance
    for (const c of d.changes) {
      if (c.type === 'modified') expect(c.fields.length).toBeGreaterThan(0);
      if (c.type === 'added') expect(c.before).toBeNull();
    }
  });
  it('undo and redo move through versions without deleting any', () => {
    const r2 = go([{ type: 'missed', date: day(1), itemId: `${day(1)}:run` }]);
    const r3 = replan({ previous: r2.version, events: [], input, today: day(5), createdAt: '2031-03-08T07:00:00Z' });
    expect(r3.version.version).toBe(3);
    expect(r3.version.parentId).toBe(r2.version.id);
    let h = createHistory(v1);
    h = appendVersion(h, r2.version);
    h = appendVersion(h, r3.version);
    expect(currentVersion(h)).toBe(r3.version);
    h = undo(h);
    expect(currentVersion(h)).toBe(r2.version);
    h = undo(h);
    expect(currentVersion(h)).toBe(v1);
    expect(currentVersion(undo(h))).toBe(v1); // nothing before the first version
    expect(h.versions).toHaveLength(3);
    h = redo(h);
    expect(currentVersion(h)).toBe(r2.version);
    h = redo(redo(h));
    expect(currentVersion(h)).toBe(r3.version);
    // a new version after an undo discards the redo stack but keeps every version
    const h2 = appendVersion(undo(h), go([], day(7)).version);
    expect(h2.undone).toEqual([]);
    expect(h2.versions.length).toBe(4);
  });
  it('replanning is deterministic', () => {
    const ev: PlanEvent[] = [{ type: 'poor_recovery', date: day(3), checkIn: { date: day(3), legFatigue: 5 } }];
    expect(JSON.stringify(go(ev).version)).toBe(JSON.stringify(go(ev).version));
  });
  it('replanning after the plan has ended or the race has passed still yields a valid version', () => {
    const late = go([], day(20));
    expect(late.version.endDate).toBe(day(33));
    for (const p of v1.items) expect(late.version.items.find((i) => i.id === p.id)).toBe(p);
    safe(late);
    const raced = generatePlan(planInput({ goal: { raceDate: day(2), distanceM: 21097.5 } }));
    const after = replan({ previous: raced, events: [], input: planInput({ goal: { raceDate: day(2), distanceM: 21097.5 } }), today: day(4), createdAt: LATER });
    expect(runs(after.version, day(4)).every((i) => !i.isHard)).toBe(true);
    safe(after);
  });
});
