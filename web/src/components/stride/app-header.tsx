"use client";
import Link from "next/link";
import { CloudOff, Flag, RefreshCw } from "lucide-react";
import { t } from "@/i18n";
import { useOnline } from "@/hooks/use-online";
import { useNow } from "@/hooks/use-now";
import { useStride } from "./stride-provider";
import { SafetyStatusChip } from "./safety-banner";
import { isDemoMode } from "@/lib/config";
import { raceCountdown } from "@/lib/time";

function formatSync(iso: string | null): string {
  if (!iso) return t.offline.never;
  const d = new Date(iso);
  return d.toLocaleString("ca-ES", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Madrid" });
}

/** Tiny race countdown chip (deep-links to the Race Center). */
function CountdownChip() {
  const { data } = useStride();
  const now = useNow();
  const race = data?.race;
  if (!race) return null;
  const cd = now ? raceCountdown(race.startLocal, now, race.timezone) : null;
  const full = cd == null ? "…" : cd.isRaceDay ? t.home.raceDay : cd.isPast ? t.home.racePast : t.home.countdownDays(cd.days);
  const short = cd == null ? "…" : cd.isRaceDay || cd.isPast ? "" : t.home.countdownShort(cd.days);
  if (cd?.isPast) return null;
  return (
    <Link
      href="/cursa"
      data-testid="countdown"
      className="inline-flex min-h-8 items-center gap-1 rounded-full bg-surface-2 px-2.5 text-xs font-bold tabular ring-1 ring-border transition hover:bg-surface-3"
      title={`${race.name} · ${full}`}
    >
      <Flag className="size-3.5 text-type-race" aria-hidden />
      <span aria-hidden>{short || full}</span>
      <span className="sr-only" aria-live="polite">
        {full}
      </span>
    </Link>
  );
}

export function AppHeader() {
  const online = useOnline();
  const { data } = useStride();
  return (
    <header className="sticky top-0 z-30 border-b border-border/60 bg-background/80 backdrop-blur-xl supports-backdrop-filter:bg-background/70">
      <div className="mx-auto flex h-12 max-w-lg items-center justify-between gap-2 px-4">
        <Link href="/" className="flex items-center gap-2 text-[1.05rem] font-extrabold tracking-tight" aria-label="Stride, inici">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icons/icon.svg" alt="" width={26} height={26} className="rounded-lg" />
          {t.app.name}
        </Link>
        <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <SafetyStatusChip />
          <CountdownChip />
          {isDemoMode && data && (
            <span className="rounded-full bg-accent px-2 py-1 text-[11px] font-bold text-accent-foreground" title={data.synthetic ? t.app.demoExplain : t.app.localExplain}>
              {data.synthetic ? t.app.demoBadge : t.app.localBadge}
            </span>
          )}
          {data && <span className="flex items-center gap-1" title={t.offline.lastSync} data-testid="last-sync">
            <RefreshCw className="size-3" aria-hidden />
            <span className="sr-only">{t.offline.lastSync}: </span>
            <span className="tabular">{formatSync(data.lastSync).split(", ").at(-1)}</span>
          </span>}
        </div>
      </div>
      {(!online || data?.fromCache) && (
        <div role="status" className="flex items-center justify-center gap-2 bg-amber-100 px-4 py-1.5 text-sm font-medium text-amber-950 dark:bg-amber-950 dark:text-amber-100">
          <CloudOff className="size-4" aria-hidden />
          {t.offline.banner}
        </div>
      )}
    </header>
  );
}
