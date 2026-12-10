import { describe, expect, it } from 'vitest';
import { findDuplicates, parseCsv, parseGpx, parseTcx } from '../src/index.js';
import { activityTcx, dstGpx, manualCsv, segmentedGpx } from './fixtures.js';

describe('GPX', () => {
  it('uses haversine without bridging segments and measures pauses, splits, and extensions', () => {
    const activity = parseGpx(segmentedGpx);
    expect(activity).toMatchObject({
      source: 'file', timezone: 'Europe/Madrid', startTime: '2026-04-04T08:00:00.000Z',
      sportType: 'run', elapsedTimeS: 660, movingTimeS: 480,
      avgHr: 150, maxHr: 160, avgCadenceRpm: 82, elevationGainM: 8,
    });
    expect(activity.distanceM).toBeCloseTo(1334.34, 2);
    expect(activity.laps).toHaveLength(2);
    const [first, last] = activity.laps ?? [];
    expect(first?.distanceM).toBe(1000);
    expect(last?.distanceM).toBeCloseTo(334.34, 2);
    expect(first?.elapsedTimeS).toBeCloseTo(539.73, 2);
    expect((first?.elapsedTimeS ?? 0) + (last?.elapsedTimeS ?? 0)).toBeCloseTo(660);
    expect((first?.movingTimeS ?? 0) + (last?.movingTimeS ?? 0)).toBeCloseTo(480);
  });

  it('keeps content IDs stable across normalization options and applies configurable thresholds', () => {
    const activity = parseGpx(segmentedGpx);
    const configured = parseGpx(segmentedGpx, {
      timezone: 'UTC',
      rules: { movingSpeedThresholdMps: 3, elevationSmoothingWindow: 1, elevationThresholdM: 4 },
    });
    expect(configured).toMatchObject({ externalId: activity.externalId, movingTimeS: 0, elevationGainM: 50 });
    expect(activity.externalId).toMatch(/^[a-f0-9]{64}$/);
    expect(parseGpx(segmentedGpx + '\n').externalId).not.toBe(activity.externalId);
  });

  it('handles the Madrid DST fall-back and leaves absent sensor values null', () => {
    const activity = parseGpx(dstGpx);
    expect(activity).toMatchObject({
      startTime: '2026-10-25T00:50:00.000Z', elapsedTimeS: 600, movingTimeS: 600,
      avgHr: null, maxHr: null, elevationGainM: null, avgCadenceRpm: null,
    });
  });

  it('imports distance without timestamps and does not invent time from file metadata', () => {
    const untimed = dstGpx.replace(/<g:time>[^<]+<\/g:time>/g, '')
      .replace('<g:trk>', '<g:metadata><g:time>2026-01-01T00:00:00Z</g:time></g:metadata><g:trk>');
    const activity = parseGpx(untimed);
    expect(activity).toMatchObject({ startTime: null, elapsedTimeS: null, movingTimeS: null });
    expect(activity.distanceM).toBeCloseTo(333.59, 2);
    expect(activity.laps?.[0]).toMatchObject({ elapsedTimeS: null, movingTimeS: null });
  });

  it('guesses sport from a track name when a GPX type is absent', () => {
    const named = segmentedGpx.replace('<type>Running</type>', '<name>Afternoon ride in the park</name>');
    expect(parseGpx(named).sportType).toBe('ride');
  });
});

