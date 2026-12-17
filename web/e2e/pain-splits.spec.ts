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
  // Running is paused at once (a protection, nothing to accept), and the notice says why.
  await expect(page.getByTestId("protection-notice")).toContainText(/sense dir-ne el nivell/i);
  await expect(page.getByTestId("safety-proposal")).toHaveCount(0);
  const card = page.getByTestId("pain-follow-up");
  await card.getByRole("button", { name: "Ja no en tinc" }).click();
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId("protection-notice")).toHaveCount(0);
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

test("a past discomfort: its level first, then out of the plan, and back again", async ({ page }) => {
  await reportedAgo(page, 4, null);
  await page.getByTestId("pain-follow-up").getByRole("button", { name: "Ja no en tinc" }).click();
  await expect(page.getByTestId("pain-follow-up")).toHaveCount(0);
  await page.goto("/activitats");
  const box = page.getByTestId("pain-history");
  await box.getByRole("button", { name: "Digues quin nivell tenia" }).click();
  await box.getByRole("button", { name: "Dolor 2" }).click();
  await box.getByRole("button", { name: "No la tinguis en compte per al pla" }).click();
  await expect(box).toContainText("el pla no la té en compte");
  await page.reload();
  await expect(box).toContainText("el pla no la té en compte");
  await box.getByRole("button", { name: /Molèsties/ }).click();
  await box.getByRole("button", { name: "Torna-la a tenir en compte" }).click();
  await expect(box.getByRole("button", { name: "No la tinguis en compte per al pla" })).toBeVisible();
});

test("heat symptoms: reported from the app, everything waits and the notice says what is missing", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: /Alguna cosa no va bé/ }).first().click();
  await page.getByRole("button", { name: /M'he trobat malament per la calor/ }).click();
  await page.keyboard.press("Escape");
  const notice = page.getByTestId("protection-notice");
  await expect(notice).toContainText("No tenir cap símptoma");
  await expect(notice).toContainText("confirmar que la calor i la humitat");
  await expect(page.getByRole("button", { name: "Mantén el pla" })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
