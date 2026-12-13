import { describe, expect, it } from "vitest";
import { live, problemsOf, scenarios, type Life } from "@/test/live-season";
import { protectedCopy } from "@/components/stride/stride-provider";
import { DEMO_KEY } from "@/lib/repo/demo";
import { engineFor } from "@/components/stride/stride-provider";
import { rebuildPlan, seasonOutline } from "./engine";
import type { DemoDB } from "./demo/seed";
import { addDays } from "./time";
import type { ISODate } from "./types";
import { DAYS, RACE_DAY, START, syntheticRunner } from "./whole-season.test-data";

/* The whole preparation, every day through the app's own path. A fictional runner. */
const all = scenarios(2475);
const named = (name: string) => all.find((s) => s.name === name)!;
const LONG = 240_000;
const core = (l: Life, n: number) => l.days[n]!.data.plan!.core!;
/** Runs planned as seen on day `n`, from that day on. */
const runs = (l: Life, n: number) => core(l, n).items.filter((i) => i.kind === "run" && i.date >= addDays(START, n));
const key = (type: string) => !["easy", "recovery", "long"].includes(type);

describe("a whole preparation, day by day", () => {
  it("everything done: every week there, its blocks in order, the test, the taper and the race at 08:30", async () => {
    const l = await live(syntheticRunner(), START, DAYS, named("tot fet"));
    expect(l.problems).toEqual([]);
    expect(l.weeks).toHaveLength(11);
    expect(l.weeksPlanned).toHaveLength(11);
    for (const w of l.weeks) expect(w.km, w.start).toBeGreaterThan(0);
    // Chest, back, shoulders, arms, legs and core every week but the last one.
    for (const w of l.weeks.slice(0, -1)) expect([...new Set(w.gym)].sort(), w.start).toEqual(["chest_back", "chest_shoulders_arms", "legs_core_light"]);
    const phases = l.days.map((d) => core(l, d.n).items.find((i) => i.date === d.date)?.phase);
    const order = ["base", "aerobic_development", "specific", "taper", "race"];
    const seen = phases.filter((p, i) => p && p !== phases[i - 1]).map((p) => order.indexOf(p as string)).filter((i) => i >= 0);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    const done = l.days.map((d) => d.type);
    expect(done.filter((t) => t === "test")).toHaveLength(1);
    const testDay = done.indexOf("test");
    expect(DAYS - testDay).toBeGreaterThanOrEqual(28);
    expect(done.slice(testDay + 1).filter((t) => t === "goal_pace").length).toBeGreaterThanOrEqual(3);
    // The biggest week is neither the first nor in the last two, and race week is much smaller.
    const km = l.weeks.map((w) => w.km);
    const peak = Math.max(...km);
    expect(km.indexOf(peak)).toBeGreaterThan(5);
    expect(km.indexOf(peak)).toBeLessThan(9);
    expect(km[10]!).toBeLessThan(peak * 0.6);
    expect(Math.max(...l.weeks.map((w) => w.long))).toBeGreaterThan(15);
    const race = core(l, DAYS).items.filter((i) => i.kind === "race");
    expect(race).toHaveLength(1);
    expect(race[0]).toMatchObject({ date: RACE_DAY });
    expect(l.final.race?.startLocal).toContain(`${RACE_DAY}T08:30`);
    expect(core(l, DAYS - 6).items.some((i) => i.kind === "run" && (i.sessionType === "taper" || i.isHard) && i.date < RACE_DAY && i.date >= addDays(RACE_DAY, -6))).toBe(true);
  }, LONG);

  it("a realistic mix: shorter, slower, missed and without effort. It still grows, tapers and reaches the race", async () => {
    const l = await live(syntheticRunner(), START, DAYS, named("barreja realista"));
    expect(l.problems).toEqual([]);
    const km = l.weeks.map((w) => w.km);
    expect(Math.max(...km.slice(5, 9))).toBeGreaterThan(Math.max(...km.slice(0, 3)));
    expect(km[10]!).toBeLessThan(Math.max(...km) * 0.65);
  }, LONG);
});

