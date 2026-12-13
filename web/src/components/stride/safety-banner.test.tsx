import { useEffect } from "react";
import { describe, expect, it } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrideProvider, protectedCopy, useStride, type StrideData } from "./stride-provider";
import { ProtectionNotice, RedFlagNotice, SafetyProposalCard, SafetyStatusChip } from "./safety-banner";
import { CheckinCard } from "./checkin-card";
import { DEMO_KEY, DemoRepository } from "@/lib/repo/demo";
import { browserStore } from "@/lib/repo/storage";
import { addDays } from "@/lib/time";
import type { DemoDB } from "@/lib/demo/seed";
import { DECISIONS_PREFIX, safetyFingerprint, type SafetyDecision } from "@/lib/safety-consent";

const stored = () => JSON.parse(localStorage.getItem(DEMO_KEY) ?? "null") as DemoDB;
const activePlan = () => stored().planVersions.filter((v) => v.revertedAt == null).at(-1)!;
const futureSessions = (kinds: string[]) => {
  const plan = activePlan();
  return plan.items.filter((i) => i.date >= plan.core!.startDate && kinds.includes(i.kind ?? ""));
};
const decisions = () => {
  const key = Object.keys(localStorage).find((k) => k.startsWith(DECISIONS_PREFIX));
  return JSON.parse((key && localStorage.getItem(key)) ?? "[]") as SafetyDecision[];
};

const seen: { data: StrideData | null } = { data: null };
/** Sessions as shown: paused ones and the rest. */
function Shown() {
  const { data } = useStride();
  useEffect(() => {
    seen.data = data;
  });
  const runs = data?.plan?.items.filter((i) => i.date > data.today && (i.kind === "run" || i.kind === "race")) ?? [];
  return <output data-testid="shown">{`${runs.filter((i) => i.blockedBySafety).length}/${runs.length}`}</output>;
}
const shown = () => screen.getByTestId("shown").textContent!.split("/").map(Number);

async function setup(onHold = false) {
  const user = userEvent.setup();
  render(
    <StrideProvider>
      <SafetyStatusChip />
      <RedFlagNotice />
      <ProtectionNotice />
      <SafetyProposalCard />
      <CheckinCard />
      <Shown />
    </StrideProvider>,
  );
  await waitFor(() => (onHold ? expect(screen.getByTestId("safety-chip")).toBeInTheDocument() : expect(shown()[1]).toBeGreaterThan(0)));
  return user;
}

async function report(user: ReturnType<typeof userEvent.setup>, option: RegExp | string, symptom?: string) {
  await user.click(screen.getAllByRole("button", { name: /Alguna cosa no va bé/ })[0]);
  await user.click(await screen.findByRole("button", { name: option }));
  if (symptom) await user.click(await screen.findByRole("button", { name: symptom }));
  await user.keyboard("{Escape}");
}

