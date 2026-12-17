import { describe, expect, it } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Toaster } from "sonner";
import { StrideProvider, useStride } from "./stride-provider";
import { PainFollowUpCard, PainHistory } from "./pain";
import { ProtectionNotice, SafetyProposalCard } from "./safety-banner";
import { EffortButton } from "./effort-sheet";
import { DEMO_KEY, DemoRepository } from "@/lib/repo/demo";
import { seedDemo, type DemoDB } from "@/lib/demo/seed";
import { browserStore } from "@/lib/repo/storage";
import { addDays, dateInTz } from "@/lib/time";
import type { CheckIn, PainDetails } from "@/lib/types";
import { t } from "@/i18n";

/* Synthetic data only. */
const TODAY = dateInTz(new Date());
const stored = () => JSON.parse(localStorage.getItem(DEMO_KEY) ?? "null") as DemoDB;
const report = (daysAgo: number, painDetails: PainDetails | null, painNote: string | null = null, more: Partial<CheckIn> = {}): CheckIn => ({
  id: `p${daysAgo}${painNote ?? ""}`, date: addDays(TODAY, -daysAgo), kind: "post", feeling: null, reasons: [], pain: true, painNote, painDetails, rpe: null, activityId: null, createdAt: "", ...more,
});

function Plan() {
  const { data } = useStride();
  return <output data-testid="runs">{data ? data.plan?.items.filter((i) => i.date > data.today && i.type !== "gym" && i.type !== "rest" && !i.blockedBySafety).length : ""}</output>;
}
async function setup(checkins: CheckIn[]) {
  const db = seedDemo(TODAY);
  localStorage.setItem(DEMO_KEY, JSON.stringify({ ...db, checkins }));
  const user = userEvent.setup();
  const view = render(<StrideProvider><PainFollowUpCard /><ProtectionNotice /><SafetyProposalCard /><Plan /></StrideProvider>);
  await waitFor(() => expect(screen.getByTestId("runs")).not.toBeEmptyDOMElement());
  return { user, view, runs: screen.getByTestId("runs").textContent };
}
const tap = (user: ReturnType<typeof userEvent.setup>, name: string | RegExp) => user.click(screen.getByRole("button", { name }));
const answers = () => stored().checkins.filter((c) => c.painDetails?.followUp);

