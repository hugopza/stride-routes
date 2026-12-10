import { describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrideProvider } from "./stride-provider";
import { RedFlagNotice, SafetyProposalCard, SafetyStatusChip } from "./safety-banner";
import { CheckinCard } from "./checkin-card";
import { DEMO_KEY } from "@/lib/repo/demo";
import type { DemoDB } from "@/lib/demo/seed";
import { DECISIONS_PREFIX, type SafetyDecision } from "@/lib/safety-consent";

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

async function setup() {
  const user = userEvent.setup();
  render(
    <StrideProvider>
      <SafetyStatusChip />
      <RedFlagNotice />
      <SafetyProposalCard />
      <CheckinCard />
    </StrideProvider>,
  );
  await screen.findByText("Com et trobes avui?");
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

  it("pain → a proposal; the plan is NOT changed until the user accepts", async () => {
    const user = await setup();
    const runsBefore = futureSessions(["run"]).length;
    expect(runsBefore).toBeGreaterThan(0);
    await report(user, /Tinc dolor o una molèstia/);
    const card = await screen.findByTestId("safety-proposal");
    expect(within(card).getByText(/Et proposem/)).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Mantén el pla" })).toBeInTheDocument();
    expect(futureSessions(["run"]).length).toBe(runsBefore);

    await user.click(within(card).getByRole("button", { name: "Accepta el canvi" }));
    await waitFor(() => expect(screen.queryByTestId("safety-proposal")).not.toBeInTheDocument());
    expect(futureSessions(["run"])).toEqual([]);
    expect(decisions().at(-1)?.decision).toBe("accepted");
    expect(await screen.findByTestId("safety-chip")).toHaveTextContent("Pla adaptat");
  });

  it("pain → 'Mantén el pla' keeps the sessions and records the choice", async () => {
    const user = await setup();
    const runsBefore = futureSessions(["run"]).length;
    await report(user, /Tinc dolor o una molèstia/);
    const card = await screen.findByTestId("safety-proposal");
    await user.click(within(card).getByRole("button", { name: "Mantén el pla" }));
    await waitFor(() => expect(screen.queryByTestId("safety-proposal")).not.toBeInTheDocument());
    expect(futureSessions(["run"]).length).toBe(runsBefore);
    expect(decisions().at(-1)?.decision).toBe("kept");
    expect(decisions().at(-1)?.cause).toBe("pain");
  });

  it("illness accepted → hold, with a symptom-free attestation in the status sheet", async () => {
    const user = await setup();
    await report(user, /Estic malalt\/a/, "Febre");
    const card = await screen.findByTestId("safety-proposal");
    await user.click(within(card).getByRole("button", { name: "Accepta el canvi" }));
    const chip = await screen.findByTestId("safety-chip");
    expect(chip).toHaveTextContent("Aturat");
    expect(futureSessions(["run", "strength"])).toEqual([]);
    await user.click(chip);
    expect(await screen.findByRole("button", { name: /sense símptomes/ })).toBeInTheDocument();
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
