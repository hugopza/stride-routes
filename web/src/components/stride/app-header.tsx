"use client";
import Link from "next/link";
import { CloudOff, RefreshCw } from "lucide-react";
import { t } from "@/i18n";
import { useOnline } from "@/hooks/use-online";
import { useStride } from "./stride-provider";
import { isDemoMode } from "@/lib/config";

function formatSync(iso: string | null): string {
  if (!iso) return t.offline.never;
  const d = new Date(iso);
  return d.toLocaleString("ca-ES", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Madrid" });
}

export function AppHeader() {
  const online = useOnline();
  const { data } = useStride();
  return (
    <header className="sticky top-0 z-30 border-b bg-background/95 backdrop-blur supports-backdrop-filter:bg-background/80">
      <div className="mx-auto flex h-12 max-w-lg items-center justify-between px-4">
        <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight" aria-label="Stride, inici">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icons/icon.svg" alt="" width={24} height={24} className="rounded-md" />
          {t.app.name}
        </Link>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {isDemoMode && (
            <span className="rounded-full bg-accent px-2 py-0.5 font-medium text-accent-foreground" title={t.app.demoExplain}>
              {t.app.demoBadge}
            </span>
          )}
          <span className="flex items-center gap-1" title={t.offline.lastSync} data-testid="last-sync">
            <RefreshCw className="size-3" aria-hidden />
            <span className="sr-only">{t.offline.lastSync}: </span>
            {formatSync(data?.lastSync ?? null)}
          </span>
        </div>
      </div>
      {!online && (
        <div role="status" className="flex items-center justify-center gap-2 bg-amber-100 px-4 py-1.5 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100">
          <CloudOff className="size-4" aria-hidden />
          {t.offline.banner}
        </div>
      )}
    </header>
  );
}
