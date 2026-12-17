import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { SessionUnavailableError } from "@/lib/supabase/session-error";
import { DemoRepository } from "@/lib/repo/demo";
import { browserStore, memoryStore } from "@/lib/repo/storage";
import { OWNER_KEY, cacheKey } from "@/lib/offline-cache";

type Listener = (e: AuthChangeEvent, s: Session | null) => void;
const auth = vi.hoisted(() => ({ listener: null as unknown }));
vi.mock("@/lib/supabase/client", () => ({
  getBrowserSupabase: () => ({ auth: { onAuthStateChange: (l: unknown) => ((auth.listener = l), { data: { subscription: { unsubscribe: () => {} } } }) } }),
}));
import { StrideProvider } from "./stride-provider";
import { WithData } from "./states";

class AccountRepo extends DemoRepository {
  readonly mode = "supabase" as never;
  user: string | null = "user-a";
  failing = false;
  async currentUserId() {
    if (this.failing) throw new SessionUnavailableError(this.user);
    return this.user;
  }
}
const repoOf = () => new AccountRepo(memoryStore(), () => new Date());
const noSync = { state: async () => null, run: async () => false } as never;
const show = (repo: AccountRepo) =>
  render(
    <StrideProvider repository={repo} activitySync={noSync}>
      <WithData>{(d) => <p data-testid="data">{`${d.profile?.displayName} ${d.fromCache ? "copy" : "live"}`}</p>}</WithData>
    </StrideProvider>,
  );
const emit = (e: AuthChangeEvent, uid: string | null) => act(async () => (auth.listener as Listener)(e, uid ? ({ user: { id: uid } } as Session) : null));
/** The sign-in screen, shown in place of the page. */
const login = () => screen.queryByRole("button", { name: "Entrar" });

/** Opens the app once, so that the device holds a copy, and closes it. */
async function openedBefore() {
  const repo = repoOf();
  const v = show(repo);
  await waitFor(() => expect(screen.getByTestId("data").textContent).toContain("live"));
  v.unmount();
  return repo;
}

beforeEach(() => void (auth.listener = null));
afterEach(() => vi.useRealTimers());

describe("the session cannot be checked for a while", () => {
  it("shows the saved plan, not the login screen, and recovers when the connection is back", async () => {
    const repo = await openedBefore();
    repo.failing = true;
    show(repo);
    await waitFor(() => expect(screen.getByTestId("data").textContent).toContain("copy"));
    await emit("INITIAL_SESSION", null);
    expect(login()).toBeNull();
    repo.failing = false;
    await act(async () => void window.dispatchEvent(new Event("online")));
    await waitFor(() => expect(screen.getByTestId("data").textContent).toContain("live"));
  });

  it("recovers when the session is renewed, and keeps the copy", async () => {
    const repo = await openedBefore();
    repo.failing = true;
    show(repo);
    await waitFor(() => expect(screen.getByTestId("data").textContent).toContain("copy"));
    await emit("INITIAL_SESSION", null);
    repo.failing = false;
    await emit("TOKEN_REFRESHED", "user-a");
    await waitFor(() => expect(screen.getByTestId("data").textContent).toContain("live"));
    expect(browserStore().get(cacheKey("snapshot", "user-a"))).toBeTruthy();
  });

  it("without a copy it says so in plain words and lets the runner try again", async () => {
    const repo = repoOf();
    repo.failing = true;
    show(repo);
    expect(await screen.findByText(/La teva sessió continua oberta/)).toBeInTheDocument();
    expect(login()).toBeNull();
    expect(screen.getByRole("button", { name: "Tornar-ho a provar" })).toBeInTheDocument();
  });

  it("never shows the copy of another account", async () => {
    const repo = await openedBefore();
    repo.user = "user-b";
    repo.failing = true;
    show(repo);
    expect(await screen.findByText(/La teva sessió continua oberta/)).toBeInTheDocument();
    expect(screen.queryByTestId("data")).toBeNull();
  });

  it("keeps what is on screen when a later load fails", async () => {
    const repo = repoOf();
    show(repo);
    await waitFor(() => expect(screen.getByTestId("data").textContent).toContain("live"));
    browserStore().keys().forEach((k) => browserStore().remove(k));
    repo.failing = true;
    await emit("SIGNED_IN", "user-a");
    await act(async () => void window.dispatchEvent(new Event("online")));
    expect(login()).toBeNull();
    expect(screen.getByTestId("data")).toBeInTheDocument();
  });
});

describe("the session is really over", () => {
  it("shows the login screen and clears the copy", async () => {
    const repo = repoOf();
    show(repo);
    await waitFor(() => expect(screen.getByTestId("data").textContent).toContain("live"));
    await emit("SIGNED_IN", "user-a");
    repo.user = null;
    await emit("SIGNED_OUT", null);
    await waitFor(() => expect(login()).not.toBeNull());
    expect(screen.queryByTestId("data")).toBeNull();
    // The owner mark stays, so that another account signing in here clears everything of this one.
    expect(browserStore().get(OWNER_KEY)).toBe("user-a");
    expect(browserStore().get(cacheKey("snapshot", "user-a"))).toBeNull();
  });

  it("without any session, it is the login screen", async () => {
    const repo = repoOf();
    repo.user = null;
    show(repo);
    await waitFor(() => expect(login()).not.toBeNull());
  });
});
