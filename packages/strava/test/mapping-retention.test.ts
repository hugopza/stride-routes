import { describe, expect, it } from "vitest";
import { getPurgeDeadline, mapActivity, shouldPurge, isStravaEnabled } from "../src/index.ts";
import { activityJson } from "./fixtures.ts";

describe("activity mapping", () => {
  it("maps only neutral fields and preserves real zero metrics", () => {
    expect(mapActivity({ ...activityJson, map: { polyline: "synthetic-omitted" } })).toEqual({
      source: "strava",
      externalId: "501",
      startTime: "2025-03-05T06:30:00.000Z",
      timezone: "Europe/Madrid",
      sportType: "TrailRun",
      distanceM: 6200.5,
      movingTimeS: 1800,
      elapsedTimeS: 1860,
      elevationGainM: 0,
      avgHr: 145.4,
      maxHr: 174,
      private: false,
    });
  });

  it("uses null for missing or unusable values, and uses the configured repository timezone default", () => {
    expect(mapActivity({ id: 501, start_date: "2025-03-05T06:30:00Z", has_heartrate: false, max_heartrate: 170 }))
      .toMatchObject({
        timezone: "Europe/Madrid", sportType: null, distanceM: null, movingTimeS: null, elapsedTimeS: null,
        elevationGainM: null, avgHr: null, maxHr: null, private: null,
      });
    expect(mapActivity({ ...activityJson, distance: -1, average_heartrate: 0, max_heartrate: "170" }))
      .toMatchObject({ distanceM: null, avgHr: null, maxHr: null });
  });

  it("preserves the provider zone and legacy activity type, and treats Only Me as private", () => {
    expect(mapActivity({
      ...activityJson, sport_type: undefined, timezone: "(GMT-05:00) America/New_York", visibility: "only_me",
    })).toMatchObject({ timezone: "America/New_York", sportType: "Run", private: true });
  });

  it.each(["2025-02-30T06:30:00Z", "2025-03-05T06:30:00", "2025-03-05T25:30:00Z"])(
    "rejects an invalid or timezone-free start time %s", (start_date) => {
      expect(() => mapActivity({ ...activityJson, start_date })).toThrow(expect.objectContaining({ code: "invalid_response" }));
    },
  );

  it("rejects a rounded numeric ID unless its exact decimal string is available", () => {
    const id = Number("9007199254740993");
    expect(() => mapActivity({ ...activityJson, id })).toThrow(expect.objectContaining({ code: "invalid_response" }));
    expect(mapActivity({ ...activityJson, id, id_str: "9007199254740993" }).externalId).toBe("9007199254740993");
  });
});

describe("retention", () => {
  const hour = 3_600_000;
  const day = 24 * hour;
  const cachedAtMs = 1_744_000_000_000;

  it("defaults to exactly seven days and supports shorter retention", () => {
    const record = { cachedAtMs };
    expect(shouldPurge(record, {}, cachedAtMs + 7 * day - 1)).toBe(false);
    expect(shouldPurge(record, {}, cachedAtMs + 7 * day)).toBe(true);
    expect(shouldPurge(record, { maxCacheDays: 2 }, cachedAtMs + 2 * day)).toBe(true);
    expect(() => getPurgeDeadline(record, { maxCacheDays: 8 })).toThrow(expect.objectContaining({ code: "invalid_input" }));
  });

  it("purges confirmed deletions promptly and reports the earlier cache or activity SLA deadline", () => {
    const requestedAtMs = cachedAtMs + day;
    const record = { cachedAtMs, deletion: { kind: "activity_deleted" as const, requestedAtMs } };
    expect(shouldPurge(record, {}, requestedAtMs - 1)).toBe(false);
    expect(shouldPurge(record, {}, requestedAtMs)).toBe(true);
    expect(getPurgeDeadline(record)).toBe(requestedAtMs + 48 * hour);
    expect(getPurgeDeadline(record, { activityDeletionSlaHours: 12 })).toBe(requestedAtMs + 12 * hour);
    expect(getPurgeDeadline(record, { maxCacheDays: 2 })).toBe(cachedAtMs + 2 * day);
  });

  it("reports the 30-day disconnect deadline for a deletion-only record", () => {
    const record = { cachedAtMs: null, deletion: { kind: "disconnect" as const, requestedAtMs: cachedAtMs } };
    expect(getPurgeDeadline(record)).toBe(cachedAtMs + 30 * day);
    expect(shouldPurge(record, {}, cachedAtMs)).toBe(true);
  });

  it("keeps the integration disabled", () => {
    expect(isStravaEnabled({})).toBe(false);
    expect(isStravaEnabled({ STRAVA_ENABLED: "0" })).toBe(false);
    expect(isStravaEnabled({ STRAVA_ENABLED: "1" })).toBe(true);
  });
});
