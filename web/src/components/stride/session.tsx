"use client";

import type { CSSProperties } from "react";
import {
  CalendarClock,
  CircleCheck,
  CircleMinus,
  CircleX,
  Dumbbell,
  Footprints,
  Gauge,
  Leaf,
  Lock,
  Moon,
  PencilLine,
  Route,
  ShieldAlert,
  Trophy,
  Zap,
  type LucideIcon,
} from "lucide-react";
import type { PaceZone, PlanItem as CorePlanItem } from "@stride/core";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import type { PlanItem, PlanItemStatus, PlanVersion, SessionType } from "@/lib/types";
import { formatDuration, formatKm, formatPace } from "@/lib/format";
import { mainWorkBlock, workBlocks } from "@/lib/core-mapping";
import type { SessionTag } from "@/lib/safety-consent";

/* ------------------------------------------------------------------ */
/* Session-type colour code + icons (single source for the whole app)  */
/* ------------------------------------------------------------------ */

export const TYPE_COLOR: Record<SessionType, string> = {
  easy: "var(--type-easy)",
  recovery: "var(--type-recovery)",
  long: "var(--type-long)",
  tempo: "var(--type-tempo)",
  intervals: "var(--type-intervals)",
  race: "var(--type-race)",
  gym: "var(--type-gym)",
  rest: "var(--type-rest)",
};

/** Solid tile colours (white text/icons on top). */
export const TYPE_SOLID: Record<SessionType, string> = {
  easy: "var(--solid-easy)",
  recovery: "var(--solid-recovery)",
  long: "var(--solid-long)",
  tempo: "var(--solid-tempo)",
  intervals: "var(--solid-intervals)",
  race: "var(--solid-race)",
  gym: "var(--solid-gym)",
  rest: "var(--solid-rest)",
};

export const TYPE_ICON: Record<SessionType, LucideIcon> = {
  easy: Footprints,
  recovery: Leaf,
  long: Route,
  tempo: Gauge,
  intervals: Zap,
  race: Trophy,
  gym: Dumbbell,
  rest: Moon,
};

/** Kept for compatibility: tinted badge classes per type. */
export const TYPE_STYLE: Record<SessionType, string> = {
  race: "bg-type-race/15 text-type-race",
  easy: "bg-type-easy/15 text-type-easy",
  recovery: "bg-type-recovery/15 text-type-recovery",
  long: "bg-type-long/15 text-type-long",
  tempo: "bg-type-tempo/15 text-type-tempo",
  intervals: "bg-type-intervals/15 text-type-intervals",
  gym: "bg-type-gym/15 text-type-gym",
  rest: "bg-muted text-muted-foreground",
};

/** Inline style that exposes the type colour as `--tone` for tone-aware utilities. */
export function toneStyle(type: SessionType): CSSProperties {
  return { ["--tone" as string]: TYPE_COLOR[type], ["--solid" as string]: TYPE_SOLID[type] } as CSSProperties;
}

export function TypeIcon({ type, className, size = "md" }: { type: SessionType; className?: string; size?: "sm" | "md" | "lg" }) {
  const Icon = TYPE_ICON[type];
  return (
    <span
      aria-hidden
      style={toneStyle(type)}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-xl bg-(--solid) text-(--solid-fg)",
        type === "race" && "text-background",
        size === "sm" && "size-7 rounded-lg [&_svg]:size-3.5",
        size === "md" && "size-9 [&_svg]:size-4.5",
        size === "lg" && "size-10 rounded-2xl [&_svg]:size-5",
        className,
      )}
    >
      <Icon strokeWidth={2.25} />
    </span>
  );
}

export function TypeBadge({ type }: { type: SessionType }) {
  const Icon = TYPE_ICON[type];
  return (
    <span
      style={toneStyle(type)}
      className="inline-flex items-center gap-1 rounded-full bg-[color-mix(in_oklch,var(--tone)_16%,transparent)] px-2 py-0.5 text-xs font-semibold text-(--tone)"
    >
      <Icon className="size-3" strokeWidth={2.5} aria-hidden />
      {t.plan.type[type]}
    </span>
  );
}

