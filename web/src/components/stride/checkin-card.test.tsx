import { describe, expect, it } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrideProvider } from "./stride-provider";
import { CheckinCard, pendingRpeActivity } from "./checkin-card";
import { DEMO_KEY } from "@/lib/repo/demo";
import type { DemoDB } from "@/lib/demo/seed";
import type { Activity } from "@/lib/types";

function stored(): DemoDB {
  return JSON.parse(localStorage.getItem(DEMO_KEY) ?? "null") as DemoDB;
}

async function setup() {
  const user = userEvent.setup();
  render(
    <StrideProvider>
      <CheckinCard />
    </StrideProvider>,
  );
  await screen.findByText("Com et trobes avui?");
  return user;
}

/** "Alguna cosa no va bé?" opens the issues sheet. */
async function openIssues(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getAllByRole("button", { name: /Alguna cosa no va bé/ })[0]);
  await screen.findByText("Ho fem servir per adaptar el pla i aturar-lo si cal. No és un diagnòstic.");
}

describe("CheckinCard", () => {
  it("saves a feeling with ONE tap", async () => {
    const user = await setup();
    const before = stored().checkins.length;
    await user.click(screen.getByRole("button", { name: "Bé" }));
    await waitFor(() => expect(stored().checkins.length).toBe(before + 1));
    expect(stored().checkins.at(-1)?.feeling).toBe(4);
  });

  it("for a low feeling, a SECOND tap adds an optional reason", async () => {
    const user = await setup();
    await user.click(screen.getByRole("button", { name: "Malament" }));
    expect(screen.queryByRole("button", { name: /calor/i })).toBeNull();
    const chip = await screen.findByRole("button", { name: "Cames carregades" });
    await user.click(chip);
    await waitFor(() => expect(stored().checkins.at(-1)?.reasons).toEqual(["legs"]));
    expect(stored().checkins.at(-1)?.feeling).toBe(2);
  });

  it("'Alguna cosa no va bé?' is always visible, also after the check-in (compact chip)", async () => {
    const user = await setup();
    expect(screen.getByRole("button", { name: /Alguna cosa no va bé/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Bé" }));
    const chip = await screen.findByTestId("checkin-chip");
    expect(chip).toHaveTextContent("Check-in d'avui: et trobes bé");
    expect(screen.queryByText("Com et trobes avui?")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Alguna cosa no va bé/ })).toBeInTheDocument();
  });

  it("pain saves in TWO taps (entry point + 'Tinc dolor o una molèstia')", async () => {
    const user = await setup();
    await openIssues(user);
    await user.click(screen.getByRole("button", { name: /Tinc dolor o una molèstia/ }));
    await waitFor(() => expect(stored().checkins.at(-1)?.pain).toBe(true));
  });

  it("illness: 'Estic malalt/a' + a symptom saves it", async () => {
    const user = await setup();
    await openIssues(user);
    await user.click(screen.getByRole("button", { name: /Estic malalt\/a/ }));
    await user.click(await screen.findByRole("button", { name: "Febre" }));
    await waitFor(() => expect(stored().checkins.at(-1)?.illness).toEqual(["fever"]));
  });

  it("after pain, an optional intensity can be added", async () => {
    const user = await setup();
    await openIssues(user);
    await user.click(screen.getByRole("button", { name: /Tinc dolor o una molèstia/ }));
    await user.click(await screen.findByRole("button", { name: "Dolor 6" }));
    await waitFor(() => expect(stored().checkins.at(-1)?.painDetails?.severity).toBe(6));
  });

  it("red-flag symptoms sit behind 'Símptomes d'alerta'", async () => {
    const user = await setup();
    expect(screen.queryByRole("button", { name: "Dolor al pit" })).not.toBeInTheDocument();
    await openIssues(user);
    await user.click(screen.getByRole("button", { name: "Símptomes d'alerta" }));
    await user.click(await screen.findByRole("button", { name: "Dolor al pit" }));
    await waitFor(() => expect(stored().checkins.at(-1)?.symptoms).toEqual(["chest_pain"]));
  });

  it("is skippable", async () => {
    const user = await setup();
    await user.click(screen.getByRole("button", { name: "Ara no" }));
    expect(screen.queryByText("Com et trobes avui?")).not.toBeInTheDocument();
    // the safety entry point stays reachable
    expect(screen.getByRole("button", { name: /Alguna cosa no va bé/ })).toBeInTheDocument();
  });
});

describe("pendingRpeActivity", () => {
  const act = (id: string, date: string, rpe: number | null): Activity => ({
    id, provenance: "manual", externalId: null, startLocal: `${date}T18:00`, distanceM: 8000, movingTimeSec: 2800,
    elapsedTimeSec: null, avgHr: null, rpeMin: rpe, rpeMax: null, notes: null, sport: "run", createdAt: "",
  });
  it("asks only for recent, unrated activities", () => {
    expect(pendingRpeActivity([act("a", "2027-01-12", null)], [], "2027-01-13")?.id).toBe("a");
    expect(pendingRpeActivity([act("a", "2027-01-10", null)], [], "2027-01-13")).toBeNull();
    expect(pendingRpeActivity([act("a", "2027-01-13", 5)], [], "2027-01-13")).toBeNull();
  });
});
