"use client";
import type { ReactNode } from "react";
import Link from "next/link";
import { AlertTriangle, Inbox, Loader2 } from "lucide-react";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { useStride } from "./stride-provider";

export function LoadingState({ label = t.app.loading }: { label?: string }) {
  return (
    <div role="status" aria-live="polite" className="space-y-3 py-2">
      <span className="sr-only">{label}</span>
      <div className="h-24 animate-pulse rounded-2xl bg-surface-2" aria-hidden />
      <div className="h-64 animate-pulse rounded-[1.75rem] bg-surface-2" aria-hidden />
      <div className="flex items-center justify-center gap-2 pt-2 text-sm text-muted-foreground" aria-hidden>
        <Loader2 className="size-4 animate-spin" /> {label}
      </div>
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message?: string | null; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center gap-3 rounded-[1.5rem] border border-destructive/30 bg-card p-6 text-center">
      <AlertTriangle className="size-6 text-destructive" aria-hidden />
      <p className="font-medium">{t.app.error}</p>
      {message && <p className="text-sm text-muted-foreground">{message}</p>}
      {onRetry && (
        <Button variant="outline" size="lg" onClick={onRetry}>
          {t.app.retry}
        </Button>
      )}
    </div>
  );
}

export function EmptyState({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-[1.5rem] border border-dashed border-border p-8 text-center text-muted-foreground">
      <span className="flex size-12 items-center justify-center rounded-2xl bg-surface-2" aria-hidden>
        <Inbox className="size-6" />
      </span>
      <div>{children}</div>
      {action}
    </div>
  );
}

/** Renders children only once data is ready; handles loading/error uniformly. */
export function WithData({ children }: { children: (data: NonNullable<ReturnType<typeof useStride>["data"]>) => ReactNode }) {
  const { data, status, error, reload, repo } = useStride();
  if (status === "loading" || (!data && status !== "error")) return <LoadingState />;
  if (status === "error" || !data) {
    if (repo.mode === "supabase" && error === "not-authenticated") {
      return (
        <EmptyState action={<Button size="lg" nativeButton={false} render={<Link href="/auth/login" />}>{t.more.login}</Button>}>
          {t.auth.title}
        </EmptyState>
      );
    }
    return <ErrorState message={error === "session-unavailable" ? t.auth.unavailable : error} onRetry={() => void reload()} />;
  }
  return <>{children(data)}</>;
}

export function PageTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-4 flex items-center justify-between gap-3">
      <h1 className="text-[1.6rem] leading-tight font-extrabold tracking-tight">{children}</h1>
      {action}
    </div>
  );
}
