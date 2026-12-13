/**
 * Lives a whole preparation day by day through what the app does when it is opened: `load` (the
 * provider), the demo repository and the same answers the screens save. Test support only.
 */
import { vi } from "vitest";
import { load, type StrideData } from "@/components/stride/stride-provider";
import { saveEffort } from "@/components/stride/effort-sheet";
import { seasonOutline } from "@/lib/engine";
import { engineFor, protectedCopy } from "@/components/stride/stride-provider";
import { DEMO_KEY, DemoRepository } from "@/lib/repo/demo";
import { browserStore } from "@/lib/repo/storage";
import { painGone, painQuestions } from "@/lib/pain";
import { returnSteps } from "@/lib/protection";
import { prng, type DemoDB } from "@/lib/demo/seed";
import { addDays, diffDays } from "@/lib/time";
import type { NewCheckIn } from "@/lib/repo/types";
import type { Activity, CheckIn, ISODate, PlanItem } from "@/lib/types";

/** What the runner does with a planned run. null = does not go out. */
export interface Outing { share?: number; slower?: number; rpe?: number | null; timeS?: number; stopped?: boolean; daysLater?: number }
export interface Scenario {
  name: string;
  run?: (i: PlanItem, n: number, type: string) => Outing | null;
  /** Other things that happen on a day, before going out. */
  morning?: (n: number, w: World) => Promise<void> | void;
  evening?: (n: number, w: World) => Promise<void> | void;
  /** First day on which the runner answers that it has passed. */
  wellFrom?: number;
}
export interface World { repo: DemoRepository; today: ISODate; start: ISODate; add: (a: Partial<Activity>) => Promise<string>; say: (c: Partial<NewCheckIn>) => Promise<CheckIn>; data: () => Promise<StrideData> }
export interface DayLog { n: number; date: ISODate; planned: PlanItem[]; runKm: number; type: string | null; reason: string; next: string[]; level: string | null; data: StrideData }
export interface Week { start: ISODate; km: number; long: number; runs: string[]; gym: string[]; phase: string }
export interface Life { days: DayLog[]; weeks: Week[]; problems: string[]; final: StrideData; weeksPlanned: { start: ISODate; phase: string; km: number; long: number }[] }

const RPE: Record<string, number> = { easy: 3, recovery: 2, long: 4, goal_pace: 7, intervals: 8, tempo: 7, progressive: 6, hm_specific: 7, test: 10, taper: 5 };
const km = (m: number | null | undefined) => Math.round((m ?? 0) / 100) / 10;
const coreOf = (d: StrideData, id: string) => d.plan?.core?.items.find((i) => i.id === id);
const label = (d: StrideData, i: PlanItem) => {
  const c = coreOf(d, i.id);
  const blocks = c?.run?.blocks.filter((b) => b.zone !== "easy").map((b) => `${b.reps}x${b.workMin ?? `${b.workDistanceM}m`} ${b.zone}`).join("+");
  return `${i.date.slice(5)} ${c?.sessionType ?? i.type}${i.kind === "strength" ? `:${c?.strength?.templateKey}` : ` ${km(i.targetDistanceM)}`}${blocks ? ` (${blocks})` : ""}${i.blockedBySafety ? " [pausa]" : ""}`;
};

