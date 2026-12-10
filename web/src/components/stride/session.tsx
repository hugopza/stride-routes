"use client";

import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import type { PlanItem, PlanItemStatus, SessionType } from "@/lib/types";
import { formatDuration, formatKm, formatPace } from "@/lib/format";

export const TYPE_STYLE: Record<SessionType, string> = {
  race: "bg-primary text-primary-foreground",
  easy: "bg-sky-100 text-sky-950 dark:bg-sky-950 dark:text-sky-100",
  recovery: "bg-sky-50 text-sky-900 dark:bg-sky-900/40 dark:text-sky-100",
  long: "bg-violet-100 text-violet-950 dark:bg-violet-950 dark:text-violet-100",
  tempo: "bg-amber-100 text-amber-950 dark:bg-amber-950 dark:text-amber-100",
  intervals: "bg-rose-100 text-rose-950 dark:bg-rose-950 dark:text-rose-100",
  gym: "bg-emerald-100 text-emerald-950 dark:bg-emerald-950 dark:text-emerald-100",
  rest: "bg-muted text-muted-foreground",
};

const STATUS_STYLE: Record<PlanItemStatus, string> = {
  planned: "",
  done: "bg-accent text-accent-foreground",
  modified: "bg-secondary text-secondary-foreground",
  rescheduled: "bg-secondary text-secondary-foreground",
  missed: "bg-destructive/10 text-destructive",
  skipped: "bg-muted text-muted-foreground line-through",
};

export function TypeBadge({ type }: { type: SessionType }) {
  return <span className={cn("rounded-md px-2 py-0.5 text-xs font-medium", TYPE_STYLE[type])}>{t.plan.type[type]}</span>;
}

export function StatusBadge({ status }: { status: PlanItemStatus }) {
  if (status === "planned") return null;
  return (
    <Badge variant="outline" className={cn("border-transparent", STATUS_STYLE[status])}>
      {t.plan.status[status]}
    </Badge>
  );
}

export function SafetyBadge({ item }: { item: PlanItem }) {
  if (!item.blockedBySafety) return null;
  return (
    <Badge variant="outline" className="border-destructive/40 text-destructive" data-testid="blocked-by-safety">
      {t.plan.blocked}
    </Badge>
  );
}

export function sessionTargets(item: PlanItem): string {
  const parts: string[] = [];
  if (item.targetDistanceM != null) parts.push(formatKm(item.targetDistanceM));
  if (item.targetDurationSec != null && (item.targetDistanceM == null || item.type === "gym")) parts.push(formatDuration(item.targetDurationSec));
  if (item.paceMinSecPerKm != null && item.paceMaxSecPerKm != null)
    parts.push(`${formatPace(item.paceMinSecPerKm).replace(" /km", "")}–${formatPace(item.paceMaxSecPerKm)}`);
  return parts.join(" · ");
}

export function SessionSummary({ item, showReason = false }: { item: PlanItem; showReason?: boolean }) {
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <TypeBadge type={item.type} />
        <StatusBadge status={item.status} />
        <SafetyBadge item={item} />
      </div>
      <p className={cn("text-base font-semibold", (item.status === "skipped" || item.blockedBySafety) && "line-through opacity-70")}>{item.title}</p>
      {sessionTargets(item) && <p className="text-sm tabular text-muted-foreground">{sessionTargets(item)}</p>}
      {showReason && <p className="text-sm text-muted-foreground">{item.reason}</p>}
    </div>
  );
}
