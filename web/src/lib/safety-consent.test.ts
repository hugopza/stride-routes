import { describe, expect, it } from "vitest";
import { causeOf, safetyFingerprint, splitByConsent, stripSafety, tagsFor, type SafetyDecision } from "./safety-consent";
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

  it("pending content is stripped for the plan and kept for the proposal", () => {
    const pain = ci("p", { pain: true });
    const s = splitByConsent([pain], []);
    expect(s.pending).toHaveLength(1);
    expect(s.planCheckins[0].pain).toBe(false);
    expect(s.proposalCheckins[0].pain).toBe(true);
  });

  it("accepted content is applied, kept content is not", () => {
    const pain = ci("p", { pain: true });
    const fp = safetyFingerprint(pain)!;
    const d = (decision: SafetyDecision["decision"]): SafetyDecision => ({ key: fp, decision, at: "", date: "2027-01-10", cause: "pain", fingerprints: [fp], changes: [] });
    expect(splitByConsent([pain], [d("accepted")]).planCheckins[0].pain).toBe(true);
    const kept = splitByConsent([pain], [d("kept")]);
    expect(kept.planCheckins[0].pain).toBe(false);
    expect(kept.pending).toHaveLength(0);
  });

  it("a daily answer follows the decision about the same pain, unless it is worse", () => {
    const first = ci("p", { pain: true, painNote: "genoll", painDetails: { severity: 5 } });
    const next = (d: CheckIn["painDetails"], painNote: string | null = "genoll") => ci("n", { date: "2027-01-11", pain: true, painNote, painDetails: { followUp: true, ...d } });
    for (const decision of ["kept", "accepted"] as const) {
      const d: SafetyDecision[] = [{ key: "k", decision, at: "", date: "2027-01-10", cause: "pain", fingerprints: [safetyFingerprint(first)!], changes: [] }];
      for (const same of [{ severity: 5 }, { severity: 2 }]) {
        const s = splitByConsent([next(same), first], d);
        expect(s.pending).toEqual([]);
        expect(s.planCheckins.find((c) => c.id === "n")?.pain).toBe(decision === "accepted");
      }
      for (const worse of [{ severity: 6 }, { severity: 5, worsening: true }, { severity: 3, altersGait: true }]) expect(splitByConsent([first, next(worse)], d).pending).toHaveLength(1);
      expect(splitByConsent([first, next({ severity: 2 }, "turmell")], d).pending).toHaveLength(1);
      expect(splitByConsent([first, { ...next({ severity: 5 }), painDetails: { severity: 5 } }], d).pending).toHaveLength(1);
    }
  });

  it("red flags are always applied (core hold semantics)", () => {
    const rf = ci("r", { symptoms: ["chest_pain"] });
    const s = splitByConsent([rf], []);
    expect(s.pending).toHaveLength(0);
    expect(s.planCheckins[0].symptoms).toEqual(["chest_pain"]);
    expect(causeOf([rf])).toBe("red_flag");
  });

  it("strip keeps mood ≥ 3 and the record id", () => {
    const c = stripSafety(ci("x", { feeling: 4, reasons: ["legs"], pain: true }));
    expect(c).toMatchObject({ id: "x", feeling: 4, reasons: [], pain: false });
  });

  it("tags describe the decision per day", () => {
    const base = { key: "k", at: "", date: "2027-01-10", fingerprints: [] };
    const changes = [{ itemId: "2027-01-11:run", date: "2027-01-11", type: "removed" as const, title: "Rodatge" }];
    expect(tagsFor([{ ...base, decision: "accepted", cause: "pain", changes }], "2027-01-11")).toEqual([{ text: "Posposada per molèstia", tone: "info" }]);
    expect(tagsFor([{ ...base, decision: "accepted", cause: "illness", changes }], "2027-01-11")[0].text).toBe("Suspesa per malaltia");
    expect(tagsFor([{ ...base, decision: "kept", cause: "pain", changes }], "2027-01-11")[0].tone).toBe("warn");
  });
});