describe("daily pain question", () => {
  it("a past report without a level pauses running, closes with ONE answer and brings the same sessions back", async () => {
    const { user, runs } = await setup([report(3, null)]);
    expect(runs).toBe("0");
    expect((await screen.findByTestId("protection-notice")).textContent!.toLowerCase()).toContain(t.pain.why.unknown.toLowerCase());
    const sessions = (n: number) => stored().planVersions.at(n)!.items.filter((i) => i.date > TODAY && i.kind === "run").map((i) => [i.id, i.title, i.targetDistanceM]);
    await tap(user, t.pain.gone);
    await waitFor(() => expect(screen.queryByTestId("protection-notice")).toBeNull());
    expect(screen.queryByTestId("pain-follow-up")).toBeNull();
    expect(Number(screen.getByTestId("runs").textContent)).toBeGreaterThan(0);
    expect(sessions(-1)).toEqual(sessions(0));
    expect(answers()).toMatchObject([{ date: TODAY, pain: false, painDetails: { gone: true } }]);
  });

  it("saying that it was mild brings easy running back, and the question stays", async () => {
    const { user } = await setup([report(3, null, "genoll")]);
    await screen.findByTestId("protection-notice");
    await tap(user, t.pain.addLevel);
    await tap(user, "Dolor 2");
    await waitFor(() => expect(screen.getByTestId("protection-notice")).toHaveTextContent(t.protection.title.mild));
    expect(Number(screen.getByTestId("runs").textContent)).toBeGreaterThan(0);
    expect(stored().checkins[0].painDetails?.severity).toBe(2);
    expect(screen.getByText(t.pain.titleAt("genoll"))).toBeInTheDocument();
  });

  it("mild: no proposal; the same as yesterday is two taps, and it is asked once a day", async () => {
    const { user } = await setup([report(1, { severity: 2, altersGait: false })]);
    expect(screen.queryByTestId("safety-proposal")).toBeNull();
    await tap(user, t.pain.trend.same);
    expect(screen.getByRole("button", { name: "Dolor 2" })).toHaveAttribute("aria-pressed", "true");
    await tap(user, "Desar");
    await waitFor(() => expect(screen.queryByTestId("pain-follow-up")).toBeNull());
    expect(answers()).toMatchObject([{ date: TODAY, pain: true, painDetails: { severity: 2, followUp: true } }]);
    expect(screen.queryByTestId("safety-proposal")).toBeNull();
  });

  it("worse: above the limit running stops, and it says why with the level", async () => {
    const { user } = await setup([report(1, { severity: 2 })]);
    await tap(user, t.pain.trend.worse);
    await tap(user, "Dolor 6");
    expect(screen.getByText(t.pain.word.moderate)).toBeInTheDocument();
    await tap(user, "Desar");
    await waitFor(() => expect(screen.getByTestId("protection-notice")).toHaveTextContent(/dolor de 6 sobre 10/));
    expect(screen.getByTestId("runs")).toHaveTextContent("0");
    expect(answers()[0].painDetails).toMatchObject({ severity: 6, worsening: true });
  });

  it("a remaining pain without a level says that the careful rule applies", async () => {
    const { user } = await setup([report(1, { severity: 2 })]);
    await tap(user, t.pain.trend.better);
    expect(screen.getByTestId("pain-no-level")).toHaveTextContent(t.pain.noLevel);
    await tap(user, "Dolor 1");
    expect(screen.queryByTestId("pain-no-level")).toBeNull();
  });

  it("a strong one needs the walking answer, and then comes back step by step", async () => {
    const { user } = await setup([report(3, { severity: 6 })]);
    await tap(user, t.pain.gone);
    expect(screen.getByText(t.pain.walking)).toBeInTheDocument();
    expect(answers()).toEqual([]);
    await tap(user, t.pain.yes);
    await waitFor(() => expect(answers()).toMatchObject([{ walkingPainFree: true, painDetails: { gone: true } }]));
    await waitFor(() => expect(screen.getByTestId("protection-notice")).toHaveTextContent(t.protection.title.return));
    expect(Number(screen.getByTestId("runs").textContent)).toBeGreaterThan(0);
  });

  it("before 48 hours a strong one is not closed by the answer", async () => {
    const { user } = await setup([report(1, { severity: 6 })]);
    await tap(user, t.pain.gone);
    await tap(user, t.pain.yes);
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0].walkingPainFree).toBeFalsy();
    expect(screen.getByTestId("protection-notice")).toHaveTextContent(/dolor de 6 sobre 10/);
    expect(screen.getByTestId("runs")).toHaveTextContent("0");
  });

  it("yesterday's report without a level: the level decides", async () => {
    const { user } = await setup([report(1, null)]);
    await tap(user, t.pain.gone);
    await tap(user, "Dolor 3");
    await waitFor(() => expect(answers()).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId("safety-proposal")).toBeNull());
  });

  it("can be skipped for today, also after reopening the app", async () => {
    const { user, view } = await setup([report(1, { severity: 2 })]);
    await tap(user, "Ara no");
    expect(screen.queryByTestId("pain-follow-up")).toBeNull();
    view.unmount();
    render(<StrideProvider><PainFollowUpCard /><Plan /></StrideProvider>);
    await waitFor(() => expect(screen.getByTestId("runs")).not.toBeEmptyDOMElement());
    expect(screen.queryByTestId("pain-follow-up")).toBeNull();
    expect(answers()).toEqual([]);
  });

  it("unanswered for a week: one quiet line stays while something waits for the answer", async () => {
    const first = await setup([report(7, { severity: 2 })]);
    expect(screen.getByTestId("pain-quiet")).toHaveTextContent(/sessions fortes esperen/);
    first.view.unmount();
    const { user } = await setup([report(7, { severity: 6 })]);
    expect(within(screen.getByTestId("pain-quiet")).getByText(/en pausa/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: t.pain.gone })).toBeNull();
    await tap(user, t.pain.answer);
    expect(screen.getByRole("button", { name: t.pain.gone })).toBeInTheDocument();
  });

  it("a mild pain that got worse keeps its line while it holds the hard sessions back", async () => {
    await setup([report(20, { severity: 2 }, "genoll"), report(19, { severity: 3, worsening: true }, "genoll")]);
    const line = screen.getByTestId("pain-quiet");
    expect(line).toHaveTextContent(/sessions fortes/);
    expect(line).not.toHaveTextContent(/cursa en pausa/);
  });

  it("two sites are two rows of the same card", async () => {
    const { user } = await setup([report(2, { severity: 2 }, "genoll"), report(1, { severity: 3 }, "turmell")]);
    expect(screen.getAllByRole("button", { name: t.pain.gone })).toHaveLength(2);
    await user.click(screen.getAllByRole("button", { name: t.pain.gone })[0]);
    await waitFor(() => expect(screen.getAllByRole("button", { name: t.pain.gone })).toHaveLength(1));
    expect(screen.getByText(t.pain.titleAt("turmell"))).toBeInTheDocument();
  });

  it("later runs without pain are mentioned but close nothing", async () => {
    await setup([report(8, { severity: 6 }), report(5, { severity: 6, followUp: true })]);
    expect(screen.getByTestId("pain-follow-up")).toHaveTextContent(/sense anotar dolor/);
    expect(screen.getByTestId("protection-notice")).toBeInTheDocument();
  });

  it("the notice put away does not come back with the same answer the next day, and running stays paused", async () => {
    const { user } = await setup([report(1, { severity: 5 })]);
    expect(screen.queryByRole("button", { name: "Mantén el pla" })).toBeNull();
    await tap(user, "Entesos");
    await waitFor(() => expect(screen.queryByTestId("protection-notice")).toBeNull());
    await tap(user, t.pain.trend.same);
    await tap(user, "Desar");
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(screen.queryByTestId("protection-notice")).toBeNull();
    expect(screen.getByTestId("runs")).toHaveTextContent("0");
  });
});

