import { describe, expect, it } from "vitest";
import { causeOf, safetyFingerprint, splitByConsent, stripAdvice, tagsFor, type SafetyDecision } from "./safety-consent";
import type { CheckIn } from "./types";

const ci = (id: string, patch: Partial<CheckIn> = {}): CheckIn => ({
  id, date: "2027-01-10", kind: "pre", feeling: null, reasons: [], pain: false, painNote: null, rpe: null, activityId: null, createdAt: "", ...patch,
});

describe("safety consent", () => {
  it("fingerprints only safety content (good mood and attestations have none)", () => {
    expect(safetyFingerprint(ci("a", { feeling: 4 }))).toBeNull();
    expect(safetyFingerprint(ci("a", { symptomFree: true }))).toBeNull();
    expect(safetyFingerprint(ci("a", { pain: true }))).toMatch(/^a:/);
    expect(safetyFingerprint(ci("a", { pain: true }))).not.toBe(safetyFingerprint(ci("a", { pain: true, painDetails: { severity: 6 } })));
  });

  it("advice waiting for an answer is out of the plan and in the proposal; a pain is in both", () => {
    const tired = splitByConsent([ci("p", { reasons: ["tired"] })], []);
    expect(tired.pending).toHaveLength(1);
    expect(tired.planCheckins[0].reasons).toEqual([]);
    expect(tired.proposalCheckins[0].reasons).toEqual(["tired"]);
    const pain = splitByConsent([ci("p", { pain: true })], []);
    expect(pain.pending).toEqual([]);
    expect(pain.planCheckins[0].pain).toBe(true);
  });

  it("accepted advice is applied, kept advice is not", () => {
    const tired = ci("p", { reasons: ["tired"] });
    const fp = safetyFingerprint(tired)!;
    const d = (decision: SafetyDecision["decision"]): SafetyDecision => ({ key: fp, decision, at: "", date: "2027-01-10", cause: "fatigue", fingerprints: [fp], changes: [] });
    expect(splitByConsent([tired], [d("accepted")]).planCheckins[0].reasons).toEqual(["tired"]);
    const kept = splitByConsent([tired], [d("kept")]);
    expect(kept.planCheckins[0].reasons).toEqual([]);
    expect(kept.pending).toHaveLength(0);
  });

  it("red flags are always applied (core hold semantics)", () => {
    const rf = ci("r", { symptoms: ["chest_pain"] });
    const s = splitByConsent([rf], []);
    expect(s.pending).toHaveLength(0);
    expect(s.planCheckins[0].symptoms).toEqual(["chest_pain"]);
  });

  it("a proposal is about a cold or about how you feel", () => {
    expect(causeOf([ci("a", { illness: ["head_cold"] })])).toBe("illness");
    expect(causeOf([ci("a", { pain: true, feeling: 1 })])).toBe("fatigue");
  });

  it("strip keeps mood >= 3, the record id and every protection", () => {
    const c = stripAdvice(ci("x", { feeling: 4, reasons: ["legs"], pain: true, heat: true, illness: ["fever", "head_cold"] }));
    expect(c).toMatchObject({ id: "x", feeling: 4, reasons: [], pain: true, heat: true, illness: ["fever", "head_cold"] });
  });

  it("tags describe the decision per day", () => {
    const base = { key: "k", at: "", date: "2027-01-10", fingerprints: [] };
    const changes = [{ itemId: "2027-01-11:run", date: "2027-01-11", type: "removed" as const, title: "Rodatge" }];
    expect(tagsFor([{ ...base, decision: "accepted", cause: "pain", changes }], "2027-01-11")).toEqual([{ text: "Posposada per molèstia", tone: "info" }]);
    expect(tagsFor([{ ...base, decision: "accepted", cause: "illness", changes }], "2027-01-11")[0].text).toBe("Suspesa per malaltia");
    expect(tagsFor([{ ...base, decision: "kept", cause: "pain", changes }], "2027-01-11")[0].tone).toBe("warn");
  });
});
