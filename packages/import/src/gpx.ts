import { assertInputSize, contentHash, dateContext, heartRate, numeric, parseDate, sportFromText, trackRules } from './shared.js';
import { kilometreSplits, measureTrack } from './track.js';
import type { TrackPoint } from './track.js';
import type { NormalizedActivityInput, TrackImportOptions } from './types.js';
import { child, children, readXml, value } from './xml.js';

const GARMIN_TRACKPOINT_NS = /^https?:\/\/www\.garmin\.com\/xmlschemas\/TrackPointExtension\/v[12]$/;

function sportFromTrackName(name: string | undefined) {
  const label = name?.match(/\b(trail run(?:ning)?|run(?:ning)?|ride|cycl(?:e|ing)|bik(?:e|ing)|walk(?:ing)?|hik(?:e|ing)|swim(?:ming)?)\b/i)?.[0];
  return sportFromText(label);
}

export function parseGpx(xml: string, options: TrackImportOptions = {}): NormalizedActivityInput {
  assertInputSize(xml, options);
  const root = readXml(xml, 'gpx', ['http://www.topografix.com/GPX/1/1']);
  const version = root.attributes.get('version');
  if (version && version !== '1.1') throw new Error('Expected GPX version 1.1');
  const { timezone, formatter } = dateContext(options);
  const rules = trackRules(options);
  const tracks = children(root, 'trk');
  const segments = tracks.flatMap(track => children(track, 'trkseg').map(segment =>
    children(segment, 'trkpt').map((point): TrackPoint => {
      const lat = numeric(point.attributes.get('lat'), -90, 90);
      const lon = numeric(point.attributes.get('lon'), -180, 180);
      if (lat === null || lon === null) throw new Error('GPX trackpoint has invalid coordinates');
      const extension = child(point, 'extensions')?.children.find(candidate =>
        candidate.name === 'TrackPointExtension' && GARMIN_TRACKPOINT_NS.test(candidate.uri));
      return {
        position: { lat, lon },
        time: parseDate(value(point, 'time'), formatter),
        elevation: numeric(value(point, 'ele'), -Infinity),
        hr: heartRate(value(extension, 'hr')),
        cadence: numeric(value(extension, 'cad'), 0),
      };
    }),
  ));
  if (!segments.some(segment => segment.length)) throw new Error('GPX contains no trackpoints');

  const sports = new Set(tracks.map(track =>
    sportFromText(value(track, 'type')) ?? sportFromTrackName(value(track, 'name')),
  ).filter(sport => sport !== undefined));
  const { start, end: _end, splitEdges, ...metrics } = measureTrack(segments, rules);
  return {
    ...metrics,
    source: 'file',
    externalId: contentHash(xml),
    startTime: start === null ? null : new Date(start).toISOString(),
    startTimePrecision: start === null ? null : 'instant',
    timezone,
    sportType: sports.size > 1 ? 'other' : [...sports][0] ?? options.sportType ?? 'unknown',
    laps: kilometreSplits(splitEdges, metrics.distanceM, rules.maxKilometreSplits),
    rpe: null,
    notes: null,
  };
}