describe("pain in the effort sheet", () => {
  function First() {
    const { data } = useStride();
    const run = data?.activities.filter((a) => a.sport === "run").sort((a, b) => b.startLocal.localeCompare(a.startLocal))[0];
    return run && data ? <EffortButton activity={run} data={data} /> : null;
  }
  it("a strong one that is gone stays on its day, and the usual re-check follows", async () => {
    const db = seedDemo(TODAY);
    localStorage.setItem(DEMO_KEY, JSON.stringify({ ...db, checkins: [] }));
    const user = userEvent.setup();
    render(<StrideProvider><First /></StrideProvider>);
    await user.click(await screen.findByTestId("effort-button"));
    await user.click(await screen.findByRole("radio", { name: /Test al màxim/ }));
    await user.click(screen.getByRole("switch", { name: /Vaig parar/ }));
    await user.click(await screen.findByRole("switch", { name: /Per dolor/ }));
    await tap(user, "Dolor 7");
    await user.click(screen.getByRole("radio", { name: "No, ja ha passat" }));
    await tap(user, "Desar");
    await waitFor(() => expect(stored().checkins).toHaveLength(2));
    expect(stored().checkins.find((c) => c.pain)).toMatchObject({ kind: "post", painDetails: { severity: 7 } });
    expect(stored().checkins.find((c) => !c.pain)).toMatchObject({ date: TODAY, painDetails: { gone: true } });
    expect((await new DemoRepository(browserStore()).listCheckins()).length).toBe(2);
  });
});

