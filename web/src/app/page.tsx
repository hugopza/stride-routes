"use client";

import Link from "next/link";
import { ChevronRight, Flag } from "lucide-react";
import { SafetyBanner } from "@/components/stride/safety-banner";
import { PredictionCard } from "@/components/stride/prediction-card";
import { weekDoneDistanceM } from "@/lib/engine";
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

function TodayAndNext({ data }: { data: StrideData }) {
  const items = data.plan?.items ?? [];
  const todays = items.filter((i) => i.date === data.today);
  const next = items.find((i) => i.date > data.today && i.type !== "rest" && i.status !== "skipped" && !i.blockedBySafety);
  return (
    <div className="grid gap-3">
      {todays.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>{t.home.today}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {todays.map((today) => (
              <Link key={today.id} href={`/pla?dia=${today.date}`} className="flex items-center justify-between gap-3" data-testid="today-session">
                <SessionSummary item={today} showReason />
                <ChevronRight className="size-5 shrink-0 text-muted-foreground" aria-hidden />
              </Link>
            ))}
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
  const plannedItems = (data.plan?.items ?? []).filter(
    (i) => i.date >= ws && i.date <= we && i.targetDistanceM != null && i.status !== "skipped" && !i.blockedBySafety && i.type !== "race",
  );
  const planned = plannedItems.length ? plannedItems.reduce((s, i) => s + (i.targetDistanceM ?? 0), 0) : null;
  // Nothing logged this week is unknown, never "0 km done".
  const done = weekDoneDistanceM(data.activities, data.today);
  const pct = planned != null && planned > 0 && done != null ? Math.min(100, Math.round((done / planned) * 100)) : 0;
  return (
    <Card size="sm">
      <CardContent className="space-y-2">
        <div className="flex items-baseline justify-between">
          <p className="font-medium">{t.home.weekProgress}</p>
          <p className="text-sm tabular text-muted-foreground" data-testid="week-progress">
            {done == null ? t.home.noDataDone(planned == null ? t.performance.noDataWeek : formatKm(planned)) : t.home.plannedVsDone(formatKm(done), planned == null ? t.performance.noDataWeek : formatKm(planned))}
          </p>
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
          <SafetyBanner />
          <Countdown data={data} />
          <CheckinCard />
          <RpeCard />
          <TodayAndNext data={data} />
          <WeekProgress data={data} />
          <PredictionCard data={data} compact />
        </div>
      )}
    </WithData>
  );
}