describe('TCX', () => {
  it('preserves device laps and uses point readings to fill absent measurements', () => {
    const [activity] = parseTcx(activityTcx);
    expect(activity).toMatchObject({
      source: 'file', sportType: 'run', startTime: '2026-04-04T08:00:00.000Z',
      distanceM: 385, elapsedTimeS: 210, movingTimeS: 130,
      elevationGainM: 8, maxHr: 170, avgCadenceRpm: null,
      laps: [
        { distanceM: 330, elapsedTimeS: 120, movingTimeS: 100, avgHr: 145, maxHr: 159 },
        { distanceM: 55, elapsedTimeS: 30, movingTimeS: 30, avgHr: 160, maxHr: 170 },
      ],
    });
    expect(activity?.avgHr).toBeCloseTo(148.46, 2);
    expect(activity).not.toHaveProperty('calories');
  });

  it('returns separate stable identifiers for a file containing multiple activities', () => {
    const two = activityTcx.replace('</Activities>', `
      <Activity Sport="Biking"><Lap StartTime="2026-04-05T08:00:00Z">
        <TotalTimeSeconds>120</TotalTimeSeconds><DistanceMeters>600</DistanceMeters>
      </Lap></Activity></Activities>`);
    const activities = parseTcx(two);
    expect(activities).toHaveLength(2);
    expect(activities[0]?.externalId).not.toBe(activities[1]?.externalId);
    expect(activities[1]).toMatchObject({ sportType: 'ride', distanceM: 600, avgHr: null, maxHr: null, elevationGainM: null });
    expect(parseTcx(two)).toEqual(activities);
  });
});

describe('XML validation', () => {
  it.each([
    [parseGpx, '<gpx><trk></gpx>'],
    [parseTcx, '<TrainingCenterDatabase/><TrainingCenterDatabase/>'],
    [parseGpx, '<gpx lat="a" lat="b"/>'],
  ] as const)('rejects malformed XML', (parse, xml) => {
    expect(() => parse(xml)).toThrow('Malformed XML');
  });

  it('rejects document type declarations', () => {
    expect(() => parseGpx('<!DOCTYPE gpx><gpx/>')).toThrow('Unsupported XML document type');
  });
});

describe('manual CSV', () => {
  it('parses Catalan-style decimals, notes and RPE ranges alongside row errors', () => {
    const { activities, errors } = parseCsv(manualCsv);
    expect(activities).toHaveLength(3);
    expect(activities[0]).toMatchObject({
      source: 'file', startTime: '2026-03-28T23:00:00.000Z', distanceM: 5250,
      elapsedTimeS: 1590, movingTimeS: null, avgHr: 152, rpe: { min: 6, max: 7 },
      notes: 'Volta al parc; ritme "suau"',
    });
    expect(activities[1]).toMatchObject({
      startTime: '2026-03-29T22:00:00.000Z', distanceM: 10200, elapsedTimeS: 3723,
      avgHr: null, rpe: 6.5, notes: 'Primera línia\nsegona línia',
    });
    expect(activities[2]?.startTime).toBe('2026-10-25T01:10:00.000Z');
    expect(errors.map(({ row, field }) => [row, field])).toEqual([
      [3, 'date'], [4, 'date'], [4, 'distance_km'], [4, 'duration'], [4, 'avg_hr'], [4, 'rpe'], [7, 'date'],
    ]);
  });

  it('accepts quoted decimals in comma-delimited CSV and recovers after a malformed record', () => {
    const result = parseCsv('date,distance_km,duration\n2026-06-02,4"x,20:00\n2026-06-03,"4,5",22:00');
    expect(result.errors).toEqual([{ row: 2, field: null, message: 'Unexpected quote' }]);
    expect(result.activities[0]).toMatchObject({ distanceM: 4500, rpe: null, laps: null });
    const reformatted = parseCsv('duration;distance_km;date\n22:00;4.5;2026-06-03');
    expect(reformatted.activities[0]?.externalId).toBe(result.activities[0]?.externalId);
  });

  it('reports missing headers and flags an explicit empty record', () => {
    expect(parseCsv('date,duration').errors).toMatchObject([{ row: 1, field: 'distance_km' }]);
    expect(parseCsv('date,distance_km,duration\n,,').errors.map(error => error.row)).toEqual([2, 2, 2]);
  });
});

