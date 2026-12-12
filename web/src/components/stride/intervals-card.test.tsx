import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { IntervalsCard } from "./intervals-card";

const ready = { state: "ready", lastSyncedAt: null, needsKey: false, skippedStrava: 3 };
function serve(status: unknown, sync: () => Response = () => Response.json({ synced: 2, first: true })) {
  const f = vi.fn(async (url: string) => (url.endsWith("/status") ? Response.json(status) : sync()));
  vi.stubGlobal("fetch", f);
  return f;
}
afterEach(() => vi.unstubAllGlobals());

describe("IntervalsCard", () => {
  it("shows nothing to other accounts", async () => {
    const f = serve({ state: "other_account" });
    const { container } = render(<IntervalsCard onSynced={async () => {}} />);
    await waitFor(() => expect(f).toHaveBeenCalled());
    expect(container.innerHTML).toBe("");
  });
  it("tells what is missing and the user's own id", async () => {
    serve({ state: "not_configured", missing: ["INTERVALS_API_KEY"], userId: "id-synthetic" });
    render(<IntervalsCard onSynced={async () => {}} />);
    expect(await screen.findByText(/INTERVALS_API_KEY/)).toBeTruthy();
    expect(screen.getByText("id-synthetic")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("syncs on demand and reports a first import", async () => {
    serve(ready);
    const onSynced = vi.fn(async () => {});
    render(<IntervalsCard onSynced={onSynced} />);
    expect(await screen.findByText(/3 activitats vingudes de Strava/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /Sincronitzar ara/ }));
    await waitFor(() => expect(onSynced).toHaveBeenCalledWith(true));
  });
});
