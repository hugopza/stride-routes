"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { connectIntervals } from "@/lib/intervals/sync-client";

function Steps({ title, steps }: { title: string; steps: readonly string[] }) {
  return (
    <details className="rounded-2xl bg-surface-2 px-4 py-1">
      <summary className="flex min-h-11 cursor-pointer items-center font-semibold">{title}</summary>
      <ol className="list-decimal space-y-2 pb-3 pl-5">
        {steps.map((s) => <li key={s}>{s}</li>)}
      </ol>
    </details>
  );
}

/** The person pastes their own Intervals.icu key. It goes to the server once and is never shown again. */
export function IntervalsConnect({ onConnected }: { onConnected: () => Promise<void> }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const s = t.intervals.connect;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!key.trim() || busy) return;
    setBusy(true);
    setProblem(null);
    const r = await connectIntervals(key);
    if (r.ok) {
      setKey("");
      await onConnected();
    } else setProblem(r.message ?? t.app.error);
    setBusy(false);
  }

  return (
    <div className="space-y-3 text-sm">
      <p>{s.lead}</p>
      <Steps title={s.appleTitle} steps={s.apple} />
      <Steps title={s.otherTitle} steps={s.other} />
      <form onSubmit={submit} className="space-y-3">
        <p>
          {s.keyWhere}{" "}
          <a href="https://intervals.icu/settings" target="_blank" rel="noreferrer" className="font-semibold underline underline-offset-4">{s.openSettings}</a>
        </p>
        <div className="space-y-1.5">
          <Label htmlFor="intervals-key">{s.key}</Label>
          <Input id="intervals-key" type="password" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} className="h-12 rounded-xl"
            aria-describedby="intervals-key-hint" aria-invalid={problem != null} value={key} onChange={(e) => setKey(e.target.value)} />
          <p id="intervals-key-hint" className="text-xs text-muted-foreground">{s.keyHint}</p>
        </div>
        {problem && <p role="alert" className="rounded-xl bg-destructive/10 p-3 font-medium text-destructive">{problem}</p>}
        <Button type="submit" size="lg" className="h-12 w-full" disabled={busy || !key.trim()}>
          {busy && <Loader2 className="animate-spin" aria-hidden />} {busy ? s.connecting : s.action}
        </Button>
      </form>
    </div>
  );
}
