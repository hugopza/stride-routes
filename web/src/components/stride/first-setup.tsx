"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ChevronLeft, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createInitialPlan } from "@/lib/engine";
import { parseDuration, formatDuration } from "@/lib/format";
import { fetchStatus, requestSync, type IntervalsStatus } from "@/lib/intervals/sync-client";
import { RACE_DISTANCES } from "@/lib/races";
import { STORAGE_PREFIX, browserStore } from "@/lib/repo/storage";
import { addDays, diffDays, isNonexistentLocalTime } from "@/lib/time";
import type { Availability, Preferences, Race, Weekday } from "@/lib/types";
import { IntervalsConnect } from "./intervals-connect";
import { WD_SHORT } from "./plan-actions";
import { useStride, type StrideData } from "./stride-provider";

const STEPS = 4;
const MINUTES = [30, 45, 60, 75, 90, 120];
const selectCls = "h-12 w-full rounded-xl border border-input bg-background px-3 text-base";
/** Weeks under which a race with no recorded run is called out. */
const SHORT_NOTICE_WEEKS = 8;

const stepKey = (scope: string) => `${STORAGE_PREFIX}setup:${scope}`;
/** Where it was left on this device; elsewhere, after the last question already answered. */
function readStep(data: StrideData): number {
  const n = Number(browserStore().get(stepKey(data.decisionScope)));
  if (Number.isInteger(n) && n >= 1 && n <= STEPS) return n;
  return data.setup?.daysAnswered ? 4 : data.race ? 3 : data.profile?.displayName ? 2 : 1;
}
function writeStep(scope: string, n: number) {
  try {
    browserStore().set(stepKey(scope), String(n));
  } catch {
    /* not remembered: the answers are in the account anyway */
  }
}

interface StepProps {
  data: StrideData;
  next: () => Promise<void>;
}

function Actions({ busy, label = t.setup.next, onSkip }: { busy: boolean; label?: string; onSkip?: () => void }) {
  return (
    <div className="space-y-1 pt-2">
      <Button type="submit" size="lg" className="h-12 w-full text-base" disabled={busy}>
        {busy && <Loader2 className="animate-spin" aria-hidden />} {label}
      </Button>
      {onSkip && <Button type="button" variant="ghost" size="lg" className="h-11 w-full" disabled={busy} onClick={onSkip}>{t.setup.skip}</Button>}
    </div>
  );
}

function NameStep({ data, next }: StepProps) {
  const { repo } = useStride();
  const [name, setName] = useState(data.profile?.displayName ?? "");
  const [busy, run] = useBusy();
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => {
      if (data.profile && name.trim() !== data.profile.displayName) await repo.saveProfile({ ...data.profile, displayName: name.trim() });
      await next();
    }); }}>
      <div className="space-y-1.5">
        <Label htmlFor="su-name">{t.setup.name.label}</Label>
        <Input id="su-name" autoComplete="given-name" maxLength={80} className="h-12 rounded-xl" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <p className="rounded-2xl bg-surface-2 p-4 text-sm">
        {t.auth.privacy} <Link href="/privadesa" className="font-semibold underline underline-offset-4">{t.account.privacy}</Link>
      </p>
      <Actions busy={busy} />
    </form>
  );
}