describe("what the plan does the next day", () => {
  const lived = async (name: string, days: number) => {
    const l = await live(syntheticRunner(), START, days, named(name));
    expect(l.problems, name).toEqual([]);
    return l;
  };
  const nextKey = (l: Life, n: number) => runs(l, n).find((i) => key(i.sessionType))!;
  const work = (i: { run: { intensityMinutes: { moderate: number; high: number } } | null }) => i.run!.intensityMinutes.moderate + i.run!.intensityMinutes.high;

  it("a failed key session makes the next one smaller; a long run cut short does not raise the next", async () => {
    const usual = await lived("tot fet", 21);
    const failed = await lived("sessió clau fallida", 8);
    expect(work(nextKey(failed, 8))).toBeLessThan(work(nextKey(usual, 8)));
    const cut = await lived("tirada llarga escurçada", 21);
    const long = (l: Life) => runs(l, 20).find((i) => i.sessionType === "long")!.distanceM!;
    expect(long(cut)).toBeLessThanOrEqual(long(usual));
  }, LONG);

  it("a run too long or not planned takes from the days after it, never adds", async () => {
    const usual = await lived("tot fet", 20);
    const week = (l: Life, n: number) => runs(l, n).filter((i) => i.date < addDays(START, n + 7)).reduce((a, i) => a + i.distanceM!, 0);
    expect(week(await lived("tirada massa llarga", 20), 19)).toBeLessThan(week(usual, 19));
    expect(week(await lived("cursa no planificada", 13), 13)).toBeLessThanOrEqual(week(usual, 13));
  }, LONG);

  it("one missed week: an easy one back, then close to where it was, and nothing is made up", async () => {
    const l = await lived("setmana perduda", 42);
    const km = l.weeks.map((w) => w.km);
    expect(km[2]).toBe(0);
    expect(km[3]!).toBeLessThan(km[1]! * 0.75);
    expect(km[4]!).toBeGreaterThan(km[1]! * 0.8);
    expect(km[4]!).toBeLessThanOrEqual(km[1]! * 1.2);
    expect(l.weeks[4]!.long).toBeGreaterThan(l.weeks[1]!.long * 0.85);
    expect(l.weeks[4]!.long).toBeLessThanOrEqual(l.weeks[1]!.long * 1.1);
  }, LONG);

  it("pain, fever and heat pause at once and come back on their own terms", async () => {
    const mild = await lived("dolor lleu", 19);
    expect(runs(mild, 16).filter((i) => i.date < addDays(START, 22) && key(i.sessionType) && !i.blockedBySafety)).toEqual([]);
    expect(runs(mild, 19).some((i) => key(i.sessionType))).toBe(true);
    for (const name of ["dolor fort", "febre", "malestar per calor"]) {
      const l = await lived(name, 30);
      const shown = l.days[16]!.data.plan!.items.filter((i) => i.date >= addDays(START, 16) && (i.kind === "run" || i.kind === "race"));
      expect(shown.every((i) => i.blockedBySafety), name).toBe(true);
      const back = l.days.findIndex((d) => d.n > 16 && d.runKm > 0);
      expect(back, name).toBeGreaterThan(16);
      expect(["easy", "recovery", "long"], name).toContain(l.days[back]!.type);
      expect(l.days.slice(back).some((d) => d.runKm > 0 && key(d.type!)), name).toBe(true);
    }
  }, LONG);

  it("the same run from two places counts once; a corrected one counts as corrected", async () => {
    const usual = await lived("tot fet", 16);
    const twice = await lived("activitat duplicada", 16);
    expect(twice.days[15]!.data.engine.load.weeklyAvgRunDistanceM).toBeCloseTo(usual.days[15]!.data.engine.load.weeklyAvgRunDistanceM, 0);
    const edited = await lived("activitat editada", 16);
    expect(edited.days[15]!.data.engine.load.weeklyAvgRunDistanceM).toBeLessThan(usual.days[15]!.data.engine.load.weeklyAvgRunDistanceM);
  }, LONG);
});

describe("the plan in hand", () => {
  it("goal changed in the middle: the past stays, the future follows; opened days later without connection it is still right", async () => {
    const l = await live(syntheticRunner(), START, 40, named("tot fet"));
    const d = l.final;
    const race = { ...d.race!, goalTimeSec: 5100 };
    const up = rebuildPlan(engineFor({ ...d, race }), d.plan, d.history, `${d.today}T21:00:00Z`, "Cursa o objectiu actualitzats");
    const past = (items: { date: ISODate }[]) => items.filter((i) => i.date <= d.today);
    expect(past(up.next.core.items)).toEqual(past(d.plan!.core!.items));
    expect(up.validation.errors).toEqual([]);
    expect(problemsOf({ ...d, race, plan: { ...d.plan!, ...up.next } })).toEqual([]);
    expect(seasonOutline(engineFor({ ...d, race }), up.next.core)!.goalPaceSPerKm).toBeLessThan(seasonOutline(engineFor(d), d.plan!.core)!.goalPaceSPerKm!);
    const copy = protectedCopy(JSON.parse(JSON.stringify(d)), addDays(d.today, 3));
    expect(copy.plan!.items.map((i) => i.id)).toEqual(d.plan!.items.map((i) => i.id));
    expect(copy.plan!.items.every((i) => !i.blockedBySafety)).toBe(true);
  }, LONG);

  it("a plan saved by 0.3.3 moves to this version with its past and its done marks, and only the future changes", async () => {
    const before = await live(syntheticRunner(), START, 9, { name: "" });
    const db = JSON.parse(localStorage.getItem(DEMO_KEY)!) as DemoDB;
    // As 0.3.3 wrote it: its version everywhere, and none of the fields that came later.
    for (const v of db.planVersions) {
      const summary = { ...v.core!.summary };
      delete summary.anchor;
      Object.assign(v, { engineVersion: "0.3.3", core: { ...v.core!, engineVersion: "0.3.3", rulesVersion: "0.3.3", summary } });
    }
    const today = addDays(START, 10);
    const old = before.final.plan!;
    const next = await live(db, today, 1, { name: "" });
    const plan = next.days[0]!.data.plan!;
    expect(plan.reason).toBe("Pla refet amb les regles noves");
    expect(next.problems).toEqual([]);
    const past = old.core!.items.filter((i) => i.date < today);
    expect(past.length).toBeGreaterThan(0);
    expect(plan.core!.items.filter((i) => i.date < today)).toEqual(past);
    const marks = (items: { id: string; date: ISODate; status: string }[]) => items.filter((i) => i.date < today).map((i) => [i.id, i.status]);
    expect(marks(plan.items)).toEqual(marks(old.items));
    expect(marks(plan.items).some(([, s]) => s === "done")).toBe(true);
    // Every earlier version is still there, and the change is made once.
    expect(next.days[0]!.data.history.slice(0, db.planVersions.length).map((v) => v.id)).toEqual(db.planVersions.map((v) => v.id));
    expect(next.days[1]!.data.history.filter((v) => v.reason === "Pla refet amb les regles noves")).toHaveLength(1);
  }, LONG);
});
