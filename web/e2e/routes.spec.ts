import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

const card = (page: Page) => page.getByTestId("route-card").first();

test.describe("routes (demo mode, no ORS key)", () => {
  // Searches are limited per IP (5 a minute) and that stays on: every test is another fictional visitor.
  test.beforeEach(async ({ page }, info) => {
    await page.route("**/api/routes", (r) => r.continue({ headers: { ...r.request().headers(), "x-forwarded-for": `test-${info.testId}` } }));
  });

  test("finds a labelled demo route, explains it and gives its GPX", async ({ page }) => {
    // The share sheet cannot be driven from a test: without it the file is downloaded.
    await page.addInitScript(() => Object.defineProperty(navigator, "canShare", { value: undefined }));
    await page.goto("/rutes");
    for (const source of ["OpenStreetMap contributors", "OpenFreeMap", "openrouteservice"]) {
      await expect(page.getByTestId("map-attribution")).toContainText(source);
    }
    await page.getByTestId("generate-routes").click();
    await expect(card(page)).toBeVisible({ timeout: 20_000 });
    await expect(card(page)).toContainText("Ruta de demostració");
    await expect(card(page).getByTestId("route-distance")).toContainText("km");
    await expect(card(page).getByTestId("route-why")).not.toBeEmpty();
    await expect(page.getByTestId("route-safety")).toBeVisible();

    const downloadPromise = page.waitForEvent("download");
    await card(page).getByTestId("download-gpx").click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.gpx$/);
    const xml = await readFile((await download.path())!, "utf8");
    for (const part of ["<gpx", "<trkpt", "OpenStreetMap"]) expect(xml).toContain(part);

    await page.getByTestId("watch-help").getByText("Apple Watch").first().click();
    await expect(page.getByText("sense subscripció")).toBeVisible();
  });

  test("one tap from a session: the route is searched on arrival, for that session", async ({ page }) => {
    await page.goto("/pla");
    await page.locator("[data-testid^='plan-day-']").filter({ hasText: /Tirada llarga|Rodatge suau/ }).first().click();
    await page.getByTestId("generate-route-from-session").click();
    await expect(page).toHaveURL(/\/rutes\?distancia=\d+&per=(easy|long)/);
    await expect(page.getByTestId("route-session")).toContainText("km");
    await expect(card(page)).toBeVisible({ timeout: 20_000 });
  });

  test("fast session: marks where to run fast", async ({ page }) => {
    await page.goto("/rutes?distancia=8800&per=quality&feina=1800&escalfament=2000&sessio=Ritme");
    await expect(card(page).getByTestId("route-why")).toContainText("El millor tram per a la part ràpida", { timeout: 20_000 });
  });

  test("keeps a route, offers it for a similar session and deletes it", async ({ page }) => {
    await page.goto("/rutes?distancia=8000&per=easy&sessio=Rodatge");
    await expect(card(page)).toBeVisible({ timeout: 20_000 });
    await card(page).getByTestId("keep-route").click();
    await expect(card(page).getByTestId("keep-route")).toHaveAttribute("aria-pressed", "true");
    await page.goto("/rutes?distancia=8200&per=easy&sessio=Un%20altre");
    const row = page.getByTestId("kept-fits").getByTestId("kept-route");
    await expect(row).toContainText("Rodatge");
    await row.getByRole("button", { name: /Treu/ }).click();
    await expect(page.getByTestId("kept-fits")).toHaveCount(0);
  });

  test("explains a failure in plain words", async ({ page }) => {
    await page.route("**/api/routes", (r) =>
      r.fulfill({ status: 422, json: { code: "no_valid_route", message: "Cap ruta bona.", details: { dominant: "unsuited_for_session" } } }),
    );
    await page.goto("/rutes?distancia=8000&per=intervals");
    await expect(page.locator("main").getByRole("alert")).toContainText("Cap ruta bona.");
    await expect(page.getByRole("button", { name: "Busca una ruta normal" })).toBeVisible();
  });
});