describe("a past discomfort left out of the plan", () => {
  const over = (daysAgo: number, painNote = "genoll", more: Partial<CheckIn> = {}): CheckIn => report(daysAgo, { gone: true, followUp: true }, painNote, { id: `g${daysAgo}`, kind: "pre", pain: false, ...more });
  /** A season still being built, where a past pain holds the distances back. */
  const runner = (checkins: CheckIn[]) => {
    const db = seedDemo(TODAY);
    return JSON.stringify({ ...db, checkins, race: { ...db.race, startLocal: `${addDays(TODAY, 150)}T09:00` }, planVersions: [] });
  };
  async function history(checkins: CheckIn[]) {
    localStorage.setItem(DEMO_KEY, runner(checkins));
    const user = userEvent.setup();
    render(<StrideProvider><PainHistory /><ProtectionNotice /><Plan /><Toaster /></StrideProvider>);
    await waitFor(() => expect(stored().planVersions.length).toBeGreaterThan(0));
    return { user, box: within(await screen.findByTestId("pain-history")) };
  }
  const aside = /No la tinguis en compte/;
  const planned = () => stored().planVersions.at(-1)!.items.filter((i) => i.date >= TODAY).map((i) => [i.date, i.title, i.targetDistanceM]);

  it("asks for a missing level first, then one tap; the report stays and it can be undone", async () => {
    const { user, box } = await history([report(4, null, "genoll"), over(2)]);
    expect(box.queryByRole("button", { name: aside })).toBeNull();
    await user.click(box.getByRole("button", { name: /quin nivell tenia/ }));
    await user.click(box.getByRole("button", { name: "Dolor 2" }));
    await user.click(await box.findByRole("button", { name: aside }));
    await box.findByText(/el pla no la té en compte/);
    expect(stored().checkins[0]).toMatchObject({ pain: true, painDetails: { severity: 2 } });
    expect(stored().checkins.at(-1)).toMatchObject({ date: TODAY, pain: false, painNote: "genoll", painDetails: { setAside: true } });
    const without = planned();
    await user.click(box.getByRole("button", { name: /Torna-la a tenir en compte/ }));
    await box.findByRole("button", { name: aside });
    await user.click(box.getByRole("button", { name: aside }));
    await box.findByText(/el pla no la té en compte/);
    expect(planned()).toEqual(without);
  });
  const versions = () => stored().planVersions;
  /** The sessions ahead and the outline up to the race. */
  const distances = () => {
    const core = versions().at(-1)!.core!;
    return JSON.parse(JSON.stringify([core.items.filter((i) => i.date > TODAY).map((i) => [i.date, i.title, i.distanceM, i.run ?? null]), core.summary]));
  };
  /** The same runner, who never reported anything. */
  async function unhurt() {
    localStorage.setItem(DEMO_KEY, runner([]));
    const v = render(<StrideProvider><Plan /></StrideProvider>);
    await waitFor(() => expect(screen.getByTestId("runs")).not.toBeEmptyDOMElement());
    const d = distances();
    v.unmount();
    return d;
  }

  it("a missing level that was 0: the plan is made again at once, and it says why", async () => {
    const free = await unhurt();
    const { user, box } = await history([report(4, null, "genoll"), over(2)]);
    expect(distances()).not.toEqual(free);
    const before = versions().length;
    await user.click(box.getByRole("button", { name: /quin nivell tenia/ }));
    await user.click(box.getByRole("button", { name: "Dolor 0" }));
    await waitFor(() => expect(screen.queryByTestId("pain-history")).toBeNull());
    expect((await screen.findAllByText(t.pain.history.levelSaved.none)).length).toBeGreaterThan(0);
    expect(distances()).toEqual(free);
    expect(versions()).toHaveLength(before + 1);
  });

  it("1 to 3: setting it aside is offered next", async () => {
    const { user, box } = await history([report(4, null, "genoll"), over(2)]);
    await user.click(box.getByRole("button", { name: /quin nivell tenia/ }));
    await user.click(box.getByRole("button", { name: "Dolor 2" }));
    expect((await screen.findAllByText(t.pain.history.levelSaved.mild)).length).toBeGreaterThan(0);
    expect(box.getByRole("button", { name: aside })).toBeInTheDocument();
  });

  it("4 or more is protected at once and cannot be set aside", async () => {
    const { user, box } = await history([report(4, null, "genoll"), over(2)]);
    expect(screen.queryByTestId("protection-notice")).toBeNull();
    await user.click(box.getByRole("button", { name: /quin nivell tenia/ }));
    await user.click(box.getByRole("button", { name: "Dolor 6" }));
    await screen.findByTestId("protection-notice");
    expect((await screen.findAllByText(t.pain.history.levelSaved.kept)).length).toBeGreaterThan(0);
    expect(versions().at(-1)!.safetyKey).not.toBe("ok");
    expect(screen.getByTestId("protection-notice")).toBeInTheDocument();
    expect(box.queryByRole("button", { name: aside })).toBeNull();
  });

  it("a plan left braked by a level given before corrects itself once, and stays undone if undone", async () => {
    const free = await unhurt();
    const { box } = await history([report(4, null, "genoll"), over(2)]);
    expect(box).toBeTruthy();
    cleanup();
    // As the app left it: the level is 0 and the plan does not know.
    const db = stored();
    db.checkins[0].painDetails = { severity: 0 };
    for (const v of db.planVersions) delete (v.core as { painBasis?: unknown }).painBasis;
    localStorage.setItem(DEMO_KEY, JSON.stringify(db));
    const open = async () => {
      const v = render(<StrideProvider><Plan /></StrideProvider>);
      await waitFor(() => expect(screen.getByTestId("runs")).not.toBeEmptyDOMElement());
      v.unmount();
    };
    const n = db.planVersions.length;
    await open();
    expect(distances()).toEqual(free);
    expect(versions()).toHaveLength(n + 1);
    await open();
    await open();
    expect(versions()).toHaveLength(n + 1);
    await new DemoRepository(browserStore()).undoPlanVersion(TODAY);
    const undone = versions().length;
    await open();
    expect(versions()).toHaveLength(undone);
  });

  it("a plan made without any pain is never made again for it", async () => {
    await unhurt();
    const n = versions().length;
    render(<StrideProvider><Plan /></StrideProvider>);
    await waitFor(() => expect(screen.getByTestId("runs")).not.toBeEmptyDOMElement());
    expect(versions()).toHaveLength(n);
  });

  it.each([
    ["open", [report(4, { severity: 2 }, "genoll")]],
    ["strong", [report(9, { severity: 6 }, "genoll"), over(5, "genoll", { walkingPainFree: true })]],
    ["with a limp", [report(9, { severity: 2, altersGait: true }, "genoll"), over(5, "genoll", { walkingPainFree: true })]],
  ])("%s: not offered, and a mark stored by hand does nothing", async (_, list) => {
    const { box } = await history([...list, report(0, { setAside: true }, "genoll", { pain: false, kind: "pre" })]);
    expect(box.queryByRole("button", { name: aside })).toBeNull();
    expect(box.queryByText(/el pla no la té en compte/)).toBeNull();
  });
});
