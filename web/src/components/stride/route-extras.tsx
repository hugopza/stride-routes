"use client";

import { Trash2, Watch } from "lucide-react";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { formatKm } from "@/lib/format";
import type { FavouriteRoute } from "@/lib/routes/favourites";

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T | null;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium">{label}</legend>
      <div className="grid gap-1 rounded-xl bg-surface-2 p-1" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0,1fr))` }}>
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            aria-pressed={value === o.value}
            onClick={() => onChange(o.value)}
            className={cn(
              "min-h-11 rounded-lg px-1 text-xs font-medium transition",
              value === o.value ? "bg-card font-semibold shadow-sm ring-1 ring-border" : "text-muted-foreground",
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

/** How to follow the route on the watch. Checked 12-12-2026, see packages/routing/README.md. */
export function WatchHelp() {
  const w = t.routes.watch;
  return (
    <details className="rounded-2xl bg-surface-2 px-4 text-sm" data-testid="watch-help">
      <summary className="flex min-h-12 cursor-pointer items-center gap-2 font-medium">
        <Watch className="size-4 text-muted-foreground" aria-hidden /> {w.title}
      </summary>
      <div className="space-y-2 pb-4 leading-snug">
        <p>{w.why}</p>
        <ol className="list-decimal space-y-1 pl-5">
          {w.steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
        <p className="text-muted-foreground">{w.free}</p>
      </div>
    </details>
  );
}

export function FavouriteRow({ f, onOpen, onRemove }: { f: FavouriteRoute; onOpen: () => void; onRemove: () => void }) {
  return (
    <li className="flex items-center gap-2" data-testid="kept-route">
      <button type="button" onClick={onOpen} className="flex min-h-12 min-w-0 flex-1 items-center justify-between gap-2 text-left text-sm">
        <span className="min-w-0 truncate font-medium">{f.name}</span>
        <span className="shrink-0 text-muted-foreground tabular">
          {formatKm(f.distanceM)}
          {f.ascentM != null && ` · ↑ ${f.ascentM} m`}
        </span>
      </button>
      <button
        type="button"
        onClick={onRemove}
        aria-label={`${t.routes.unsave}: ${f.name}`}
        className="flex size-11 items-center justify-center rounded-full text-muted-foreground"
      >
        <Trash2 className="size-4" aria-hidden />
      </button>
    </li>
  );
}