function RaceStep({ data, next }: StepProps) {
  const { repo } = useStride();
  const [race, setRace] = useState<Race>(
    data.race ?? { id: "race_new", name: "", startLocal: "", timezone: data.profile?.timezone ?? "Europe/Madrid", distanceM: RACE_DISTANCES[0].m, goalTimeSec: null, notes: null, isPrimary: true },
  );
  const [goal, setGoal] = useState(race.goalTimeSec != null ? formatDuration(race.goalTimeSec) : "");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, run] = useBusy();
  const s = t.setup.race;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const goalTimeSec = goal.trim() ? parseDuration(goal) : null;
    const startLocal = race.startLocal.slice(0, 16);
    const wrong = !race.name.trim()
      ? s.noName
      : !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(startLocal) || startLocal.slice(0, 10) <= data.today
        ? s.badDate
        : isNonexistentLocalTime(startLocal, race.timezone)
          ? t.race.dstInvalid
          : goal.trim() && !goalTimeSec
            ? s.badGoal
            : null;
    setProblem(wrong);
    if (!wrong) void run(async () => {
      await repo.saveRace({ ...race, name: race.name.trim(), startLocal, goalTimeSec });
      await next();
    });
  }

  return (
    <form className="space-y-4" onSubmit={submit} noValidate>
      {problem && <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm font-medium text-destructive">{problem}</p>}
      <div className="space-y-1.5">
        <Label htmlFor="su-race">{t.race.name}</Label>
        <Input id="su-race" maxLength={120} className="h-12 rounded-xl" value={race.name} onChange={(e) => setRace({ ...race, name: e.target.value })} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="su-date">{t.race.date}</Label>
        <Input id="su-date" type="datetime-local" min={`${addDays(data.today, 1)}T00:00`} className="h-12 rounded-xl" value={race.startLocal} onChange={(e) => setRace({ ...race, startLocal: e.target.value })} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="su-dist">{s.distance}</Label>
        <select id="su-dist" className={selectCls} value={race.distanceM} onChange={(e) => setRace({ ...race, distanceM: Number(e.target.value) })}>
          {RACE_DISTANCES.map((d) => <option key={d.m} value={d.m}>{d.label}</option>)}
        </select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="su-goal">{s.goal}</Label>
        <Input id="su-goal" placeholder="1:45:00" aria-describedby="su-goal-hint" className="h-12 rounded-xl tabular" value={goal} onChange={(e) => setGoal(e.target.value)} />
        <p id="su-goal-hint" className="text-xs text-muted-foreground">{s.goalHint}</p>
      </div>
      <Actions busy={busy} onSkip={() => void run(next)} />
      <p className="text-center text-xs text-muted-foreground">{s.skipHint}</p>
    </form>
  );
}

function DayChips({ label, days, isOn, isDisabled = () => false, toggle }: { label: string; days: readonly string[]; isOn: (d: Weekday) => boolean; isDisabled?: (d: Weekday) => boolean; toggle: (d: Weekday) => void }) {
  return (
    <div role="group" aria-label={label} className="grid grid-cols-7 gap-1.5">
      {days.map((name, i) => {
        const on = isOn(i as Weekday);
        return (
          <button key={name} type="button" aria-label={name} aria-pressed={on} disabled={isDisabled(i as Weekday)} onClick={() => toggle(i as Weekday)}
            className={cn("h-12 rounded-xl border text-sm font-bold transition focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-35", on ? "border-foreground bg-foreground text-background" : "border-border bg-card")}>
            {WD_SHORT[i].toUpperCase()}
          </button>
        );
      })}
    </div>
  );
}

