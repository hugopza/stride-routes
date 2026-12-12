"use client";

import { useState } from "react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { ChevronDown, Pencil, Satellite, Trophy } from "lucide-react";
import { cn } from "@/lib/utils";
import { CountdownRing } from "@/components/stride/race-widgets";
import { GoalCard } from "@/components/stride/goal-card";
import { PredictionCard } from "@/components/stride/prediction-card";
import { toneStyle } from "@/components/stride/session";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageTitle, WithData } from "@/components/stride/states";
import { engineFor, useStride, type StrideData } from "@/components/stride/stride-provider";
import { HALF_MARATHON_M, gpsAdjustedPace, rebuildPlan, splitTable } from "@/lib/engine";
import { splitByConsent } from "@/lib/safety-consent";
import { formatDuration, formatKm, formatPace, parseDuration } from "@/lib/format";
import { addDays, formatShortDate, isNonexistentLocalTime } from "@/lib/time";
import type { Race } from "@/lib/types";

const DISTANCES = [
  { label: "Mitja (21,0975 km)", m: HALF_MARATHON_M },
  { label: "10 km", m: 10000 },
  { label: "5 km", m: 5000 },
];

function RaceCenter({ data }: { data: StrideData }) {
  const { repo, reload } = useStride();
  const initial: Race = data.race ?? {
    id: "race_new",
    name: "",
    startLocal: `${addDays(data.today, 84)}T09:00`,
    timezone: data.profile?.timezone ?? "Europe/Madrid",
    distanceM: HALF_MARATHON_M,
    goalTimeSec: null,
    notes: null,
    isPrimary: true,
  };
  const [race, setRace] = useState<Race>(initial);
  const [goalText, setGoalText] = useState(initial.goalTimeSec != null ? formatDuration(initial.goalTimeSec) : "");
  const [strategy, setStrategy] = useState<"even" | "negative">("even");
  const goalSec = parseDuration(goalText);
  const rows = goalSec ? splitTable(goalSec, race.distanceM, strategy) : [];

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!race.name.trim() || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(race.startLocal)) {
      toast.error(t.activities.invalid);
      return;
    }
    if (isNonexistentLocalTime(race.startLocal, race.timezone)) {
      toast.error(t.race.dstInvalid);
      return;
    }
    const next: Race = { ...race, name: race.name.trim(), goalTimeSec: goalSec };
    await repo.saveRace(next);
    const old = data.race;
    if (!old || old.startLocal !== next.startLocal || old.distanceM !== next.distanceM || old.goalTimeSec !== next.goalTimeSec) {
      // Phases and targets depend on the race: rebuild from today (undoable). Same consent rule as the provider.
      const engine = engineFor({ ...data, race: next, checkins: splitByConsent(data.checkins, data.decisions).planCheckins });
      await repo.savePlanVersion(rebuildPlan(engine, data.plan, data.history, new Date().toISOString(), "Cursa o objectiu actualitzats").next);
    }
    await reload();
    toast.success(t.race.saved);
  }

  const paces = rows.map((r) => r.paceSecPerKm);
  const pMin = Math.min(...paces);
  const pMax = Math.max(...paces);
  const spread = Math.max(6, pMax - pMin);
  const bandPos = (p: number) => (pMax - pMin < 1 ? 55 : 12 + ((pMax - p) / spread) * 76); // faster → longer

  return (
    <div className="space-y-3">
      {data.race && (
        <section
          className="tone-glow relative overflow-hidden rounded-3xl border border-border p-4 shadow-(--shadow-card)"
          style={toneStyle("race")}
          aria-label={data.race.name}
        >
          <span className="absolute inset-x-0 top-0 h-1 bg-(--tone)" aria-hidden />
          <div className="flex items-center gap-4">
            <CountdownRing race={data.race} size={100} />
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1.5 text-xs font-bold tracking-wider text-(--tone) uppercase">
                <Trophy className="size-3.5" aria-hidden /> {DISTANCES.find((d) => d.m === data.race!.distanceM)?.label ?? formatKm(data.race.distanceM)}
              </p>
              <h2 className="mt-0.5 text-xl leading-tight font-bold tracking-tight">{data.race.name}</h2>
              <p className="mt-1 text-sm text-muted-foreground tabular">
                {formatShortDate(data.race.startLocal.slice(0, 10))} · {data.race.startLocal.slice(11, 16)}
              </p>
            </div>
          </div>
          <div className="mt-5 grid grid-cols-2 gap-4">
            <div>
              <p className="eyebrow">{t.race.goalLabel}</p>
              <p className="num-display mt-1 text-[2rem]">{formatDuration(data.race.goalTimeSec)}</p>
            </div>
            <div>
              <p className="eyebrow">{t.race.goalPace}</p>
              <p className="mt-1 flex items-baseline gap-1">
                <span className="num-display text-[2rem]">
                  {data.race.goalTimeSec ? formatPace(data.race.goalTimeSec / (data.race.distanceM / 1000)).replace(" /km", "") : "—"}
                </span>
                <span className="text-sm font-semibold text-muted-foreground">/km</span>
              </p>
            </div>
          </div>
        </section>
      )}

      {data.race && <PredictionCard data={data} compact />}
      <GoalCard data={data} />

      <details className="group surface rounded-[1.5rem]" open={!data.race}>
        <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between px-4 font-semibold">
          <span className="flex items-center gap-2">
            <Pencil className="size-4 text-muted-foreground" aria-hidden /> {t.race.editTitle}
          </span>
          <ChevronDown className="size-4 text-muted-foreground transition group-open:rotate-180" aria-hidden />
        </summary>
        <form className="space-y-3 px-4 pb-4" onSubmit={save}>
          <div className="space-y-1.5">
            <Label htmlFor="r-name">{t.race.name}</Label>
            <Input id="r-name" className="h-12 rounded-xl" value={race.name} onChange={(e) => setRace({ ...race, name: e.target.value })} maxLength={120} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="r-date">{t.race.date}</Label>
            <Input id="r-date" type="datetime-local" className="h-12 rounded-xl" value={race.startLocal} onChange={(e) => setRace({ ...race, startLocal: e.target.value })} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="r-dist">{t.race.distance}</Label>
              <select
                id="r-dist"
                className="h-12 w-full rounded-xl border border-input bg-background px-2 text-sm"
                value={race.distanceM}
                onChange={(e) => setRace({ ...race, distanceM: Number(e.target.value) })}
              >
                {DISTANCES.map((d) => (
                  <option key={d.m} value={d.m}>{d.label}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="r-goal">{t.race.goal}</Label>
              <Input id="r-goal" className="h-12 rounded-xl tabular" inputMode="numeric" placeholder="1:45:00" value={goalText} onChange={(e) => setGoalText(e.target.value)} />
            </div>
          </div>
          <Button type="submit" size="lg" className="h-12 w-full">{t.app.save}</Button>
        </form>
      </details>

      {goalSec ? (
        <section className="surface rounded-[1.5rem] p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold tracking-tight">{t.race.strategy}</h2>
              <p className="text-xs text-muted-foreground">{t.race.pacingBand}</p>
            </div>
            <Tabs value={strategy} onValueChange={(v) => setStrategy(v as "even" | "negative")}>
              <TabsList>
                <TabsTrigger value="even">{t.race.even}</TabsTrigger>
                <TabsTrigger value="negative">{t.race.negative}</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
          <table className="w-full text-sm tabular" data-testid="split-table">
            <thead className="text-left text-[10px] font-bold tracking-wide text-muted-foreground uppercase">
              <tr>
                <th scope="col" className="py-1.5 pl-1">{t.race.km}</th>
                <th scope="col" className="w-[38%]"><span className="sr-only">{t.race.pacingBand}</span></th>
                <th scope="col">{t.race.pace}</th>
                <th scope="col" className="text-right">{t.race.cumulative}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const last = i === rows.length - 1;
                return (
                  <tr key={r.km} className={cn("border-t border-border/70", last && "font-bold")}>
                    <td className="py-2 pl-1 font-semibold">{last ? <span className="text-type-race">{t.race.finish}</span> : r.km.toLocaleString("ca-ES", { maximumFractionDigits: 3 })}</td>
                    <td aria-hidden className="pr-3">
                      <span className="relative block h-2 rounded-full bg-surface-3">
                        <span
                          className="absolute inset-y-0 left-0 rounded-full"
                          style={{ width: `${bandPos(r.paceSecPerKm)}%`, background: "linear-gradient(90deg, var(--type-easy), var(--type-tempo) 70%, var(--type-race))" }}
                        />
                      </span>
                    </td>
                    <td>
                      {formatPace(r.paceSecPerKm).replace(" /km", "")}
                      <span className="sr-only"> /km · {t.race.split} {formatDuration(r.splitSec)}</span>
                    </td>
                    <td className="text-right font-semibold">{formatDuration(r.cumulativeSec)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      ) : (
        <p className="rounded-2xl bg-surface-2 p-3 text-sm text-muted-foreground">{t.race.noGoal}</p>
      )}

      {goalSec && (
        <section className="space-y-2 rounded-[1.5rem] bg-surface-2 p-4 text-sm">
          <p className="flex items-center gap-2 font-semibold">
            <Satellite className="size-4 text-type-easy" aria-hidden /> {t.race.gpsTitle}
          </p>
          <p>{t.race.gpsBody(formatPace(gpsAdjustedPace(goalSec, race.distanceM)))}</p>
          <p className="text-muted-foreground">{t.race.nutrition}</p>
        </section>
      )}
    </div>
  );
}

export default function RacePage() {
  return (
    <>
      <PageTitle>{t.race.title}</PageTitle>
      <WithData>{(data) => <RaceCenter data={data} />}</WithData>
    </>
  );
}
