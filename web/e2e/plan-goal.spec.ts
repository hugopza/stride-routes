import { expect, test } from "@playwright/test";

test("quality sessions show the pace of their work; the race page separates goal and estimate", async ({ page }) => {
  await page.goto("/pla");
  const session = page.locator("[data-kind='run']").filter({ hasText: /\d+×\d+ min a \d:\d\d–\d:\d\d \/km/ }).first();
  await expect(session).toBeVisible();
  await session.click();
  const work = page.getByTestId("work-pace");
  await expect(work).toContainText("Ritme dels blocs");
  await expect(work).toContainText("Escalfament i tornada a la calma: suau");
  await page.goto("/cursa");
  const card = page.getByTestId("goal-card");
  await expect(card).toContainText("Estimació d'avui");
  await expect(card).toContainText("Moments clau");
  await expect(card).toContainText("No és cap garantia");
});

test("an activity can be marked as a test and as stopped early", async ({ page }) => {
  await page.goto("/activitats");
  await page.getByTestId("effort-button").first().click();
  const sheet = page.getByTestId("effort-sheet");
  await sheet.getByRole("radio", { name: /Test al màxim/ }).click();
  await sheet.getByRole("switch", { name: /Vaig parar/ }).click();
  await expect(sheet.getByRole("switch", { name: /Per dolor/ })).toBeVisible();
  await sheet.getByRole("button", { name: "Desar" }).click();
  await expect(page.getByTestId("effort-button").first()).toContainText("Test al màxim · Aturat abans");
});
