import { expect, test, type Page } from "@playwright/test";

/* Demo runner only (synthetic). */

/** Edits the demo store as if the app had been used before. */
async function edit(page: Page, kind: "update" | "pain") {
  await page.goto("/");
  await expect(page.getByTestId("week-strip")).toBeVisible();
  await page.evaluate((kind) => {
    const key = Object.keys(localStorage).find((k) => (localStorage.getItem(k) ?? "").includes('"planVersions"'))!;
    const db = JSON.parse(localStorage.getItem(key)!);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Madrid" });
    if (kind === "pain") {
      const day = (n: number) => new Date(Date.now() - n * 86_400_000).toLocaleDateString("en-CA", { timeZone: "Europe/Madrid" });
      const base = { kind: "post", feeling: null, reasons: [], painNote: "genoll", rpe: null, activityId: null, createdAt: "" };
      db.checkins = [{ ...base, id: "a", date: day(8), pain: true, painDetails: null }, { ...base, id: "b", date: day(5), pain: false, painDetails: { gone: true, followUp: true } }];
    } else {
      // The active version, as the automatic change of an earlier one with a longer session.
      const now = db.planVersions.at(-1);
      const before = structuredClone(now);
      before.core.id = before.id = "earlier";
      before.status = "superseded";
      const item = before.core.items.find((i: { date: string; kind: string; title: string }) => i.date > today && i.kind === "run");
      item.title = "Rodatge més llarg";
      item.targetDistanceM = (item.targetDistanceM ?? 5000) + 2000;
      db.planVersions.splice(-1, 0, before);
      Object.assign(now, { source: "auto", createdAt: new Date().toISOString(), reason: "Pla ajustat al que has corregut" });
      now.core.parentId = "earlier";
    }
    localStorage.setItem(key, JSON.stringify(db));
  }, kind);
}

test("the plan-updated notice closes with its cross and stays closed", async ({ page }, info) => {
  await edit(page, "update");
  await page.goto("/pla");
  const notice = page.getByTestId("auto-change");
  await expect(notice).toBeVisible();
  const cross = notice.getByRole("button", { name: "Tancar l'avís del pla actualitzat" });
  const box = (await cross.boundingBox())!;
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  const text = (await notice.getByText("Pla ajustat al que has corregut").evaluate((e) => {
    const r = document.createRange();
    r.selectNodeContents(e);
    return r.getBoundingClientRect().right;
  }));
  expect(text).toBeLessThanOrEqual(box.x + 14);
  await page.screenshot({ path: info.outputPath("notice.png") });
  await cross.click();
  await expect(notice).toHaveCount(0);
  await page.reload();
  await expect(page.locator("[data-kind='run']").first()).toBeVisible();
  await expect(notice).toHaveCount(0);
});

test("a past discomfort that needs an answer comes before the list of activities", async ({ page }, info) => {
  await edit(page, "pain");
  await page.goto("/activitats");
  const card = page.getByTestId("pain-history");
  await expect(card).toHaveCount(1);
  await expect(card.getByRole("button", { name: "Digues quin nivell tenia" })).toBeInViewport();
  expect(await page.getByTestId("activity-list").locator("> li").count()).toBeGreaterThan(5);
  await page.screenshot({ path: info.outputPath("pain-first.png") });

  // Nothing left to answer: one line, also after the next visit.
  await card.getByRole("button", { name: "Digues quin nivell tenia" }).click();
  await card.getByRole("button", { name: "Dolor 2" }).click();
  await expect(page.getByText("Anotat com a lleu").first()).toBeVisible();
  await card.getByRole("button", { name: "No la tinguis en compte per al pla" }).click();
  await expect(card).toContainText("el pla no la té en compte");
  await page.reload();
  await expect(card).toContainText("el pla no la té en compte");
  expect((await card.boundingBox())!.height).toBeLessThan(60);
  await page.screenshot({ path: info.outputPath("pain-line.png") });
});
