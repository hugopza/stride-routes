import { assertInputSize, average, contentHash, dateContext, heartRate, maximum, numeric, parseDate, sportFromText, trackRules } from './shared.js';
import { measureTrack, sumKnown } from './track.js';
import type { TrackPoint } from './track.js';
import type { ActivityLap, NormalizedActivityInput, TrackImportOptions } from './types.js';
import { child, children, readXml, value } from './xml.js';

export function parseTcx(xml: string, options: TrackImportOptions = {}): NormalizedActivityInput[] {
  assertInputSize(xml, options);
  const root = readXml(xml, 'TrainingCenterDatabase', ['http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2']);
  const activities = children(child(root, 'Activities'), 'Activity');
  if (!activities.length) throw new Error('TCX contains no activities');
  const { timezone, formatter } = dateContext(options);
  const rules = trackRules(options);
  const fileHash = contentHash(xml);

  return activities.map((activity, index) => {
    const lapElements = children(activity, 'Lap');
    const segmentsByLap = lapElements.map(lap => children(lap, 'Track').map(track =>
      children(track, 'Trackpoint').map((point): TrackPoint => {
        const position = child(point, 'Position');
        const lat = numeric(value(position, 'LatitudeDegrees'), -90, 90);
        const lon = numeric(value(position, 'LongitudeDegrees'), -180, 180);
        return {
          position: lat === null || lon === null ? null : { lat, lon },
          distance: numeric(value(point, 'DistanceMeters'), 0),
          time: parseDate(value(point, 'Time'), formatter),
          elevation: numeric(value(point, 'AltitudeMeters'), -Infinity),
          hr: heartRate(value(child(point, 'HeartRateBpm'), 'Value')),
          cadence: numeric(value(point, 'Cadence'), 0),
        };
      }),
    ));

    const measuredLaps = segmentsByLap.map(segments => measureTrack(segments, rules));
    const lapStarts = lapElements.map((lap, lapIndex) =>
      parseDate(lap.attributes.get('StartTime'), formatter) ?? measuredLaps[lapIndex]!.start);
    const laps = lapElements.map((lap, lapIndex): ActivityLap => {
      const measured = measuredLaps[lapIndex]!;
      const timer = numeric(value(lap, 'TotalTimeSeconds'), 0);
      const start = lapStarts[lapIndex] ?? null;
      const pointSpan = start !== null && measured.end !== null && measured.end >= start
        ? (measured.end - start) / 1000 : measured.elapsedTimeS;
      return {
        distanceM: numeric(value(lap, 'DistanceMeters'), 0) ?? measured.distanceM,
        movingTimeS: timer ?? measured.movingTimeS,
        elapsedTimeS: pointSpan === null ? timer : Math.max(pointSpan, timer ?? pointSpan),
        avgHr: heartRate(value(child(lap, 'AverageHeartRateBpm'), 'Value')) ?? measured.avgHr,
        maxHr: maximum([heartRate(value(child(lap, 'MaximumHeartRateBpm'), 'Value')), measured.maxHr]
          .filter(hr => hr !== null)),
      };
    });

    const start = lapStarts[0] ?? parseDate(value(activity, 'Id'), formatter) ?? lapStarts.find(time => time !== null) ?? null;
    const lastStart = lapStarts.at(-1) ?? null;
    const lastElapsed = laps.at(-1)?.elapsedTimeS ?? null;
    const summedElapsed = sumKnown(laps.map(lap => lap.elapsedTimeS));
    const span = start !== null && lastStart !== null && lastElapsed !== null && lastStart >= start
      ? (lastStart - start) / 1000 + lastElapsed : null;
    const hrLaps = laps.filter(lap => lap.avgHr !== null);
    const weight = sumKnown(hrLaps.map(lap => lap.movingTimeS));
    const avgHr = weight !== null && weight > 0
      ? hrLaps.reduce((sum, lap) => sum + lap.avgHr! * lap.movingTimeS!, 0) / weight
      : average(hrLaps.map(lap => lap.avgHr!));
    return {
      source: 'file',
      externalId: activities.length === 1 ? fileHash : `${fileHash}:${index + 1}`,
      startTime: start === null ? null : new Date(start).toISOString(),
      startTimePrecision: start === null ? null : 'instant',
      timezone,
      sportType: sportFromText(activity.attributes.get('Sport')) ?? options.sportType ?? 'unknown',
      distanceM: sumKnown(laps.map(lap => lap.distanceM)),
      movingTimeS: sumKnown(laps.map(lap => lap.movingTimeS)),
      elapsedTimeS: span === null ? summedElapsed : Math.max(span, summedElapsed ?? span),
      elevationGainM: sumKnown(measuredLaps.map(lap => lap.elevationGainM).filter(gain => gain !== null)),
      avgHr,
      maxHr: maximum(laps.map(lap => lap.maxHr).filter(hr => hr !== null)),
      avgCadenceRpm: average(segmentsByLap.flat(2).map(point => point.cadence).filter(cadence => cadence !== null)),
      laps: laps.length ? laps : null,
      rpe: null,
      notes: null,
    };
  });
}
