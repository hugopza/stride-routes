export const ENGINE_VERSION = '1.1.0';

export const DEFAULT_IMPORT_RULES = Object.freeze({
  movingSpeedThresholdMps: 0.5,
  elevationSmoothingWindow: 3,
  elevationThresholdM: 2,
  duplicateTimeWindowS: 300,
  duplicateDistanceFraction: 0.03,
  maxHeartRateBpm: 250,
  /** Upper bound on input size (UTF-16 code units) accepted by every parser. */
  maxInputChars: 32 * 1024 * 1024,
  /** Tracks longer than this many kilometres get no per-km splits (bounds work and memory). */
  maxKilometreSplits: 1000,
});

export type SportType = 'run' | 'trail_run' | 'ride' | 'walk' | 'hike' | 'swim' | 'strength' | 'other' | 'unknown';
export type StartTimePrecision = 'date' | 'instant';

export interface ActivityLap {
  distanceM: number | null;
  movingTimeS: number | null;
  elapsedTimeS: number | null;
  avgHr: number | null;
  maxHr: number | null;
}

export interface NormalizedActivityInput extends ActivityLap {
  source: 'file';
  externalId: string;
  startTime: string | null;
  startTimePrecision: StartTimePrecision | null;
  timezone: string;
  sportType: SportType;
  elevationGainM: number | null;
  avgCadenceRpm: number | null;
  laps: ActivityLap[] | null;
  rpe: number | { min: number; max: number } | null;
  notes: string | null;
}

export interface ImportOptions {
  timezone?: string;
  /** Explicit fallback when the format does not supply a recognized sport. */
  sportType?: SportType;
  /** Reject inputs longer than this many UTF-16 code units. Defaults to DEFAULT_IMPORT_RULES.maxInputChars. */
  maxInputChars?: number;
}

export interface TrackImportOptions extends ImportOptions {
  rules?: Partial<{
    movingSpeedThresholdMps: number;
    elevationSmoothingWindow: number;
    elevationThresholdM: number;
    maxKilometreSplits: number;
  }>;
}
