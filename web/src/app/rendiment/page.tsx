"use client";

import dynamic from "next/dynamic";
import { t } from "@/i18n";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, LoadingState, PageTitle, WithData } from "@/components/stride/states";
import type { StrideData } from "@/components/stride/stride-provider";
import { dataCoverage, longestRun, weeklyVolume } from "@/lib/engine";
import { DASH, formatDuration, formatKm, formatPace, paceSecPerKm } from "@/lib/format";
import { formatShortDate } from "@/lib/time";

const WeeklyVolumeChart = dynamic(() => import("@/components/stride/charts").then((m) => m.WeeklyVolumeChart), {
  ssr: false,
  loading: () => <LoadingState />,
});
const PredictionHistoryChart = dynamic(() => import("@/components/stride/charts").then((m) => m.PredictionHistoryChart), {
  ssr: false,
  loading: () => <LoadingState />,
});

function Performance({ data }: { data: StrideData }) {
  const weeks = weeklyVolume(data.activities, data.today, 8);
  const longest = longestRun(data.activities);
  const rated = new Set(data.checkins.filter((c) => c.kind === "post" && c.activityId && c.rpe != null).map((c) => c.activityId as string));
  const coverage = dataCoverage(data.activities, data.checkins.map((c) => c.date), data.today, rated);
  const p = data.prediction;
  const pct = (v: number | null) => (v == null ? DASH : `${v}%`);

  return (
    <div className="space-y-3">
      <Card>
        <CardHeader>
          <CardTitle>{t.performance.weeklyVolume}</CardTitle>
        </CardHeader>
        <CardContent>
          {weeks.some((w) => w.distanceKm != null) ? <WeeklyVolumeChart weeks={weeks} /> : <EmptyState>{t.performance.noData}</EmptyState>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t.performance.predictionHistory}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {p && (
            <div>
              <p className="text-2xl font-semibold tabular">{formatDuration(p.estimateSec)}</p>
              <p className="text-sm tabular text-muted-foreground">
                {t.performance.range} {formatDuration(p.lowSec)}–{formatDuration(p.highSec)} · {t.home.confidence[p.confidence]}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">{p.basis}</p>
            </div>
          )}
          {data.predictions.length >= 2 ? (
            <PredictionHistoryChart snapshots={data.predictions} />
          ) : (
            <EmptyState>{t.home.noEstimate}</EmptyState>
          )}
          <p className="text-xs text-muted-foreground">{t.performance.disclaimer}</p>
        </CardContent>
      </Card>

      <Card size="sm">
        <CardHeader>
          <CardTitle>{t.performance.longestRun}</CardTitle>
        </CardHeader>
        <CardContent>
          {longest ? (
            <p className="tabular">
              <span className="text-xl font-semibold">{formatKm(longest.distanceM)}</span>{" "}
              <span className="text-sm text-muted-foreground">
                {formatShortDate(longest.startLocal.slice(0, 10))} · {formatDuration(longest.movingTimeSec)} ·{" "}
                {formatPace(paceSecPerKm(longest.distanceM, longest.movingTimeSec))}
              </span>
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">{t.performance.noData}</p>
          )}
        </CardContent>
      </Card>

      <Card size="sm">
        <CardHeader>
          <CardTitle>{t.performance.coverage}</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div>
              <dt className="text-muted-foreground">{t.performance.coverageActivities}</dt>
              <dd className="text-lg font-semibold tabular">{coverage.activities}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t.performance.coverageHr}</dt>
              <dd className="text-lg font-semibold tabular">{pct(coverage.withHrPct)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t.performance.coverageRpe}</dt>
              <dd className="text-lg font-semibold tabular">{pct(coverage.withRpePct)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t.performance.coverageCheckins}</dt>
              <dd className="text-lg font-semibold tabular">{coverage.checkinDays14}/14</dd>
            </div>
          </dl>
        </CardContent>
      </Card>
    </div>
  );
}

export default function PerformancePage() {
  return (
    <>
      <PageTitle>{t.performance.title}</PageTitle>
      <WithData>{(data) => <Performance data={data} />}</WithData>
    </>
  );
}
