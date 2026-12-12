import { expect, test, type Page } from "@playwright/test";

/* Demo runner only (synthetic). */

/** A pain reported some days ago, as if the app had been used then. */
async function reportedAgo(page: Page, days: number, painDetails: Record<string, unknown> | null) {
  await page.goto("/");
  await expect(page.getByTestId("week-strip")).toBeVisible();
  await page.evaluate(
    ([days, painDetails]) => {
      const key = Object.keys(localStorage).find((k) => (localStorage.getItem(k) ?? "").includes('"planVersions"'))!;
      const db = JSON.parse(localStorage.getItem(key)!);
      const d = new Date(Date.now() - (days as number) * 86_400_000).toLocaleDateString("en-CA", { timeZone: "Europe/Madrid" });
      db.checkins = [{ id: "past", date: d, kind: "post", feeling: null, reasons: [], pain: true, painNote: null, painDetails, rpe: null, activityId: null, createdAt: "" }];
      localStorage.setItem(key, JSON.stringify(db));
    },
    [days, painDetails] as const,
  );
  await page.reload();
}

test("a past pain without a level is closed with one tap and nothing is proposed any more", async ({ page }) => {
  await reportedAgo(page, 3, null);
  await expect(page.getByTestId("safety-proposal")).toContainText("sense dir-ne el nivell");
  const card = page.getByTestId("pain-follow-up");
  await card.getByRole("button", { name: "Ja no en tinc" }).click();
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId("safety-proposal")).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("checkin-card")).toBeVisible();
  await expect(card).toHaveCount(0);
  await page.goto("/pla");
  await expect(page.locator("[data-kind='run']").first()).toBeVisible();
});

test("a mild pain: the daily question, once a day, changes nothing in the plan", async ({ page }) => {
  await reportedAgo(page, 1, { severity: 2 });
  const card = page.getByTestId("pain-follow-up");
  await expect(card).toBeVisible();
  await expect(page.getByTestId("safety-proposal")).toHaveCount(0);
  await card.getByRole("button", { name: "Igual" }).click();
  await card.getByRole("button", { name: "Desar" }).click();
  await expect(card).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("checkin-card")).toBeVisible();
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId("safety-proposal")).toHaveCount(0);
});

test("per km: collapsed, pace and heart rate first, the rest on demand", async ({ page }) => {
  await page.goto("/activitats");
  const run = page.getByTestId("activity-list").locator("li").filter({ hasText: "Per quilòmetre" }).first();
  await expect(run.getByTestId("km-splits")).toBeHidden();
  await run.getByText("Per quilòmetre").click();
  const table = run.getByTestId("km-splits");
  await expect(table.getByRole("columnheader")).toHaveText(["Km", "Ritme", "Ppm"]);
  expect(await table.getByRole("row").count()).toBeGreaterThan(5);
  await table.getByRole("button", { name: "Més detall" }).click();
  await expect(table.getByRole("columnheader")).toHaveText(["Km", "Ritme", "Ppm", "Pujada", "Passos/min"]);
  // Nothing wider than the phone.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
