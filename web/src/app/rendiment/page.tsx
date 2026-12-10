"use client";

import dynamic from "next/dynamic";
import { t } from "@/i18n";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, LoadingState, PageTitle, WithData } from "@/components/stride/states";
import type { StrideData } from "@/components/stride/stride-provider";
import { coverageRows, longestRun, weeklyVolume } from "@/lib/engine";
import { PredictionCard } from "@/components/stride/prediction-card";
import { formatDuration, formatKm, formatPace, paceSecPerKm } from "@/lib/format";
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
  const coverage = coverageRows(data.engine);
  const rpeLoad = data.engine.load.sessionRpe;
  const history = data.predictions.filter((s) => s.status === "ok" && s.estimateSec != null && s.lowSec != null && s.highSec != null);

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

      <PredictionCard data={data} />

      <Card>
        <CardHeader>
          <CardTitle>{t.performance.predictionHistory}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {history.length >= 2 ? (
            <PredictionHistoryChart snapshots={history} />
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
          <dl className="grid grid-cols-2 gap-3 text-sm" data-testid="coverage">
            {coverage.map((row) => (
              <div key={row.key}>
                <dt className="text-muted-foreground">{t.performance.coverageRows[row.key]}</dt>
                <dd className="font-semibold tabular">
                  {t.performance.coverageStatus[row.coverage.status]}
                  {row.coverage.total > 0 && ` ${row.coverage.have}/${row.coverage.total}`}
                </dd>
              </div>
            ))}
            <div className="col-span-2">
              <dt className="text-muted-foreground">{t.performance.load} · 7 / 28 dies</dt>
              <dd className="font-semibold tabular" data-testid="load-srpe">
                {rpeLoad.load7 != null ? Math.round(rpeLoad.load7) : rpeLoad.partial7 != null ? t.performance.loadPartial(String(Math.round(rpeLoad.partial7))) : t.performance.noData}
                {" / "}
                {rpeLoad.load28 != null ? Math.round(rpeLoad.load28) : rpeLoad.partial28 != null ? t.performance.loadPartial(String(Math.round(rpeLoad.partial28))) : t.performance.noData}
              </dd>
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
