import { describe, expect, it, vi } from "vitest";
import { isKeyRun } from "@stride/core";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrideProvider } from "./stride-provider";
import { CheckinCard, PostWorkoutCard } from "./checkin-card";
import { DEMO_KEY, DemoRepository } from "@/lib/repo/demo";
import { browserStore } from "@/lib/repo/storage";
import { dateInTz } from "@/lib/time";
import type { DemoDB } from "@/lib/demo/seed";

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

describe("PostWorkoutCard", () => {
  it("asks how the workout felt, why, and the effort; stores it against the activity", async () => {
    const user = userEvent.setup();
    const repo = new DemoRepository(browserStore());
    const today = dateInTz(new Date());
    const res = await repo.addActivity(
      { startLocal: `${today}T06:15`, distanceM: 5000, movingTimeSec: 1500, avgHr: null, rpeMin: null, rpeMax: null, notes: null },
      { allowDuplicate: true },
    );
    render(
      <StrideProvider repository={repo}>
        <PostWorkoutCard />
      </StrideProvider>,
    );
    await screen.findByText("Com t'has trobat entrenant?");
    await user.click(screen.getByRole("button", { name: "Entrenant: Malament" }));
    await user.click(await screen.findByRole("button", { name: "Cames carregades" }));
    await waitFor(() => expect(stored().checkins.at(-1)?.reasons).toEqual(["legs"]));
    await user.click(screen.getByRole("button", { name: "RPE 8" }));
    await waitFor(() => expect(stored().checkins.at(-1)?.rpe).toBe(8));
    expect(stored().checkins.at(-1)).toMatchObject({ kind: "post", date: today, feeling: 2, activityId: res.status === "saved" ? res.activity.id : "" });
  });

  it("asks 'test or race?' only after an effort of 9 or 10, and stores the answer", async () => {
    const user = userEvent.setup();
    const repo = new DemoRepository(browserStore());
    const today = dateInTz(new Date());
    const add = async (time: string) => {
      const res = await repo.addActivity({ startLocal: `${today}T${time}`, distanceM: 5000, movingTimeSec: 1500, avgHr: null, rpeMin: null, rpeMax: null, notes: null }, { allowDuplicate: true });
      return res.status === "saved" ? res.activity.id : "";
    };
    const hard = await add("23:58");
    render(<StrideProvider repository={repo}><PostWorkoutCard /></StrideProvider>);
    await user.click(await screen.findByRole("button", { name: "Entrenant: Bé" }));
    expect(screen.queryByText("Era un test o una cursa?")).toBeNull();
    await user.click(await screen.findByRole("button", { name: "RPE 10" }));
    await user.click(await screen.findByRole("button", { name: "Era un test" }));
    await waitFor(() => expect(stored().activities.find((a) => a.id === hard)?.effort).toBe("test"));
    await waitFor(() => expect(screen.queryByText("Era un test o una cursa?")).toBeNull());
  });

  it("does not ask after a lower effort, and 'hard training' marks nothing", async () => {
    const user = userEvent.setup();
    const repo = new DemoRepository(browserStore());
    const today = dateInTz(new Date());
    for (const time of ["23:57", "23:58"]) {
      await repo.addActivity({ startLocal: `${today}T${time}`, distanceM: 5000, movingTimeSec: 1500, avgHr: null, rpeMin: null, rpeMax: null, notes: null }, { allowDuplicate: true });
    }
    render(<StrideProvider repository={repo}><PostWorkoutCard /></StrideProvider>);
    await user.click(await screen.findByRole("button", { name: "Entrenant: Bé" }));
    await user.click(await screen.findByRole("button", { name: "RPE 8" }));
    await user.click(await screen.findByRole("button", { name: "Entrenant: Bé" })); // straight to the next activity
    expect(screen.queryByText("Era un test o una cursa?")).toBeNull();
    await user.click(await screen.findByRole("button", { name: "RPE 9" }));
    await user.click(await screen.findByRole("button", { name: "Era un entreno dur" }));
    await waitFor(() => expect(screen.queryByText("Era un test o una cursa?")).toBeNull());
    expect(stored().activities.filter((a) => a.startLocal.startsWith(`${today}T23:5`)).every((a) => a.effort == null)).toBe(true);
  });

  it("after a key session it asks for the effort of the blocks, apart from the whole run, and it can be skipped", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const repo = new DemoRepository(browserStore());
      const first = render(<StrideProvider repository={repo}><PostWorkoutCard /></StrideProvider>);
      await waitFor(() => expect(stored()?.planVersions.at(-1)?.core).toBeTruthy());
      const today = dateInTz(new Date());
      const key = stored().planVersions.at(-1)!.core!.items.find((i) => i.date > today && isKeyRun(i) && i.sessionType !== "test")!;
      first.unmount();
      vi.setSystemTime(new Date(`${key.date}T20:00:00Z`));
      const user = userEvent.setup();
      await repo.addActivity({ startLocal: `${key.date}T18:00`, distanceM: key.distanceM!, movingTimeSec: key.durationMin * 60, avgHr: null, rpeMin: null, rpeMax: null, notes: null }, { allowDuplicate: true });
      render(<StrideProvider repository={repo}><PostWorkoutCard /></StrideProvider>);
      await user.click(await screen.findByRole("button", { name: "Entrenant: Bé" }));
      await user.click(await screen.findByRole("button", { name: "RPE 4" }));
      await screen.findByTestId("block-effort");
      expect(stored().checkins.at(-1)).toMatchObject({ rpe: 4, pain: false });
      await user.click(screen.getByRole("button", { name: "RPE 7" }));
      await waitFor(() => expect(stored().checkins.at(-1)).toMatchObject({ rpe: 4, pain: false, painDetails: { blockEffort: 7 } }));
      await waitFor(() => expect(screen.queryByTestId("block-effort")).toBeNull());
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the reasons reachable after a low feeling when the effort is already known", async () => {
    const user = userEvent.setup();
    const repo = new DemoRepository(browserStore());
    const today = dateInTz(new Date());
    await repo.addActivity({ startLocal: `${today}T23:59`, sport: "other", distanceM: 4000, movingTimeSec: 3600, avgHr: null, rpeMin: 5, rpeMax: null, notes: null }, { allowDuplicate: true });
    render(
      <StrideProvider repository={repo}>
        <PostWorkoutCard />
      </StrideProvider>,
    );
    await user.click(await screen.findByRole("button", { name: "Entrenant: Molt malament" }));
    await user.click(await screen.findByRole("button", { name: "Dolor o molèstia" }));
    await waitFor(() => expect(stored().checkins.at(-1)).toMatchObject({ kind: "post", feeling: 1, pain: true }));
    await user.click(screen.getByRole("button", { name: "Fet" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Dolor o molèstia" })).toBeNull());
  });
});
