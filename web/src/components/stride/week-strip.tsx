"use client";

import { useRef } from "react";
import { Check, ChevronLeft, ChevronRight, ShieldAlert, X } from "lucide-react";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import type { StrideData } from "@/components/stride/stride-provider";
import { TYPE_COLOR } from "@/components/stride/session";
import { unplannedOn } from "@/lib/day-activity";
import { addDays, formatShortDate, weekStart } from "@/lib/time";
import type { PlanItem } from "@/lib/types";

const WD_LETTER = ["Dl", "Dt", "Dc", "Dj", "Dv", "Ds", "Dg"];
const WD_LONG = ["dilluns", "dimarts", "dimecres", "dijous", "divendres", "dissabte", "diumenge"];

/** Main item of a day: the first non-rest one, else the rest item. */
export function mainItem(items: PlanItem[]): PlanItem | undefined {
  return items.find((i) => i.type !== "rest") ?? items[0];
}

/**
 * Horizontal Monday–Sunday strip, swipeable to the previous/next week. Each
 * day shows its session type (colour + glyph) and done/missed/blocked state.
 * It is also the day selector for the Avui screen.
 */
export function WeekStrip({
  data,
  selected,
  onSelect,
  offset,
  onOffset,
}: {
  data: StrideData;
  selected: string;
  onSelect: (date: string) => void;
  offset: number;
  onOffset: (n: number) => void;
}) {
  const items = data.plan?.items ?? [];
  const ws = addDays(weekStart(data.today), offset * 7);
  const days = Array.from({ length: 7 }, (_, i) => addDays(ws, i));
  const touch = useRef<number | null>(null);

  return (
    <section aria-label={`${t.home.weekStrip} ${formatShortDate(ws)}–${formatShortDate(addDays(ws, 6))}`} className="select-none" data-testid="week-strip">
      <div className="mb-2 flex items-center justify-between">
        <p className="text-sm font-semibold tabular">
          {formatShortDate(ws)} – {formatShortDate(addDays(ws, 6))}
        </p>
        <div className="flex items-center gap-1">
          {offset !== 0 && (
            <button
              type="button"
              onClick={() => {
                onOffset(0);
                onSelect(data.today);
              }}
              className="mr-1 min-h-9 rounded-full bg-surface-2 px-3 text-xs font-semibold"
            >
              {t.home.backToToday}
            </button>
          )}
          <button
            type="button"
            aria-label={t.home.prevWeek}
            onClick={() => onOffset(offset - 1)}
            className="flex size-9 items-center justify-center rounded-full text-muted-foreground transition hover:bg-surface-2 hover:text-foreground"
          >
            <ChevronLeft className="size-5" aria-hidden />
          </button>
          <button
            type="button"
            aria-label={t.home.nextWeek}
            onClick={() => onOffset(offset + 1)}
            className="flex size-9 items-center justify-center rounded-full text-muted-foreground transition hover:bg-surface-2 hover:text-foreground"
          >
            <ChevronRight className="size-5" aria-hidden />
          </button>
        </div>
      </div>
      <ol
        className="grid grid-cols-7 gap-1.5"
        onTouchStart={(e) => (touch.current = e.touches[0]?.clientX ?? null)}
        onTouchEnd={(e) => {
          if (touch.current == null) return;
          const dx = (e.changedTouches[0]?.clientX ?? touch.current) - touch.current;
          touch.current = null;
          if (Math.abs(dx) > 48) onOffset(offset + (dx < 0 ? 1 : -1));
        }}
      >
        {days.map((d, i) => {
          const dayItems = items.filter((x) => x.date === d);
          const main = mainItem(dayItems);
          const isToday = d === data.today;
          const isSelected = d === selected;
          const done = dayItems.some((x) => x.status === "done");
          const missed = dayItems.some((x) => x.status === "missed");
          const blocked = main?.blockedBySafety === true;
          const unplanned = unplannedOn(data.activities, items, d);
          const color = main ? TYPE_COLOR[main.type] : "var(--type-rest)";
          const state = blocked ? t.home.dayBlocked : done ? t.home.dayDone : missed ? t.home.dayMissed : "";
          const label = [
            `${WD_LONG[i]} ${Number(d.slice(8, 10))}`,
            isToday ? t.home.dayToday : "",
            main ? t.plan.type[main.type] : t.home.noSessionDay,
            dayItems.filter((x) => x !== main && x.type !== "rest").map((x) => t.plan.type[x.type]).join(", "),
            state,
            unplanned.length ? t.actual.logged(unplanned.map((a) => t.actual.sport[a.sport].toLowerCase()).join(", ")) : "",
          ]
            .filter(Boolean)
            .join(", ");
          return (
            <li key={d}>
              <button
                type="button"
                onClick={() => onSelect(d)}
                aria-pressed={isSelected}
                aria-label={label}
                data-testid={`strip-day-${d}`}
                className={cn(
                  "relative flex w-full flex-col items-center gap-0.5 rounded-xl pt-1.5 pb-2 transition-all duration-200 active:scale-95",
                  isSelected
                    ? "bg-foreground text-background shadow-md"
                    : isToday
                      ? "bg-card text-foreground ring-2 ring-foreground"
                      : "bg-card text-foreground ring-1 ring-border hover:bg-surface-2",
                )}
              >
                <span className={cn("text-[10px] font-semibold uppercase", isSelected ? "text-background/70" : "text-muted-foreground")}>{isToday ? t.plan.today : WD_LETTER[i]}</span>
                <span className="num-display text-lg leading-none">{Number(d.slice(8, 10))}</span>
                {/* One marker row, same height every day: type bar · done check · missed cross · safety shield; dot = activity outside the plan (also on rest days) */}
                <span className="mt-1 flex h-3.5 items-center justify-center gap-1" aria-hidden>
                  {blocked ? (
                    <ShieldAlert className={cn("size-3.5", isSelected ? "text-background" : "text-destructive")} />
                  ) : done ? (
                    <Check className="size-3.5" strokeWidth={3} style={{ color: isSelected ? "var(--background)" : color }} />
                  ) : missed ? (
                    <X className={cn("size-3.5", isSelected ? "text-background/70" : "text-muted-foreground")} strokeWidth={3} />
                  ) : main && main.type !== "rest" ? (
                    <span className="h-1.5 w-5 rounded-full" style={{ background: color }} />
                  ) : null}
                  {unplanned.length > 0 && <span className="size-2 rounded-full bg-current" data-testid={`strip-unplanned-${d}`} />}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