const STATUS_ICON: Partial<Record<PlanItemStatus, { icon: LucideIcon; cls: string }>> = {
  done: { icon: CircleCheck, cls: "text-brand bg-brand/12" },
  missed: { icon: CircleX, cls: "text-destructive bg-destructive/10" },
  modified: { icon: PencilLine, cls: "text-foreground bg-surface-2" },
  rescheduled: { icon: CalendarClock, cls: "text-foreground bg-surface-2" },
  skipped: { icon: CircleMinus, cls: "text-muted-foreground bg-surface-2" },
};

export function StatusBadge({ status }: { status: PlanItemStatus }) {
  const meta = STATUS_ICON[status];
  if (status === "planned" || !meta) return null;
  const Icon = meta.icon;
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold", meta.cls, status === "skipped" && "line-through")}>
      <Icon className="size-3" strokeWidth={2.5} aria-hidden />
      {t.plan.status[status]}
    </span>
  );
}

/** Compact status glyph for timeline rows (always paired with a text label for screen readers). */
export function StatusIcon({ item, locked = false }: { item: PlanItem; locked?: boolean }) {
  if (item.blockedBySafety) {
    return (
      <span className="flex size-8 items-center justify-center rounded-full bg-destructive/10 text-destructive" title={t.plan.blocked}>
        <ShieldAlert className="size-4" aria-hidden />
        <span className="sr-only">{t.plan.blocked}</span>
      </span>
    );
  }
  const meta = STATUS_ICON[item.status];
  if (meta) {
    const Icon = meta.icon;
    return (
      <span className={cn("flex size-8 items-center justify-center rounded-full", meta.cls)} title={t.plan.status[item.status]}>
        <Icon className="size-4" strokeWidth={2.25} aria-hidden />
        <span className="sr-only">{t.plan.status[item.status]}</span>
      </span>
    );
  }
  if (locked) {
    return (
      <span className="flex size-8 items-center justify-center rounded-full bg-surface-2 text-muted-foreground" title={t.plan.locked}>
        <Lock className="size-3.5" aria-hidden />
        <span className="sr-only">{t.plan.locked}</span>
      </span>
    );
  }
  return null;
}

export function SafetyBadge({ item }: { item: PlanItem }) {
  if (!item.blockedBySafety) return null;
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full border border-destructive/40 px-2 py-0.5 text-xs font-semibold text-destructive"
      data-testid="blocked-by-safety"
    >
      <ShieldAlert className="size-3" aria-hidden />
      {t.plan.blocked}
    </span>
  );
}

export function paceRangeText(item: PlanItem): string | null {
  if (item.paceMinSecPerKm == null || item.paceMaxSecPerKm == null) return null;
  return `${formatPace(item.paceMinSecPerKm).replace(" /km", "")}–${formatPace(item.paceMaxSecPerKm)}`;
}

/** "3×8 min" or "5 km": the work of a quality session, without warm-up, recovery and cool-down. */
export function workText(core: CorePlanItem | null | undefined): string | null {
  const b = mainWorkBlock(core);
  if (!b) return null;
  const work = b.workMin != null ? t.session.min(b.workMin) : b.workDistanceM != null ? (b.workDistanceM >= 1000 ? formatKm(b.workDistanceM) : `${Math.round(b.workDistanceM)} m`) : null;
  return work && `${b.reps > 1 ? t.session.reps(b.reps) : ""}${work}`;
}

/** Stretch at goal pace inside a long run: "18 min a 4:13–4:19 /km". */
export function longGoalText(core: CorePlanItem | null | undefined): string | null {
  const b = core?.run?.type === "long" ? workBlocks(core)[0] : undefined;
  if (!b?.paceSPerKm || b.workMin == null) return null;
  return t.session.at(t.session.min(b.workMin), `${formatPace(b.paceSPerKm.min).replace(" /km", "")}–${formatPace(b.paceSPerKm.max)}`);
}

/** Distance and pace of a row. With the core item, a quality session shows its work: "8,8 km · 3×8 min a 4:17–4:33 /km". */
export function sessionTargets(item: PlanItem, core?: CorePlanItem | null): string {
  const parts: string[] = [];
  if (item.targetDistanceM != null) parts.push(formatKm(item.targetDistanceM));
  if (item.targetDurationSec != null && (item.targetDistanceM == null || item.type === "gym")) parts.push(formatDuration(item.targetDurationSec));
  const pace = paceRangeText(item);
  const work = workText(core);
  if (pace) parts.push(work ? t.session.at(work, pace) : pace);
  else if (work) parts.push(work);
  const goalStretch = longGoalText(core);
  if (goalStretch) parts.push(goalStretch);
  return parts.join(" · ");
}

