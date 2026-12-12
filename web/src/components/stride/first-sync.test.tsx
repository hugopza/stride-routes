import { StrictMode } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { StrideProvider, useStride } from "./stride-provider";
import { DemoRepository } from "@/lib/repo/demo";
import { memoryStore } from "@/lib/repo/storage";
import type { NewPlanVersion, PlanVersion } from "@/lib/types";

/** New account: no plan yet, and the database refuses two versions saved at once. */
class NewAccountRepo extends DemoRepository {
  private saved: PlanVersion[] = [];
  private saving = false;
  async listPlanVersions() {
    return [...this.saved];
  }
  async getActivePlan() {
    return this.saved.at(-1) ?? null;
  }
  async savePlanVersion(input: NewPlanVersion) {
    if (this.saving) throw new Error("duplicate key value violates unique constraint");
    this.saving = true;
    await new Promise((r) => setTimeout(r, 20));
    const v = await super.savePlanVersion(input);
    this.saved.push(v);
    this.saving = false;
    return v;
  }
}

function Probe() {
  const { status, error } = useStride();
  return <p data-testid="s">{error ?? status}</p>;
}

describe("first sign-in", () => {
  it("several loads at once neither collide nor lose the first sync", async () => {
    const run = vi.fn(async () => true);
    const sync = { state: async () => ({ active: true, lastSyncedAt: null }), run };
    const repo = new NewAccountRepo(memoryStore());
    const save = vi.spyOn(repo, "savePlanVersion");
    render(
      <StrictMode>
        <StrideProvider repository={repo} activitySync={sync}>
          <Probe />
        </StrideProvider>
      </StrictMode>,
    );
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId("s").textContent).toBe("ready"));
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.getByTestId("s").textContent).toBe("ready");
    const results = await Promise.allSettled(save.mock.results.map((r) => r.value));
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
  });
});
