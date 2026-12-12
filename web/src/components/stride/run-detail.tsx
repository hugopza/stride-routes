"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { evaluateWorkBlocks, type DoneBlock, type RunDetail, type WorkBlocksResult } from "@stride/core";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { fulfils } from "@/lib/day-activity";
import { workBlocks } from "@/lib/core-mapping";
import { formatDuration, formatPace } from "@/lib/format";
import type { Activity, PlanVersion } from "@/lib/types";
import { coreItemFor } from "./session";

/** A last stretch shorter than this has no meaningful pace. */
const MIN_PACE_M = 200;

const bare = (sPerKm: number) => formatPace(sPerKm).replace(" /km", "");
const km = (m: number) => (m / 1000).toLocaleString("ca-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const bpm = (v: number | null) => (v == null ? "—" : String(v));

/** "4 × 3 min a 4:13–4:19 /km" */
function plannedText(blocks: ReturnType<typeof workBlocks>): string {
  return blocks
    .map((b) => {
      const size = b.workDistanceM != null ? `${(b.workDistanceM / 1000).toLocaleString("ca-ES")} km` : `${b.workMin} min`;
      const pace = b.paceSPerKm ? ` a ${bare(b.paceSPerKm.min)}–${formatPace(b.paceSPerKm.max)}` : "";
      return `${b.reps > 1 ? `${b.reps} × ` : ""}${size}${pace}`;
    })
    .join(" + ");
}

/** Work blocks of the session this run fulfils, against what was run. null = nothing to compare. */
export function comparedBlocks(activity: Activity, others: Activity[], plan: PlanVersion | null | undefined): { planned: string; result: WorkBlocksResult } | null {
  const item = activity.detail && plan?.items.find((i) => fulfils(activity, i));
  const run = item ? coreItemFor(plan, item.id)?.run : null;
  if (!item || !run || !activity.detail) return null;
  const result = evaluateWorkBlocks(run, activity.detail);
  if (!result) return null;
  // Several runs that day: a separate warm-up or cool-down is not "a session without its blocks".
  const longer = others.some((o) => o.id !== activity.id && fulfils(o, item) && (o.distanceM ?? 0) > (activity.distanceM ?? 0));
  return result.status === "unclear" && longer ? null : { planned: plannedText(workBlocks(coreItemFor(plan, item.id))), result };
}

function BlockRow({ block, index }: { block: DoneBlock; index: number }) {
  return (
    <li className="grid grid-cols-[1.25rem_4.75rem_3.25rem_1fr] items-baseline gap-x-2 text-sm tabular">
      <span className="text-xs font-semibold text-muted-foreground">{index + 1}</span>
      <span className="font-bold">{formatPace(block.paceSPerKm)}</span>
      <span className="text-muted-foreground">{formatDuration(block.durationS)}</span>
      <span className="text-xs text-muted-foreground">
        {[block.verdict && t.splits.verdict[block.verdict], block.avgHrBpm != null && `${block.avgHrBpm} ${t.actual.bpm}`].filter(Boolean).join(" · ")}
      </span>
    </li>
  );
}

function Blocks({ planned, result }: { planned: string; result: WorkBlocksResult }) {
  return (
    <div className="rounded-xl bg-surface-2 p-3" data-testid="work-blocks">
      <p className="text-xs font-semibold">{t.splits.planned(planned)}</p>
      {result.status === "matched" ? (
        <>
          <ol className="mt-2 space-y-1">
            {result.blocks.map((b, i) => (
              <BlockRow key={b.startS} block={b} index={i} />
            ))}
          </ol>
          {result.blocks.length !== result.planned && <p className="mt-2 text-xs text-muted-foreground">{t.splits.count(result.blocks.length, result.planned)}</p>}
        </>
      ) : (
        <p className="mt-1 text-xs text-muted-foreground">{result.reason === "continuous_change" ? t.splits.progressive : t.splits.unclear}</p>
      )}
    </div>
  );
}

/** Pace and heart rate per km. Climb, cadence and drift only when asked for. */
function KmTable({ detail }: { detail: RunDetail }) {
  const [more, setMore] = useState(false);
  const hasMore = detail.gainM != null || detail.cadenceSpm != null || detail.drift != null;
  const cell = "py-1 text-right";
  return (
    <div className="pt-1" data-testid="km-splits">
      <table className="w-full text-sm tabular">
        <thead>
          <tr className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
            <th scope="col" className="py-1 text-left">{t.splits.km}</th>
            <th scope="col" className={cell}>{t.splits.pace}</th>
            <th scope="col" className={cell}>{t.splits.hr}</th>
            {more && detail.gainM != null && <th scope="col" className={cell}>{t.splits.climb}</th>}
            {more && detail.cadenceSpm != null && <th scope="col" className={cell}>{t.splits.cadence}</th>}
          </tr>
        </thead>
        <tbody>
          {detail.splits.map((s, i) => (
            <tr key={i} className="border-t border-border">
              <th scope="row" className="py-1 text-left font-semibold">
                {s.distanceM === 1000 ? i + 1 : `+${km(s.distanceM)}`}
                {s.pausedS > 0 && <span className="ml-2 text-xs font-normal text-muted-foreground">{t.splits.paused(formatDuration(s.pausedS))}</span>}
              </th>
              <td className={cn(cell, "font-bold")}>{s.distanceM >= MIN_PACE_M ? bare((s.timeS * 1000) / s.distanceM) : "—"}</td>
              <td className={cell}>{bpm(s.avgHrBpm)}</td>
              {more && detail.gainM != null && <td className={cell}>{s.gainM == null ? "—" : `+${s.gainM} m`}</td>}
              {more && detail.cadenceSpm != null && <td className={cell}>{bpm(s.cadenceSpm)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {detail.pausedS > 0 && <p className="mt-1.5 text-xs text-muted-foreground">{t.splits.pauseNote}</p>}
      {more && (
        <ul className="mt-2 space-y-1 text-xs text-muted-foreground" data-testid="km-more">
          {detail.gainM != null && <li>{t.splits.totalClimb(detail.gainM)}</li>}
          {detail.cadenceSpm != null && <li>{t.splits.totalCadence(detail.cadenceSpm)}</li>}
          {detail.drift && <li>{t.splits.drift(detail.drift.pct)}</li>}
        </ul>
      )}
      {hasMore && (
        <button type="button" aria-expanded={more} onClick={() => setMore(!more)} className="mt-1 min-h-11 text-xs font-semibold underline underline-offset-4">
          {more ? t.splits.less : t.splits.more}
        </button>
      )}
    </div>
  );
}

/** What the recording tells about a run. Renders nothing until its splits have been read. */
export function RunDetailView({ activity, activities, plan }: { activity: Activity; activities: Activity[]; plan: PlanVersion | null | undefined }) {
  const { detail } = activity;
  if (activity.sport !== "run" || !detail) return null;
  const compared = comparedBlocks(activity, activities, plan);
  return (
    <div className="mt-2 space-y-1">
      {compared && <Blocks {...compared} />}
      <details className="group">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-xs font-semibold [&::-webkit-details-marker]:hidden">
          <ChevronDown className="size-4 transition group-open:rotate-180" aria-hidden /> {t.splits.title}
        </summary>
        <KmTable detail={detail} />
      </details>
    </div>
  );
}
