import { describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrideProvider } from "./stride-provider";
import { SafetyBanner } from "./safety-banner";
import { CheckinCard } from "./checkin-card";
import { DEMO_KEY } from "@/lib/repo/demo";
import type { DemoDB } from "@/lib/demo/seed";

const stored = () => JSON.parse(localStorage.getItem(DEMO_KEY) ?? "null") as DemoDB;

async function setup() {
  const user = userEvent.setup();
  render(
    <StrideProvider>
      <SafetyBanner />
      <CheckinCard />
    </StrideProvider>,
  );
  await screen.findByText("Com et trobes avui?");
  return user;
}

describe("SafetyBanner (core evaluateRecovery)", () => {
  it("is hidden when there is no restriction", async () => {
    await setup();
    expect(screen.queryByTestId("safety-hold")).not.toBeInTheDocument();
    expect(screen.queryByTestId("safety-caution")).not.toBeInTheDocument();
  });

  it("red flag → hold with stop, professional evaluation, 112 and a clearance attestation", async () => {
    const user = await setup();
    await user.click(screen.getByRole("button", { name: "Símptomes d'alerta" }));
    await user.click(await screen.findByRole("button", { name: "Dolor al pit" }));
    const hold = await screen.findByTestId("safety-hold");
    expect(within(hold).getByText("Entrenament aturat per seguretat")).toBeInTheDocument();
    expect(within(hold).getByText("Busca una valoració d'un professional sanitari.")).toBeInTheDocument();
    expect(within(hold).getByTestId("emergency-112")).toHaveAttribute("href", "tel:112");
    // the active plan is suspended
    const plan = stored().planVersions.filter((v) => v.revertedAt == null).at(-1)!;
    expect(plan.items.filter((i) => i.date >= plan.core!.startDate && (i.kind === "run" || i.kind === "strength"))).toEqual([]);
    // attestation clears it
    await user.click(within(hold).getByRole("button", { name: /m'ha donat l'alta/ }));
    await user.click(await screen.findByRole("button", { name: "Confirmar" }));
    await waitFor(() => expect(screen.queryByTestId("safety-hold")).not.toBeInTheDocument());
    expect(stored().checkins.some((c) => c.medicalClearance)).toBe(true);
  });

  it("illness → hold with a symptom-free attestation button", async () => {
    const user = await setup();
    await user.click(screen.getByRole("button", { name: "Malalt/a" }));
    await user.click(await screen.findByRole("button", { name: "Febre" }));
    const hold = await screen.findByTestId("safety-hold");
    expect(within(hold).getByText("Exercici en pausa per malaltia")).toBeInTheDocument();
    expect(within(hold).getByRole("button", { name: /sense símptomes/ })).toBeInTheDocument();
  });

  it("pain → running suspended (caution) with a walking re-check", async () => {
    const user = await setup();
    await user.click(screen.getByRole("button", { name: "Dolor" }));
    const caution = await screen.findByTestId("safety-caution");
    expect(within(caution).getByText("Córrer en pausa per dolor")).toBeInTheDocument();
    expect(within(caution).getByRole("button", { name: /Camino sense dolor/ })).toBeInTheDocument();
  });
});
