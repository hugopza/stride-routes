import { describe, expect, it } from "vitest";
import { adaptationIssues, planIssues } from "./plan-safety";
import { previewMove } from "./engine";
import type { Availability, PlanItem, SessionType, Weekday } from "./types";

const allAvail: Availability = Array.from({ length: 7 }, (_, i) => ({ weekday: i as Weekday, available: true, maxMinutes: null, gym: false }));
const item = (date: string, type: SessionType): PlanItem => ({
  id: `pi_${date}`, date, type, title: type, targetDistanceM: type === "rest" ? null : 8000, targetDurationSec: null,
  paceMinSecPerKm: null, paceMaxSecPerKm: null, description: "", reason: "r", phase: "build", status: "planned", key: type !== "easy",
});
// Week 2027-01-04 (Mon) … 2027-01-10 (Sun): Mon tempo, Sun long
const week = [
  item("2027-01-04", "tempo"), item("2027-01-05", "rest"), item("2027-01-06", "easy"), item("2027-01-07", "rest"),
  item("2027-01-08", "easy"), item("2027-01-09", "rest"), item("2027-01-10", "long"),
];

describe("plan safety", () => {
  it("regression: moving Monday tempo to Saturday (before Sunday long) is flagged", () => {
    const p = previewMove(week, "pi_2027-01-04", "2027-01-09");
    const issues = adaptationIssues(week, p.items, allAvail, "2027-01-04");
    expect(issues.map((i) => i.code)).toContain("consecutive_hard");
  });

  it("flags a session moved onto an unavailable day", () => {
    const avail = allAvail.map((a) => (a.weekday === 5 ? { ...a, available: false } : a)); // Saturday off
    const moved = week.map((i) => (i.date === "2027-01-08" ? { ...i, date: "2027-01-09" } : i.date === "2027-01-09" ? { ...i, date: "2027-01-08" } : i));
    expect(planIssues(moved, avail).map((i) => i.code)).toContain("unavailable_day");
  });

  it("flags lost rest days and changes to past days", () => {
    const noRest = week.map((i) => (i.date === "2027-01-05" ? { ...i, type: "easy" as const } : i));
    expect(adaptationIssues(week, noRest, allAvail, "2027-01-04").map((i) => i.code)).toContain("rest_lost");
    const pastEdit = week.map((i) => (i.date === "2027-01-04" ? { ...i, status: "skipped" as const } : i));
    expect(adaptationIssues(week, pastEdit, allAvail, "2027-01-06").map((i) => i.code)).toContain("past_change");
  });

  it("accepts a safe swap (easy ↔ easy)", () => {
    const p = previewMove(week, "pi_2027-01-06", "2027-01-08");
    expect(adaptationIssues(week, p.items, allAvail, "2027-01-04")).toEqual([]);
  });
});
