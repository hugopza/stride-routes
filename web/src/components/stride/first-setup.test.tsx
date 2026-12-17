import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import HomePage from "@/app/page";
import { DemoRepository } from "@/lib/repo/demo";
import { memoryStore } from "@/lib/repo/storage";
import { createInitialPlan } from "@/lib/engine";
import { addDays, dateInTz } from "@/lib/time";
import type { Activity, Availability, NewPlanVersion, PlanVersion, Profile, Race } from "@/lib/types";
import { saveEarlierRun } from "@/lib/earlier-runs";
import { StrideProvider, engineFor, useStride, type StrideData } from "./stride-provider";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));

/** An account somebody has just created: nothing but an empty profile. */
class NewAccount extends DemoRepository {
  // @ts-expect-error the demo store stands in for the account store
  readonly mode = "supabase" as const;
  race: Race | null = null;
  days: Availability | null = null;
  runs: Activity[] = [];
  saved: PlanVersion[] = [];
  profile: Profile = { id: "a", displayName: "", timezone: "Europe/Madrid", locale: "ca", birthYear: null, maxHr: null, restingHr: null, units: "metric", updatedAt: "" };
  async currentUserId() { return "user-a"; }
  async getProfile() { return this.profile; }
  async saveProfile(p: Profile) { this.profile = p; }
  async getRace() { return this.race; }
  async saveRace(r: Race) { this.race = r; }
  async getAvailability() { return this.days ?? [0, 1, 2, 3, 4, 5, 6].map((w) => ({ weekday: w as 0, available: true, maxMinutes: 60, gym: false })); }
  async availabilityAnswered() { return this.days !== null; }
  async saveAvailability(a: Availability) { this.days = a; }
  async listActivities() { return this.runs; }
  async listCheckins() { return []; }
  async listPredictions() { return []; }
  async listPlanVersions() { return this.saved; }
  async getActivePlan() { return this.saved.at(-1) ?? null; }
  async savePlanVersion(input: NewPlanVersion) {
    const v = { ...input, id: `v${this.saved.length + 1}`, version: this.saved.length + 1, createdAt: new Date().toISOString(), engineVersion: "", revertedAt: null, basedOnId: null } as PlanVersion;
    this.saved = [...this.saved, v];
    return v;
  }
  async isSynthetic() { return false; }
}

const show = (repo: NewAccount) => render(<StrideProvider repository={repo} activitySync={{ state: async () => null, run: async () => false }}><HomePage /></StrideProvider>);
const go = () => userEvent.click(screen.getByRole("button", { name: "Continuar" }));
const title = (name: RegExp) => screen.findByRole("heading", { level: 1, name });

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ state: "other_account" })));
});

