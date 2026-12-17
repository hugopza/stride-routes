import { expect, test } from "@playwright/test";

test("the privacy page names what is stored and who receives it", async ({ page }) => {
  await page.goto("/privadesa");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Quines dades es desen i qui les rep");
  for (const service of ["Supabase", "Vercel", "Intervals.icu", "openrouteservice", "OpenFreeMap"]) {
    await expect(page.getByRole("listitem").filter({ hasText: new RegExp(`^${service.replace(".", "\\.")}`) })).toHaveCount(1);
  }
});

test("demo mode keeps its plan and never shows the setup nor the account deletion", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("week-strip")).toBeVisible();
  await expect(page.getByTestId("first-setup")).toHaveCount(0);
  await page.goto("/configuracio");
  await expect(page.getByTestId("tech-info")).toBeVisible();
  await expect(page.getByTestId("account-card")).toHaveCount(0);
});
