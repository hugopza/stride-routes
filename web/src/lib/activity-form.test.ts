import { describe, expect, it } from "vitest";
import { validateActivityForm } from "./activity-form";

const ok = { startLocal: "2027-01-10T08:30", distanceKm: "10", time: "50:00", avgHr: "", rpeMin: null, rpeMax: null, notes: "" };

describe("validateActivityForm", () => {
  it("maps empty optional fields to null (never 0)", () => {
    const r = validateActivityForm(ok);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value).toMatchObject({ distanceM: 10000, movingTimeSec: 3000, avgHr: null, rpeMin: null, rpeMax: null, notes: null });
    }
  });
  it("requires distance or time", () => {
    const r = validateActivityForm({ ...ok, distanceKm: "", time: "" });
    expect(r.ok).toBe(false);
  });
  it("accepts time-only entries", () => {
    const r = validateActivityForm({ ...ok, distanceKm: "" });
    expect(r.ok && r.value.distanceM).toBeNull();
  });
  it("keeps an RPE range as a range", () => {
    const r = validateActivityForm({ ...ok, rpeMin: 5, rpeMax: 6 });
    expect(r.ok && [r.value.rpeMin, r.value.rpeMax]).toEqual([5, 6]);
  });
  it("rejects inverted RPE ranges and absurd HR", () => {
    expect(validateActivityForm({ ...ok, rpeMin: 7, rpeMax: 5 }).ok).toBe(false);
    expect(validateActivityForm({ ...ok, avgHr: "400" }).ok).toBe(false);
  });
});
