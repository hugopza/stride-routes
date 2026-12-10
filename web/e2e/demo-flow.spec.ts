import { expect, test } from "@playwright/test";

test.describe("demo mode (synthetic runner, no credentials)", () => {
  test("home shows countdown and check-in saves with one tap", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("countdown")).toContainText(/Falten \d+ dies/);
    await expect(page.getByText("Mode demo")).toBeVisible();
    await page.getByRole("button", { name: "Bé", exact: true }).click();
    await expect(page.getByText("Check-in d'avui fet")).toBeVisible();
    await expect(page.getByRole("button", { name: "Dolor" })).toBeVisible();
  });

  test("plan: 'no puc' shows a preview, applies and can be undone", async ({ page }) => {
    await page.goto("/pla");
    await expect(page.getByRole("heading", { name: "Pla de 14 dies" })).toBeVisible();
    const keySession = page.locator("[data-testid^='plan-day-']").filter({ hasText: /Ritme de cursa|Sèries|Tirada llarga/ }).first();
    await keySession.click();
    await page.getByRole("button", { name: "No puc" }).click();
    await expect(page.getByTestId("preview-changes")).toBeVisible();
    await page.getByRole("button", { name: "Aplicar canvi" }).click();
    await expect(page.getByText("Descartat").first()).toBeVisible();
    await page.getByRole("button", { name: "Desfer" }).first().click();
    await expect(page.getByText("Canvi desfet")).toBeVisible();
  });

  test("activities: manual entry and duplicate detection", async ({ page }) => {
    await page.goto("/activitats");
    for (let i = 0; i < 2; i++) {
      await page.getByTestId("add-activity").click();
      await page.getByLabel("Data i hora").fill("2026-01-05T07:30");
      await page.getByLabel("Distància (km)").fill("8,2");
      await page.getByLabel("Temps (h:mm:ss o minuts)").fill("44:10");
      await page.getByRole("button", { name: "Desar", exact: true }).click();
      if (i === 0) await expect(page.getByText("Desat")).toBeVisible();
    }
    await expect(page.getByText("Possible duplicat")).toBeVisible();
  });

  test("race center shows a split table that ends on the goal", async ({ page }) => {
    await page.goto("/cursa");
    await expect(page.getByTestId("split-table")).toContainText("1:44:59");
    await page.getByRole("tab", { name: "Parcial negatiu" }).click();
    await expect(page.getByTestId("split-table")).toContainText("1:44:59");
  });

  test("offline indicator appears when the network drops", async ({ page, context }) => {
    await page.goto("/");
    await expect(page.getByTestId("countdown")).toBeVisible();
    await context.setOffline(true);
    await expect(page.getByText("Sense connexió. Veus l'últim pla desat.")).toBeVisible();
    await context.setOffline(false);
  });
});