describe('sport and heart rate validation', () => {
  const csv = 'date,distance_km,duration\n2026-04-04,10,50:00';
  const gpx = segmentedGpx.replace('<type>Running</type>', '');
  const tcx = activityTcx.replace('Sport="Running"', 'Sport="Unfamiliar"');

  it('keeps unspecified or unrecognized sports unknown and accepts an explicit sport', () => {
    expect(parseGpx(gpx).sportType).toBe('unknown');
    expect(parseTcx(tcx)[0]?.sportType).toBe('unknown');
    expect(parseCsv(csv).activities[0]?.sportType).toBe('unknown');
    expect(parseGpx(gpx, { sportType: 'ride' }).sportType).toBe('ride');
    expect(parseGpx(segmentedGpx, { sportType: 'ride' }).sportType).toBe('run');
    expect(parseTcx(tcx, { sportType: 'ride' })[0]?.sportType).toBe('ride');
    expect(parseCsv(csv, { sportType: 'ride' }).activities[0]?.sportType).toBe('ride');
  });

  it('rejects excessive CSV heart rates and ignores excessive track and lap readings', () => {
    const result = parseCsv('date,distance_km,duration,avg_hr\n2026-04-04,10,50:00,250\n2026-04-05,10,50:00,900');
    expect(result.activities[0]?.avgHr).toBe(250);
    expect(result.errors).toMatchObject([{ row: 3, field: 'avg_hr' }]);
    expect(parseGpx(gpx.replace(/<gar:hr>\d+/g, '<gar:hr>255'))).toMatchObject({ avgHr: null, maxHr: null });
    const invalidHrTcx = tcx.replace(/<Value>\d+/g, '<Value>900')
      .replace('</AverageHeartRateBpm>', '</AverageHeartRateBpm><MaximumHeartRateBpm><Value>255</Value></MaximumHeartRateBpm>');
    expect(parseTcx(invalidHrTcx)[0]).toMatchObject({ avgHr: null, maxHr: null });
  });
});

describe('deduplication', () => {
  const incoming = {
    source: 'file', externalId: 'original', sportType: 'run',
    startTime: '2026-04-04T08:05:00Z', distanceM: 1030,
  };
  const close = { id: 'database-row', source: 'manual', sportType: 'run', startTime: '2026-04-04T08:00:00Z', distanceM: 1000 };

  it('prefers exact content IDs while retaining the original records and provenance', () => {
    const exact = { ...close, externalId: 'original', distanceM: null };
    const matches = findDuplicates([incoming], [close, exact]);
    expect(matches).toEqual([{ incoming, existing: exact, reason: 'externalId' }]);
    expect(matches[0]?.incoming).toBe(incoming);
    expect(matches[0]?.existing).toBe(exact);
  });

  it('uses inclusive bounds and rejects unknown timing, excess distance, and different sports', () => {
    const matches = findDuplicates([incoming], [
      close,
      { ...close, distanceM: 999 },
      { ...close, startTime: '2026-04-04T07:59:59Z' },
      { ...close, sportType: 'ride' },
      { ...close, startTime: null, distanceM: null },
    ]);
    expect(matches).toEqual([{ incoming, existing: close, reason: 'time-distance-sport' }]);
  });

  it.each([
    ['Run', 'run'], ['TrailRun', 'trail_run'], ['Ride', 'ride'], ['MountainBikeRide', 'ride'],
    ['Walk', 'walk'], ['Hike', 'hike'], ['Swim', 'swim'], ['WeightTraining', 'strength'],
  ] as const)('matches Strava %s to file sport %s', (providerSport, fileSport) => {
    const file = { ...incoming, sportType: fileSport };
    const provider = { ...close, source: 'strava', sportType: providerSport };
    expect(findDuplicates([file], [provider])).toEqual([{ incoming: file, existing: provider, reason: 'time-distance-sport' }]);
  });

  it('compares a date-only row in its own timezone in either import order', () => {
    const gpx = parseGpx(segmentedGpx.replaceAll('2026-04-04T08:', '2026-04-03T22:'), { timezone: 'UTC' });
    const [row] = parseCsv('date,distance_km,duration\n2026-04-04,1.334,11:00', { sportType: 'run' }).activities;
    expect(row).toMatchObject({ startTimePrecision: 'date', timezone: 'Europe/Madrid' });
    expect(findDuplicates([row!], [gpx])).toEqual([{ incoming: row, existing: gpx, reason: 'date-distance-sport' }]);
    expect(findDuplicates([gpx], [row!])).toEqual([{ incoming: gpx, existing: row, reason: 'date-distance-sport' }]);
    expect(findDuplicates([row!], [
      { ...gpx, startTime: '2026-04-03T21:59:59Z' },
      { ...gpx, sportType: 'ride' },
      { ...gpx, distanceM: 2000 },
    ])).toEqual([]);
  });

  it.each([
    ['2026-04-04', 'date-distance'],
    ['2026-04-04T08:00:00Z', 'time-distance'],
  ] as const)('flags edited CSV notes for %s without an exact ID match', (date, reason) => {
    const header = 'date,distance_km,duration,notes\n';
    const [saved] = parseCsv(`${header}${date},10,50:00,Original note`).activities;
    const [edited] = parseCsv(`${header}${date},10,50:00,Updated note`).activities;
    expect(edited!.externalId).not.toBe(saved!.externalId);
    expect(findDuplicates([edited!], [saved!])).toEqual([{ incoming: edited, existing: saved, reason }]);
    const legacy = { startTime: saved!.startTime, distanceM: saved!.distanceM, sportType: 'run' };
    expect(findDuplicates([edited!], [legacy])).toEqual([{ incoming: edited, existing: legacy, reason }]);
  });

  it('flags an unclassified date-only CSV row against a timed run', () => {
    const [row] = parseCsv('date,distance_km,duration\n2026-04-04,1,11:00').activities;
    expect(findDuplicates([row!], [close])).toEqual([{ incoming: row, existing: close, reason: 'date-distance' }]);
  });
});

