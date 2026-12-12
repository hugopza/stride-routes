import { expect, test, type Page } from "@playwright/test";

/** Synthetic activities on a rest day (Sunday-style): injected into the local demo store. */
async function restDayWith(page: Page, acts: Array<{ id: string; sport: string; time: string }>) {
  await page.goto("/");
  await expect(page.getByTestId("week-strip")).toBeVisible();
  return page.evaluate((list) => {
    const key = "stride:demo:v1";
    const db = JSON.parse(localStorage.getItem(key)!);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(new Date());
    const prev = new Date(`${today}T12:00:00Z`);
    prev.setUTCDate(prev.getUTCDate() - 20);
    const old = prev.toISOString().slice(0, 10);
    // Today becomes a rest day in both the display items and the core plan.
    const v = db.planVersions.at(-1);
    const rest = (i: Record<string, unknown>) => ({ ...i, kind: "rest", type: "rest", title: "Descans", status: "planned", targetDistanceM: null, targetDurationSec: null });
    const keepFirst = (items: Array<Record<string, unknown>>, map: (i: Record<string, unknown>) => Record<string, unknown>) => {
      const first = items.find((i) => i.date === today)!;
      return [map(first), ...items.filter((i) => i.date !== today)];
    };
    v.items = keepFirst(v.items, rest);
    v.core.items = keepFirst(v.core.items, (i) => ({ ...i, kind: "rest", title: "Descans", run: undefined, strength: undefined, distanceM: 0, durationMin: 0, isHard: false }));
    const base = { provenance: "manual", externalId: null, elapsedTimeSec: null, avgHr: null, rpeMin: null, rpeMax: null, notes: null, createdAt: new Date().toISOString() };
    // Only the injected activities count for the recent-activity question.
    db.activities = db.activities.filter((a: { startLocal: string }) => a.startLocal.slice(0, 10) < old);
    for (const a of list) db.activities.push({ ...base, id: a.id, sport: a.sport, startLocal: `${today}T${a.time}`, distanceM: a.sport === "gym" ? null : 4000, movingTimeSec: 2400 });
    db.activities.push({ ...base, id: "old", sport: "other", startLocal: `${old}T10:00`, distanceM: 6000, movingTimeSec: 5400 });
    localStorage.setItem(key, JSON.stringify(db));
    return { today, old };
  }, acts);
}

test("rest day: synced-like activities show in the calendar and each one asks how it felt", async ({ page }) => {
  const { today, old } = await restDayWith(page, [
    { id: "walk", sport: "other", time: "00:01" },
    { id: "gym", sport: "gym", time: "00:02" },
  ]);
  await page.reload();
  await expect(page.getByTestId("actual-workouts").getByRole("listitem")).toHaveCount(2);
  await expect(page.getByTestId(`strip-unplanned-${today}`)).toBeVisible();

  const card = page.getByTestId("post-workout-card");
  for (const sport of ["Gimnàs", "Altra activitat"]) {
    await expect(card).toContainText(sport);
    await card.getByRole("button", { name: "Entrenant: Bé", exact: true }).click();
    await card.getByRole("button", { name: "RPE 4" }).click();
  }
  await expect(card).toHaveCount(0);

  await page.goto("/pla");
  await expect(page.getByTestId(`plan-day-${today}`).first().getByTestId("day-unplanned")).toHaveCount(2);
  await page.getByTestId("view-month").click();
  await expect(page.getByTestId(`month-day-${today}`)).toHaveAccessibleName(/activitat registrada: altra activitat, gimnàs/);
  if (old.slice(0, 7) !== today.slice(0, 7)) await page.getByRole("button", { name: "Mes anterior" }).click();
  await page.getByTestId(`month-day-${old}`).click();
  await expect(page.getByTestId("logged-day-sheet")).toContainText("6,0 km");
});
