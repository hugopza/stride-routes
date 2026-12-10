import { describe, expect, it } from "vitest";
import { addDays, dateInTz, diffDays, raceCountdown, weekStart, weekdayOf, zonedLocalToUtc } from "./time";

describe("time (Europe/Madrid)", () => {
  it("computes the calendar date in Madrid, not UTC", () => {
    // 23:30 UTC on 31 Dec is already 1 Jan in Madrid (UTC+1)
    expect(dateInTz(new Date("2026-12-31T23:30:00Z"))).toBe("2027-01-01");
    expect(dateInTz(new Date("2026-12-31T22:30:00Z"))).toBe("2026-12-31");
  });

  it("converts local wall time to UTC across DST", () => {
    expect(zonedLocalToUtc("2027-01-15T09:00").toISOString()).toBe("2027-01-15T08:00:00.000Z"); // CET
    expect(zonedLocalToUtc("2027-04-04T09:00").toISOString()).toBe("2027-04-04T07:00:00.000Z"); // CEST
  });

  it("does calendar arithmetic without timezone drift", () => {
    expect(addDays("2027-02-27", 2)).toBe("2027-03-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(diffDays("2027-03-27", "2027-03-29")).toBe(2); // across DST switch
  });

  it("uses ISO weekdays (Monday = 0)", () => {
    expect(weekdayOf("2027-01-04")).toBe(0); // Monday
    expect(weekdayOf("2027-01-10")).toBe(6); // Sunday
    expect(weekStart("2027-01-10")).toBe("2027-01-04");
  });

  it("counts down to the race dynamically in the race timezone", () => {
    const start = "2027-03-21T09:00";
    // 22:59 UTC on 20 Mar = 23:59 Madrid → 1 day left
    expect(raceCountdown(start, new Date("2027-03-20T22:59:00Z")).days).toBe(1);
    // 23:01 UTC on 20 Mar = 00:01 Madrid on race day
    const rd = raceCountdown(start, new Date("2027-03-20T23:01:00Z"));
    expect(rd.days).toBe(0);
    expect(rd.isRaceDay).toBe(true);
    expect(rd.isPast).toBe(false);
    expect(raceCountdown(start, new Date("2027-03-22T10:00:00Z")).isPast).toBe(true);
  });
});

import { isNonexistentLocalTime } from "./time";
describe("DST validation", () => {
  it("rejects wall-clock times skipped by the spring-forward jump", () => {
    expect(isNonexistentLocalTime("2027-03-28T02:30")).toBe(true);
    expect(isNonexistentLocalTime("2027-03-28T03:30")).toBe(false);
    expect(isNonexistentLocalTime("2027-10-31T02:30")).toBe(false); // repeated hour exists
    expect(isNonexistentLocalTime("2027-01-15T09:00")).toBe(false);
  });
});
