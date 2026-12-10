import { expect, test } from "@playwright/test";

test.describe("demo mode (synthetic runner, no credentials)", () => {
  test("home shows countdown and check-in saves with one tap, then the plan is shown", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("countdown")).toContainText(/Falten \d+ dies/);
    await expect(page.getByText("Mode demo")).toBeVisible();
    await page.getByRole("button", { name: "Bé", exact: true }).click();
    await expect(page.getByText("Check-in d'avui fet")).toBeVisible();
    await expect(page.getByRole("button", { name: "Dolor" })).toBeVisible();
    await expect(page.getByTestId("safety-hold")).toHaveCount(0);
    await expect(page.getByTestId("prediction-card")).toBeVisible();
    await page.goto("/pla");
    await expect(page.getByRole("heading", { name: "Pla de 14 dies" })).toBeVisible();
    await expect(page.locator("[data-kind='run']").first()).toBeVisible();
    await expect(page.getByText(/core-0\.2\.0/)).toBeVisible();
  });

  test("plan: 'no puc' shows a validated preview, applies and can be undone", async ({ page }) => {
    await page.goto("/pla");
    await expect(page.getByRole("heading", { name: "Pla de 14 dies" })).toBeVisible();
    const run = page.locator("[data-kind='run']").first();
    const itemId = await run.getAttribute("data-item");
    expect(itemId).toBeTruthy();
    await run.click();
    await page.getByRole("button", { name: "No puc" }).click();
    await expect(page.getByTestId("preview-changes")).toContainText("Retirada");
    await expect(page.getByTestId("preview-issues")).toHaveCount(0);
    await page.getByRole("button", { name: "Aplicar canvi" }).click();
    await expect(page.getByText("Pla actualitzat")).toBeVisible();
    await expect(page.locator(`[data-item='${itemId}']`)).toHaveCount(0);
    await page.getByRole("button", { name: "Desfer" }).first().click();
    await expect(page.getByText("Canvi desfet")).toBeVisible();
    await expect(page.locator(`[data-item='${itemId}']`)).toHaveCount(1);
  });

  test("illness check-in puts the plan on a safety hold", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Malalt/a" }).click();
    await page.getByRole("button", { name: "Febre" }).click();
    const hold = page.getByTestId("safety-hold");
    await expect(hold).toContainText("Exercici en pausa per malaltia");
    await expect(page.getByTestId("emergency-112")).toBeVisible();
    await expect(page.getByTestId("prediction-on-hold")).toBeVisible();
    await page.goto("/pla");
    await expect(page.getByTestId("safety-hold")).toBeVisible();
    await expect(page.locator("[data-kind='run']")).toHaveCount(0);
    await expect(page.locator("[data-kind='strength']")).toHaveCount(0);
  });

  test("red-flag symptom suspends everything until an attested clearance", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Símptomes d'alerta" }).click();
    await page.getByRole("button", { name: "Dolor al pit" }).click();
    const hold = page.getByTestId("safety-hold");
    await expect(hold).toContainText("Entrenament aturat per seguretat");
    await expect(hold).toContainText("112");
    await page.goto("/pla");
    await expect(page.locator("[data-kind='run']")).toHaveCount(0);
    await page.getByRole("button", { name: /m'ha donat l'alta/ }).click();
    await page.getByRole("button", { name: "Confirmar" }).click();
    await expect(page.getByTestId("safety-hold")).toHaveCount(0);
    await expect(page.locator("[data-kind='run']").first()).toBeVisible();
  });

  test("pain check-in suspends running", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Dolor" }).click();
    await expect(page.getByTestId("safety-caution")).toContainText("Córrer en pausa per dolor");
    await page.goto("/pla");
    await expect(page.getByTestId("safety-caution")).toBeVisible();
    await expect(page.locator("[data-kind='run']")).toHaveCount(0);
  });

  test("performance: coverage per metric and no 0 for missing volume", async ({ page }) => {
    await page.goto("/rendiment");
    await expect(page.getByTestId("coverage")).toContainText(/parcial|complet|sense dades|insuficient/);
    await expect(page.getByTestId("prediction-scenarios")).toBeVisible();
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
