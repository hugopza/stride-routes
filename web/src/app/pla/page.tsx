"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Check, ChevronLeft, ChevronRight, Flag, Moon, ShieldAlert, X } from "lucide-react";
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
import { PlanUpdatedNotice } from "@/components/stride/plan-updated-notice";
import { AdaptationPreviewSheet, WD_SHORT, usePlanActions } from "@/components/stride/plan-actions";
import type { StrideData } from "@/components/stride/stride-provider";
import { cancelledSessions, rebuildPlan, weekStandingM } from "@/lib/engine";
import { tagsFor } from "@/lib/safety-consent";
import { addDays, dateInTz, diffDays, formatShortDate, weekStart, weekdayOf } from "@/lib/time";
import { formatKm } from "@/lib/format";
import { planNotes } from "@/lib/core-mapping";
import { activitiesOn, fulfils, unplannedOn } from "@/lib/day-activity";
import { ActualWorkouts, UnplannedLine, actualSummary } from "@/components/stride/actual-workout";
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
  const dayItems = (data.plan?.items ?? []).filter((i) => i.date === item.date);
  const done = activitiesOn(data.activities, item.date).filter((a) => fulfils(a, item));
  // Extra activities are listed once, on the first session of the day.
  const unplanned = dayItems.find((i) => i.type !== "rest")?.id === item.id ? unplannedOn(data.activities, dayItems, item.date) : [];
  const cancelled = dayItems.find((i) => i.type !== "rest")?.id === item.id ? cancelledSessions(data.engine, data.plan, data.history, item.date) : [];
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
          {sessionTargets(item, core) ? ` · ${sessionTargets(item, core)}` : ""}
        </p>
        {done.map((a) => (
          <p key={a.id} className="truncate text-xs font-semibold tabular text-foreground" data-testid="day-actual">
            {t.actual.short(actualSummary(a) || t.actual.sport[a.sport])}
          </p>
        ))}
        {unplanned.map((a) => (
          <UnplannedLine key={a.id} activity={a} extra />
        ))}
        {cancelled.map((c) => (
          <p key={c.id} className="truncate text-xs text-muted-foreground" data-testid="cancelled-line">
            {t.plan.cancelledLine(c.title)}
          </p>
        ))}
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
  const done = activitiesOn(data.activities, item.date);
  const cancelled = cancelledSessions(data.engine, data.plan, data.history, item.date);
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
      <span className="min-w-0 flex-1 text-sm font-medium">
        {item.title}
        {cancelled.map((c) => (
          <span key={c.id} className="block truncate text-xs" data-testid="cancelled-line">
            {t.plan.cancelledLine(c.title)}
          </span>
        ))}
        {done.map((a) => (
          <UnplannedLine key={a.id} activity={a} />
        ))}
      </span>
      <Tags tags={tags} />
    </button>
  );
}

/** A day without any plan item (e.g. before the plan started) on which something was logged. */
function LoggedDayRow({ date, data, onOpen }: { date: string; data: StrideData; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      data-testid={`logged-day-${date}`}
      className="flex min-h-12 w-full items-center gap-3 rounded-2xl border border-border bg-card px-4 py-2 text-left transition hover:bg-surface-2"
    >
      <span className="w-10 shrink-0 text-center text-xs">
        <span className="font-bold text-muted-foreground uppercase">{date === data.today ? t.plan.today : WD_SHORT[weekdayOf(date)]}</span>{" "}
        <span className="font-semibold tabular">{Number(date.slice(8, 10))}</span>
      </span>
      <span className="min-w-0 flex-1 space-y-0.5">
        {activitiesOn(data.activities, date).map((a) => (
          <UnplannedLine key={a.id} activity={a} />
        ))}
      </span>
    </button>
  );
}

