import { beforeEach, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { clearPrivateCaches } from "@/lib/pwa/cache";
import { t } from "@/i18n";
import { PlanUpdatedNotice } from "./plan-updated-notice";
import type { StrideData } from "./stride-provider";

/* Synthetic data only. */
const ok = { status: "ok", hold: { active: false }, runningSuspended: false, qualityPaused: false };
const data = (planId: string, over: { scope?: string; recovery?: object; fromCache?: boolean } = {}) =>
  ({
    plan: { id: planId }, decisionScope: over.scope ?? "user-a", fromCache: over.fromCache, engine: { recovery: { ...ok, ...over.recovery } },
    autoChange: { reason: "Pla ajustat", diff: { changes: [{ type: "modified", itemId: "i", date: "2027-01-13", why: [{ text: "perquè sí" }] }] } },
  }) as unknown as StrideData;
const notice = () => screen.queryByTestId("auto-change");
const cross = () => screen.queryByRole("button", { name: t.plan.autoChangeClose });
const open = (d: StrideData) => render(<PlanUpdatedNotice data={d} />);

beforeEach(() => localStorage.clear());

describe("plan updated notice", () => {
  it("closes at once, stays closed for that version, and the next update shows again", async () => {
    const v = open(data("v1"));
    await userEvent.click(cross()!);
    expect(notice()).toBeNull();
    v.unmount();
    const again = open(data("v1"));
    expect(notice()).toBeNull();
    again.rerender(<PlanUpdatedNotice data={data("v1", { fromCache: true })} />); // without connection
    expect(notice()).toBeNull();
    again.rerender(<PlanUpdatedNotice data={data("v2")} />);
    expect(notice()).toHaveTextContent("Pla ajustat");
  });

  it("is per person, and logging out forgets it", async () => {
    const v = open(data("v1"));
    await userEvent.click(cross()!);
    v.unmount();
    const other = open(data("v1", { scope: "user-b" }));
    expect(notice()).not.toBeNull();
    other.unmount();
    await clearPrivateCaches();
    open(data("v1"));
    expect(notice()).not.toBeNull();
  });

  for (const recovery of [{ status: "stop" }, { status: "caution" }, { hold: { active: true } }, { runningSuspended: true }, { qualityPaused: true }])
    it(`has no cross, and comes back, while a protection is active: ${JSON.stringify(recovery)}`, async () => {
      const v = open(data("v1"));
      await userEvent.click(cross()!);
      v.rerender(<PlanUpdatedNotice data={data("v1", { recovery })} />);
      expect(notice()).not.toBeNull();
      expect(cross()).toBeNull();
    });
});
