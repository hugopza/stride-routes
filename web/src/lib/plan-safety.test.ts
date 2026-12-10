import { describe, expect, it } from "vitest";
import type { ValidationResult, Violation } from "@stride/core";
import { canApply, previewChecks, violationText } from "./plan-safety";

const v = (over: Partial<Violation> = {}): Violation => ({
  ruleId: "SAFE-004", severity: "error", category: "safety", date: "2027-01-14", itemIds: ["x"], message: "Dues sessions exigents seguides.", explanation: "Cal separació.", ...over,
});
const result = (over: Partial<ValidationResult> = {}): ValidationResult => ({
  ok: true, violations: [], errors: [], warnings: [], infos: [], blockedBySafety: [], rulesVersion: "0.2.0", ...over,
});

describe("plan safety (delegated to core validatePlan)", () => {
  it("introduced errors block apply; warnings never do", () => {
    expect(canApply(previewChecks(result({ warnings: [v({ severity: "warning" })] }), []), true)).toBe(true);
    expect(canApply(previewChecks(result({ errors: [v()] }), [v()]), true)).toBe(false);
  });

  it("pre-existing errors (not introduced by the change) do not block it", () => {
    expect(canApply(previewChecks(result({ ok: false, errors: [v()] }), []), true)).toBe(true);
  });

  it("items blocked by safety can never be accepted; empty changes cannot be applied", () => {
    expect(canApply(previewChecks(result({ blockedBySafety: ["2027-01-14:run"] }), []), true)).toBe(false);
    expect(canApply(previewChecks(result(), []), false)).toBe(false);
  });

  it("explains a violation with core's Catalan text", () => {
    expect(violationText(v())).toBe("Dues sessions exigents seguides. Cal separació.");
  });
});
