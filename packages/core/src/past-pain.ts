/**
 * Pain that has passed. Two questions about it: for how long it still slows the plan, and whether
 * the runner may set it aside. Neither touches what an ACTIVE pain does (SAFE-001): that is
 * `evaluateRecovery`, and nothing here can end it.
 */
import type { CheckIn, LoadSummary, LocalDate, RulesConfig } from './types';
import { DEFAULT_RULES } from './rules';
import { addDays, diffDays } from './dates';
import { evaluateRecovery, painView, siteKey } from './load';

type Doubt = 'active' | 'level' | 'severe' | 'persistent' | 'recurring' | 'alarm';

interface LastEpisode {
  site: string;
  location: string;
  reports: CheckIn[];
  lastDate: LocalDate;
  /** Why it is not "one brief mild discomfort that has passed", the most serious first. Empty = it is. */
  doubts: Doubt[];
}

/** Last episode of every site, with all that keeps it from being a brief, mild and finished one. */
function lastEpisodes(checkIns: CheckIn[] | null | undefined, asOf: LocalDate, rules: RulesConfig): LastEpisode[] {
  const P = rules.load.pain;
  const all = (checkIns ?? []).filter((c) => c.date <= asOf).sort((a, b) => a.date.localeCompare(b.date));
  const v = painView(all, P);
  const out: LastEpisode[] = [];
  // A severe pain still waiting for its re-check or its first runs keeps its site open, however old it is.
  const openStop = (site: string): CheckIn | null => {
    const mine = v.stops.filter((c) => siteKey(c.pain?.location ?? '') === site);
    const only = all.map((c) => (c.pain && siteKey(c.pain.location) !== site ? { ...c, pain: null } : c));
    return mine.length > 0 && evaluateRecovery(only, asOf, rules).reasons.some((r) => r.key === 'pain.stop' || r.key === 'pain.return') ? (mine[mine.length - 1] as CheckIn) : null;
  };
  for (const [site, list] of v.bySite) {
    const last = list[list.length - 1] as CheckIn;
    const reports = v.episode(site, last);
    const first = reports[0] as CheckIn;
    const gone = v.resolved(site, last.date);
    const doubts: Doubt[] = [];
    const open = openStop(site);
    if (!gone || (open && !reports.includes(open))) doubts.push('active');
    if (all.some((c) => (c.symptoms ?? []).length > 0 && c.date >= first.date)) doubts.push('alarm');
    const known = (c: CheckIn) => (c.pain?.severity ?? null) !== null;
    if (reports.some((c) => v.tierS(c) && !v.unknownOnly(c))) doubts.push('severe');
    if (reports.some((c) => c.pain?.worsening === true || c.pain?.persistent === true)) doubts.push('persistent');
    else if (new Set(reports.map((c) => c.date)).size >= Math.min(P.persistentSessions, P.persistentDays) || diffDays(last.date, first.date) >= P.persistentDays) doubts.push('persistent');
    if (list.some((c) => !reports.includes(c) && diffDays(first.date, c.date) <= rules.training.season.painRecurrenceDays)) doubts.push('recurring');
    if (reports.some((c) => !known(c))) doubts.push('level');
    out.push({ site, location: last.pain?.location ?? site, reports, lastDate: last.date, doubts });
  }
  return out;
}

/**
 * HEUR-016/021: until when a past pain halves the steps of the season and keeps the first key
 * session short. One brief, mild discomfort that has passed only waits for the evidence: the
 * runner's word that it is gone and `returnPainFreeRuns` recorded runs on different days since.
 * Severe, unknown level, worse, lasting, recurring or without an answer: `afterPainDays`.
 */
export function painBrake(
  checkIns: CheckIn[] | null | undefined,
  load: Pick<LoadSummary, 'runDates'>,
  today: LocalDate,
  runsPerWeek: number,
  rules: RulesConfig = DEFAULT_RULES,
): { lastPain: LocalDate; until: LocalDate } | null {
  const { afterPainDays } = rules.training.season;
  let out: { lastPain: LocalDate; until: LocalDate } | null = null;
  for (const e of lastEpisodes(checkIns, today, rules)) {
    let until = addDays(e.lastDate, afterPainDays);
    if (e.doubts.length === 0) {
      const runs = new Set((load.runDates ?? []).filter((d) => d > e.lastDate && d <= today)).size;
      const missing = rules.load.pain.returnPainFreeRuns - runs;
      if (missing <= 0) continue;
      const expected = addDays(today, Math.ceil((missing * 7) / Math.max(1, runsPerWeek)));
      if (expected < until) until = expected;
    }
    if (until >= today && (out === null || until > out.until)) out = { lastPain: e.lastDate, until };
  }
  return out;
}

export interface PastPain {
  location: string;
  firstDate: LocalDate;
  lastDate: LocalDate;
  /**
   * `can`: the runner may set it aside. `aside`: set aside, without effect on the plan. `level`: the
   * level is missing and has to be given first. `active`: not over. `no`: it is kept in mind.
   */
  state: 'can' | 'aside' | 'level' | 'active' | 'no';
}

const told = (c: CheckIn) => (c.at ? Date.parse(c.at) : Number.NaN);

/** The last answer of the runner about a site, unless the site has been reported again since. */
function setAside(e: LastEpisode, all: CheckIn[]): boolean {
  const marks = all.filter((c) => c.painSetAside && siteKey(c.painSetAside.location) === e.site).sort((a, b) => a.date.localeCompare(b.date) || (told(a) || 0) - (told(b) || 0));
  const mark = marks[marks.length - 1];
  if (!mark || mark.painSetAside?.ignored !== true) return false;
  return e.reports.every((c) => c.date <= mark.date && !(told(c) > told(mark)));
}

/** Past and present pains, one per site, and what the runner may do about each. */
export function pastPains(checkIns: CheckIn[] | null | undefined, asOf: LocalDate, rules: RulesConfig = DEFAULT_RULES): PastPain[] {
  const all = (checkIns ?? []).filter((c) => c.date <= asOf);
  return lastEpisodes(all, asOf, rules).map((e) => {
    const only = (d: Doubt) => e.doubts.every((x) => x === d);
    const state = e.doubts.includes('active') ? 'active' : e.doubts.length === 0 ? (setAside(e, all) ? 'aside' : 'can') : only('level') ? 'level' : 'no';
    return { location: e.location, firstDate: (e.reports[0] as CheckIn).date, lastDate: e.lastDate, state };
  });
}

/**
 * The check-ins the plan is made from: a discomfort set aside is taken out of them, only its own
 * episode, and nothing else of the same report is. Worked out again every time, so a mark never hides a pain that does
 * not qualify, nor one that came back. The stored check-ins are not changed.
 */
export function withoutPainSetAside(checkIns: CheckIn[], asOf: LocalDate, rules: RulesConfig = DEFAULT_RULES): CheckIn[] {
  const all = checkIns.filter((c) => c.date <= asOf);
  const aside = new Set(lastEpisodes(all, asOf, rules).filter((e) => e.doubts.length === 0 && setAside(e, all)).flatMap((e) => e.reports));
  if (aside.size === 0) return checkIns;
  return checkIns.map((c) => {
    if (!aside.has(c)) return c;
    const { pain: _, ...rest } = c;
    return { ...rest, hadPainSetAside: true };
  });
}
