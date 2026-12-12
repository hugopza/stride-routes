import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StravaCard } from "./strava-card";

/* Synthetic data only. */
const connected = { configured: true, missing: [], connection: { needsReauth: false, includesPrivate: false, lastSyncedAt: "2027-01-13T10:00:00Z" } };
function serve(status: unknown, reply: Record<string, unknown> = {}) {
  const f = vi.fn(async (url: string, init?: RequestInit) => (void init, Response.json(url.endsWith("/status") ? status : reply)));
  vi.stubGlobal("fetch", f);
  return f;
}
afterEach(() => vi.unstubAllGlobals());

describe("StravaCard", () => {
  it("not configured: one quiet line and no button", async () => {
    serve({ configured: false, missing: ["STRAVA_ENABLED"], connection: null });
    render(<StravaCard onSynced={async () => {}} />);
    expect(await screen.findByTestId("strava-optional")).toHaveTextContent(/subscripció/);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(/STRAVA_ENABLED/)).toBeNull();
  });
  it("configured: offers to connect", async () => {
    serve({ configured: true, missing: [], connection: null });
    render(<StravaCard onSynced={async () => {}} />);
    expect(await screen.findByRole("button", { name: "Connect with Strava" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /Desconnectar/ })).toBeNull();
  });
  it("connected: syncs on demand", async () => {
    serve(connected, { synced: 4 });
    const onSynced = vi.fn(async () => {});
    render(<StravaCard onSynced={onSynced} />);
    await userEvent.click(await screen.findByRole("button", { name: /Sincronitzar ara/ }));
    await waitFor(() => expect(onSynced).toHaveBeenCalledWith(false));
  });
  it("disconnecting explains what is deleted and asks first", async () => {
    const f = serve(connected, { revoked: true, planKept: true });
    render(<StravaCard onSynced={async () => {}} />);
    await userEvent.click(await screen.findByRole("button", { name: "Desconnectar Strava" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(/el pla no canvia/);
    expect(f.mock.calls.some(([u]) => u.endsWith("/disconnect"))).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Desconnectar Strava" }));
    await waitFor(() => expect(f.mock.calls.some(([u]) => u.endsWith("/disconnect"))).toBe(true));
  });
  it("says when it has to be connected again", async () => {
    serve({ ...connected, connection: { ...connected.connection, needsReauth: true } });
    render(<StravaCard onSynced={async () => {}} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Torna'l a connectar/);
    expect(screen.getByRole("button", { name: "Connect with Strava" })).toBeInTheDocument();
  });
  it("tells the result of the consent page once", async () => {
    window.history.replaceState(null, "", "/configuracio?strava=denied");
    serve({ configured: true, missing: [], connection: null });
    render(<StravaCard onSynced={async () => {}} />);
    await screen.findByTestId("strava-card");
    expect(window.location.search).toBe("");
  });
});
