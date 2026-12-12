import { describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrideProvider, useStride } from "./stride-provider";
import { PainFollowUpCard } from "./pain";
import { SafetyProposalCard } from "./safety-banner";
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
  return <output data-testid="runs">{data ? data.plan?.items.filter((i) => i.date > data.today && i.type !== "gym" && i.type !== "rest").length : ""}</output>;
}
async function setup(checkins: CheckIn[]) {
  const db = seedDemo(TODAY);
  localStorage.setItem(DEMO_KEY, JSON.stringify({ ...db, checkins }));
  const user = userEvent.setup();
  const view = render(<StrideProvider><PainFollowUpCard /><SafetyProposalCard /><Plan /></StrideProvider>);
  await waitFor(() => expect(screen.getByTestId("runs")).not.toBeEmptyDOMElement());
  return { user, view, runs: screen.getByTestId("runs").textContent };
}
const tap = (user: ReturnType<typeof userEvent.setup>, name: string | RegExp) => user.click(screen.getByRole("button", { name }));
const answers = () => stored().checkins.filter((c) => c.painDetails?.followUp);

describe("daily pain question", () => {
  it("a past report without a level closes with ONE answer, withdraws the proposal and leaves the plan alone", async () => {
    const { user, runs } = await setup([report(3, null)]);
    const proposal = await screen.findByTestId("safety-proposal");
    expect(proposal).toHaveTextContent(t.pain.why.unknown);
    const plan = JSON.stringify(stored().planVersions.map((v) => v.id));
    await tap(user, t.pain.gone);
    await waitFor(() => expect(screen.queryByTestId("safety-proposal")).toBeNull());
    expect(screen.queryByTestId("pain-follow-up")).toBeNull();
    expect(screen.getByTestId("runs").textContent).toBe(runs);
    expect(JSON.stringify(stored().planVersions.map((v) => v.id))).toBe(plan);
    expect(answers()).toMatchObject([{ date: TODAY, pain: false, painDetails: { gone: true } }]);
  });

  it("saying that it was mild also withdraws the proposal, and the question stays", async () => {
    const { user } = await setup([report(3, null, "genoll")]);
    await screen.findByTestId("safety-proposal");
    await tap(user, t.pain.addLevel);
    await tap(user, "Dolor 2");
    await waitFor(() => expect(screen.queryByTestId("safety-proposal")).toBeNull());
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

  it("worse: above the limit it proposes to stop, and says why with the level", async () => {
    const { user } = await setup([report(1, { severity: 2 })]);
    await tap(user, t.pain.trend.worse);
    await tap(user, "Dolor 6");
    expect(screen.getByText(t.pain.word.moderate)).toBeInTheDocument();
    await tap(user, "Desar");
    expect(await screen.findByTestId("safety-proposal")).toHaveTextContent(t.pain.why.level(6, 4));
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
    await waitFor(() => expect(screen.getByTestId("safety-proposal")).toHaveTextContent(t.pain.why.comeback));
  });

  it("before 48 hours a strong one is not closed by the answer", async () => {
    const { user } = await setup([report(1, { severity: 6 })]);
    await tap(user, t.pain.gone);
    await tap(user, t.pain.yes);
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(answers()[0].walkingPainFree).toBeFalsy();
    expect(screen.getByTestId("safety-proposal")).toHaveTextContent(t.pain.why.level(6, 4));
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

  it("unanswered for a week: a mild one is not asked again; a hold stays visible in one line", async () => {
    const first = await setup([report(7, { severity: 2 })]);
    expect(screen.queryByTestId("pain-follow-up")).toBeNull();
    first.view.unmount();
    const { user } = await setup([report(7, { severity: 6 })]);
    expect(within(screen.getByTestId("pain-quiet")).getByText(/en pausa/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: t.pain.gone })).toBeNull();
    await tap(user, t.pain.answer);
    expect(screen.getByRole("button", { name: t.pain.gone })).toBeInTheDocument();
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
    expect(screen.getByTestId("safety-proposal")).toBeInTheDocument();
  });

  it("the plan that was kept or accepted is not proposed again for the same pain", async () => {
    const { user } = await setup([report(1, { severity: 5 })]);
    await tap(user, "Mantén el pla");
    await waitFor(() => expect(screen.queryByTestId("safety-proposal")).toBeNull());
    await tap(user, t.pain.trend.same);
    await tap(user, "Desar");
    await waitFor(() => expect(answers()).toHaveLength(1));
    expect(screen.queryByTestId("safety-proposal")).toBeNull();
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
