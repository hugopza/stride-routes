import { describe, expect, it } from "vitest";
import { composeUndo } from "./plan-history";
import type { PlanItem } from "./types";

const it_ = (date: string, title: string, status: PlanItem["status"] = "planned"): PlanItem => ({
  id: `pi_${date}`, date, type: "easy", title, targetDistanceM: 5000, targetDurationSec: null, paceMinSecPerKm: null,
  paceMaxSecPerKm: null, description: "", reason: "", phase: "base", status, key: false,
});

describe("composeUndo", () => {
  it("keeps past days and done sessions from the current version, reverts the future", () => {
    const target = [it_("2027-01-01", "old"), it_("2027-01-02", "old"), it_("2027-01-03", "old"), it_("2027-01-04", "old")];
    const current = [it_("2027-01-01", "new", "done"), it_("2027-01-02", "new", "missed"), it_("2027-01-03", "new", "done"), it_("2027-01-04", "new")];
    const out = composeUndo(current, target, "2027-01-03");
    expect(out.map((i) => `${i.title}:${i.status}`)).toEqual(["new:done", "new:missed", "new:done", "old:planned"]);
  });
});