export function SessionSummary({ item, showReason = false }: { item: PlanItem; showReason?: boolean }) {
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-1.5">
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

/* ------------------------------------------------------------------ */
/* Workout structure (from the core run spec; presentation only)       */
/* ------------------------------------------------------------------ */

export type SegmentKind = "warmup" | "work" | "recovery" | "cooldown" | "continuous";

export interface Segment {
  kind: SegmentKind;
  minutes: number;
  /** 1 (easy) … 4 (very hard); drives bar height. */
  level: 1 | 2 | 3 | 4;
  color: string;
  label: string;
  detail: string | null;
}

const ZONE_LEVEL: Record<PaceZone, 1 | 2 | 3 | 4> = { easy: 1, steady: 2, hm: 3, goal: 3, threshold: 3, interval: 4, test: 4 };
const ZONE_COLOR: Record<PaceZone, string> = {
  easy: "var(--type-easy)",
  steady: "var(--type-gym)",
  hm: "var(--type-tempo)",
  goal: "var(--type-tempo)",
  threshold: "var(--type-tempo)",
  interval: "var(--type-intervals)",
  test: "var(--type-race)",
};

export function coreItemFor(plan: PlanVersion | null | undefined, id: string): CorePlanItem | null {
  return plan?.core?.items.find((i) => i.id === id) ?? null;
}

function mid(r: { min: number; max: number } | null | undefined): number | null {
  return r ? (r.min + r.max) / 2 : null;
}

/**
 * Converts the core run prescription into proportional segments. Block
 * durations given as distance are converted with the block's own pace (or the
 * session pace) only to size the bar; no number shown to the user is invented.
 */
export function buildSegments(core: CorePlanItem | null): Segment[] {
  const run = core?.run;
  if (!run) return [];
  const segs: Segment[] = [];
  const easyPace = mid(run.paceSPerKm) ?? 360;
  if (run.warmupMin > 0)
    segs.push({ kind: "warmup", minutes: run.warmupMin, level: 1, color: ZONE_COLOR.easy, label: t.session.warmup, detail: t.session.min(Math.round(run.warmupMin)) });
  if (run.blocks.length === 0) {
    const main = Math.max(1, run.estDurationMin - run.warmupMin - run.cooldownMin);
    const level = run.type === "long" || run.type === "progressive" ? 2 : 1;
    segs.push({
      kind: "continuous",
      minutes: main,
      level,
      color: run.type === "long" ? "var(--type-long)" : run.type === "recovery" ? "var(--type-recovery)" : ZONE_COLOR.easy,
      label: t.session.continuous,
      detail: t.session.min(Math.round(main)),
    });
  }
  for (const b of run.blocks) {
    const pace = mid(b.paceSPerKm) ?? easyPace * 0.85;
    const workMin = b.workMin ?? (b.workDistanceM != null ? (b.workDistanceM / 1000) * (pace / 60) : 1);
    const workLabel = b.workMin != null ? t.session.min(b.workMin) : b.workDistanceM != null ? `${Math.round(b.workDistanceM)} m` : "";
    for (let r = 0; r < b.reps; r++) {
      segs.push({
        kind: "work",
        minutes: workMin,
        level: ZONE_LEVEL[b.zone],
        color: ZONE_COLOR[b.zone],
        label: t.session.zone[b.zone],
        detail: `${b.reps > 1 ? t.session.reps(b.reps) : ""}${workLabel}${b.paceSPerKm ? ` · ${formatPace(b.paceSPerKm.min).replace(" /km", "")}–${formatPace(b.paceSPerKm.max)}` : ""} · ${t.session.rpe(b.rpe.min, b.rpe.max)}`,
      });
      if (b.recoveryMin > 0 && b.recoveryType !== "none" && r < b.reps - 1)
        segs.push({
          kind: "recovery",
          minutes: b.recoveryMin,
          level: 1,
          color: "var(--type-rest)",
          label: t.session.recovery,
          detail: `${t.session.min(b.recoveryMin)} ${b.recoveryType === "walk" ? t.session.walk : t.session.jog}`,
        });
    }
  }
  if (run.cooldownMin > 0)
    segs.push({ kind: "cooldown", minutes: run.cooldownMin, level: 1, color: ZONE_COLOR.easy, label: t.session.cooldown, detail: t.session.min(Math.round(run.cooldownMin)) });
  return segs;
}

interface StepRow {
  label: string;
  detail: string | null;
  color: string;
}
export interface SegmentGroup {
  repeat: number | null;
  steps: StepRow[];
}

function capText(pace: { min: number; max: number } | null | undefined): string | null {
  return pace ? t.session.paceCap(formatPace(pace.min)) : null;
}

/** Warm-up → "Repetir ×N" with indented steps → cool-down. Easy parts show a pace cap. */
export function segmentGroups(core: CorePlanItem | null): SegmentGroup[] {
  const run = core?.run;
  if (!run) return [];
  const groups: SegmentGroup[] = [];
  const easyCap = capText(run.paceSPerKm);
  const join = (...xs: (string | null)[]) => xs.filter(Boolean).join(" · ") || null;
  if (run.warmupMin > 0) groups.push({ repeat: null, steps: [{ label: t.session.warmup, detail: join(t.session.min(Math.round(run.warmupMin)), easyCap), color: ZONE_COLOR.easy }] });
  if (run.blocks.length === 0) {
    const main = Math.max(1, Math.round(run.estDurationMin - run.warmupMin - run.cooldownMin));
    const pace = run.paceSPerKm ? `${formatPace(run.paceSPerKm.min).replace(" /km", "")}–${formatPace(run.paceSPerKm.max)}` : null;
    groups.push({
      repeat: null,
      steps: [{ label: t.session.continuous, detail: join(t.session.min(main), pace, t.session.rpe(run.rpe.min, run.rpe.max)), color: run.type === "long" ? "var(--type-long)" : ZONE_COLOR.easy }],
    });
  }
  for (const b of run.blocks) {
    const work = b.workMin != null ? t.session.min(b.workMin) : b.workDistanceM != null ? `${Math.round(b.workDistanceM)} m` : "";
    const pace = b.paceSPerKm ? `${formatPace(b.paceSPerKm.min).replace(" /km", "")}–${formatPace(b.paceSPerKm.max)}` : null;
    const steps: StepRow[] = [{ label: `${work} ${t.session.zone[b.zone].toLowerCase()}`.trim(), detail: join(pace, t.session.rpe(b.rpe.min, b.rpe.max)), color: ZONE_COLOR[b.zone] }];
    if (b.recoveryMin > 0 && b.recoveryType !== "none" && b.reps > 1)
      steps.push({ label: t.session.recovery, detail: `${t.session.min(b.recoveryMin)} ${b.recoveryType === "walk" ? t.session.walk : t.session.jog}`, color: "var(--type-rest)" });
    groups.push({ repeat: b.reps > 1 ? b.reps : null, steps });
  }
  if (run.cooldownMin > 0) groups.push({ repeat: null, steps: [{ label: t.session.cooldown, detail: join(t.session.min(Math.round(run.cooldownMin)), easyCap), color: ZONE_COLOR.easy }] });
  return groups;
}

const LEVEL_H: Record<1 | 2 | 3 | 4, string> = { 1: "38%", 2: "58%", 3: "80%", 4: "100%" };

/**
 * Intensity "skyline": widths proportional to time, heights and colours by
 * intensity. Decorative for sighted users; the aria-label lists the blocks.
 */
export function StructureBar({ segments, size = "md", className, animate = true }: { segments: Segment[]; size?: "sm" | "md" | "lg"; className?: string; animate?: boolean }) {
  if (segments.length === 0) return null;
  const total = segments.reduce((s, x) => s + x.minutes, 0);
  const aria = t.session.structureAria(
    segments
      .filter((s, i, arr) => i === 0 || s.kind !== arr[i - 1].kind || s.kind === "work")
      .map((s) => `${s.label}${s.detail ? ` ${s.detail}` : ""}`)
      .join(", "),
  );
  return (
    <div
      role="img"
      aria-label={aria}
      className={cn("flex w-full items-end gap-[2px]", size === "sm" && "h-4", size === "md" && "h-8", size === "lg" && "h-12", animate && "animate-grow-x", className)}
    >
      {segments.map((s, i) => (
        <span
          key={i}
          className="block rounded-[3px]"
          style={{
            flexGrow: s.minutes / total,
            flexBasis: 0,
            minWidth: 3,
            height: LEVEL_H[s.level],
            background: s.kind === "recovery" ? `color-mix(in oklch, ${s.color} 55%, transparent)` : `linear-gradient(180deg, ${s.color}, color-mix(in oklch, ${s.color} 70%, transparent))`,
          }}
        />
      ))}
    </div>
  );
}

function StepItem({ step }: { step: StepRow }) {
  return (
    <div className="flex items-center gap-3 rounded-xl bg-surface-2 px-3 py-2">
      <span className="h-7 w-1.5 shrink-0 rounded-full" style={{ background: step.color }} aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block font-semibold first-letter:uppercase">{step.label}</span>
        {step.detail && <span className="block text-xs tabular text-muted-foreground">{step.detail}</span>}
      </span>
    </div>
  );
}

/** Step list: warm-up, repeat sets with indented steps, cool-down. */
export function SegmentList({ core }: { core: CorePlanItem | null }) {
  const groups = segmentGroups(core);
  if (groups.length === 0) return null;
  const easy = core?.run && ["easy", "long"].includes(core.run.type);
  return (
    <>
    <ol className="space-y-1.5" aria-label={t.session.segments}>
      {groups.map((g, i) =>
        g.repeat ? (
          <li key={i} className="rounded-2xl border border-dashed border-border p-1.5">
            <p className="px-2 pt-1 pb-1.5 text-xs font-bold tracking-wide tabular text-foreground">{t.session.repeat(g.repeat)}</p>
            <ol className="space-y-1.5 border-l-2 border-border/80 pl-2">
              {g.steps.map((s, j) => (
                <li key={j}>
                  <StepItem step={s} />
                </li>
              ))}
            </ol>
          </li>
        ) : (
          <li key={i}>
            <StepItem step={g.steps[0]} />
          </li>
        ),
      )}
    </ol>
    {easy && <p className="mt-2 text-xs text-muted-foreground" data-testid="slower-ok">{t.session.slowerOk}</p>}
    </>
  );
}

/** Strength sessions: exercise summary from the core spec. */
export function ExerciseList({ core, max }: { core: CorePlanItem | null; max?: number }) {
  const ex = core?.strength?.exercises ?? [];
  if (ex.length === 0) return null;
  const shown = max ? ex.slice(0, max) : ex;
  return (
    <ul className="space-y-1.5" aria-label={t.session.exercises}>
      {shown.map((e) => (
        <li key={e.name} className="flex items-center gap-3 rounded-xl bg-surface-2 px-3 py-2.5">
          <Dumbbell className="size-4 shrink-0 text-type-gym" aria-hidden />
          <span className="flex-1 font-medium">{e.name}</span>
          <span className="text-xs tabular text-muted-foreground">{t.session.setsReps(e.sets, e.reps.min, e.reps.max)}</span>
        </li>
      ))}
      {max && ex.length > max && <li className="px-3 text-xs text-muted-foreground">+{ex.length - max}</li>}
    </ul>
  );
}

/** RPE target chip from the core spec (run sessions). */
export function RpeChip({ core }: { core: CorePlanItem | null }) {
  const rpe = core?.run?.rpe;
  if (!rpe) return null;
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-2.5 py-1 text-xs font-semibold tabular">
      {t.session.rpe(rpe.min, rpe.max)}
    </span>
  );
}

/** Small decision tags ("Posposat · molèstia", "Pla mantingut · dolor"). */
export function Tags({ tags, className }: { tags: SessionTag[]; className?: string }) {
  if (tags.length === 0) return null;
  return (
    <span className={cn("flex flex-wrap gap-1", className)}>
      {tags.map((tg) => (
        <span
          key={tg.text}
          data-testid="session-tag"
          className={cn(
            "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold",
            tg.tone === "warn" ? "bg-warning/15 text-foreground ring-1 ring-warning/40" : "bg-surface-2 text-muted-foreground ring-1 ring-border",
          )}
        >
          {tg.text}
        </span>
      ))}
    </span>
  );
}

export const PHASE_COLOR: Record<PlanItem["phase"], string> = {
  base: "color-mix(in oklch, var(--foreground) 22%, transparent)",
  build: "color-mix(in oklch, var(--foreground) 40%, transparent)",
  specific: "color-mix(in oklch, var(--foreground) 60%, transparent)",
  taper: "color-mix(in oklch, var(--foreground) 30%, transparent)",
  race: "var(--foreground)",
  post_race: "color-mix(in oklch, var(--foreground) 15%, transparent)",
};