describe('resource bounds (review regression)', () => {
  const wrap = (points: string) =>
    `<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>${points}</trkseg></trk></gpx>`;

  it('does not allocate millions of km splits for points alternating across the globe', () => {
    let points = '';
    for (let index = 0; index < 2000; index++) {
      const seconds = String(index % 60).padStart(2, '0');
      const minutes = String(Math.floor(index / 60) % 60).padStart(2, '0');
      points += `<trkpt lat="0" lon="${index % 2 ? 179.9 : 0}"><time>2026-01-01T0${Math.floor(index / 3600)}:${minutes}:${seconds}Z</time></trkpt>`;
    }
    const started = Date.now();
    const activity = parseGpx(wrap(points));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(activity.distanceM).toBeGreaterThan(1e9);
    expect(activity.laps).toBeNull();
  });

  it('keeps splits at the configured limit and rejects invalid limits', () => {
    expect(parseGpx(segmentedGpx, { rules: { maxKilometreSplits: 2 } }).laps).toHaveLength(2);
    expect(parseGpx(segmentedGpx, { rules: { maxKilometreSplits: 1 } }).laps).toBeNull();
    expect(() => parseGpx(segmentedGpx, { rules: { maxKilometreSplits: 0 } })).toThrow(RangeError);
  });

  it('rejects oversized inputs before parsing', () => {
    expect(() => parseGpx(segmentedGpx, { maxInputChars: 100 })).toThrow('too large');
    expect(() => parseTcx(activityTcx, { maxInputChars: 100 })).toThrow('too large');
    expect(parseCsv(manualCsv, { maxInputChars: 10 })).toEqual({
      activities: [], errors: [{ row: 1, field: null, message: 'CSV file is too large' }],
    });
  });

  it('rejects external entities and entity-expansion payloads', () => {
    const xxe = '<?xml version="1.0"?><!DOCTYPE gpx [<!ENTITY x SYSTEM "file:///etc/passwd">]>' +
      '<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><name>&x;</name></trk></gpx>';
    const laughs = '<?xml version="1.0"?><!DOCTYPE gpx [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]>' +
      '<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><name>&b;</name></trk></gpx>';
    expect(() => parseGpx(xxe)).toThrow('Unsupported XML document type');
    expect(() => parseGpx(laughs)).toThrow('Unsupported XML document type');
    expect(() => parseGpx(wrap('<trkpt lat="1" lon="1"><name>&x;</name></trkpt>'))).toThrow('Malformed XML');
  });
});
