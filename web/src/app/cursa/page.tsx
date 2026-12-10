"use client";

import { useState } from "react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageTitle, WithData } from "@/components/stride/states";
import { useStride, type StrideData } from "@/components/stride/stride-provider";
import { HALF_MARATHON_M, gpsAdjustedPace, splitTable } from "@/lib/engine";
import { formatDuration, formatPace, parseDuration } from "@/lib/format";
import { addDays, isNonexistentLocalTime } from "@/lib/time";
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
    await repo.saveRace({ ...race, name: race.name.trim(), goalTimeSec: goalSec });
    await reload();
    toast.success(t.race.saved);
  }

  return (
    <div className="space-y-3">
      <Card>
        <CardContent>
          <form className="space-y-3" onSubmit={save}>
            <div className="space-y-1.5">
              <Label htmlFor="r-name">{t.race.name}</Label>
              <Input id="r-name" className="h-11" value={race.name} onChange={(e) => setRace({ ...race, name: e.target.value })} maxLength={120} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="r-date">{t.race.date}</Label>
              <Input id="r-date" type="datetime-local" className="h-11" value={race.startLocal} onChange={(e) => setRace({ ...race, startLocal: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="r-dist">{t.race.distance}</Label>
                <select
                  id="r-dist"
                  className="h-11 w-full rounded-lg border border-input bg-background px-2 text-sm"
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
                <Input id="r-goal" className="h-11 tabular" inputMode="numeric" placeholder="1:45:00" value={goalText} onChange={(e) => setGoalText(e.target.value)} />
              </div>
            </div>
            <Button type="submit" size="lg" className="h-11 w-full">{t.app.save}</Button>
          </form>
        </CardContent>
      </Card>

      {goalSec && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>{t.race.strategy}</CardTitle>
            <Tabs value={strategy} onValueChange={(v) => setStrategy(v as "even" | "negative")}>
              <TabsList>
                <TabsTrigger value="even">{t.race.even}</TabsTrigger>
                <TabsTrigger value="negative">{t.race.negative}</TabsTrigger>
              </TabsList>
            </Tabs>
          </CardHeader>
          <CardContent>
            <table className="w-full text-sm tabular" data-testid="split-table">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="py-1">{t.race.km}</th>
                  <th scope="col">{t.race.split}</th>
                  <th scope="col">{t.race.pace}</th>
                  <th scope="col" className="text-right">{t.race.cumulative}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.km} className="border-t">
                    <td className="py-1.5">{r.km.toLocaleString("ca-ES", { maximumFractionDigits: 3 })}</td>
                    <td>{formatDuration(r.splitSec)}</td>
                    <td>{formatPace(r.paceSecPerKm)}</td>
                    <td className="text-right font-medium">{formatDuration(r.cumulativeSec)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {goalSec && (
        <Card size="sm" className="bg-muted/50 ring-0">
          <CardContent className="space-y-2 text-sm">
            <p className="font-medium">{t.race.gpsTitle}</p>
            <p>{t.race.gpsBody(formatPace(gpsAdjustedPace(goalSec, race.distanceM)))}</p>
            <p className="text-muted-foreground">{t.race.nutrition}</p>
          </CardContent>
        </Card>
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
