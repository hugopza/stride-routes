import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";

test.describe("routes (demo mode, no ORS key)", () => {
  test("generates a labelled demo route and downloads its GPX", async ({ page }) => {
    await page.goto("/rutes");
    await expect(page.getByTestId("map-attribution")).toContainText("OpenStreetMap contributors");
    await expect(page.getByTestId("map-attribution")).toContainText("OpenFreeMap");
    await expect(page.getByTestId("map-attribution")).toContainText("openrouteservice");
    await page.getByTestId("generate-routes").click();
    const card = page.getByTestId("route-card").first();
    await expect(card).toBeVisible({ timeout: 20_000 });
    await expect(card).toContainText("Ruta de demostració");
    await expect(card.getByTestId("route-distance")).toContainText("km");
    await expect(page.getByTestId("route-safety")).toBeVisible();

    const downloadPromise = page.waitForEvent("download");
    await card.getByTestId("download-gpx").click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.gpx$/);
    const xml = await readFile((await download.path())!, "utf8");
    expect(xml).toContain("<gpx");
    expect(xml).toContain("<trkpt");
    expect(xml).toContain("OpenStreetMap");
  });

  test("plan session detail prefills the route distance", async ({ page }) => {
    await page.goto("/pla");
    await page.locator("[data-testid^='plan-day-']").filter({ hasText: /Tirada llarga|Rodatge suau/ }).first().click();
    await page.getByTestId("generate-route-from-session").click();
    await expect(page).toHaveURL(/\/rutes\?distancia=\d+/);
    await expect(page.getByLabel("Distància (km)")).not.toHaveValue("8");
    await expect(page.getByText("Distància presa de la sessió del pla")).toBeVisible();
  });
});
