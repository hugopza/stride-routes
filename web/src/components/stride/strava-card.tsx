"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { fetchStatus, requestConnect, requestDisconnect, requestSync, type StravaStatus } from "@/lib/strava/sync-client";

const when = (iso: string) => new Intl.DateTimeFormat("ca-ES", { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));

/**
 * Optional second source. Until the server is set up for it (it needs a paid Strava subscription)
 * it is one quiet line. `version`: changes when the app has reloaded its data.
 */
export function StravaCard({ onSynced, version }: { onSynced: (first: boolean) => Promise<void>; version?: unknown }) {
  const [status, setStatus] = useState<StravaStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [includePrivate, setIncludePrivate] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const refresh = useCallback(async () => setStatus(await fetchStatus()), []);
  const s = t.strava;

  useEffect(() => {
    // External system (server) → state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [refresh, version]);

  useEffect(() => {
    // Back from the Strava consent page: say how it went, once.
    const url = new URL(window.location.href);
    const code = url.searchParams.get("strava");
    if (!code) return;
    url.searchParams.delete("strava");
    window.history.replaceState(null, "", url);
    if (code === "connected") toast.success(s.result.connected);
    else toast.error(s.result[code as keyof typeof s.result] ?? t.app.error);
  }, [s]);

  if (!status) return null;
  if (!status.configured) return <p className="px-1 text-xs text-muted-foreground" data-testid="strava-optional">{s.optional}</p>;
  const c = status.connection;

  async function run(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  }
  const connect = () =>
    run(async () => {
      const r = await requestConnect(includePrivate);
      if (r.ok) window.location.assign(r.body.url);
      else toast.error(r.message ?? t.app.error);
    });
  const sync = () =>
    run(async () => {
      const r = await requestSync(false);
      if (r.ok) {
        await onSynced(c?.lastSyncedAt == null);
        toast.success(s.synced(r.synced));
      } else toast.error(r.message ?? t.app.error);
      await refresh();
    });
  const disconnect = () =>
    run(async () => {
      const r = await requestDisconnect();
      setConfirming(false);
      if (r.ok) {
        await onSynced(false);
        toast.success(r.body.revoked ? s.disconnected : s.disconnectedLocally);
      } else toast.error(r.message ?? t.app.error);
      await refresh();
    });

  return (
    <Card data-testid="strava-card">
      <CardHeader><CardTitle>{s.title}</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">{s.how}</p>
        {c?.needsReauth && <p role="alert" className="font-medium">{s.reconnect}</p>}
        {(!c || c.needsReauth) && (
          <>
            <Label className="flex min-h-11 items-center justify-between gap-3 font-normal">
              {s.includePrivate}
              <Switch checked={includePrivate} onCheckedChange={setIncludePrivate} disabled={busy} />
            </Label>
            <Button size="lg" variant="outline" className="h-11 w-full" disabled={busy} onClick={() => void connect()}>
              <span lang="en">Connect with Strava</span>
            </Button>
          </>
        )}
        {c && !c.needsReauth && (
          <>
            <p data-testid="strava-last-sync">{c.lastSyncedAt ? t.intervals.lastSync(when(c.lastSyncedAt)) : s.never}</p>
            <Button size="lg" variant="outline" className="h-11 w-full" disabled={busy} onClick={() => void sync()}>
              <RefreshCw aria-hidden className={busy ? "animate-spin" : undefined} /> {busy ? t.intervals.syncing : t.intervals.syncNow}
            </Button>
          </>
        )}
        {c && (
          <Button variant="ghost" className="h-11 w-full" disabled={busy} onClick={() => setConfirming(true)}>{s.disconnect}</Button>
        )}
        <p className="text-xs text-muted-foreground" lang="en">Powered by Strava</p>
      </CardContent>
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{s.confirmTitle}</DialogTitle>
            <DialogDescription>{s.confirmBody}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" className="h-11" onClick={() => setConfirming(false)}>{t.app.cancel}</Button>
            <Button variant="destructive" className="h-11" disabled={busy} onClick={() => void disconnect()}>{s.disconnect}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