/** Whatever is shown must be usable: every day there, dated right, on a day the runner can train. */
export function problemsOf(d: StrideData): string[] {
  const out: string[] = [];
  const core = d.plan?.core;
  if (!core) return [`${d.today}: sense pla`];
  const bad = (s: string) => out.push(`${d.today}: ${s}`);
  const ids = new Set<string>();
  const raceDay = d.race?.startLocal.slice(0, 10) ?? "";
  for (const i of core.items) {
    if (ids.has(i.id)) bad(`repetida ${i.id}`);
    ids.add(i.id);
    if (i.date < d.today) continue;
    const wd = (new Date(`${i.date}T00:00Z`).getUTCDay() + 6) % 7;
    const day = d.availability.find((a) => a.weekday === wd);
    if (i.kind === "run" && !(i.distanceM && i.distanceM > 0 && i.durationMin > 0 && i.run)) bad(`buida ${i.id}`);
    if (i.kind === "run" && (day?.available === false || i.date === raceDay)) bad(`dia impossible ${i.id}`);
    if (i.kind === "strength" && (!day?.gym || !i.strength)) bad(`gimnàs impossible ${i.id}`);
    if (i.kind === "race" && i.date !== raceDay) bad(`cursa mal datada ${i.id}`);
  }
  if (new Set(d.plan!.items.map((i) => i.id)).size !== core.items.length) bad("la pantalla i el motor no tenen les mateixes sessions");
  for (let x = d.today; x <= core.endDate; x = addDays(x, 1)) {
    const on = core.items.filter((i) => i.date === x);
    if (on.length === 0) bad(`dia sense res ${x}`);
    if (on.filter((i) => i.kind === "run").length > 1) bad(`dues curses ${x}`);
    if (on.some((i) => i.kind === "rest") && on.length > 1) bad(`descans i sessió ${x}`);
  }
  if (raceDay >= d.today && raceDay <= core.endDate && !core.items.some((i) => i.kind === "race" && i.date === raceDay)) bad("falta la cursa");
  return out;
}

export async function live(db: DemoDB, start: ISODate, days: number, s: Scenario): Promise<Life> {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    return await run(db, start, days, s);
  } finally {
    vi.useRealTimers();
  }
}

