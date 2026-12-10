"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Check, ChevronLeft, ChevronRight, Flag, Moon, Redo2, RotateCcw, ShieldAlert, X } from "lucide-react";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { LoadingState, PageTitle, WithData, EmptyState } from "@/components/stride/states";
import {
  PHASE_COLOR,
  StatusIcon,
  StructureBar,
  TYPE_COLOR,
  Tags,
  TypeIcon,
  buildSegments,
  coreItemFor,
  sessionTargets,
  toneStyle,
} from "@/components/stride/session";
import { SessionHero } from "@/components/stride/session-hero";
import { BottomSheet, SheetTitle } from "@/components/stride/bottom-sheet";
import { AdaptationPreviewSheet, ChangeList, WD_SHORT, usePlanActions } from "@/components/stride/plan-actions";
import type { StrideData } from "@/components/stride/stride-provider";
import { rebuildPlan } from "@/lib/engine";
import { tagsFor } from "@/lib/safety-consent";
import { addDays, dateInTz, diffDays, formatShortDate, weekStart, weekdayOf } from "@/lib/time";
import { formatKm } from "@/lib/format";
import type { PlanItem } from "@/lib/types";

const WD_LONG_CA = ["dilluns", "dimarts", "dimecres", "dijous", "divendres", "dissabte", "diumenge"];
const MONTHS = ["gener", "febrer", "març", "abril", "maig", "juny", "juliol", "agost", "setembre", "octubre", "novembre", "desembre"];

function DayRow({ item, data, onOpen }: { item: PlanItem; data: StrideData; onOpen: () => void }) {
  if (item.type === "rest") return <RestRow item={item} data={data} onOpen={onOpen} />;
  const core = coreItemFor(data.plan, item.id);
  const segments = buildSegments(core);
  const isToday = item.date === data.today;
  const past = item.date < data.today;
  const tags = tagsFor(data.decisions, item.date, item.id);
  const locked = core?.locked === true;
  return (
    <button
      type="button"
      onClick={onOpen}
      data-testid={`plan-day-${item.date}`}
      data-item={item.id}
      data-kind={item.kind ?? item.type}
      style={toneStyle(item.type)}
      className={cn(
        "relative flex min-h-16 w-full items-center gap-3 overflow-hidden rounded-2xl border bg-card py-2.5 pr-3 pl-4 text-left transition hover:bg-surface-2 active:scale-[0.99] focus-visible:ring-2 focus-visible:ring-ring",
        isToday ? "border-foreground/40 shadow-(--shadow-card)" : "border-border",
        (past || item.blockedBySafety) && "opacity-65",
      )}
    >
      <span className="absolute inset-y-0 left-0 w-1.5 bg-(--tone)" aria-hidden />
      <div className="w-10 shrink-0 text-center">
        <div className={cn("text-[10px] font-bold uppercase", isToday ? "text-foreground" : "text-muted-foreground")}>{isToday ? t.plan.today : WD_SHORT[weekdayOf(item.date)]}</div>
        <div className="num-display text-xl">{Number(item.date.slice(8, 10))}</div>
      </div>
      <TypeIcon type={item.type} size="sm" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className={cn("truncate text-sm leading-tight font-semibold", (item.status === "skipped" || item.blockedBySafety) && "line-through")}>{item.title}</p>
        <p className="truncate text-xs tabular text-muted-foreground">
          <span className="font-semibold text-(--tone)">{t.plan.type[item.type]}</span>
          {sessionTargets(item) ? ` · ${sessionTargets(item)}` : ""}
        </p>
        {segments.length > 0 && <StructureBar segments={segments} size="sm" animate={false} className="max-w-[12rem]" />}
        <Tags tags={tags} />
        {item.blockedBySafety && <span className="sr-only" data-testid="blocked-by-safety">{t.plan.blocked}</span>}
      </div>
      <StatusIcon item={item} locked={locked} />
    </button>
  );
}

