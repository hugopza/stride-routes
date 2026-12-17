"use client";

import { useState } from "react";
import Link from "next/link";
import { CalendarOff, ChevronRight, Moon } from "lucide-react";
import { ProtectionNotice, RedFlagNotice, SafetyProposalCard } from "@/components/stride/safety-banner";
import { t } from "@/i18n";
import { WithData } from "@/components/stride/states";
import { CheckinCard, PostWorkoutCard } from "@/components/stride/checkin-card";
import { PainFollowUpCard } from "@/components/stride/pain";
import { SessionHero } from "@/components/stride/session-hero";
import { WeekStrip, mainItem } from "@/components/stride/week-strip";
import { AdaptationPreviewSheet, CancelledMoves, usePlanActions, type PlanActions } from "@/components/stride/plan-actions";
import { TypeIcon, coreItemFor, sessionTargets, toneStyle } from "@/components/stride/session";
import { ActualWorkouts } from "@/components/stride/actual-workout";
import { activitiesOn } from "@/lib/day-activity";
import { addDays, formatShortDate, weekStart, weekdayOf } from "@/lib/time";
import { FirstSetup, NoHistoryNote } from "@/components/stride/first-setup";
import type { StrideData } from "@/components/stride/stride-provider";
import type { PlanItem as CorePlanItem } from "@stride/core";
import type { PlanItem } from "@/lib/types";

const WD_LONG = ["Dilluns", "Dimarts", "Dimecres", "Dijous", "Divendres", "Dissabte", "Diumenge"];

function dayHeading(date: string, today: string): string {
  const base = `${WD_LONG[weekdayOf(date)]}, ${formatShortDate(date)}`;
  return date === today ? `${t.home.today} · ${base}` : base;
}

function UpcomingRow({ item, core, onSelect }: { item: PlanItem; core: CorePlanItem | null; onSelect: () => void }) {
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        style={toneStyle(item.type)}
        className="flex min-h-12 w-full items-center gap-3 rounded-2xl bg-card px-3 py-2 text-left ring-1 ring-border transition hover:bg-surface-2 active:scale-[0.99]"
      >
        <TypeIcon type={item.type} size="sm" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">{item.title}</span>
          <span className="block truncate text-xs tabular text-muted-foreground">
            {WD_LONG[weekdayOf(item.date)]} {formatShortDate(item.date)}
            {sessionTargets(item, core) ? ` · ${sessionTargets(item, core)}` : ""}
          </span>
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      </button>
    </li>
  );
}

function RestCard({ date, data, next, onSelect, actions }: { date: string; data: StrideData; next: PlanItem | undefined; onSelect: (d: string) => void; actions: PlanActions }) {
  return (
    <article style={toneStyle("rest")} className="tone-glow relative overflow-hidden rounded-3xl border border-border p-4 shadow-(--shadow-card) animate-rise" data-testid="rest-day">
      <div className="flex items-start gap-3">
        <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-surface-2 text-foreground" aria-hidden>
          <Moon className="size-6" />
        </span>
        <div>
          <p className="eyebrow">{dayHeading(date, data.today)}</p>
          <h2 className="mt-0.5 text-xl font-bold tracking-tight">{t.home.restTitle}</h2>
        </div>
      </div>
      <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{t.home.restBody}</p>
      <div className="mt-4 empty:hidden">
        <CancelledMoves key={date} date={date} data={data} actions={actions} />
      </div>
      {next && (
        <button
          type="button"
          onClick={() => onSelect(next.date)}
          className="mt-4 flex w-full items-center gap-3 rounded-2xl bg-surface-2 p-3 text-left"
          style={toneStyle(next.type)}
        >
          <TypeIcon type={next.type} size="sm" />
          <span className="min-w-0 flex-1">
            <span className="block eyebrow">{next.date === addDays(date, 1) ? t.session.tomorrow : formatShortDate(next.date)}</span>
            <span className="block truncate text-sm font-semibold">
              {next.title} {sessionTargets(next, coreItemFor(data.plan, next.id)) ? `· ${sessionTargets(next, coreItemFor(data.plan, next.id))}` : ""}
            </span>
          </span>
          <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
        </button>
      )}
    </article>
  );
}