describe("first-time setup", () => {
  it("plans nothing until the person has answered, then makes a careful plan and says what it does not know", async () => {
    const repo = new NewAccount(memoryStore());
    show(repo);
    await title(/benvinguda/);
    expect(repo.saved).toEqual([]);
    await userEvent.type(screen.getByLabelText(/Com et dius/), "Corredor A");
    await go();
    await title(/Quina cursa/);
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
    await go();
    expect(screen.getByRole("alert").textContent).toMatch(/nom de la cursa/);
    await userEvent.click(screen.getByRole("button", { name: /Encara no en tinc cap/ }));

    await title(/Quins dies/);
    const days = screen.getByRole("group", { name: /Dies que pots entrenar/ });
    expect(within(days).queryAllByRole("button", { pressed: true })).toEqual([]);
    await userEvent.click(within(days).getByRole("button", { name: "Dimarts" }));
    await go();
    expect(screen.getByRole("alert").textContent).toMatch(/dos dies/);
    for (const d of ["Dijous", "Diumenge"]) await userEvent.click(within(days).getByRole("button", { name: d }));
    await go();

    await title(/Què has corregut/);
    expect(screen.getByTestId("setup-known").textContent).toMatch(/Encara no tinc cap carrera/);
    expect(repo.saved).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Fer el meu pla" }));
    expect(await screen.findByTestId("no-history")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Connectar el rellotge/ })).toBeNull(); // not offered here
    expect(repo.saved).toHaveLength(1);
    const items = repo.saved[0].items.filter((i) => i.type !== "rest");
    expect(items.length).toBeGreaterThan(0);
    for (const i of items) {
      expect(["easy", "long"]).toContain(i.type);
      expect(i.targetDurationSec).toBeLessThanOrEqual(45 * 60);
      expect([1, 3, 6]).toContain((new Date(`${i.date}T12:00:00Z`).getUTCDay() + 6) % 7);
    }
    expect(repo.days!.filter((d) => d.available).map((d) => d.weekday)).toEqual([1, 3, 6]);
  });

  it("goes on where it was left, with the answers already given", async () => {
    const repo = new NewAccount(memoryStore());
    repo.profile.displayName = "Corredor A";
    const first = show(repo);
    await title(/Quina cursa/);
    await userEvent.click(screen.getByRole("button", { name: /Encara no en tinc cap/ }));
    await title(/Quins dies/);
    first.unmount();
    show(repo);
    await title(/Quins dies/);
    await userEvent.click(screen.getByRole("button", { name: /Enrere/ }));
    await title(/Quina cursa/);
  });

  it("an account that already has a plan never sees it, even without race or answers", async () => {
    const repo = new NewAccount(memoryStore());
    const engine = engineFor({ today: dateInTz(new Date()), profile: repo.profile, race: null, availability: await repo.getAvailability(), preferences: await repo.getPreferences(), activities: [], checkins: [] });
    await repo.savePlanVersion(createInitialPlan(engine, new Date().toISOString()).next);
    show(repo);
    expect(await screen.findByText(/^Hola/)).toBeTruthy();
    expect(screen.queryByTestId("first-setup")).toBeNull();
    expect(repo.saved).toHaveLength(1);
  });
});

describe("runs from before the first plan", () => {
  async function account(runs: number) {
    const repo = new NewAccount(memoryStore());
    repo.days = [0, 1, 2, 3, 4, 5, 6].map((w) => ({ weekday: w as 0, available: [1, 3, 6].includes(w), maxMinutes: 90, gym: false }));
    const today = dateInTz(new Date());
    const run = (daysAgo: number): Activity => ({ id: `r${daysAgo}`, provenance: "manual", externalId: null, startLocal: `${addDays(today, -daysAgo)}T08:00`, distanceM: 9000, movingTimeSec: 3240, elapsedTimeSec: null, avgHr: null, rpeMin: 4, rpeMax: null, notes: null, sport: "run", createdAt: "" });
    repo.runs = Array.from({ length: runs }, (_, i) => run(2 + i * 2));
    let data: StrideData | null = null;
    function Probe() { data = useStride().data; return null; }
    const base = { today, profile: repo.profile, race: null, availability: repo.days, preferences: await repo.getPreferences(), activities: [], checkins: [] };
    await repo.savePlanVersion(createInitialPlan(engineFor(base), new Date().toISOString()).next);
    render(<StrideProvider repository={repo} activitySync={{ state: async () => null, run: async () => false }}><Probe /></StrideProvider>);
    await waitFor(() => expect(data).not.toBeNull());
    return { repo, run, data: () => data! };
  }
  const total = (v: PlanVersion) => v.items.reduce((s, i) => s + (i.targetDistanceM ?? 0), 0);

  it("make the plan again while little is known", async () => {
    const { repo, run, data } = await account(8);
    const before = repo.saved.at(-1)!;
    expect(await saveEarlierRun(repo, data(), run(1))).toBe(true);
    expect(total(repo.saved.at(-1)!)).toBeGreaterThan(total(before));
  });
  it("change nothing for somebody with a history, nor when the run is from after the plan", async () => {
    const { repo, run, data } = await account(12);
    const n = repo.saved.length;
    expect(await saveEarlierRun(repo, data(), run(1))).toBe(false);
    const few = await account(2);
    expect(await saveEarlierRun(few.repo, few.data(), few.run(0))).toBe(false);
    expect(repo.saved).toHaveLength(n);
  });
});
