import { describe, expect, it } from "vitest";
import { findDuplicate } from "./duplicates";
import type { Activity } from "./types";

const base: Activity = {
  id: "a1", provenance: "demo", externalId: "x", startLocal: "2027-01-10T08:30",
  distanceM: 10000, movingTimeSec: 3000, elapsedTimeSec: null, avgHr: null,
  rpeMin: null, rpeMax: null, notes: null, sport: "run", createdAt: "2027-01-10T09:30:00Z",
};
const input = { startLocal: "2027-01-10T08:45", distanceM: 10100, movingTimeSec: 3050, avgHr: null, rpeMin: null, rpeMax: null, notes: null };

describe("findDuplicate", () => {
  it("flags same-day, close start, similar distance/time", () => {
    expect(findDuplicate(input, [base])?.id).toBe("a1");
  });
  it("ignores other days and far start times", () => {
    expect(findDuplicate({ ...input, startLocal: "2027-01-11T08:45" }, [base])).toBeNull();
    expect(findDuplicate({ ...input, startLocal: "2027-01-10T19:00" }, [base])).toBeNull();
  });
  it("does not match when distance differs", () => {
    expect(findDuplicate({ ...input, distanceM: 6000 }, [base])).toBeNull();
  });
  it("unknown values neither match nor mismatch, but need one comparable field", () => {
    expect(findDuplicate({ ...input, movingTimeSec: null }, [base])?.id).toBe("a1");
    expect(findDuplicate({ ...input, movingTimeSec: null, distanceM: null }, [base])).toBeNull();
  });
});
