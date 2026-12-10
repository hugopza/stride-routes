import { DEFAULT_TIMEZONE, sportFromText } from './shared.js';
import { DEFAULT_IMPORT_RULES } from './types.js';
import type { StartTimePrecision } from './types.js';

export interface DuplicateCandidate {
  externalId?: string | null;
  startTime?: string | null;
  startTimePrecision?: StartTimePrecision | null;
  timezone?: string | null;
  distanceM?: number | null;
  sportType?: string | null;
}

export interface DuplicateMatch<Incoming, Existing> {
  incoming: Incoming;
  existing: Existing;
  reason: 'externalId' | 'time-distance-sport' | 'date-distance-sport' | 'date-distance' | 'time-distance';
}

function timestamp(value: string | null | undefined): number {
  return value && /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? Date.parse(value) : NaN;
}

function sportKey(value: DuplicateCandidate['sportType']): string | undefined {
  return sportFromText(value) ?? (value?.trim().toLowerCase() || undefined);
}

export function findDuplicates<Incoming extends DuplicateCandidate, Existing extends DuplicateCandidate>(
  newActivities: readonly Incoming[],
  existing: readonly Existing[],
): DuplicateMatch<Incoming, Existing>[] {
  const matches: DuplicateMatch<Incoming, Existing>[] = [];
  const byId = new Map<string, Existing[]>();
  const dateFormatters = new Map<string, Intl.DateTimeFormat | null>();
  function dateFormatter(timezone: string | null | undefined): Intl.DateTimeFormat | null {
    const zone = timezone ?? DEFAULT_TIMEZONE;
    if (!dateFormatters.has(zone)) {
      try {
        dateFormatters.set(zone, new Intl.DateTimeFormat('en-CA', {
          timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', era: 'short',
        }));
      } catch {
        dateFormatters.set(zone, null);
      }
    }
    return dateFormatters.get(zone) ?? null;
  }

  function comparison(activity: DuplicateCandidate) {
    const time = timestamp(activity.startTime);
    const dateOnly = activity.startTimePrecision === 'date';
    const formatter = dateOnly && Number.isFinite(time) ? dateFormatter(activity.timezone) : null;
    return { time, sport: sportKey(activity.sportType), dateOnly, formatter, date: formatter?.format(time) };
  }

  const comparable = existing.map(activity => {
    if (activity.externalId) {
      const entries = byId.get(activity.externalId) ?? [];
      entries.push(activity);
      byId.set(activity.externalId, entries);
    }
    return { activity, ...comparison(activity) };
  });

  for (const incoming of newActivities) {
    const exact = incoming.externalId ? byId.get(incoming.externalId) : undefined;
    if (exact) {
      for (const activity of exact) matches.push({ incoming, existing: activity, reason: 'externalId' });
      continue;
    }
    const row = comparison(incoming);
    const distance = incoming.distanceM;
    if (!Number.isFinite(row.time) || distance == null || !Number.isFinite(distance) || distance < 0) continue;
    for (const candidate of comparable) {
      const baseline = candidate.activity.distanceM;
      if (!Number.isFinite(candidate.time) || baseline == null || !Number.isFinite(baseline) || baseline < 0 ||
          Math.abs(distance - baseline) > baseline * DEFAULT_IMPORT_RULES.duplicateDistanceFraction) continue;

      const unknownSport = row.sport === 'unknown' || candidate.sport === 'unknown';
      if (!unknownSport && (!row.sport || row.sport !== candidate.sport)) continue;

      if (row.dateOnly || candidate.dateOnly) {
        const rowDate = row.dateOnly ? row.date : candidate.formatter?.format(row.time);
        const candidateDate = candidate.dateOnly ? candidate.date : row.formatter?.format(candidate.time);
        if (rowDate !== undefined && rowDate === candidateDate) {
          matches.push({ incoming, existing: candidate.activity, reason: unknownSport ? 'date-distance' : 'date-distance-sport' });
        }
      } else if (Math.abs(row.time - candidate.time) <= DEFAULT_IMPORT_RULES.duplicateTimeWindowS * 1000) {
        matches.push({ incoming, existing: candidate.activity, reason: unknownSport ? 'time-distance' : 'time-distance-sport' });
      }
    }
  }
  return matches;
}
