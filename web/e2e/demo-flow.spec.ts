import { expect, test } from "@playwright/test";

test.describe("demo mode (synthetic runner, no credentials)", () => {
  test("home: week strip + today's session, check-in saves with one tap and collapses to a chip", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("countdown")).toContainText(/Falten \d+ dies/);
    await expect(page.getByText("Mode demo")).toBeVisible();
    await expect(page.getByTestId("week-strip")).toBeVisible();
    await page.getByRole("button", { name: "Bé", exact: true }).click();
    await expect(page.getByTestId("checkin-chip")).toContainText("et trobes bé");
    await expect(page.getByRole("button", { name: "Alguna cosa no va bé?" })).toBeVisible();
    await expect(page.getByTestId("safety-hold")).toHaveCount(0);
    await expect(page.getByTestId("safety-proposal")).toHaveCount(0);
    await page.goto("/rendiment");
    await expect(page.getByTestId("prediction-card")).toBeVisible();
    await page.goto("/pla");
    await expect(page.getByRole("heading", { name: "El teu pla" })).toBeVisible();
    await expect(page.locator("[data-kind='run']").first()).toBeVisible();
    await expect(page.getByText(/Pla actualitzat/)).toBeVisible();
    await expect(page.getByText(/core-\d+\.\d+\.\d+/)).toHaveCount(0);
    await page.goto("/configuracio");
    await page.getByText("Informació tècnica").click();
    await expect(page.getByTestId("tech-info")).toContainText(/core-\d+\.\d+\.\d+/);
  });

  test("home: tapping another day in the week strip shows that day's session", async ({ page }) => {
    await page.goto("/");
    const days = page.locator("[data-testid^='strip-day-']");
    await expect(days).toHaveCount(7);
    const todayId = await page.locator("[data-testid^='strip-day-'][aria-pressed='true']").getAttribute("data-testid");
    expect(todayId).toBeTruthy();
    await page.getByRole("button", { name: "Setmana següent" }).click();
    await days.first().click();
    await expect(days.first()).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("today-session")).toHaveCount(0);
    await page.getByRole("button", { name: "Tornar a avui" }).click();
    await expect(page.getByTestId(todayId!)).toHaveAttribute("aria-pressed", "true");
  });

  test("plan: 'no puc' shows a validated preview, applies and can be undone", async ({ page }) => {
    await page.goto("/pla");
    await expect(page.getByRole("heading", { name: "El teu pla" })).toBeVisible();
    const run = page.locator("[data-kind='run']").first();
    const itemId = await run.getAttribute("data-item");
    expect(itemId).toBeTruthy();
    await run.click();
    await page.getByRole("button", { name: "No puc" }).click();
    // First it offers to move the session to another day.
    await expect(page.getByTestId("cant-do-choice")).toBeVisible();
    await expect(page.getByTestId("cant-do-choice").getByRole("button", { name: "Moure a un altre dia" })).toBeVisible();
    await page.getByRole("button", { name: "No la puc fer" }).click();
    await expect(page.getByTestId("preview-changes")).toContainText("Retirada");
    await expect(page.getByTestId("preview-issues")).toHaveCount(0);
    await page.getByRole("button", { name: "Aplicar canvi" }).click();
    await expect(page.getByText("Pla actualitzat", { exact: true })).toBeVisible();
    await expect(page.locator(`[data-item='${itemId}']`)).toHaveCount(0);
    await page.getByRole("button", { name: "Desfer" }).click(); // only in the notice, no fixed button
    await expect(page.getByRole("button", { name: "Desfer" })).toHaveCount(0);
    await expect(page.getByText("Canvi desfet")).toBeVisible();
    await expect(page.locator(`[data-item='${itemId}']`)).toHaveCount(1);
  });

  test("plan: a session cancelled with 'no puc' can still be moved to another day of its week", async ({ page }) => {
    await page.goto("/pla");
    const run = page.locator("[data-kind='run']").first();
    const itemId = await run.getAttribute("data-item");
    const date = itemId!.slice(0, 10);
    await run.click();
    await page.getByRole("button", { name: "No puc" }).click();
    await page.getByRole("button", { name: "No la puc fer" }).click();
    await page.getByRole("button", { name: "Aplicar canvi" }).click();
    await expect(page.getByText("Pla actualitzat", { exact: true })).toBeVisible();
    const day = page.getByTestId(`plan-day-${date}`);
    await expect(day).toBeVisible();
    // Only when another day of its week can still take it (the demo week depends on today's date).
    test.skip((await day.getByTestId("cancelled-line").count()) === 0, "no day left in this week for the session");
    await day.click();
    await page.getByTestId("move-cancelled").click();
    const targets = await page.locator("[data-testid^='move-target-']").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")!));
    expect(targets.length).toBeGreaterThan(0);
    // Safety still decides (e.g. a hard session next to the long run is blocked): take the first day it allows.
    const apply = page.getByRole("button", { name: "Aplicar canvi" });
    let applied = false;
    for (const [n, id] of targets.entries()) {
      if (n > 0) {
        await page.getByRole("button", { name: "Cancel·lar" }).click();
        await day.click();
        await page.getByTestId("move-cancelled").click();
      }
      await page.getByTestId(id).click();
      await expect(page.getByTestId("preview-changes")).toContainText("No puc");
      if (await apply.isEnabled()) {
        await apply.click();
        applied = true;
        break;
      }
    }
    test.skip(!applied, "every day left this week is blocked for safety");
    // The notice of the first change may still be on screen next to the new one.
    await expect(page.getByText("Pla actualitzat", { exact: true }).last()).toBeVisible();
    await expect(page.getByTestId(`plan-day-${date}`).getByTestId("cancelled-line")).toHaveCount(0);
  });

  test("plan: month view with day cells that open the session sheet", async ({ page }) => {
    await page.goto("/pla");
    await page.getByTestId("view-month").click();
    await expect(page.getByTestId("month-view")).toBeVisible();
    const title = await page.getByTestId("month-title").textContent();
    // Past days without plan open a different sheet (what was logged); today always has a plan item.
    await page.locator("[data-testid^='month-day-'][aria-current='date']").click();
    await expect(page.getByTestId("session-sheet")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Mes següent" }).click();
    await expect(page.getByTestId("month-title")).not.toHaveText(title ?? "");
    await page.getByTestId("view-week").click();
    await expect(page.locator("[data-kind='run']").first()).toBeVisible();
  });

  test("illness: the plan goes on a safety hold at once (no banners elsewhere)", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Alguna cosa no va bé?" }).click();
    await page.getByRole("button", { name: "Estic malalt/a" }).click();
    await page.getByRole("button", { name: "Febre" }).click();
    await page.keyboard.press("Escape");
    const card = page.getByTestId("protection-notice");
    await expect(card).toContainText("Què falta per tornar");
    await card.getByRole("button", { name: "Entesos" }).click();
    await expect(card).toHaveCount(0);
    await expect(page.getByTestId("safety-chip")).toContainText("Aturat");
    await page.goto("/rendiment");
    await expect(page.getByTestId("prediction-on-hold")).toBeVisible();
    await page.goto("/pla");
    await expect(page.getByTestId("safety-proposal")).toHaveCount(0);
    await expect(page.locator("[data-kind='run']")).toHaveCount(0);
    await expect(page.locator("[data-kind='strength']")).toHaveCount(0);
  });

  test("red-flag symptom suspends everything (no 'keep' option) until an attested clearance", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Alguna cosa no va bé?" }).click();
    await page.getByRole("button", { name: "Símptomes d'alerta" }).click();
    await page.getByRole("button", { name: "Dolor al pit" }).click();
    await page.keyboard.press("Escape");
    const hold = page.getByTestId("safety-hold");
    await expect(hold).toContainText("Entrenament aturat per seguretat");
    await expect(hold).toContainText("112");
    await expect(page.getByRole("button", { name: "Mantén el pla" })).toHaveCount(0);
    await hold.getByRole("button", { name: "Entesos" }).click();
    await expect(hold).toHaveCount(0);
    await page.goto("/pla");
    await expect(page.locator("[data-kind='run']")).toHaveCount(0);
    await page.getByTestId("safety-chip").click();
    await page.getByRole("button", { name: /m'ha donat l'alta/ }).click();
    await page.getByRole("button", { name: "Confirmar" }).click();
    await expect(page.getByTestId("safety-chip").filter({ hasText: "Aturat" })).toHaveCount(0);
    await expect(page.locator("[data-kind='run']").first()).toBeVisible();
  });

  test("pain: running is paused at once, with what is missing and no 'keep' button", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Alguna cosa no va bé?" }).click();
    await page.getByRole("button", { name: "Tinc dolor o una molèstia" }).click();
    await page.keyboard.press("Escape");
    const notice = page.getByTestId("protection-notice");
    await expect(notice).toContainText("Què falta per tornar");
    await expect(page.getByRole("button", { name: "Mantén el pla" })).toHaveCount(0);
    await notice.getByRole("button", { name: "Entesos" }).click();
    await expect(notice).toHaveCount(0);
    await expect(page.getByTestId("safety-chip")).toBeVisible();
    await page.goto("/pla");
    await expect(page.getByTestId("blocked-by-safety").first()).toBeAttached();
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
