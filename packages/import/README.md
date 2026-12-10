# @stride/import

Import a user's own GPX 1.1, Garmin TCX, or manual CSV export. The package accepts file contents as strings and returns data synchronously. It works without a network connection or filesystem access.

```ts
import { findDuplicates, parseCsv, parseGpx, parseTcx } from '@stride/import';

const options = { timezone: 'Europe/Madrid' };
const gpx = parseGpx(gpxText, options);
const tcx = parseTcx(tcxText, options);
const { activities, errors } = parseCsv(csvText, options);
const matches = findDuplicates([gpx, ...tcx, ...activities], savedActivities);
```

Activities have `source: 'file'`. Distances and elevations are in metres, durations in seconds, and heart rates in bpm. Start times are ISO UTC strings when known. The activity also carries its IANA timezone, which defaults to `Europe/Madrid`. Explicit timestamp offsets determine the instant. Offset-free timestamps use the supplied timezone. A skipped or repeated local time needs an explicit offset to identify an instant. CSV reports these times as row errors, while XML treats them as missing samples.

## GPX and TCX

- **GPX** yields one activity from all its tracks. Haversine distance uses consecutive points within the same segment. Moving time includes intervals with positive distance and speed at or above the configured threshold. Elapsed time spans the timed track and includes pauses and time between segments. Per-kilometre splits interpolate time along each edge and include any final partial kilometre. Split times can be null when a contributing interval has missing timing. Heart rate and cadence summarize Garmin TrackPointExtension samples at activity level. The parser guesses sport from GPX track type or name and uses `other` for conflicting recognized labels.
- **TCX** yields one activity per `Activity` element and preserves its device laps. Device lap distance and timer duration take precedence. Trackpoints supply fallback distance and moving time. The parser uses available lap and track timestamps for elapsed time, with the timer duration as a fallback for laps without usable timing. Activity average HR weights lap averages by timer or estimated moving duration where available. If weights are unavailable or sum to zero, it averages the available lap averages. Calories are ignored.
- Track rules default to a 0.5 m/s moving threshold, a three-sample median elevation window, and a 2 m elevation reversal threshold. Pass `rules` to override `movingSpeedThresholdMps`, `elevationSmoothingWindow` or `elevationThresholdM`. Elevation gain uses contiguous measured stretches and is null when no two adjacent samples have elevations. Missing heart rate and other unavailable measurements are null. Measured values can be zero.
- The XML parsers throw on malformed XML, unsupported roots, or GPX files without valid trackpoints and TCX files without activities. Single-activity XML IDs are SHA-256 hashes of the UTF-8 input text. A multi-activity TCX ID adds the activity's one-based position to the file hash.
- GPX and TCX default to `unknown` when they cannot identify the sport. Pass `sportType` to supply a fallback. Heart rates above 250 bpm are treated as missing.

## Manual CSV

Include headers `date`, `distance_km`, and `duration`. The optional headers are `avg_hr`, `rpe`, and `notes`. Header order is flexible.

```csv
date;distance_km;duration;avg_hr;rpe;notes
2026-03-29;5,25;26:30;152;6-7;Volta al parc
```

Dates can be ISO calendar dates or ISO timestamps. Calendar dates are represented by local midnight with `startTimePrecision: 'date'`. Timestamps use `startTimePrecision: 'instant'`. Duration accepts `h:mm:ss` or `mm:ss` and represents elapsed time. Heart rates must be between 1 and 250 bpm. RPE accepts a value from 1 to 10 or an ordered range such as `6-7`. Use semicolon separation for decimal commas, or quote decimal-comma values in comma-delimited CSV. Quoted notes can contain separators, newlines, and doubled quotes.

Valid rows are returned together with errors that identify each failing field and the physical line where its record starts. CSV defaults to `unknown` and accepts a `sportType` option. IDs hash the normalized contents of each row, so reordering or reformatting the file preserves IDs for unchanged activities. Edits to notes change the ID and can still produce a possible duplicate for review.

## Duplicate review

`findDuplicates` returns the incoming and existing records with a reason. Exact external ID matches take precedence. Possible matches require distance within 3% of the existing distance and compatible sports, normalized across sources. Two timed records must start within five minutes. When either row has date precision, the match uses the same calendar day instead. Timed records are evaluated in the date-only row's timezone. When both rows have date precision, each uses its own timezone.

`date-distance-sport` expresses lower confidence than `time-distance-sport`. The `date-distance` and `time-distance` reasons identify possible matches when a row's sport is explicitly `unknown`. Preserve the `startTimePrecision` and `timezone` fields on saved rows. Older rows without precision are compared as timed records. A new date-only row can still surface such an older row for review. Include earlier incoming activities in the existing collection if you need within-file review.

## Local checks

Use Node.js 20.19 or later.

```sh
npm install
npm test
npm run typecheck
```
