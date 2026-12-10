"use client";

import { useState } from "react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { Activity, CheckIn, Feeling, FeelingReason } from "@/lib/types";
import { addDays } from "@/lib/time";
import { formatKm } from "@/lib/format";
import { useStride } from "./stride-provider";

const FEELING_STYLE: Record<Feeling, string> = {
  1: "bg-red-100 text-red-950 dark:bg-red-950 dark:text-red-100",
  2: "bg-orange-100 text-orange-950 dark:bg-orange-950 dark:text-orange-100",
  3: "bg-secondary text-secondary-foreground",
  4: "bg-lime-100 text-lime-950 dark:bg-lime-950 dark:text-lime-100",
  5: "bg-accent text-accent-foreground",
};

const REASONS: FeelingReason[] = ["legs", "tired", "sleep", "niggle", "other"];

/**
 * Pre-session check-in. One tap on a feeling saves it. For feelings 1–2 optional
 * reason chips appear (second tap). "Dolor" is always one tap away. Skippable,
 * no nagging, no streaks.
 */
export function CheckinCard() {
  const { data, repo, reload } = useStride();
  const [skipped, setSkipped] = useState(false);
  const [editing, setEditing] = useState(false);
  const [painNote, setPainNote] = useState("");
  const [busy, setBusy] = useState(false);
  if (!data || skipped) return null;

  const today = data.today;
  const current: CheckIn | undefined = [...data.checkins].reverse().find((c) => c.date === today && c.kind === "pre");

  async function run(fn: () => Promise<unknown>, message?: string) {
    setBusy(true);
    try {
      await fn();
      if (message) toast.success(message);
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t.app.error);
    } finally {
      setBusy(false);
    }
  }

  const pickFeeling = (feeling: Feeling) =>
    run(async () => {
      if (current) await repo.updateCheckin(current.id, { feeling, reasons: feeling <= 2 ? current.reasons : [] });
      else
        await repo.addCheckin({ date: today, kind: "pre", feeling, reasons: [], pain: false, painNote: null, rpe: null, activityId: null });
      setEditing(false);
    }, t.checkin.done);

  const toggleReason = (r: FeelingReason) => {
    if (!current) return;
    const reasons = current.reasons.includes(r) ? current.reasons.filter((x) => x !== r) : [...current.reasons, r];
    return run(() => repo.updateCheckin(current.id, { reasons }));
  };

  const markPain = () =>
    run(async () => {
      if (current) await repo.updateCheckin(current.id, { pain: true });
      else
        await repo.addCheckin({ date: today, kind: "pre", feeling: null, reasons: [], pain: true, painNote: null, rpe: null, activityId: null });
    }, t.checkin.painSaved);

  const savePainNote = () =>
    current && run(() => repo.updateCheckin(current.id, { painNote: painNote.trim() || null }), t.app.saved);

  const showPicker = !current || current.feeling == null || editing;

  return (
    <Card aria-labelledby="checkin-title" data-testid="checkin-card">
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle id="checkin-title" className="text-lg">
          {showPicker ? t.checkin.title : t.checkin.already}
        </CardTitle>
        {showPicker && !current && (
          <Button variant="ghost" size="sm" onClick={() => setSkipped(true)}>
            {t.app.skip}
          </Button>
        )}
        {!showPicker && (
          <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
            {t.checkin.change}
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {showPicker ? (
          <div role="group" aria-label={t.checkin.title} className="grid grid-cols-5 gap-2">
            {([1, 2, 3, 4, 5] as Feeling[]).map((f) => (
              <button
                key={f}
                type="button"
                disabled={busy}
                onClick={() => void pickFeeling(f)}
                aria-pressed={current?.feeling === f}
                className={cn(
                  "flex min-h-16 flex-col items-center justify-center rounded-xl px-1 text-center text-[11px] leading-tight font-medium ring-offset-2 transition active:scale-95 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
                  FEELING_STYLE[f],
                  current?.feeling === f && "ring-2 ring-foreground",
                )}
              >
                <span className="text-xl font-semibold tabular" aria-hidden>
                  {f}
                </span>
                {t.checkin.options[f - 1]}
              </button>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {current?.feeling != null && t.checkin.options[current.feeling - 1]}
            {current?.pain && ` · ${t.checkin.pain}`}
          </p>
        )}

        {current && current.feeling != null && current.feeling <= 2 && !editing && (
          <div>
            <p className="mb-2 text-sm text-muted-foreground">{t.checkin.reasonTitle}</p>
            <div className="flex flex-wrap gap-2">
              {REASONS.map((r) => (
                <button
                  key={r}
                  type="button"
                  disabled={busy}
                  aria-pressed={current.reasons.includes(r)}
                  onClick={() => void toggleReason(r)}
                  className={cn(
                    "min-h-11 rounded-full border px-4 text-sm font-medium transition active:scale-95",
                    current.reasons.includes(r) ? "border-foreground bg-foreground text-background" : "bg-background",
                  )}
                >
                  {t.checkin.reasons[r]}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-col gap-2">
          <Button
            type="button"
            variant="destructive"
            size="lg"
            className="min-h-11 w-full"
            disabled={busy || current?.pain === true}
            aria-pressed={current?.pain === true}
            onClick={() => void markPain()}
          >
            {t.checkin.pain}
          </Button>
          {current?.pain && (
            <div className="flex gap-2">
              <label className="sr-only" htmlFor="pain-note">
                {t.checkin.painTitle}
              </label>
              <Input
                id="pain-note"
                className="h-11"
                placeholder={current.painNote ?? t.checkin.painPlaceholder}
                value={painNote}
                onChange={(e) => setPainNote(e.target.value)}
                maxLength={500}
              />
              <Button size="lg" className="h-11" variant="outline" onClick={() => void savePainNote()} disabled={busy}>
                {t.app.save}
              </Button>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

/** Activity from today/yesterday still missing an effort rating. */
export function pendingRpeActivity(activities: Activity[], checkins: CheckIn[], today: string): Activity | null {
  const yesterday = addDays(today, -1);
  const rated = new Set(checkins.filter((c) => c.kind === "post" && c.activityId).map((c) => c.activityId));
  return (
    activities
      .filter((a) => {
        const d = a.startLocal.slice(0, 10);
        return (d === today || d === yesterday) && a.rpeMin == null && !rated.has(a.id);
      })
      .sort((a, b) => b.startLocal.localeCompare(a.startLocal))[0] ?? null
  );
}

/** Post-activity RPE: one tap on 1–10 saves. Skippable. */
export function RpeCard() {
  const { data, repo, reload } = useStride();
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!data || hidden) return null;
  const activity = pendingRpeActivity(data.activities, data.checkins, data.today);
  if (!activity) return null;

  async function rate(rpe: number) {
    if (!activity || !data) return;
    setBusy(true);
    try {
      await repo.addCheckin({
        date: data.today,
        kind: "post",
        feeling: null,
        reasons: [],
        pain: false,
        painNote: null,
        rpe,
        activityId: activity.id,
      });
      toast.success(t.checkin.rpeSaved);
      await reload();
    } catch {
      toast.error(t.checkin.saveError, { action: { label: t.app.retry, onClick: () => void rate(rpe) } });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card data-testid="rpe-card">
      <CardHeader className="flex flex-row items-center justify-between">
        <div>
          <CardTitle className="text-lg">{t.checkin.rpeTitle}</CardTitle>
          <p className="text-sm text-muted-foreground">
            {activity.startLocal.replace("T", " ")} · {activity.sport === "run" ? formatKm(activity.distanceM) : activity.notes ?? ""}
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => setHidden(true)}>
          {t.app.skip}
        </Button>
      </CardHeader>
      <CardContent>
        <div role="group" aria-label={t.checkin.rpeTitle} className="grid grid-cols-5 gap-2">
          {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
            <button
              key={n}
              type="button"
              disabled={busy}
              onClick={() => void rate(n)}
              className="min-h-12 rounded-xl bg-secondary text-lg font-semibold tabular text-secondary-foreground transition active:scale-95 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
              aria-label={`RPE ${n}`}
            >
              {n}
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">{t.checkin.rpeHint}</p>
      </CardContent>
    </Card>
  );
}
