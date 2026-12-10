import { useEffect } from "react";
import { describe, expect, it } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { StrideProvider, useStride } from "./stride-provider";
import { DemoRepository } from "@/lib/repo/demo";
import { memoryStore } from "@/lib/repo/storage";
import { clearPrivateCaches } from "@/lib/pwa/cache";
import { writeCached } from "@/lib/offline-cache";
import { browserStore } from "@/lib/repo/storage";

/** Demo repo whose profile read can be held open to simulate an in-flight load. */
class SlowRepo extends DemoRepository {
  release: (() => void) | null = null;
  slow = true;
  async getProfile() {
    if (this.slow) await new Promise<void>((r) => (this.release = r));
    return super.getProfile();
  }
}

const probe: { ctx: ReturnType<typeof useStride> | null } = { ctx: null };
function Probe() {
  const c = useStride();
  useEffect(() => {
    probe.ctx = c;
  });
  return <p data-testid="name">{c.data?.profile?.displayName ?? "∅"}</p>;
}

describe("session isolation", () => {
  it("resetSession discards an in-flight load (no private data repopulated after logout)", async () => {
    const repo = new SlowRepo(memoryStore(), () => new Date("2027-01-13T10:00:00Z"));
    render(
      <StrideProvider repository={repo}>
        <Probe />
      </StrideProvider>,
    );
    await waitFor(() => expect(repo.release).not.toBeNull());
    act(() => probe.ctx!.resetSession()); // logout happens while loading
    await act(async () => repo.release!());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByTestId("name").textContent).toBe("∅");
    expect(probe.ctx!.data).toBeNull();
  });

  it("a later reload (new session) works normally", async () => {
    const repo = new SlowRepo(memoryStore(), () => new Date("2027-01-13T10:00:00Z"));
    repo.slow = false;
    render(
      <StrideProvider repository={repo}>
        <Probe />
      </StrideProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("name").textContent).toBe("Alex Demo"));
  });

  it("clearPrivateCaches removes every stride:* key (per-user caches, owner, demo) and nothing else", async () => {
    const s = browserStore();
    writeCached(s, "snapshot", "user-a", "{}");
    localStorage.setItem("stride:demo:v1", "{}");
    localStorage.setItem("unrelated", "keep");
    await clearPrivateCaches();
    expect(Object.keys(localStorage).filter((k) => k.startsWith("stride:"))).toEqual([]);
    expect(localStorage.getItem("unrelated")).toBe("keep");
  });
});
