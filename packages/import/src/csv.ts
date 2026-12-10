import { contentHash, dateContext, inputLimit, numeric, parseDate } from './shared.js';
import { DEFAULT_IMPORT_RULES } from './types.js';
import type { ImportOptions, NormalizedActivityInput } from './types.js';

const REQUIRED = ['date', 'distance_km', 'duration'] as const;
const OPTIONAL = ['avg_hr', 'rpe', 'notes'] as const;
type Column = typeof REQUIRED[number] | typeof OPTIONAL[number];

export interface CsvRowError {
  /** One-based physical line where the record starts. */
  row: number;
  field: Column | null;
  message: string;
}

export interface CsvImportResult {
  activities: NormalizedActivityInput[];
  errors: CsvRowError[];
}

interface Record {
  row: number;
  cells: string[];
  error: string | null;
}

function readRecords(csv: string, separator: string): Record[] {
  const records: Record[] = [];
  let line = 1;
  let row = 1;
  let cells: string[] = [];
  let field = '';
  let state: 'plain' | 'quoted' | 'closed' = 'plain';
  let error: string | null = null;

  function finishField() {
    cells.push(field);
    field = '';
    state = 'plain';
  }

  function finishRecord() {
    finishField();
    if (error || cells.length > 1 || cells.some(cell => cell.trim())) records.push({ row, cells, error });
    cells = [];
    row = line;
    error = null;
  }

  for (let index = 0; index < csv.length; index++) {
    const char = csv[index]!;
    if (char === '\r' || char === '\n') {
      if (char === '\r' && csv[index + 1] === '\n') index++;
      line++;
      if (state === 'quoted') field += '\n';
      else finishRecord();
    } else if (char === '"') {
      if (state === 'quoted') {
        if (csv[index + 1] === '"') {
          field += '"';
          index++;
        } else {
          state = 'closed';
        }
      } else if (state === 'plain' && !field) {
        state = 'quoted';
      } else {
        error ??= 'Unexpected quote';
      }
    } else if (state === 'quoted') {
      field += char;
    } else if (char === separator) {
      finishField();
    } else if (state === 'closed') {
      if (char.trim()) error ??= 'Expected a separator after the quoted field';
    } else {
      field += char;
    }
  }
  if (state === 'quoted') error ??= 'Unterminated quoted field';
  finishRecord();
  return records;
}

function decimal(value: string, min: number, max = Infinity): number | null {
  return /^\d+(?:[.,]\d+)?$/.test(value) ? numeric(value.replace(',', '.'), min, max) : null;
}

function duration(value: string): number | null {
  const match = /^(?:(\d+):)?(\d+):([0-5]\d)$/.exec(value);
  if (!match) return null;
  const minutes = Number(match[2]);
  if (match[1] !== undefined && (minutes >= 60 || match[2]!.length !== 2)) return null;
  const seconds = Number(match[1] ?? 0) * 3600 + minutes * 60 + Number(match[3]);
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null;
}

function parseRpe(value: string): NormalizedActivityInput['rpe'] {
  const parts = value.split(/\s*[-–]\s*/);
  const min = decimal(parts[0]!, 1, 10);
  if (min === null || parts.length > 2) return null;
  if (parts.length === 1) return min;
  const max = decimal(parts[1]!, min, 10);
  return max === null ? null : min === max ? min : { min, max };
}

export function parseCsv(csv: string, options: ImportOptions = {}): CsvImportResult {
  const { timezone, formatter } = dateContext(options);
  const activities: NormalizedActivityInput[] = [];
  const errors: CsvRowError[] = [];
  if (typeof csv !== 'string' || csv.length > inputLimit(options)) {
    return { activities, errors: [{ row: 1, field: null, message: 'CSV file is too large' }] };
  }
  const contents = csv.replace(/^\uFEFF/, '');
  const firstLine = contents.split(/\r\n|\n|\r/).find(line => line.trim());
  const [header, ...records] = readRecords(contents, firstLine?.includes(';') ? ';' : ',');
  if (!header || header.error) {
    return { activities, errors: [{ row: header?.row ?? 1, field: null, message: header?.error ?? 'Missing CSV header' }] };
  }
  const columns = header.cells.map(cell => cell.trim().toLowerCase());
  if (new Set(columns).size !== columns.length) {
    return { activities, errors: [{ row: header.row, field: null, message: 'Duplicate CSV column' }] };
  }
  for (const field of REQUIRED) {
    if (!columns.includes(field)) errors.push({ row: header.row, field, message: 'Missing required column' });
  }
  if (errors.length) return { activities, errors };
  const indices = new Map(columns.map((name, index) => [name, index]));

  for (const { row, cells, error } of records) {
    if (error || cells.length !== columns.length) {
      errors.push({ row, field: null, message: error ?? 'Expected the same number of fields as the header' });
      continue;
    }
    const get = (field: Column) => cells[indices.get(field) ?? -1]?.trim() ?? '';
    const dateText = get('date');
    const date = parseDate(dateText, formatter, true);
    const distanceKm = decimal(get('distance_km'), 0, Number.MAX_SAFE_INTEGER / 1000);
    const elapsedTimeS = duration(get('duration'));
    const avgHr = decimal(get('avg_hr'), 1, DEFAULT_IMPORT_RULES.maxHeartRateBpm);
    const rpe = parseRpe(get('rpe'));
    const notes = get('notes') || null;
    const previousErrorCount = errors.length;
    if (date === null) errors.push({ row, field: 'date', message: 'Expected a valid ISO date or unambiguous ISO timestamp' });
    if (distanceKm === null) errors.push({ row, field: 'distance_km', message: 'Expected a nonnegative distance in kilometres' });
    if (elapsedTimeS === null) errors.push({ row, field: 'duration', message: 'Expected a positive duration in h:mm:ss or mm:ss' });
    if (get('avg_hr') && avgHr === null) errors.push({ row, field: 'avg_hr', message: `Expected heart rate from 1 to ${DEFAULT_IMPORT_RULES.maxHeartRateBpm} bpm` });
    if (get('rpe') && rpe === null) errors.push({ row, field: 'rpe', message: 'Expected an RPE from 1 to 10 or an ordered range' });
    if (errors.length !== previousErrorCount || date === null || distanceKm === null || elapsedTimeS === null) continue;

    const startTime = new Date(date).toISOString();
    const sportType = options.sportType ?? 'unknown';
    const distanceM = distanceKm * 1000;
    activities.push({
      source: 'file',
      externalId: contentHash(JSON.stringify(['csv', startTime, sportType, distanceM, elapsedTimeS, avgHr, rpe, notes])),
      startTime,
      startTimePrecision: dateText.length === 10 ? 'date' : 'instant',
      timezone,
      sportType,
      distanceM,
      movingTimeS: null,
      elapsedTimeS,
      elevationGainM: null,
      avgHr,
      maxHr: null,
      avgCadenceRpm: null,
      laps: null,
      rpe,
      notes,
    });
  }
  return { activities, errors };
}