describe("safety consent (proposal card, red-flag exception)", () => {
  it("shows nothing when there is no restriction", async () => {
    await setup();
    expect(screen.queryByTestId("safety-proposal")).not.toBeInTheDocument();
    expect(screen.queryByTestId("safety-hold")).not.toBeInTheDocument();
    expect(screen.queryByTestId("safety-chip")).not.toBeInTheDocument();
  });

  it("pain without a level → paused at once, what is missing, and no button to keep the plan", async () => {
    const user = await setup();
    const [, total] = shown();
    expect(shown()[0]).toBe(0);
    await report(user, /Tinc dolor o una molèstia/);
    const card = await screen.findByTestId("protection-notice");
    expect(screen.queryByRole("button", { name: "Mantén el pla" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("safety-proposal")).not.toBeInTheDocument();
    expect(within(card).getByTestId("return-steps")).toHaveTextContent(/sense coixejar/);
    // Too early for the walking answer: the day it will count, not a button that does nothing.
    expect(within(card).queryByRole("button", { name: /Camino sense dolor/ })).not.toBeInTheDocument();
    expect(within(card).getByText(/Encara és aviat/)).toBeInTheDocument();
    expect(shown()).toEqual([total, total]);
    // Paused, not deleted: every session is still in the plan.
    const stillThere = futureSessions(["run"]);
    expect(stillThere.length).toBeGreaterThan(0);
    expect(stillThere.every((i) => i.blockedBySafety)).toBe(true);

    await user.click(within(card).getByRole("button", { name: "Entesos" }));
    await waitFor(() => expect(screen.queryByTestId("protection-notice")).not.toBeInTheDocument());
    expect(shown()).toEqual([total, total]);
    await user.click(screen.getByTestId("safety-chip"));
    expect(await screen.findByTestId("return-steps")).toBeInTheDocument();
  });

  it("a 'kept' decision stored before this rule does not lift the pause, also after a reload", async () => {
    const user = await setup();
    await report(user, /Tinc dolor o una molèstia/);
    await screen.findByTestId("protection-notice");
    const c = stored().checkins.find((x) => x.pain)!;
    const old: SafetyDecision = { key: "old", decision: "kept", at: "", date: c.date, cause: "pain", fingerprints: [safetyFingerprint(c)!], changes: [] };
    localStorage.setItem(`${DECISIONS_PREFIX}demo`, JSON.stringify([old]));
    cleanup();
    await setup();
    expect(decisions()).toMatchObject([{ decision: "kept" }]);
    const [paused, total] = shown();
    expect(paused).toBe(total);
    expect(screen.getByTestId("protection-notice")).toBeInTheDocument();
  });

  it("without connection: a copy from before this rule is shown with the pause, and nothing to answer", async () => {
    await setup();
    const old = structuredClone(seen.data!);
    const c = { id: "old", date: old.today, kind: "pre" as const, feeling: null, reasons: [], pain: true, painNote: null, painDetails: { severity: 6 }, rpe: null, activityId: null, createdAt: "" };
    old.checkins = [c];
    old.decisions = [{ key: "k", decision: "kept", at: "", date: c.date, cause: "pain", fingerprints: [safetyFingerprint(c)!], changes: [] }];
    expect(old.engine.recovery.status).toBe("ok");
    expect(old.plan!.items.some((i) => i.blockedBySafety)).toBe(false);
    const copy = protectedCopy(old, old.today);
    const ahead = copy.plan!.items.filter((i) => i.date > old.today && (i.kind === "run" || i.kind === "race"));
    expect(ahead.length).toBeGreaterThan(0);
    expect(ahead.every((i) => i.blockedBySafety)).toBe(true);
    expect(copy.engine.recovery.runningSuspended).toBe(true);
    expect(copy.proposal).toBeNull();
    // Days later, still offline: the walking answer is due and the pause goes on.
    expect(protectedCopy(old, addDays(old.today, 5)).engine.recovery.runningSuspended).toBe(true);
  });

  it("feeling tired → a proposal that can be kept; a plan stays as it was", async () => {
    await setup();
    const before = JSON.stringify(futureSessions(["run"]));
    await new DemoRepository(browserStore()).addCheckin({ date: activePlan().core!.startDate, kind: "pre", feeling: 1, reasons: ["tired"], pain: false, painNote: null, rpe: null, activityId: null });
    cleanup();
    const user = await setup();
    const card = await screen.findByTestId("safety-proposal");
    expect(within(card).getByText(/Et proposem/)).toBeInTheDocument();
    expect(JSON.stringify(futureSessions(["run"]))).toBe(before);
    await user.click(within(card).getByRole("button", { name: "Mantén el pla" }));
    await waitFor(() => expect(screen.queryByTestId("safety-proposal")).not.toBeInTheDocument());
    expect(JSON.stringify(futureSessions(["run"]))).toBe(before);
    expect(decisions().at(-1)).toMatchObject({ decision: "kept", cause: "fatigue" });
    expect(screen.queryByTestId("protection-notice")).not.toBeInTheDocument();
  });

  it("fever pauses everything at once, gym included", async () => {
    const user = await setup();
    await report(user, /Estic malalt\/a/, "Febre");
    const card = await screen.findByTestId("protection-notice");
    expect(within(card).getByTestId("return-steps")).toHaveTextContent(/24 hores/);
    const [paused, total] = shown();
    expect(paused).toBe(total);
    expect(screen.queryByRole("button", { name: "Mantén el pla" })).not.toBeInTheDocument();
  });

  it("a red flag reported after a clearance of the same day stops again", async () => {
    const user = await setup();
    await report(user, "Símptomes d'alerta", "Dolor al pit");
    await user.click(within(await screen.findByTestId("safety-hold")).getByRole("button", { name: "Entesos" }));
    await user.click(await screen.findByTestId("safety-chip"));
    await user.click(await screen.findByRole("button", { name: /m'ha donat l'alta/ }));
    await user.click(await screen.findByRole("button", { name: "Confirmar" }));
    await waitFor(() => expect(screen.queryByTestId("safety-chip")?.textContent ?? "").not.toMatch(/Aturat/));
    // The sheet reopens on the alert panel it was left on.
    await user.click(screen.getAllByRole("button", { name: /Alguna cosa no va bé/ })[0]);
    await user.click(await screen.findByRole("button", { name: "Palpitacions" }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByTestId("safety-chip")).toHaveTextContent("Aturat"));
  });

  it("illness → hold, and the symptom-free answer only when it can count", async () => {
    const user = await setup();
    await report(user, /Estic malalt\/a/, "Febre");
    const chip = await screen.findByTestId("safety-chip");
    expect(chip).toHaveTextContent("Aturat");
    expect(futureSessions(["run", "strength"]).filter((i) => !i.blockedBySafety)).toEqual([]);
    await user.click(chip);
    const sheet = await screen.findByTestId("safety-hold-status");
    expect(within(sheet).queryByRole("button", { name: /sense símptomes/ })).not.toBeInTheDocument();
    expect(within(sheet).getByText(/Encara és aviat/)).toBeInTheDocument();
  });

  it("red flag → automatic hold, no 'keep' option, info once, chip until clearance", async () => {
    const user = await setup();
    await report(user, "Símptomes d'alerta", "Dolor al pit");
    const hold = await screen.findByTestId("safety-hold");
    expect(within(hold).getByText("Entrenament aturat per seguretat")).toBeInTheDocument();
    expect(within(hold).getByText("Busca una valoració d'un professional sanitari.")).toBeInTheDocument();
    expect(within(hold).getByTestId("emergency-112")).toHaveAttribute("href", "tel:112");
    expect(screen.queryByRole("button", { name: "Mantén el pla" })).not.toBeInTheDocument();
    expect(futureSessions(["run", "strength"])).toEqual([]);

    await user.click(within(hold).getByRole("button", { name: "Entesos" }));
    await waitFor(() => expect(screen.queryByTestId("safety-hold")).not.toBeInTheDocument());
    const chip = screen.getByTestId("safety-chip");
    await user.click(chip);
    await user.click(await screen.findByRole("button", { name: /m'ha donat l'alta/ }));
    await user.click(await screen.findByRole("button", { name: "Confirmar" }));
    await waitFor(() => expect(screen.queryByTestId("safety-chip")?.textContent ?? "").not.toMatch(/Aturat/));
    expect(stored().checkins.some((c) => c.medicalClearance)).toBe(true);
  });
});

describe("pause after heat symptoms", () => {
  it("reported from the app: everything waits, and the next day it takes both answers", async () => {
    const user = await setup();
    await report(user, /M'he trobat malament per la calor/);
    const notice = await screen.findByTestId("protection-notice");
    expect(shown()[0]).toBe(shown()[1]);
    expect(within(notice).queryByTestId("heat-return")).toBeNull(); // not the same day
    expect(within(notice).queryByRole("button", { name: /Mantén el pla/ })).toBeNull();

    // As if it had been yesterday.
    const db = stored();
    for (const c of db.checkins) if (c.heat) c.date = addDays(c.date, -1);
    localStorage.setItem(DEMO_KEY, JSON.stringify(db));
    cleanup();
    const again = await setup(true);
    const ask = () => screen.getByTestId("heat-return");
    expect(ask()).toHaveTextContent(/Stride no consulta el temps/);
    await again.click(within(ask()).getByRole("button", { name: "Cap símptoma" }));
    await waitFor(() => expect(within(ask()).getByRole("button", { name: "Cap símptoma" })).toHaveAttribute("aria-pressed", "true"));
    expect(shown()[0]).toBe(shown()[1]);
    await again.click(within(ask()).getByRole("button", { name: /No, o no ho sé/ }));
    await waitFor(() => expect(ask()).toHaveTextContent(/avui no/));
    expect(shown()[0]).toBe(shown()[1]);
    await again.click(within(ask()).getByRole("button", { name: /Sí, ho permeten/ }));
    await waitFor(() => expect(screen.queryByTestId("heat-return")).toBeNull());
    expect(screen.getByTestId("protection-notice")).toHaveTextContent(/només suau i curt/);
    expect(shown()[0]).toBeLessThan(shown()[1]);
  });
});