function WeekView({ data, onOpen, onOpenDay }: { data: StrideData; onOpen: (id: string) => void; onOpenDay: (date: string) => void }) {
  const items = data.plan?.items ?? [];
  const weeks = new Map<string, PlanItem[]>();
  for (const i of items) weeks.set(weekStart(i.date), [...(weeks.get(weekStart(i.date)) ?? []), i]);
  const notes = planNotes(data.plan?.core, data.today);
  return (
    <div className="space-y-6">
      {notes.length > 0 && (
        <ul className="space-y-1.5 rounded-2xl bg-surface-2 px-4 py-3 text-sm text-muted-foreground" data-testid="plan-notes">
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
      {[...weeks.entries()].map(([ws, list]) => {
        const phase = list[0].phase;
        const km = weekStandingM(list, data.activities, ws, data.today);
        const sessions = list.filter((i) => i.type !== "rest").length;
        const loggedOnly = Array.from({ length: 7 }, (_, n) => addDays(ws, n)).filter((d) => !list.some((i) => i.date === d) && activitiesOn(data.activities, d).length > 0);
        const before = loggedOnly.filter((d) => d < list[0].date);
        const after = loggedOnly.filter((d) => d > list[0].date);
        const loggedRow = (d: string) => (
          <li key={d}>
            <LoggedDayRow date={d} data={data} onOpen={() => onOpenDay(d)} />
          </li>
        );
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
              {before.map(loggedRow)}
              {list.map((i) => (
                <li key={i.id}>
                  <DayRow item={i} data={data} onOpen={() => onOpen(i.id)} />
                </li>
              ))}
              {after.map(loggedRow)}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function MonthView({ data, onOpen, onOpenDay }: { data: StrideData; onOpen: (id: string) => void; onOpenDay: (date: string) => void }) {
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
                  const unplanned = unplannedOn(data.activities, items, d);
                  const openable = main != null || unplanned.length > 0;
                  const label = [
                    `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`,
                    phase ? t.plan.phase[phase] : "",
                    sessions.map((s) => `${t.plan.type[s.type]}: ${s.title}`).join(", ") || (main ? t.plan.type.rest : dayItems.length === 0 ? t.plan.outsidePlanDay : ""),
                    done ? t.plan.status.done : missed ? t.plan.status.missed : "",
                    blocked ? t.plan.blocked : "",
                    tags.map((x) => x.text).join(", "),
                    unplanned.length ? t.actual.logged(unplanned.map((a) => t.actual.sport[a.sport].toLowerCase()).join(", ")) : "",
                  ]
                    .filter(Boolean)
                    .join(", ");
                  return (
                    <li key={d} className="p-0.5">
                      <button
                        type="button"
                        disabled={!openable}
                        onClick={() => {
                          setPicked(d);
                          if (main) onOpen(main.id);
                          else onOpenDay(d);
                        }}
                        aria-label={label}
                        aria-current={isToday ? "date" : undefined}
                        data-testid={`month-day-${d}`}
                        className={cn(
                          "relative flex aspect-square w-full flex-col items-start rounded-lg p-1 text-left transition",
                          openable && "hover:bg-surface-2 active:scale-95",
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
                          {unplanned.length > 0 && <span className="mx-auto size-1.5 rounded-full bg-foreground" />}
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
          <span className="size-1.5 rounded-full bg-foreground" aria-hidden />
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
  /** Day without plan items opened to see what was logged. */
  const [loggedDay, setLoggedDay] = useState<string | null>(null);
  const [view, setView] = useState<"week" | "month">("week");
  const close = () => setSelectedId(null);
  const actions = usePlanActions(data, close);

  const hold = data.engine.recovery.hold.active || data.engine.recovery.runningSuspended || items.some((i) => i.type === "race" && i.blockedBySafety);
  const selected = items.find((i) => i.id === selectedId) ?? null;
  const raceDate = data.race?.startLocal.slice(0, 10) ?? null;
  const currentPhase = items.find((i) => i.date === data.today)?.phase ?? items[0]?.phase;

  if (data.setup) {
    return <EmptyState action={<Button nativeButton={false} size="lg" render={<Link href="/" />}>{t.setup.finish}</Button>}>{t.setup.pending}</EmptyState>;
  }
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
      <PageTitle>{t.plan.title}</PageTitle>
      <p className="-mt-2 mb-4 text-sm text-muted-foreground">{t.plan.subtitle}</p>

      <div className="mb-4 space-y-3">
        {hold && raceDate && (
          <p className="rounded-2xl bg-surface-2 p-3 text-sm text-muted-foreground" data-testid="race-suspended">
            {t.safety.raceSuspended}
          </p>
        )}
        <PlanUpdatedNotice key={data.decisionScope} data={data} />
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

      {view === "week" ? <WeekView data={data} onOpen={setSelectedId} onOpenDay={setLoggedDay} /> : <MonthView data={data} onOpen={setSelectedId} onOpenDay={setLoggedDay} />}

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
            <ActualWorkouts activities={activitiesOn(data.activities, selected.date)} plan={data.plan} />
          </div>
        )}
      </BottomSheet>

      <BottomSheet open={loggedDay != null} onOpenChange={(o) => !o && setLoggedDay(null)} testId="logged-day-sheet">
        {loggedDay && (
          <div className="space-y-3 pt-2 pb-3">
            <SheetTitle>
              <span className="inline-block first-letter:uppercase">{WD_LONG_CA[weekdayOf(loggedDay)]}</span>, {formatShortDate(loggedDay)}
            </SheetTitle>
            <ActualWorkouts activities={activitiesOn(data.activities, loggedDay)} plan={data.plan} />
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
