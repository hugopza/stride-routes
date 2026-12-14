import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrideProvider } from "@/components/stride/stride-provider";
import { DEMO_KEY } from "@/lib/repo/demo";
import { seedDemo } from "@/lib/demo/seed";
import { addDays, dateInTz } from "@/lib/time";
import type { CheckIn } from "@/lib/types";
import ActivitiesPage from "./page";

/* Synthetic data only. */
const TODAY = dateInTz(new Date());
const at = (daysAgo: number, more: Partial<CheckIn>): CheckIn => ({ id: `p${daysAgo}`, date: addDays(TODAY, -daysAgo), kind: "post", feeling: null, reasons: [], pain: false, painNote: "genoll", painDetails: null, rpe: null, activityId: null, createdAt: "", ...more });
const gone = at(5, { painDetails: { gone: true, followUp: true } });

async function painFirst(checkins: CheckIn[]) {
  localStorage.setItem(DEMO_KEY, JSON.stringify({ ...seedDemo(TODAY), checkins }));
  render(<StrideProvider><ActivitiesPage /></StrideProvider>);
  const list = await screen.findByTestId("activity-list");
  const card = screen.getByTestId("pain-history"); // throws if there are two
  return (card.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

describe("where the Molèsties card is", () => {
  it("on top when the level is missing", async () => expect(await painFirst([at(8, { pain: true }), gone])).toBe(true));
  it("on top when it can be set aside", async () => expect(await painFirst([at(8, { pain: true, painDetails: { severity: 2 } }), gone])).toBe(true));
  it.each([
    ["set aside", [at(8, { pain: true, painDetails: { severity: 2 } }), gone, at(1, { painDetails: { setAside: true } })]],
    ["nothing to do", [at(8, { pain: true, painDetails: { severity: 6 } }), gone]],
  ])("on top, in one line that opens: %s", async (_, list) => {
    expect(await painFirst(list)).toBe(true);
    const card = within(screen.getByTestId("pain-history"));
    const line = card.getByRole("button", { expanded: false });
    expect(line).toHaveTextContent(/Molèsties.*genoll/);
    expect(card.queryByRole("list")).toBeNull();
    await userEvent.click(line);
    expect(card.getByRole("list")).toBeInTheDocument();
  });
});
