import { DEFAULT_IMPORT_RULES } from './types.js';

export interface DuplicateCandidate {
  externalId?: string | null;
  startTime?: string | null;
  distanceM?: number | null;
  sportType?: string | null;
}

export interface DuplicateMatch<Incoming, Existing> {
  incoming: Incoming;
  existing: Existing;
  reason: 'externalId' | 'time-distance-sport';
}

function timestamp(value: string | null | undefined): number {
  return value && /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? Date.parse(value) : NaN;
}

export function findDuplicates<Incoming extends DuplicateCandidate, Existing extends DuplicateCandidate>(
  newActivities: readonly Incoming[],
  existing: readonly Existing[],
): DuplicateMatch<Incoming, Existing>[] {
  const matches: DuplicateMatch<Incoming, Existing>[] = [];
  const byId = new Map<string, Existing[]>();
  const comparable = existing.map(activity => {
    if (activity.externalId) {
      const entries = byId.get(activity.externalId) ?? [];
      entries.push(activity);
      byId.set(activity.externalId, entries);
    }
    return { activity, time: timestamp(activity.startTime) };
  });

  for (const incoming of newActivities) {
    const exact = incoming.externalId ? byId.get(incoming.externalId) : undefined;
    if (exact) {
      for (const activity of exact) matches.push({ incoming, existing: activity, reason: 'externalId' });
      continue;
    }
    const time = timestamp(incoming.startTime);
    const distance = incoming.distanceM;
    if (!Number.isFinite(time) || distance == null || !Number.isFinite(distance) || distance < 0 || !incoming.sportType) continue;
    for (const { activity, time: existingTime } of comparable) {
      const baseline = activity.distanceM;
      if (activity.sportType === incoming.sportType &&
          baseline != null && Number.isFinite(baseline) && baseline >= 0 &&
          Math.abs(time - existingTime) <= DEFAULT_IMPORT_RULES.duplicateTimeWindowS * 1000 &&
          Math.abs(distance - baseline) <= baseline * DEFAULT_IMPORT_RULES.duplicateDistanceFraction) {
        matches.push({ incoming, existing: activity, reason: 'time-distance-sport' });
      }
    }
  }
  return matches;
}
