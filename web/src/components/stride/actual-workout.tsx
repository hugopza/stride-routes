"use client";
import { Check } from "lucide-react";
import { ViewOnStrava } from "@/lib/strava/view-on-strava";
import { t } from "@/i18n";
import { formatDuration, formatKm, formatPace, paceSecPerKm } from "@/lib/format";
import type { Activity, PlanVersion } from "@/lib/types";
import { RunDetailView } from "./run-detail";

/** "5,0 km · 20:00 · 4:00 /km · 179 ppm" — only the values that are known. */
export function actualSummary(a: Activity): string {
  const pace = a.sport === "run" ? paceSecPerKm(a.distanceM, a.movingTimeSec) : null;
  return [
    a.distanceM != null ? formatKm(a.distanceM) : null,
    a.movingTimeSec != null ? formatDuration(a.movingTimeSec) : null,
    pace != null ? formatPace(pace) : null,
    a.avgHr != null ? `${a.avgHr} ${t.actual.bpm}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Compact line for an activity nobody planned. `extra`: done on top of a planned session. */
export function UnplannedLine({ activity, extra = false }: { activity: Activity; extra?: boolean }) {
  const text = [t.actual.sport[activity.sport], actualSummary(activity)].filter(Boolean).join(" · ");
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-foreground" data-testid="day-unplanned">
      <span className="size-1.5 shrink-0 rounded-full bg-foreground" aria-hidden />
      <span className="truncate tabular">{extra ? t.actual.extra(text) : text}</span>
    </span>
  );
}

/** What was really done, next to what was planned. */
export function ActualWorkouts({ activities, plan }: { activities: Activity[]; plan?: PlanVersion | null }) {
  if (activities.length === 0) return null;
  return (
    <section aria-label={t.actual.title} className="rounded-2xl border border-border bg-card p-3.5" data-testid="actual-workouts">
      <h2 className="eyebrow">{t.actual.title}</h2>
      <ul className="mt-2 space-y-2">
        {activities.map((a) => (
          <li key={a.id} className="flex items-start gap-2.5">
            <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-foreground text-background" aria-hidden>
              <Check className="size-3" strokeWidth={3} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">
                {t.actual.sport[a.sport]} <span className="text-xs font-medium text-muted-foreground">{t.activities.provenance[a.provenance]}</span> <ViewOnStrava activity={a} />
              </p>
              <p className="text-sm tabular">{actualSummary(a) || t.actual.noData}</p>
              {a.notes && <p className="truncate text-xs text-muted-foreground">{a.notes}</p>}
              <RunDetailView activity={a} activities={activities} plan={plan} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
