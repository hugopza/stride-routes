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
    const chip = await screen.findByRole("button", { name: "Cames" });
    await user.click(chip);
    await waitFor(() => expect(stored().checkins.at(-1)?.reasons).toEqual(["legs"]));
    expect(stored().checkins.at(-1)?.feeling).toBe(2);
  });

  it("'Dolor' is always visible and saves with one tap", async () => {
    const user = await setup();
    await user.click(screen.getByRole("button", { name: "Dolor" }));
    await waitFor(() => expect(stored().checkins.at(-1)?.pain).toBe(true));
  });

  it("is skippable", async () => {
    const user = await setup();
    await user.click(screen.getByRole("button", { name: "Ara no" }));
    expect(screen.queryByText("Com et trobes avui?")).not.toBeInTheDocument();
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
