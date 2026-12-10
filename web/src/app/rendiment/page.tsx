"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronRight, Gauge, TrendingDown, TrendingUp } from "lucide-react";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { EmptyState, PageTitle, WithData } from "@/components/stride/states";
import type { StrideData } from "@/components/stride/stride-provider";
import { coverageRows, longestRun, weekDoneDistanceM, weeklyVolume } from "@/lib/engine";
import { PredictionCard } from "@/components/stride/prediction-card";
import { CountdownRing } from "@/components/stride/race-widgets";
import { formatDuration, formatKm, formatPace, paceSecPerKm } from "@/lib/format";
import { addDays, formatShortDate, weekStart } from "@/lib/time";

function ChartSkeleton() {
  return <div className="h-52 w-full animate-pulse rounded-2xl bg-surface-2" role="status" aria-label={t.app.loading} />;
}

const WeeklyVolumeChart = dynamic(() => import("@/components/stride/charts").then((m) => m.WeeklyVolumeChart), { ssr: false, loading: ChartSkeleton });
const PredictionHistoryChart = dynamic(() => import("@/components/stride/charts").then((m) => m.PredictionHistoryChart), { ssr: false, loading: ChartSkeleton });

function Panel({ title, children, className, action }: { title: string; children: ReactNode; className?: string; action?: ReactNode }) {
  return (
    <section className={cn("surface rounded-[1.5rem] p-4", className)}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="eyebrow">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function StatTile({ label, value, unit, sub, tone }: { label: string; value: string; unit?: string; sub?: ReactNode; tone?: string }) {
  return (
    <div className="surface flex min-w-0 flex-col rounded-[1.25rem] p-3.5">
      <p className="eyebrow min-h-[2lh] leading-tight">{label}</p>
      <p className="mt-1.5 flex items-baseline gap-1">
        <span className="num-display text-[1.65rem]" style={tone ? { color: tone } : undefined}>
          {value}
        </span>
        {unit && <span className="text-xs font-semibold text-muted-foreground">{unit}</span>}
      </p>
      {sub && <div className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{sub}</div>}
    </div>
  );
}

const KIND_COLOR: Record<string, string> = {
  easy: "var(--type-easy)",
  long: "var(--type-long)",
  quality: "var(--type-tempo)",
  test: "var(--type-race)",
  trail: "var(--type-gym)",
  unknown: "var(--type-rest)",
};

function IntensityDistribution({ data }: { data: StrideData }) {
  const from = addDays(data.today, -27);
  const mins = new Map<string, number>();
  for (const a of data.engine.classified) {
    if (!(a.sport === "run" || a.sport === "trail_run") || !a.localDate || a.localDate < from || a.localDate > data.today || a.movingTimeS == null) continue;
    const k = a.classification.kind in KIND_COLOR ? a.classification.kind : "unknown";
    mins.set(k, (mins.get(k) ?? 0) + a.movingTimeS / 60);
  }
  const total = [...mins.values()].reduce((s, x) => s + x, 0);
  if (total === 0) return <p className="text-sm text-muted-foreground">{t.performance.intensityEmpty}</p>;
  const rows = Object.keys(KIND_COLOR)
    .filter((k) => mins.has(k))
    .map((k) => ({ k, m: mins.get(k) as number }));
  return (
    <div>
      <div
        className="flex h-4 gap-[3px] overflow-hidden rounded-full"
        role="img"
        aria-label={rows.map((r) => `${t.performance.kinds[r.k as keyof typeof t.performance.kinds]} ${Math.round((r.m / total) * 100)}%`).join(", ")}
      >
        {rows.map((r) => (
          <span key={r.k} className="h-full animate-grow-x first:rounded-l-full last:rounded-r-full" style={{ flexGrow: r.m, background: KIND_COLOR[r.k] }} />
        ))}
      </div>
      <ul className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
        {rows.map((r) => (
          <li key={r.k} className="flex items-center gap-2">
            <span className="size-2.5 rounded-sm" style={{ background: KIND_COLOR[r.k] }} aria-hidden />
            <span className="flex-1 text-muted-foreground">{t.performance.kinds[r.k as keyof typeof t.performance.kinds]}</span>
            <span className="font-semibold tabular">{Math.round((r.m / total) * 100)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function WeekVsPlan({ data }: { data: StrideData }) {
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
    <div className="surface flex min-w-0 flex-col justify-between rounded-[1.5rem] p-4">
      <p className="eyebrow">{t.performance.weekVsPlan}</p>
      <p className="mt-2 flex items-baseline gap-1">
        <span className="num-display text-[2.1rem]">{done == null ? "—" : (done / 1000).toLocaleString("ca-ES", { maximumFractionDigits: 1 })}</span>
        <span className="text-sm font-semibold text-muted-foreground">/ {planned == null ? "—" : formatKm(planned)}</span>
      </p>
      <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={t.home.weekProgress}>
        <div className="h-full rounded-full bg-foreground animate-grow-x" style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-2 text-[11px] leading-snug text-muted-foreground tabular" data-testid="week-progress">
        {done == null
          ? t.home.noDataDone(planned == null ? t.performance.noDataWeek : formatKm(planned))
          : t.home.plannedVsDone(formatKm(done), planned == null ? t.performance.noDataWeek : formatKm(planned))}
      </p>
    </div>
  );
}

function CoverageMeter({ label, have, total, status }: { label: string; have: number; total: number; status: string }) {
  const pct = total > 0 ? Math.round((have / total) * 100) : 0;
  return (
    <div>
      <dt className="flex items-baseline justify-between text-xs">
        <span className="text-muted-foreground">{label}</span>
      </dt>
      <dd>
        <span className="flex items-baseline justify-between">
          <span className="text-sm font-semibold">{status}</span>
          {total > 0 && <span className="text-xs tabular text-muted-foreground">{` ${have}/${total}`}</span>}
        </span>
        <span className="mt-1 block h-1.5 overflow-hidden rounded-full bg-surface-3" aria-hidden>
          <span className="block h-full rounded-full bg-type-easy" style={{ width: `${pct}%` }} />
        </span>
      </dd>
    </div>
  );
}

function Performance({ data }: { data: StrideData }) {
  const weeks = weeklyVolume(data.activities, data.today, 8);
  const longest = longestRun(data.activities);
  const coverage = coverageRows(data.engine);
  const rpeLoad = data.engine.load.sessionRpe;
  const history = data.predictions.filter((s) => s.status === "ok" && s.estimateSec != null && s.lowSec != null && s.highSec != null);
  const last4 = weeks.slice(-4);
  const prev4 = weeks.slice(-8, -4);
  const sumKm = (ws: typeof weeks) => (ws.some((w) => w.distanceKm != null) ? ws.reduce((s, w) => s + (w.distanceKm ?? 0), 0) : null);
  const km4 = sumKm(last4);
  const kmPrev = sumKm(prev4);
  const runs4 = last4.reduce((s, w) => s + w.runs, 0);
  const delta = km4 != null && kmPrev != null && kmPrev > 0 ? Math.round(((km4 - kmPrev) / kmPrev) * 100) : null;

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        {data.race ? (
          <Link href="/cursa" className="surface flex flex-col items-center justify-center gap-1 rounded-[1.5rem] p-3 transition hover:bg-surface-2">
            <CountdownRing race={data.race} size={100} />
            <span className="flex max-w-full items-center gap-0.5 truncate text-[11px] font-semibold text-muted-foreground">
              <span className="truncate">{data.race.name}</span>
              <ChevronRight className="size-3 shrink-0" aria-hidden />
            </span>
          </Link>
        ) : (
          <Link href="/cursa" className="surface flex items-center justify-center rounded-[1.5rem] p-4 text-center text-sm font-semibold">
            {t.home.noRace}
          </Link>
        )}
        <WeekVsPlan data={data} />
      </div>

      <PredictionCard data={data} />

      <div className="grid grid-cols-3 gap-2.5">
        <StatTile
          label={t.performance.km4w}
          value={km4 == null ? "—" : km4.toLocaleString("ca-ES", { maximumFractionDigits: 0 })}
          unit="km"
          sub={
            delta == null ? (
              t.performance.noPrev
            ) : (
              <span className={cn("inline-flex items-center gap-0.5 font-semibold", delta >= 0 ? "text-foreground" : "text-muted-foreground")}>
                {delta >= 0 ? <TrendingUp className="size-3" aria-hidden /> : <TrendingDown className="size-3" aria-hidden />}
                {delta > 0 ? "+" : ""}
                {delta}%
              </span>
            )
          }
        />
        <StatTile label={t.performance.runs4w} value={runs4 ? String(runs4) : "—"} sub={runs4 ? `${(runs4 / 4).toLocaleString("ca-ES", { maximumFractionDigits: 1 })} ${t.performance.perWeek}` : undefined} />
        <StatTile
          label={t.performance.longestShort}
          value={longest ? (Number(longest.distanceM) / 1000).toLocaleString("ca-ES", { maximumFractionDigits: 1 }) : "—"}
          unit={longest ? "km" : undefined}
          tone="var(--type-long)"
          sub={longest ? formatShortDate(longest.startLocal.slice(0, 10)) : t.performance.noData}
        />
      </div>

      <Panel title={t.performance.weeklyVolume}>
        {weeks.some((w) => w.distanceKm != null) ? <WeeklyVolumeChart weeks={weeks} /> : <EmptyState>{t.performance.noData}</EmptyState>}
      </Panel>

      <Panel title={t.performance.intensity}>
        <IntensityDistribution data={data} />
      </Panel>

      <Panel title={t.performance.predictionHistory}>
        <div className="space-y-3">
          {history.length >= 2 ? <PredictionHistoryChart snapshots={history} /> : <EmptyState>{t.home.noEstimate}</EmptyState>}
          <p className="text-xs text-muted-foreground">{t.performance.disclaimer}</p>
        </div>
      </Panel>

      {longest && (
        <Panel title={t.performance.longestRun}>
          <p className="tabular">
            <span className="num-display text-3xl">{formatKm(longest.distanceM)}</span>{" "}
            <span className="text-sm text-muted-foreground">
              {formatShortDate(longest.startLocal.slice(0, 10))} · {formatDuration(longest.movingTimeSec)} · {formatPace(paceSecPerKm(longest.distanceM, longest.movingTimeSec))}
            </span>
          </p>
        </Panel>
      )}

      <Panel title={t.performance.coverage}>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3" data-testid="coverage">
          {coverage.map((row) => (
            <CoverageMeter
              key={row.key}
              label={t.performance.coverageRows[row.key]}
              have={row.coverage.have}
              total={row.coverage.total}
              status={t.performance.coverageStatus[row.coverage.status]}
            />
          ))}
          <div className="col-span-2 flex items-center gap-3 rounded-2xl bg-surface-2 p-3">
            <Gauge className="size-5 text-type-tempo" aria-hidden />
            <div>
              <dt className="text-xs text-muted-foreground">{t.performance.load} · 7 / 28 dies</dt>
              <dd className="font-semibold tabular" data-testid="load-srpe">
                {rpeLoad.load7 != null ? Math.round(rpeLoad.load7) : rpeLoad.partial7 != null ? t.performance.loadPartial(String(Math.round(rpeLoad.partial7))) : t.performance.noData}
                {" / "}
                {rpeLoad.load28 != null ? Math.round(rpeLoad.load28) : rpeLoad.partial28 != null ? t.performance.loadPartial(String(Math.round(rpeLoad.partial28))) : t.performance.noData}
              </dd>
            </div>
          </div>
        </dl>
      </Panel>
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
