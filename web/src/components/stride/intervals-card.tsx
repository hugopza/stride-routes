"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { IntervalsConnect } from "./intervals-connect";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { disconnectIntervals, fetchStatus, requestSync, type IntervalsStatus } from "@/lib/intervals/sync-client";

const when = (iso: string) => new Intl.DateTimeFormat("ca-ES", { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));

/** Automatic activity sync: state, last sync and manual button (Supabase mode). Hidden for accounts it does not belong to. */
export function IntervalsCard({ onSynced }: { onSynced: (first: boolean) => Promise<void> }) {
  const [status, setStatus] = useState<IntervalsStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(async () => setStatus(await fetchStatus()), []);

  useEffect(() => {
    // External system (server) → state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [refresh]);

  if (!status || status.state === "other_account") return null;
  const s = t.intervals;

  async function sync() {
    setBusy(true);
    try {
      const r = await requestSync(false);
      if (r.ok) {
        await onSynced(r.first);
        toast.success(s.synced(r.synced));
      } else toast.error(r.message ?? t.app.error);
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    setBusy(true);
    const r = await disconnectIntervals();
    if (r.ok) toast.success(s.connect.disconnected);
    else toast.error(r.message ?? t.app.error);
    await refresh();
    setBusy(false);
  }

  const own = status.state === "ready" && status.own === true;
  return (
    <Card data-testid="intervals-card">
      <CardHeader><CardTitle>{s.title}</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        {status.state === "not_configured" && (
          <>
            <p className="text-muted-foreground">{s.notConfigured(status.missing.join(", "))}</p>
            <p>{s.yourId}<code className="mt-1 block select-all break-all text-xs">{status.userId}</code></p>
          </>
        )}
        {status.state === "no_storage" && <p className="text-muted-foreground">{s.noStorage}</p>}
        {(status.state === "disconnected" || (own && status.needsKey)) && (
          <>
            {own && <p role="alert" className="font-medium">{s.connect.expired}</p>}
            <IntervalsConnect onConnected={sync} />
          </>
        )}
        {status.state === "ready" && !(own && status.needsKey) && (
          <>
            <p className="text-muted-foreground">{own ? s.connect.how : s.how}</p>
            {status.needsKey && <p role="alert" className="font-medium">{s.needsKey}</p>}
            <p data-testid="intervals-last-sync">{status.lastSyncedAt ? s.lastSync(when(status.lastSyncedAt)) : s.never}</p>
            {status.skippedStrava > 0 && <p className="text-muted-foreground">{s.skippedStrava(status.skippedStrava)}</p>}
            <Button size="lg" variant="outline" className="h-11 w-full" disabled={busy} onClick={() => void sync()}>
              <RefreshCw aria-hidden className={busy ? "animate-spin" : undefined} /> {busy ? s.syncing : s.syncNow}
            </Button>
          </>
        )}
        {own && (
          <>
            <Button size="lg" variant="ghost" className="h-11 w-full" disabled={busy} onClick={() => void disconnect()}>{s.connect.disconnect}</Button>
            <p className="text-xs text-muted-foreground">{s.connect.disconnectHint}</p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
