import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { SPLITS_VERSION, type RunDetail } from "@stride/core";
import type { Activity, PlanVersion } from "@/lib/types";
import { t } from "@/i18n";
import { RunDetailView } from "./run-detail";

/* Synthetic data only. */
const split = (o = {}) => ({ distanceM: 1000, timeS: 330, pausedS: 0, avgHrBpm: 150 as number | null, gainM: 12 as number | null, lossM: 3, cadenceSpm: 170, ...o });
const at = (startS: number, durationS: number, sPerKm: number) => ({ startS, durationS, distanceM: Math.round((durationS * 1000) / sPerKm), avgHrBpm: 165 });
const reps = [at(0, 720, 340), at(720, 180, 256), at(900, 120, 390), at(1020, 180, 245), at(1200, 120, 390), at(1320, 180, 257), at(1500, 120, 390), at(1620, 180, 270), at(1800, 600, 340)];
const detail = (o: Partial<RunDetail> = {}): RunDetail => ({
  version: SPLITS_VERSION, splits: [split(), split({ avgHrBpm: null, pausedS: 75 }), split({ distanceM: 440, timeS: 132 }), split({ distanceM: 30, timeS: 40 })],
  sections: reps, pausedS: 75, gainM: 36, lossM: 9, cadenceSpm: 170, drift: null, ...o,
});
const activity = (o: Partial<Activity> = {}): Activity => ({
  id: "a1", provenance: "intervals", externalId: "i1", startLocal: "2027-01-12T18:30", distanceM: 7400, movingTimeSec: 2400, elapsedTimeSec: 2400, avgHr: 150, rpeMin: null, rpeMax: null, notes: null, sport: "run", createdAt: "", detail: detail(), ...o,
});
const block = { reps: 4, workMin: 3, workDistanceM: null, zone: "threshold", paceSPerKm: { min: 253, max: 259 }, rpe: { min: 6, max: 7 }, recoveryMin: 2, recoveryType: "jog" };
const plan = { items: [{ id: "q", date: "2027-01-12", type: "intervals" }], core: { items: [{ id: "q", run: { blocks: [block] } }] } } as unknown as PlanVersion;

const show = (a: Activity, p: PlanVersion | null = null, all = [a]) => render(<RunDetailView activity={a} activities={all} plan={p} />);

describe("per km", () => {
  it("is collapsed, and lists pace and heart rate; unknown is a dash", () => {
    show(activity());
    expect(screen.getByText(t.splits.title).closest("details")).not.toHaveAttribute("open");
    const rows = screen.getAllByRole("row", { hidden: true }).slice(1).map((r) => r.textContent);
    expect(rows).toEqual(["15:30150", `2${t.splits.paused("1:15")}5:30—`, "+0,445:00150", "+0,03—150"]);
    expect(screen.queryByText(/\+12 m/)).toBeNull();
  });
  it("climb, cadence and drift only on demand", () => {
    show(activity({ detail: detail({ drift: { pct: 7.2 } }) }));
    fireEvent.click(screen.getByText(t.splits.more));
    const more = within(screen.getByTestId("km-more"));
    expect(more.getByText(t.splits.totalClimb(36))).toBeInTheDocument();
    expect(more.getByText(t.splits.totalCadence(170))).toBeInTheDocument();
    expect(more.getByText(/7 % més/)).toBeInTheDocument();
    expect(screen.getAllByText("+12 m")).toHaveLength(4);
  });
  it("renders nothing without splits", () => {
    expect(show(activity({ detail: undefined })).container).toBeEmptyDOMElement();
  });
});

describe("planned versus done", () => {
  it("compares every block with its target", () => {
    show(activity(), plan);
    const box = within(screen.getByTestId("work-blocks"));
    expect(box.getByText("Previst: 4 × 3 min a 4:13–4:19 /km")).toBeInTheDocument();
    expect(box.getAllByRole("listitem").map((l) => l.textContent)).toEqual([
      "14:16 /km3:00dins del previst · 165 ppm", "24:05 /km3:00més ràpid · 165 ppm", "34:17 /km3:00dins del previst · 165 ppm", "44:30 /km3:00més lent · 165 ppm",
    ]);
  });
  it("says so when there are fewer, or when they cannot be told apart", () => {
    const { unmount } = show(activity({ detail: detail({ sections: [...reps.slice(0, 6), at(1500, 900, 340)] }) }), plan);
    expect(screen.getByText(t.splits.count(3, 4))).toBeInTheDocument();
    unmount();
    const steady = activity({ detail: detail({ sections: [at(0, 2400, 320)] }) });
    const view = show(steady, plan);
    expect(screen.getByText(t.splits.unclear)).toBeInTheDocument();
    view.unmount();
    // A separate warm-up next to the real session says nothing.
    show(steady, plan, [steady, activity({ id: "a2", distanceM: 9000 })]);
    expect(screen.queryByTestId("work-blocks")).toBeNull();
  });
  it("another day, or no plan: only the kilometres", () => {
    show(activity({ startLocal: "2027-01-13T18:30" }), plan);
    expect(screen.queryByTestId("work-blocks")).toBeNull();
  });
});
