import { describe, expect, it } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrideProvider, useStride } from "./stride-provider";
import { EffortButton } from "./effort-sheet";
import { DEMO_KEY } from "@/lib/repo/demo";
import type { DemoDB } from "@/lib/demo/seed";

const stored = () => JSON.parse(localStorage.getItem(DEMO_KEY) ?? "null") as DemoDB;

function First({ hide }: { hide?: boolean }) {
  const { data } = useStride();
  const run = data?.activities.find((a) => a.sport === "run");
  if (!data || !run) return null;
  return <EffortButton activity={hide ? { ...run, stoppedEarly: undefined } : run} data={data} />;
}
async function open(hide = false) {
  const user = userEvent.setup();
  render(<StrideProvider><First hide={hide} /></StrideProvider>);
  await user.click(await screen.findByTestId("effort-button"));
  await screen.findByText("Va ser un test o una cursa?");
  return user;
}
const newestRun = () => stored().activities.filter((a) => a.sport === "run").sort((a, b) => b.startLocal.localeCompare(a.startLocal))[0];

describe("EffortButton", () => {
  it("stores a test, with no pain record", async () => {
    const user = await open();
    const checkins = stored().checkins.length;
    await user.click(screen.getByRole("radio", { name: /Test al màxim/ }));
    await user.click(screen.getByRole("button", { name: "Desar" }));
    await waitFor(() => expect(newestRun().effort).toBe("test"));
    expect(stored().checkins.length).toBe(checkins);
  });
  it("stopped early alone records no pain; 'per dolor' adds a pain check-in on that day", async () => {
    const user = await open();
    expect(screen.queryByRole("switch", { name: /Vaig parar/ })).toBeNull(); // normal training: nothing else to ask
    await user.click(screen.getByRole("radio", { name: /Test al màxim/ }));
    expect(screen.queryByText("Per dolor")).toBeNull();
    await user.click(screen.getByRole("switch", { name: /Vaig parar/ }));
    await user.click(await screen.findByRole("switch", { name: /Per dolor/ }));
    expect((screen.getByRole("button", { name: "Desar" }) as HTMLButtonElement).disabled).toBe(true); // asks first whether it still hurts
    await user.click(screen.getByRole("radio", { name: "Sí, encara" }));
    await user.click(screen.getByRole("button", { name: "Desar" }));
    await waitFor(() => expect(newestRun().stoppedEarly).toBe(true));
    await waitFor(() => expect(stored().checkins.find((c) => c.activityId === newestRun().id && c.kind === "post")?.pain).toBe(true));
    expect(stored().checkins.find((c) => c.activityId === newestRun().id && c.kind === "post")?.date).toBe(newestRun().startLocal.slice(0, 10));
  });
  it("a pain that is already gone stays as a note and proposes nothing", async () => {
    const user = await open();
    await user.click(screen.getByRole("radio", { name: /Test al màxim/ }));
    await user.click(screen.getByRole("switch", { name: /Vaig parar/ }));
    await user.click(await screen.findByRole("switch", { name: /Per dolor/ }));
    await user.click(screen.getByRole("radio", { name: "No, ja ha passat" }));
    await user.click(screen.getByRole("button", { name: "Desar" }));
    await waitFor(() => expect(newestRun().stoppedEarly).toBe(true));
    const post = () => stored().checkins.find((c) => c.activityId === newestRun().id && c.kind === "post");
    await waitFor(() => expect(post()?.painNote).toBe("Molèstia puntual, ja ha passat"));
    expect(post()?.pain).toBe(false);
  });
  it("does not offer 'stopped early' when the store cannot keep it", async () => {
    const user = await open(true);
    await user.click(screen.getByRole("radio", { name: /Test al màxim/ }));
    expect(screen.queryByText("Vaig parar abans d'acabar")).toBeNull();
  });
});
