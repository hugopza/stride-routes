"use client";

import { Lightbulb } from "lucide-react";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import type { StrideData } from "@/components/stride/stride-provider";
import {
  ExerciseList,
  RpeChip,
  SafetyBadge,
  SegmentList,
  StatusBadge,
  Tags,
  StructureBar,
  TypeIcon,
  buildSegments,
  coreItemFor,
  longGoalText,
  paceRangeText,
  workText,
  toneStyle,
} from "@/components/stride/session";
import { SessionActions, type PlanActions } from "@/components/stride/plan-actions";
import { formatDuration, formatKm, formatPace } from "@/lib/format";
import { tagsFor } from "@/lib/safety-consent";
import type { PlanItem } from "@/lib/types";

function splitValue(text: string): [string, string] {
  const i = text.lastIndexOf(" ");
  return i > 0 ? [text.slice(0, i), text.slice(i + 1)] : [text, ""];
}

/** Big numeral + small unit, tabular. */
export function BigStat({ label, value, unit, size = "lg" }: { label: string; value: string; unit?: string; size?: "lg" | "md" }) {
  return (
    <div className="min-w-0">
      <p className="eyebrow">{label}</p>
      <p className="mt-1 flex items-baseline gap-1">
        <span className={cn("num-display", size === "lg" ? "text-[2.3rem]" : "text-[1.6rem]")}>{value}</span>
        {unit && <span className="text-sm font-semibold text-muted-foreground">{unit}</span>}
      </p>
    </div>
  );
}

function durationParts(sec: number | null): [string, string] {
  if (sec == null) return ["—", ""];
  const min = Math.round(sec / 60);
  if (min >= 60) return [formatDuration(sec).slice(0, -3), "h"];
  return [String(min), "min"];
}

/** "Per què avui?": deterministic reasons from the engine (no persona, no AI). */
export function WhyBlock({ reason }: { reason: string }) {
  return (
    <div className="rounded-2xl bg-surface-2 p-3.5">
      <p className="mb-1 flex items-center gap-1.5 eyebrow">
        <Lightbulb className="size-3.5" aria-hidden /> {t.session.why}
      </p>
      <p className="text-sm leading-relaxed">{reason}</p>
    </div>
  );
}

/**
 * The selected day's session: type colour, big distance/duration, intensity
 * skyline, targets, steps, reason and the primary actions.
 */
export function SessionHero({
  item,
  data,
  actions,
  eyebrow,
  headingLevel = "h2",
  testId,
  showActions = true,
  bare = false,
}: {
  item: PlanItem;
  data: StrideData;
  actions: PlanActions;
  eyebrow?: string;
  headingLevel?: "h2" | "h3" | "none";
  testId?: string;
  showActions?: boolean;
  /** Inside a sheet: no outer border/shadow. */
  bare?: boolean;
}) {
  const tags = tagsFor(data.decisions, item.date, item.id);
  const core = coreItemFor(data.plan, item.id);
  const segments = buildSegments(core);
  const struck = item.status === "skipped" || item.blockedBySafety;
  const [km, kmUnit] = item.targetDistanceM != null ? splitValue(formatKm(item.targetDistanceM)) : ["—", ""];
  const [dur, durUnit] = durationParts(item.targetDurationSec);
  const pace = paceRangeText(item);
  const work = workText(core);
  const easy = core?.run?.paceSPerKm ?? null;
  const goalStretch = longGoalText(core);
  const Title = headingLevel === "none" ? "p" : headingLevel;

  return (
    <article
      style={toneStyle(item.type)}
      data-testid={testId}
      className={cn(
        "tone-glow relative overflow-hidden p-4 animate-rise",
        bare ? "-mx-5 px-5" : "rounded-3xl border border-border shadow-(--shadow-card)",
        item.blockedBySafety && "opacity-90",
      )}
    >
      {!bare && <span className="absolute inset-x-0 top-0 h-1 bg-(--tone)" aria-hidden />}
      <div className="flex items-start gap-3">
        <TypeIcon type={item.type} size="lg" />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold tracking-wider text-(--tone) uppercase">
            {t.plan.type[item.type]}
            {eyebrow && <span className="text-muted-foreground"> · {eyebrow}</span>}
          </p>
          <Title className={cn("mt-0.5 text-xl leading-tight font-bold tracking-tight", struck && "line-through opacity-70")}>{item.title}</Title>
          {(item.status !== "planned" || item.blockedBySafety || tags.length > 0) && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <StatusBadge status={item.status} />
              <SafetyBadge item={item} />
              <Tags tags={tags} />
            </div>
          )}
        </div>
      </div>

      {item.type !== "rest" && (
        <div className="mt-4 grid grid-cols-2 gap-3">
          {item.type === "gym" || item.targetDistanceM == null ? (
            <BigStat label={t.session.duration} value={dur} unit={durUnit} />
          ) : (
            <>
              <BigStat label={t.session.distance} value={km} unit={kmUnit} />
              <BigStat label={t.session.duration} value={dur} unit={durUnit} />
            </>
          )}
        </div>
      )}

      {pace && work && (
        <div className="mt-4 rounded-2xl bg-[color-mix(in_oklch,var(--tone)_12%,transparent)] p-3.5" data-testid="work-pace">
          <p className="eyebrow">{t.session.workPace(work)}</p>
          <p className="mt-1 flex items-baseline gap-1">
            <span className="num-display text-[1.9rem]">{pace.replace(" /km", "")}</span>
            <span className="text-sm font-semibold text-muted-foreground">/km</span>
          </p>
          {easy && <p className="mt-1 text-xs tabular text-muted-foreground">{t.session.easyRest(`${formatPace(easy.min).replace(" /km", "")}–${formatPace(easy.max)}`)}</p>}
        </div>
      )}

      {segments.length > 0 && (
        <div className="mt-4">
          <StructureBar segments={segments} size="lg" />
        </div>
      )}

      {(pace || core?.run?.rpe) && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {pace && !work && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[color-mix(in_oklch,var(--tone)_16%,transparent)] px-2.5 py-1 text-xs font-bold tabular text-foreground">
              <span className="size-1.5 rounded-full bg-(--tone)" aria-hidden />
              {pace}
            </span>
          )}
          {goalStretch && <span className="inline-flex items-center rounded-full bg-surface-2 px-2.5 py-1 text-xs font-semibold tabular">{goalStretch}</span>}
          <RpeChip core={core} />
        </div>
      )}

      {segments.length > 0 && (
        <div className="mt-4">
          <p className="mb-2 eyebrow">{t.session.structure}</p>
          <SegmentList core={core} />
        </div>
      )}
      {core?.strength && (
        <div className="mt-4">
          <p className="mb-2 eyebrow">{t.session.exercises}</p>
          <ExerciseList core={core} />
        </div>
      )}
      {segments.length === 0 && !core?.strength && item.description && <p className="mt-4 text-sm text-muted-foreground">{item.description}</p>}

      <div className="mt-4">
        <WhyBlock reason={item.reason} />
      </div>

      {showActions && (
        <div className="mt-4">
          <SessionActions key={item.id} item={item} data={data} actions={actions} />
        </div>
      )}
    </article>
  );
}
