"use client";

import Link from "next/link";
import { ChevronRight, Flag } from "lucide-react";
import { t } from "@/i18n";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Button } from "@/components/ui/button";
import { WithData } from "@/components/stride/states";
import { CheckinCard, RpeCard } from "@/components/stride/checkin-card";
import { SessionSummary } from "@/components/stride/session";
import { useNow } from "@/hooks/use-now";
import { raceCountdown, weekStart, addDays, formatShortDate } from "@/lib/time";
import { formatDuration, formatKm } from "@/lib/format";
import type { StrideData } from "@/components/stride/stride-provider";

function Countdown({ data }: { data: StrideData }) {
  const now = useNow();
  const race = data.race;
  if (!race) {
    return (
      <Card>
        <CardContent className="flex items-center justify-between gap-3">
          <p className="font-medium">{t.home.noRace}</p>
          <Button nativeButton={false} render={<Link href="/cursa" />} size="lg">
            <Flag aria-hidden /> {t.more.race}
          </Button>
        </CardContent>
      </Card>
    );
  }
  const cd = now ? raceCountdown(race.startLocal, now, race.timezone) : null;
  return (
    <Card className="bg-primary text-primary-foreground ring-0">
      <CardContent className="space-y-1">
        <p className="text-sm opacity-80">{race.name}</p>
        <p className="text-3xl font-semibold tracking-tight tabular" data-testid="countdown" aria-live="polite">
          {cd == null ? "…" : cd.isRaceDay ? t.home.raceDay : cd.isPast ? t.home.racePast : t.home.countdownDays(cd.days)}
        </p>
        <p className="text-sm opacity-80">
          {formatShortDate(race.startLocal.slice(0, 10))} · {race.startLocal.slice(11, 16)} ·{" "}
          {t.home.goal} {formatDuration(race.goalTimeSec)}
        </p>
      </CardContent>
    </Card>
  );
}

function Estimate({ data }: { data: StrideData }) {
  const p = data.prediction;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t.home.estimate}</CardTitle>
      </CardHeader>
      <CardContent>
        {p ? (
          <Link href="/rendiment" className="flex items-center justify-between gap-3">
            <div>
              <p className="text-2xl font-semibold tabular">{formatDuration(p.estimateSec)}</p>
              <p className="text-sm text-muted-foreground tabular">
                {t.performance.range} {formatDuration(p.lowSec)}–{formatDuration(p.highSec)} · {t.home.confidence[p.confidence]}
              </p>
            </div>
            <ChevronRight className="size-5 text-muted-foreground" aria-hidden />
          </Link>
        ) : (
          <p className="text-sm text-muted-foreground">{t.home.noEstimate}</p>
        )}
      </CardContent>
    </Card>
  );
}

function TodayAndNext({ data }: { data: StrideData }) {
  const items = data.plan?.items ?? [];
  const today = items.find((i) => i.date === data.today);
  const next = items.find((i) => i.date > data.today && i.type !== "rest" && i.status !== "skipped");
  return (
    <div className="grid gap-3">
      {today && (
        <Card>
          <CardHeader>
            <CardTitle>{t.home.today}</CardTitle>
          </CardHeader>
          <CardContent>
            <Link href={`/pla?dia=${today.date}`} className="flex items-center justify-between gap-3" data-testid="today-session">
              <SessionSummary item={today} showReason />
              <ChevronRight className="size-5 shrink-0 text-muted-foreground" aria-hidden />
            </Link>
          </CardContent>
        </Card>
      )}
      {next && (
        <Card size="sm">
          <CardContent>
            <Link href={`/pla?dia=${next.date}`} className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs text-muted-foreground">
                  {t.home.next} · {formatShortDate(next.date)}
                </p>
                <SessionSummary item={next} />
              </div>
              <ChevronRight className="size-5 shrink-0 text-muted-foreground" aria-hidden />
            </Link>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function WeekProgress({ data }: { data: StrideData }) {
  const ws = weekStart(data.today);
  const we = addDays(ws, 6);
  const planned = (data.plan?.items ?? [])
    .filter((i) => i.date >= ws && i.date <= we && i.targetDistanceM != null && i.status !== "skipped")
    .reduce((s, i) => s + (i.targetDistanceM ?? 0), 0);
  const done = data.activities
    .filter((a) => a.sport === "run" && a.distanceM != null && a.startLocal.slice(0, 10) >= ws && a.startLocal.slice(0, 10) <= we)
    .reduce((s, a) => s + (a.distanceM ?? 0), 0);
  const pct = planned > 0 ? Math.min(100, Math.round((done / planned) * 100)) : 0;
  return (
    <Card size="sm">
      <CardContent className="space-y-2">
        <div className="flex items-baseline justify-between">
          <p className="font-medium">{t.home.weekProgress}</p>
          <p className="text-sm tabular text-muted-foreground">{t.home.plannedVsDone(formatKm(done), formatKm(planned))}</p>
        </div>
        <Progress value={pct} aria-label={t.home.weekProgress} />
      </CardContent>
    </Card>
  );
}

export default function HomePage() {
  return (
    <WithData>
      {(data) => (
        <div className="space-y-3">
          <h1 className="sr-only">{t.nav.today}</h1>
          <p className="text-lg font-medium">
            {t.home.greeting}
            {data.profile?.displayName ? `, ${data.profile.displayName.split(" ")[0]}` : ""}
          </p>
          <Countdown data={data} />
          <CheckinCard />
          <RpeCard />
          <TodayAndNext data={data} />
          <WeekProgress data={data} />
          <Estimate data={data} />
        </div>
      )}
    </WithData>
  );
}