/** Days, time, how many runs and gym. Nothing is assumed: the person picks the days. */
function DaysStep({ data, next, answered }: StepProps & { answered: boolean }) {
  const { repo } = useStride();
  const [days, setDays] = useState<Availability>(() => (answered ? data.availability : data.availability.map((d) => ({ ...d, available: false, gym: false, maxMinutes: 60 }))));
  const [prefs, setPrefs] = useState<Preferences>(() => (answered ? data.preferences : { ...data.preferences, runDaysPerWeek: 3, gymSessionsPerWeek: 0 }));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, run] = useBusy();
  const s = t.setup.days;
  const names = t.settings.weekdays;
  const open = days.filter((d) => d.available);
  const patch = (wd: Weekday, p: Partial<Availability[number]>) => setDays(days.map((d) => (d.weekday === wd ? { ...d, ...p } : d)));
  // What was chosen may no longer fit after taking days away.
  const runs = Math.min(prefs.runDaysPerWeek, Math.max(2, open.length));
  const longDay = open.some((d) => d.weekday === prefs.longRunWeekday)
    ? prefs.longRunWeekday
    : ([...open].sort((a, b) => (b.maxMinutes ?? Infinity) - (a.maxMinutes ?? Infinity) || b.weekday - a.weekday)[0]?.weekday ?? prefs.longRunWeekday);
  const gymDays = open.filter((d) => d.gym).length;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const wrong = open.length < 2 ? s.tooFew : prefs.gymSessionsPerWeek > gymDays ? s.gymDaysMissing : null;
    setProblem(wrong);
    if (!wrong) void run(async () => {
      await repo.saveAvailability(days.map((d) => ({ ...d, gym: d.gym && d.available && prefs.gymSessionsPerWeek > 0 })));
      await repo.savePreferences({ ...prefs, runDaysPerWeek: runs, longRunWeekday: longDay });
      await next();
    });
  }

  return (
    <form className="space-y-5" onSubmit={submit}>
      {problem && <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm font-medium text-destructive">{problem}</p>}
      <DayChips label={s.which} days={names} isOn={(d) => days[d].available} toggle={(d) => patch(d, { available: !days[d].available })} />
      {open.length > 0 && (
        <ul className="divide-y divide-border rounded-2xl border border-border bg-card px-4">
          {open.map((d) => (
            <li key={d.weekday} className="flex min-h-14 items-center justify-between gap-3">
              <Label htmlFor={`su-min-${d.weekday}`} className="text-base">{names[d.weekday]}</Label>
              <select id={`su-min-${d.weekday}`} className="h-11 rounded-xl border border-input bg-background px-2 text-base" value={d.maxMinutes ?? ""} onChange={(e) => patch(d.weekday, { maxMinutes: e.target.value ? Number(e.target.value) : null })}>
                {[...new Set([...MINUTES, ...(d.maxMinutes ? [d.maxMinutes] : [])])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{s.upTo(m)}</option>)}
                <option value="">{s.noLimit}</option>
              </select>
            </li>
          ))}
        </ul>
      )}
      {open.length >= 2 && (
        <>
          <div className="space-y-1.5">
            <Label htmlFor="su-runs">{t.settings.runDays}</Label>
            <select id="su-runs" className={selectCls} value={runs} onChange={(e) => setPrefs({ ...prefs, runDaysPerWeek: Number(e.target.value) })}>
              {[2, 3, 4, 5, 6].filter((n) => n <= open.length).map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="su-long">{t.settings.longRunDay}</Label>
            <select id="su-long" className={selectCls} value={longDay} onChange={(e) => setPrefs({ ...prefs, longRunWeekday: Number(e.target.value) as Weekday })}>
              {open.map((d) => <option key={d.weekday} value={d.weekday}>{names[d.weekday]}</option>)}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="su-gym">{t.settings.gymSessions}</Label>
            <select id="su-gym" className={selectCls} value={prefs.gymSessionsPerWeek} onChange={(e) => setPrefs({ ...prefs, gymSessionsPerWeek: Number(e.target.value) })}>
              {[0, 1, 2, 3].map((n) => <option key={n} value={n}>{n === 0 ? s.noGym : n}</option>)}
            </select>
          </div>
          {prefs.gymSessionsPerWeek > 0 && (
            <div className="space-y-1.5">
              <p className="text-sm font-medium">{s.gymWhich}</p>
              <DayChips label={s.gymWhich} days={names} isOn={(d) => days[d].available && days[d].gym} isDisabled={(d) => !days[d].available} toggle={(d) => patch(d, { gym: !days[d].gym })} />
            </div>
          )}
        </>
      )}
      <Actions busy={busy} />
    </form>
  );
}

/** Past runs (from the watch or by hand), what is still unknown, and the plan. */
function HistoryStep({ data }: { data: StrideData }) {
  const { repo, reload } = useStride();
  const [status, setStatus] = useState<IntervalsStatus | null>(null);
  const [busy, run] = useBusy();
  const s = t.setup.history;
  const runs = data.activities.filter((a) => a.sport === "run").length;
  const weeks = data.race ? Math.floor(diffDays(data.today, data.race.startLocal.slice(0, 10)) / 7) : null;

  useEffect(() => {
    let live = true;
    void fetchStatus().then((x) => live && setStatus(x));
    return () => {
      live = false;
    };
  }, []);

  async function connected() {
    const r = await requestSync(false);
    if (!r.ok) toast.error(r.message ?? t.app.error);
    await reload();
    setStatus(await fetchStatus());
  }

  return (
    <div className="space-y-5">
      {status?.state === "disconnected" ? (
        <IntervalsConnect onConnected={connected} />
      ) : (
        <p className="text-sm">{status?.state === "ready" ? s.connected : s.byHand}</p>
      )}
      <div className="rounded-2xl border border-border bg-card p-4 text-sm" role="status" data-testid="setup-known">
        <p className="font-semibold">{runs > 0 ? s.known(runs) : s.unknown}</p>
        {runs === 0 && <p className="mt-1 text-muted-foreground">{s.unknownBody}</p>}
        {runs === 0 && weeks != null && weeks < SHORT_NOTICE_WEEKS && <p className="mt-2 font-medium">{s.shortNotice(weeks)}</p>}
      </div>
      <Button nativeButton={false} variant="outline" size="lg" className="h-12 w-full" render={<Link href="/activitats" />}>{s.addByHand}</Button>
      <Button size="lg" className="h-12 w-full text-base" disabled={busy} onClick={() => void run(async () => {
        await repo.savePlanVersion(createInitialPlan(data.engine, new Date().toISOString()).next);
        browserStore().remove(stepKey(data.decisionScope));
        await reload();
        toast.success(s.done);
      })}>
        {busy && <Loader2 className="animate-spin" aria-hidden />} {s.make}
      </Button>
    </div>
  );
}

function useBusy(): [boolean, (f: () => Promise<void>) => Promise<void>] {
  const [busy, setBusy] = useState(false);
  return [
    busy,
    async (f) => {
      if (busy) return;
      setBusy(true);
      try {
        await f();
      } catch {
        toast.error(t.app.error);
      } finally {
        setBusy(false);
      }
    },
  ];
}

/**
 * Shown to an account that has no plan yet. Every answer is stored in the account as it is given,
 * and the step on this device, so it can be left and continued. The rest of the app stays reachable.
 */
export function FirstSetup({ data }: { data: StrideData }) {
  const { reload } = useStride();
  const [step, setStep] = useState(() => readStep(data));
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);

  function go(n: number) {
    moved.current = true;
    writeStep(data.decisionScope, n);
    setStep(n);
  }
  useEffect(() => {
    if (!moved.current) return;
    window.scrollTo?.(0, 0);
    heading.current?.focus();
  }, [step]);

  const next = async () => {
    await reload();
    go(step + 1);
  };
  const copy = [t.setup.name, t.setup.race, t.setup.days, t.setup.history][step - 1];
  return (
    <section aria-labelledby="setup-title" className="mx-auto max-w-md pb-6" data-testid="first-setup">
      <div className="flex min-h-11 items-center justify-between">
        <p className="text-sm font-semibold text-muted-foreground">{t.setup.step(step, STEPS)}</p>
        {step > 1 && (
          <Button variant="ghost" size="lg" className="-mr-3" onClick={() => go(step - 1)}>
            <ChevronLeft aria-hidden /> {t.app.back}
          </Button>
        )}
      </div>
      <h1 id="setup-title" ref={heading} tabIndex={-1} className="mt-1 text-[1.6rem] leading-tight font-extrabold tracking-tight outline-none">{copy.title}</h1>
      <p className="mt-2 mb-6 text-muted-foreground">{copy.lead}</p>
      {step === 1 && <NameStep data={data} next={next} />}
      {step === 2 && <RaceStep key={data.race?.id ?? "new"} data={data} next={next} />}
      {step === 3 && <DaysStep data={data} next={next} answered={data.setup?.daysAnswered === true} />}
      {step === 4 && <HistoryStep data={data} />}
    </section>
  );
}

/** Says plainly why the plan is so careful while no run is known. */
export function NoHistoryNote({ data }: { data: StrideData }) {
  const hidden = data.synthetic || data.activities.some((a) => a.sport === "run");
  const [canConnect, setCanConnect] = useState(false);
  useEffect(() => {
    if (hidden) return;
    let live = true;
    void fetchStatus().then((s) => live && setCanConnect(s?.state === "disconnected"), () => undefined);
    return () => {
      live = false;
    };
  }, [hidden]);
  if (hidden) return null;
  return (
    <aside className="rounded-2xl bg-surface-2 p-4 text-sm" data-testid="no-history">
      <p className="font-semibold">{t.setup.note.title}</p>
      <p className="mt-1">{t.setup.note.body}</p>
      <p className="mt-2 flex flex-wrap gap-x-5">
        <Link href="/activitats" className="flex min-h-11 items-center font-semibold underline underline-offset-4">{t.setup.history.addByHand}</Link>
        {canConnect && <Link href="/configuracio" className="flex min-h-11 items-center font-semibold underline underline-offset-4">{t.setup.note.connect}</Link>}
      </p>
    </aside>
  );
}