function RestRow({ item, data, onOpen }: { item: PlanItem; data: StrideData; onOpen: () => void }) {
  const isToday = item.date === data.today;
  const tags = tagsFor(data.decisions, item.date, item.id);
  return (
    <button
      type="button"
      onClick={onOpen}
      data-testid={`plan-day-${item.date}`}
      data-item={item.id}
      data-kind={item.kind ?? item.type}
      className={cn(
        "flex min-h-12 w-full items-center gap-3 rounded-2xl border border-dashed border-border px-4 py-2 text-left text-muted-foreground transition hover:bg-surface-2",
        item.date < data.today && "opacity-65",
      )}
    >
      <span className="w-10 shrink-0 text-center text-xs">
        <span className={cn("font-bold uppercase", isToday && "text-foreground")}>{isToday ? t.plan.today : WD_SHORT[weekdayOf(item.date)]}</span>{" "}
        <span className="font-semibold tabular text-foreground">{Number(item.date.slice(8, 10))}</span>
      </span>
      <Moon className="size-4" aria-hidden />
      <span className="flex-1 text-sm font-medium">{item.title}</span>
      <Tags tags={tags} />
    </button>
  );
}

function WeekView({ data, onOpen }: { data: StrideData; onOpen: (id: string) => void }) {
  const items = data.plan?.items ?? [];
  const weeks = new Map<string, PlanItem[]>();
  for (const i of items) weeks.set(weekStart(i.date), [...(weeks.get(weekStart(i.date)) ?? []), i]);
  return (
    <div className="space-y-6">
      {[...weeks.entries()].map(([ws, list]) => {
        const phase = list[0].phase;
        const km = list.filter((i) => i.targetDistanceM != null && i.type !== "race" && !i.blockedBySafety && i.status !== "skipped").reduce((s, i) => s + (i.targetDistanceM ?? 0), 0);
        const sessions = list.filter((i) => i.type !== "rest").length;
        return (
          <section key={ws} aria-label={t.plan.weekOf(formatShortDate(ws))}>
            <header
              className="mb-2.5 flex items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5"
              style={{ background: `linear-gradient(90deg, color-mix(in oklch, ${PHASE_COLOR[phase]} 22%, transparent), transparent)` }}
            >
              <div>
                <p className="text-[11px] font-bold tracking-wider uppercase" style={{ color: PHASE_COLOR[phase] }}>
                  {t.plan.phase[phase]}
                </p>
                <h2 className="text-sm font-semibold">{t.plan.weekOf(formatShortDate(ws))}</h2>
              </div>
              <div className="text-right text-xs text-muted-foreground tabular">
                <p className="font-semibold text-foreground">{km > 0 ? t.plan.weekKm(formatKm(km)) : "—"}</p>
                <p>{t.plan.sessionsCount(sessions)}</p>
              </div>
            </header>
            <ul className="space-y-2">
              {list.map((i) => (
                <li key={i.id}>
                  <DayRow item={i} data={data} onOpen={() => onOpen(i.id)} />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function MonthView({ data, onOpen }: { data: StrideData; onOpen: (id: string) => void }) {
  const [offset, setOffset] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  const items = data.plan?.items ?? [];
  const base = new Date(`${data.today}T12:00:00Z`);
  const first = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + offset, 1, 12));
  const y = first.getUTCFullYear();
  const m = first.getUTCMonth();
  const firstIso = first.toISOString().slice(0, 10);
  const daysInMonth = new Date(Date.UTC(y, m + 1, 0, 12)).getUTCDate();
  const gridStart = weekStart(firstIso);
  const lastIso = addDays(firstIso, daysInMonth - 1);
  const weeks = Math.ceil((diffDays(gridStart, lastIso) + 1) / 7);
  const activityDates = new Set(data.activities.map((a) => a.startLocal.slice(0, 10)));
  const raceDate = data.race?.startLocal.slice(0, 10) ?? null;
  const usedTypes = new Set(items.filter((i) => i.type !== "rest").map((i) => i.type));
  const weekPhases = Array.from({ length: weeks }, (_, w) => {
    const days = Array.from({ length: 7 }, (_, i) => addDays(gridStart, w * 7 + i));
    return items.find((i) => days.includes(i.date))?.phase;
  });

  return (
    <section aria-label={`${MONTHS[m]} ${y}`} data-testid="month-view" className="rounded-3xl border border-border bg-card p-3 shadow-(--shadow-card)">
      <div className="mb-2 flex items-center justify-between pl-1">
        <h2 className="text-base font-bold capitalize" data-testid="month-title">
          {MONTHS[m]} {y}
        </h2>
        <div className="flex">
          <Button variant="ghost" size="icon" aria-label={t.plan.prevMonth} onClick={() => setOffset(offset - 1)}>
            <ChevronLeft aria-hidden />
          </Button>
          <Button variant="ghost" size="icon" aria-label={t.plan.nextMonth} onClick={() => setOffset(offset + 1)}>
            <ChevronRight aria-hidden />
          </Button>
        </div>
      </div>
      <div className="grid grid-cols-7 border-b border-border pb-1.5 text-center text-[10px] font-semibold text-muted-foreground capitalize" aria-hidden>
        {WD_SHORT.map((d) => (
          <span key={d}>{d}</span>
        ))}
      </div>
      <div>
        {Array.from({ length: weeks }, (_, w) => {
          const days = Array.from({ length: 7 }, (_, i) => addDays(gridStart, w * 7 + i));
          const phase = weekPhases[w];
          const showPhase = phase && phase !== weekPhases.slice(0, w).findLast(Boolean);
          return (
            <div key={w} className="border-b border-border/60 last:border-b-0">
              {showPhase && (
                <p className="flex items-center gap-1.5 pt-2 pl-1 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
                  <span className="h-px w-3 bg-foreground/40" aria-hidden />
                  {t.plan.phase[phase]}
                </p>
              )}
              <ol className="grid grid-cols-7">
                {days.map((d) => {
                  const inMonth = d.slice(5, 7) === String(m + 1).padStart(2, "0");
                  const dayItems = items.filter((i) => i.date === d);
                  const sessions = dayItems.filter((i) => i.type !== "rest");
                  const main = sessions[0] ?? dayItems[0];
                  const isToday = d === data.today;
                  const past = d < data.today;
                  const isRace = d === raceDate || sessions.some((s) => s.type === "race");
                  const done = dayItems.some((i) => i.status === "done");
                  const missed = dayItems.some((i) => i.status === "missed");
                  const blocked = main?.blockedBySafety === true;
                  const tags = tagsFor(data.decisions, d);
                  const label = [
                    `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`,
                    phase ? t.plan.phase[phase] : "",
                    sessions.map((s) => `${t.plan.type[s.type]}: ${s.title}`).join(", ") || (main ? t.plan.type.rest : dayItems.length === 0 ? t.plan.outsidePlanDay : ""),
                    done ? t.plan.status.done : missed ? t.plan.status.missed : "",
                    blocked ? t.plan.blocked : "",
                    tags.map((x) => x.text).join(", "),
                    activityDates.has(d) ? t.plan.activityLogged : "",
                  ]
                    .filter(Boolean)
                    .join(", ");
                  return (
                    <li key={d} className="p-0.5">
                      <button
                        type="button"
                        disabled={!main}
                        onClick={() => {
                          if (!main) return;
                          setPicked(d);
                          onOpen(main.id);
                        }}
                        aria-label={label}
                        aria-current={isToday ? "date" : undefined}
                        data-testid={`month-day-${d}`}
                        className={cn(
                          "relative flex aspect-square w-full flex-col items-start rounded-lg p-1 text-left transition",
                          main && "hover:bg-surface-2 active:scale-95",
                          picked === d && "ring-1 ring-foreground",
                          !inMonth && "opacity-30",
                          inMonth && past && "opacity-60",
                        )}
                      >
                        <span
                          className={cn(
                            "flex size-5 items-center justify-center rounded-full text-[11px] leading-none font-semibold tabular",
                            isToday && "bg-foreground text-background",
                            missed && !isToday && "line-through decoration-1",
                          )}
                        >
                          {Number(d.slice(8, 10))}
                        </span>
                        {/* top-right status: done / missed / safety / modified / race */}
                        <span className="absolute top-1 right-1 flex items-center" aria-hidden>
                          {blocked ? (
                            <ShieldAlert className="size-3 text-destructive" />
                          ) : done ? (
                            <Check className="size-3" strokeWidth={3} />
                          ) : missed ? (
                            <X className="size-3 text-muted-foreground" strokeWidth={3} />
                          ) : isRace ? (
                            <Flag className="size-3" />
                          ) : tags.length ? (
                            <span className="size-1.5 rounded-full bg-foreground/60" />
                          ) : null}
                        </span>
                        <span className="mt-auto flex w-full flex-col gap-0.5" aria-hidden>
                          {sessions.slice(0, 2).map((s) =>
                            s.type === "gym" ? (
                              <span key={s.id} className={cn("flex h-1.5 items-center", s.blockedBySafety && "opacity-40")}>
                                <span className="h-1.5 w-full rounded-full border border-foreground/40" />
                              </span>
                            ) : (
                              <span
                                key={s.id}
                                className={cn("h-1.5 w-full rounded-full", s.blockedBySafety && "opacity-40", s.type === "race" && "h-2")}
                                style={{ background: TYPE_COLOR[s.type] }}
                              />
                            ),
                          )}
                          {!sessions.length && activityDates.has(d) && <span className="mx-auto size-1.5 rounded-full bg-foreground/50" />}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            </div>
          );
        })}
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-3 gap-y-1.5 border-t border-border pt-2.5 pl-1 text-[11px] text-muted-foreground" aria-label={t.plan.legend}>
        {(["easy", "recovery", "long", "tempo", "intervals", "race"] as const)
          .filter((k) => usedTypes.has(k) || k === "easy")
          .map((k) => (
            <li key={k} className="flex items-center gap-1">
              <span className="h-1.5 w-3 rounded-full" style={{ background: TYPE_COLOR[k] }} aria-hidden />
              {t.plan.type[k]}
            </li>
          ))}
        <li className="flex items-center gap-1">
          <span className="h-1.5 w-3 rounded-full border border-foreground/40" aria-hidden />
          {t.plan.type.gym}
        </li>
        <li className="flex items-center gap-1">
          <Check className="size-3 text-foreground" strokeWidth={3} aria-hidden />
          {t.plan.status.done}
        </li>
        <li className="flex items-center gap-1">
          <span className="size-1.5 rounded-full bg-foreground/60" aria-hidden />
          {t.plan.legendModified}
        </li>
        <li className="flex items-center gap-1">
          <span className="size-1.5 rounded-full bg-foreground/50" aria-hidden />
          <span className="inline-block first-letter:uppercase">{t.plan.activityLogged}</span>
        </li>
      </ul>
    </section>
  );
}

function PlanView({ data, initialDay }: { data: StrideData; initialDay: string | null }) {
  const items = data.plan?.items ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(
    () => items.find((i) => i.date === initialDay && i.type !== "rest")?.id ?? items.find((i) => i.date === initialDay)?.id ?? null,
  );
  const [view, setView] = useState<"week" | "month">("week");
  const close = () => setSelectedId(null);
  const actions = usePlanActions(data, close);

  const hold = data.engine.recovery.hold.active;
  const selected = items.find((i) => i.id === selectedId) ?? null;
  const raceDate = data.race?.startLocal.slice(0, 10) ?? null;
  const currentPhase = items.find((i) => i.date === data.today)?.phase ?? items[0]?.phase;

  if (!data.plan || items.length === 0) {
    return (
      <EmptyState
        action={
          <Button
            size="lg"
            disabled={actions.busy}
            onClick={() => void actions.saveUpdate(() => rebuildPlan(data.engine, data.plan, data.history, new Date().toISOString(), "Pla inicial"))}
          >
            {t.plan.generate}
          </Button>
        }
      >
        {t.plan.empty}
      </EmptyState>
    );
  }

  return (
    <>
      <PageTitle
        action={
          <div className="flex gap-1">
            {data.canUndo && (
              <Button variant="secondary" size="lg" onClick={() => void actions.undo()} aria-label={t.app.undo}>
                <RotateCcw aria-hidden /> {t.app.undo}
              </Button>
            )}
            {data.canRedo && (
              <Button variant="secondary" size="lg" onClick={() => void actions.redo()} aria-label={t.plan.redo}>
                <Redo2 aria-hidden /> {t.plan.redo}
              </Button>
            )}
          </div>
        }
      >
        {t.plan.title}
      </PageTitle>

      <div className="mb-4 space-y-3">
        {hold && raceDate && (
          <p className="rounded-2xl bg-surface-2 p-3 text-sm text-muted-foreground" data-testid="race-suspended">
            {t.safety.raceSuspended}
          </p>
        )}
        {data.autoChange && (
          <div className="space-y-2 rounded-2xl border border-border bg-card p-3.5" data-testid="auto-change">
            <p className="font-semibold">{t.plan.autoChangeTitle}</p>
            <p className="text-sm text-muted-foreground">{data.autoChange.reason}</p>
            <ChangeList changes={data.autoChange.diff.changes.slice(0, 6)} />
          </div>
        )}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        {currentPhase && (
          <span
            className="rounded-full px-3 py-1 text-xs font-bold"
            style={{ background: `color-mix(in oklch, ${PHASE_COLOR[currentPhase]} 20%, transparent)`, color: PHASE_COLOR[currentPhase] }}
          >
            {t.plan.phase[currentPhase]}
          </span>
        )}
        {raceDate && <span className="text-xs font-medium text-muted-foreground">{t.plan.weeksToRace(Math.max(0, Math.ceil(diffDays(data.today, raceDate) / 7)))}</span>}
        <span className="ml-auto text-[11px] text-muted-foreground">
          {t.plan.updatedOn(WD_LONG_CA[weekdayOf(dateInTz(new Date(data.plan.createdAt)))], formatShortDate(dateInTz(new Date(data.plan.createdAt))))}
        </span>
      </div>

      <div role="group" aria-label={t.plan.view} className="mb-5 grid grid-cols-2 gap-1 rounded-2xl bg-surface-2 p-1">
        {(["week", "month"] as const).map((v) => (
          <button
            key={v}
            type="button"
            aria-pressed={view === v}
            onClick={() => setView(v)}
            data-testid={`view-${v}`}
            className={cn(
              "min-h-10 rounded-xl text-sm font-semibold transition",
              view === v ? "bg-card text-foreground shadow-sm ring-1 ring-border" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {v === "week" ? t.plan.viewWeek : t.plan.viewMonth}
          </button>
        ))}
      </div>

      {view === "week" ? <WeekView data={data} onOpen={setSelectedId} /> : <MonthView data={data} onOpen={setSelectedId} />}

      <div className="mt-6 flex justify-center">
        <Button
          variant="ghost"
          disabled={actions.busy}
          onClick={() => void actions.saveUpdate(() => rebuildPlan(data.engine, data.plan, data.history, new Date().toISOString(), "Regenerat manualment"))}
        >
          {t.plan.regenerate}
        </Button>
      </div>

      {/* Session detail */}
      <BottomSheet open={selected != null && actions.preview == null} onOpenChange={(o) => !o && close()} testId="session-sheet">
        {selected && (
          <div className="pb-3">
            <SheetTitle className="sr-only">{t.plan.sessionDetail(formatShortDate(selected.date), t.plan.phase[selected.phase])}</SheetTitle>
            <SessionHero
              item={selected}
              data={data}
              actions={actions}
              bare
              eyebrow={`${formatShortDate(selected.date)} · ${t.plan.phase[selected.phase]}`}
            />
          </div>
        )}
      </BottomSheet>

      <AdaptationPreviewSheet actions={actions} />
    </>
  );
}

function PlanPageInner() {
  const params = useSearchParams();
  return <WithData>{(data) => <PlanView data={data} initialDay={params.get("dia")} />}</WithData>;
}

export default function PlanPage() {
  return (
    <Suspense fallback={<LoadingState />}>
      <PlanPageInner />
    </Suspense>
  );
}