function Today({ data }: { data: StrideData }) {
  const [selected, setSelected] = useState(data.today);
  const [offset, setOffset] = useState(0);
  const actions = usePlanActions(data);
  const items = data.plan?.items ?? [];
  const dayItems = items.filter((i) => i.date === selected);
  const main = mainItem(dayItems);
  const others = dayItems.filter((i) => i !== main && i.type !== "rest");
  const lastPlanDate = items.at(-1)?.date ?? null;
  const firstPlanDate = items[0]?.date ?? null;
  const inPlan = firstPlanDate != null && lastPlanDate != null && selected >= firstPlanDate && selected <= lastPlanDate;
  const playable = (i: PlanItem) => i.type !== "rest" && i.status !== "skipped" && !i.blockedBySafety;
  const nextAfter = (d: string) => items.find((i) => i.date > d && playable(i));
  const upcoming = items.filter((i) => i.date > (selected > data.today ? selected : data.today) && playable(i)).slice(0, 3);

  const select = (d: string) => {
    setSelected(d);
    setOffset(Math.round((Date.parse(weekStart(d)) - Date.parse(weekStart(data.today))) / (7 * 86400000)));
  };

  return (
    <div className="space-y-4">
      <WeekStrip data={data} selected={selected} onSelect={setSelected} offset={offset} onOffset={setOffset} />
      <RedFlagNotice />
      {selected === data.today && <PainFollowUpCard />}
      <ProtectionNotice />
      <SafetyProposalCard />
      {selected === data.today && <CheckinCard />}
      {selected === data.today && <PostWorkoutCard />}
      <ActualWorkouts activities={activitiesOn(data.activities, selected)} plan={data.plan} />

      <div aria-live="polite">
        {main && main.type !== "rest" ? (
          <SessionHero
            key={main.id}
            item={main}
            data={data}
            actions={actions}
            eyebrow={dayHeading(selected, data.today)}
            testId={selected === data.today ? "today-session" : "day-session"}
          />
        ) : main ? (
          <RestCard date={selected} data={data} next={nextAfter(selected)} onSelect={select} actions={actions} />
        ) : (
          <div className="flex flex-col items-center gap-2 rounded-[1.75rem] border border-dashed border-border px-6 py-10 text-center" data-testid="no-session-day">
            <CalendarOff className="size-7 text-muted-foreground" aria-hidden />
            <p className="eyebrow">{dayHeading(selected, data.today)}</p>
            <p className="font-semibold">{t.home.noSessionDay}</p>
            <p className="text-sm text-muted-foreground">{inPlan ? t.home.noSessionHint : t.home.outsidePlan}</p>
            {!inPlan && (
              <Link href="/pla" className="mt-1 text-sm font-semibold underline underline-offset-4">
                {t.home.openPlan}
              </Link>
            )}
          </div>
        )}
      </div>

      {others.length > 0 && (
        <section aria-label={t.home.alsoToday} className="space-y-2">
          <h2 className="eyebrow">{t.home.alsoToday}</h2>
          {others.map((o) => (
            <SessionHero key={o.id} item={o} data={data} actions={actions} headingLevel="h3" />
          ))}
        </section>
      )}

      {upcoming.length > 0 && (
        <section aria-labelledby="upcoming-title" className="space-y-2 pt-1">
          <h2 id="upcoming-title" className="eyebrow">
            {t.session.upcoming}
          </h2>
          <ul className="space-y-2">
            {upcoming.map((u) => (
              <UpcomingRow key={u.id} item={u} core={coreItemFor(data.plan, u.id)} onSelect={() => select(u.date)} />
            ))}
          </ul>
        </section>
      )}

      <NoHistoryNote data={data} />
      <AdaptationPreviewSheet actions={actions} />
    </div>
  );
}

export default function HomePage() {
  return (
    <WithData>
      {(data) => data.setup ? <FirstSetup data={data} /> : (
        <>
          <h1 className="sr-only">{t.nav.today}</h1>
          <p className="mb-3 text-[1.6rem] leading-tight font-extrabold tracking-tight">
            {t.home.greeting}
            {data.profile?.displayName ? `, ${data.profile.displayName.split(" ")[0]}` : ""}
          </p>
          <Today data={data} />
        </>
      )}
    </WithData>
  );
}