async function run(db: DemoDB, start: ISODate, days: number, s: Scenario): Promise<Life> {
  localStorage.clear();
  localStorage.setItem(DEMO_KEY, JSON.stringify(db));
  const repo = new DemoRepository(browserStore());
  const out: Life = { days: [], weeks: [], problems: [], final: null as never, weeksPlanned: [] };
  const later: { on: ISODate; a: Partial<Activity> }[] = [];
  let cached: string | null = null;
  for (let n = 0; n <= days; n++) {
    const today = addDays(start, n);
    vi.setSystemTime(new Date(`${today}T06:30:00Z`));
    const data = () => load(repo, "demo");
    const add = async (a: Partial<Activity>) => {
      const raw = JSON.parse(localStorage.getItem(DEMO_KEY)!) as DemoDB;
      const id = a.id ?? `run-${today}-${raw.activities.length}`;
      raw.activities.push({ id, provenance: "manual", externalId: null, startLocal: `${today}T19:00`, distanceM: 5000, movingTimeSec: 1800, elapsedTimeSec: null, avgHr: null, rpeMin: null, rpeMax: null, notes: null, sport: "run", createdAt: `${today}T19:00:00Z`, stoppedEarly: false, ...a });
      localStorage.setItem(DEMO_KEY, JSON.stringify(raw));
      return id;
    };
    const say = (c: Partial<NewCheckIn>) => repo.addCheckin({ date: today, kind: "pre", feeling: null, reasons: [], pain: false, painNote: null, rpe: null, activityId: null, ...c });
    const w: World = { repo, today, start, add, say, data };

    // Without connection the day starts from the copy of the last one.
    if (cached) out.problems.push(...problemsOf(protectedCopy(JSON.parse(cached) as StrideData, today)).filter((p) => !p.includes("dia sense res")).map((p) => `còpia ${p}`));
    await s.morning?.(n, w);
    let d = await data();
    // Answers what the app asks for, once it has passed.
    if (n >= (s.wellFrom ?? 0)) {
      for (const q of painQuestions(d.checkins, d.activities, today, true)) await repo.addCheckin(painGone(today, q.note, true));
      d = await data();
      const { action } = returnSteps(d.engine.recovery, today);
      if (action === "symptomFree") await say({ symptomFree: true });
      if (action === "walking") await say({ walkingPainFree: true });
      if (action === "heat") await say({ painDetails: { heatReturn: { symptomFree: true, conditionsOk: true } } });
      if (action) d = await data();
    }
    const why = returnSteps(d.engine.recovery, today);
    out.problems.push(...problemsOf(d));
    const planned = d.plan!.items.filter((i) => i.date === today);
    const log: DayLog = { n, date: today, planned, runKm: 0, type: null, reason: d.autoChange?.reason ?? "", next: d.plan!.items.filter((i) => i.date >= today && i.date <= addDays(today, 8) && i.type !== "rest").map((i) => label(d, i)), level: why.steps[0] ?? null, data: d };

    vi.setSystemTime(new Date(`${today}T20:00:00Z`));
    for (const x of later.filter((x) => x.on === today)) {
      await add(x.a);
      log.runKm += km(x.a.distanceM);
    }
    for (const i of planned) {
      if (i.kind === "strength" && !i.blockedBySafety) await repo.setPlanItemStatus(i.id, "done");
      if (i.kind !== "run" || i.blockedBySafety) continue;
      const type = coreOf(d, i.id)?.sessionType ?? i.type;
      log.type = type;
      const o = s.run ? s.run(i, n, type) : {};
      if (!o) continue;
      const test = type === "test" && o.timeS !== undefined;
      const distanceM = test ? 10_000 : Math.round((i.targetDistanceM ?? 0) * (o.share ?? 1));
      const movingTimeSec = test ? o.timeS! : Math.round((i.targetDurationSec ?? 0) * (o.share ?? 1) * (o.slower ?? 1));
      const rpe = o.rpe === undefined ? (RPE[type] ?? 4) : o.rpe;
      const a = { distanceM, movingTimeSec, rpeMin: rpe, rpeMax: rpe, stoppedEarly: o.stopped ?? false };
      if (o.daysLater) {
        const on = addDays(today, o.daysLater);
        later.push({ on, a: { ...a, startLocal: `${on}T19:00` } });
        continue;
      }
      const id = await add(a);
      log.runKm += km(distanceM);
      if (test) await saveEffort(repo, await data(), id, { effort: "test", stoppedEarly: false });
    }
    // After an easy run on the way back, the button that says it did not hurt.
    if (log.runKm > 0 && n >= (s.wellFrom ?? 0) && returnSteps((await data()).engine.recovery, today).action === "painFreeRun") await say({ painFreeRun: true });
    await s.evening?.(n, w);
    const night = await data();
    out.problems.push(...problemsOf(night).map((p) => `vespre ${p}`));
    cached = JSON.stringify(night);
    out.days.push(log);
    if (n === 0) {
      const o = seasonOutline(engineFor(night), night.plan!.core);
      out.weeksPlanned = (o?.weeks ?? []).map((x) => ({ start: x.startDate, phase: x.phase, km: km(x.targetWeeklyM), long: km(x.longRunM) }));
    }
    const first = addDays(today, -((new Date(`${today}T00:00Z`).getUTCDay() + 6) % 7));
    if (out.weeks.at(-1)?.start !== first) out.weeks.push({ start: first, km: 0, long: 0, runs: [], gym: [], phase: coreOf(d, planned[0]?.id ?? "")?.phase ?? "" });
    const week = out.weeks.at(-1)!;
    const before = week.km;
    week.km = Math.round((week.km + log.runKm) * 10) / 10;
    if (log.runKm > 0 && log.type === "long") week.long = log.runKm;
    if (week.km > before) week.runs.push(`${today.slice(8)} ${planned.filter((i) => i.kind === "run").map((i) => label(d, i).slice(6)).join()} → ${Math.round(log.runKm * 10) / 10}`);
    week.gym.push(...planned.filter((i) => i.kind === "strength" && !i.blockedBySafety).map((i) => coreOf(d, i.id)!.strength!.templateKey));
    out.final = night;
  }
  return out;
}

/* ------------------------------- scenarios ------------------------------- */

