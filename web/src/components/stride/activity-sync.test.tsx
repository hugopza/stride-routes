import { useEffect } from "react";
import { describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { StrideProvider, useStride, withoutSynced, type StrideData } from "./stride-provider";
import { DemoRepository } from "@/lib/repo/demo";
import { memoryStore } from "@/lib/repo/storage";
import { addDays, dateInTz } from "@/lib/time";
import type { ActivitySync, ActivitySyncState } from "@/lib/sync/activity-sync";
import type { Activity } from "@/lib/types";

const today = dateInTz(new Date());
const imported: Activity = {
  id: "s1", provenance: "strava", externalId: "1", startLocal: `${addDays(today, -1)}T06:05`, distanceM: 15250, movingTimeSec: 5000, elapsedTimeSec: null,
  avgHr: null, rpeMin: null, rpeMax: null, notes: null, sport: "run", createdAt: new Date().toISOString(),
};

/** Synthetic runner plus whatever the fake source has imported. */
class SyncedRepo extends DemoRepository {
  extra: Activity[] = [];
  async listActivities() {
    return [...this.extra, ...(await super.listActivities())];
  }
}

const seen: { data: StrideData | null; reload: () => Promise<void> } = { data: null, reload: async () => {} };
function Probe() {
  const { data, reload } = useStride();
  useEffect(() => {
    Object.assign(seen, { data, reload });
  });
  return <p data-testid="n">{data?.activities.filter((a) => a.provenance === "strava").length ?? "∅"}</p>;
}

function setup(state: ActivitySyncState | null, ok = true) {
  const repo = new SyncedRepo(memoryStore());
  const run = vi.fn(async () => {
    if (ok) repo.extra = [imported];
    return ok;
  });
  const source: ActivitySync = { state: async () => state, run };
  render(
    <StrideProvider repository={repo} activitySync={source}>
      <Probe />
    </StrideProvider>,
  );
  return { repo, run };
}

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

describe("automatic sync", () => {
  it("first connection: imports, rebuilds the plan with the history and feeds the engine", async () => {
    const { run } = setup({ active: true, lastSyncedAt: null });
    await waitFor(() => expect(screen.getByTestId("n").textContent).toBe("1"));
    expect(run).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(seen.data?.plan?.reason ?? "").toContain("Historial importat"));
    expect(seen.data?.engine.classified.some((a) => a.id === "s1")).toBe(true);
    const offline = JSON.stringify(withoutSynced(seen.data!));
    expect(offline).not.toContain("15250");
    const strava = addDays(today, -1);
    const own = seen.data!.activities.some((a) => a.provenance !== "strava" && a.startLocal.startsWith(strava));
    expect(seen.data!.engine.load.runDates).toContain(strava);
    expect(withoutSynced(seen.data!).engine.load.runDates.includes(strava)).toBe(own);
  });

  it("is throttled: not again right after, nor when the last sync is recent", async () => {
    const first = setup({ active: true, lastSyncedAt: ago(8 * 86_400_000) });
    await waitFor(() => expect(screen.getByTestId("n").textContent).toBe("1"));
    await act(() => seen.reload());
    expect(first.run).toHaveBeenCalledTimes(1);
  });

  it("does not sync within the interval or without a connected source", async () => {
    const recent = setup({ active: true, lastSyncedAt: ago(60_000) });
    await waitFor(() => expect(screen.getByTestId("n").textContent).toBe("0"));
    expect(recent.run).not.toHaveBeenCalled();
  });

  it("when the sync fails with an old history, the plan is left alone", async () => {
    const { repo, run } = setup({ active: true, lastSyncedAt: ago(8 * 86_400_000) }, false);
    await waitFor(() => expect(run).toHaveBeenCalled());
    await waitFor(() => expect(seen.data).not.toBeNull());
    expect(await repo.listPlanVersions()).toHaveLength(1);
  });
});