const hard = (type: string) => !["easy", "recovery", "long", "test", "taper"].includes(type);
/** Day `n` counts from a Monday, `days` before the race. The ten-kilometre test falls near day 28–42. */
export function scenarios(test10S: number): Scenario[] {
  const ran: Scenario["run"] = (_i, _n, type) => (type === "test" ? { timeS: test10S } : {});
  const on = (at: number, o: Outing | null, only: (type: string) => boolean = () => true): Scenario["run"] => {
    let used = false;
    return (i, n, type) => {
      if (!used && n >= at && only(type)) {
        used = true;
        return o;
      }
      return ran(i, n, type);
    };
  };
  const rnd = prng(11);
  const once = (at: number, f: (w: World) => Promise<unknown>) => async (n: number, w: World) => void (n === at && (await f(w)));
  const pain = (severity: number, more = {}) => once(16, (w) => w.say({ pain: true, painNote: "genoll", painDetails: { severity, ...more } }));
  return [
    { name: "tot fet", run: ran },
    { name: "barreja realista", run: (_i, _n, type) => (type === "test" ? { timeS: test10S } : rnd() < 0.08 ? null : { share: rnd() < 0.25 ? 0.85 : 1, slower: rnd() < 0.2 ? 1.06 : 1, ...(rnd() < 0.5 ? { rpe: null } : {}) }) },
    { name: "sessió clau fallida", run: on(7, { share: 0.6, rpe: 10 }, hard) },
    { name: "tirada llarga escurçada", run: on(14, { share: 0.5, stopped: true }, (x) => x === "long") },
    { name: "tirada massa llarga", run: on(14, { share: 1.5, rpe: 7 }, (x) => x === "long") },
    { name: "cursa no planificada", run: ran, evening: once(12, (w) => w.add({ distanceM: 6000, movingTimeSec: 2000, rpeMin: 4, rpeMax: 4 })) },
    { name: "sessió feta l'endemà", run: on(7, { daysLater: 1 }, hard) },
    { name: "setmana perduda", run: (i, n, type) => (n >= 14 && n <= 20 ? null : ran(i, n, type)) },
    { name: "dolor lleu", run: ran, morning: pain(2), wellFrom: 18 },
    { name: "dolor fort", run: ran, morning: pain(6), wellFrom: 20 },
    { name: "febre", run: ran, morning: once(16, (w) => w.say({ illness: ["fever"] })), wellFrom: 19 },
    { name: "malestar per calor", run: ran, morning: once(16, (w) => w.say({ heat: true })), wellFrom: 17 },
    { name: "10 km en 40:30", run: (i, n, x) => (x === "test" ? { timeS: 2430 } : {}) },
    { name: "10 km en 41:15", run: (i, n, x) => (x === "test" ? { timeS: 2475 } : {}) },
    { name: "10 km en 45:00", run: (i, n, x) => (x === "test" ? { timeS: 2700 } : {}) },
    { name: "10 km no fet", run: (i, n, x) => (x === "test" ? null : {}) },
    { name: "activitat duplicada", run: ran, evening: once(14, async (w) => {
      const a = (await w.repo.listActivities()).find((x) => x.startLocal.startsWith(w.today) && x.sport === "run");
      if (a) await w.add({ ...a, id: "copy", provenance: "strava", externalId: "s1", startLocal: `${w.today}T19:01` });
    }) },
    { name: "activitat editada", run: ran, morning: once(15, async (w) => {
      const raw = JSON.parse(localStorage.getItem(DEMO_KEY)!) as DemoDB;
      const a = raw.activities.find((x) => x.startLocal.startsWith(addDays(w.today, -1)) && x.sport === "run");
      if (a) Object.assign(a, { distanceM: a.distanceM! * 0.5, movingTimeSec: a.movingTimeSec! * 0.5 });
      localStorage.setItem(DEMO_KEY, JSON.stringify(raw));
    }) },
  ];
}
export const weekOf = (n: number) => Math.floor(n / 7);
export const daysBetween = (a: ISODate, b: ISODate) => diffDays(b, a);

/** One line per week, and what the plan did the day after something happened. */
export function tell(l: Life, at?: number): string {
  const rows = l.weeks.map((w) => `${w.start} ${w.phase.padEnd(8)} ${String(w.km).padStart(5)} km  llarga ${String(w.long).padStart(5)}  ${w.runs.join(" | ")}  gym ${w.gym.map((g) => g.split("_").map((x) => x[0]).join("")).join(",")}`);
  const change = at === undefined ? [] : [at, at + 1, at + 3].filter((n) => l.days[n]).map((n) => `  dia ${n} ${l.days[n]!.date} [${l.days[n]!.reason}] ${l.days[n]!.level ?? ""}\n    ${l.days[n]!.next.join(" · ")}`);
  return [...rows, ...change, `problemes: ${l.problems.length} ${l.problems.slice(0, 6).join(" | ")}`].join("\n");
}
