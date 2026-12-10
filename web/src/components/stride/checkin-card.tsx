"use client";

import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { Activity, CheckIn, Feeling, FeelingReason, IllnessSymptom, RedFlagSymptom } from "@/lib/types";
import type { NewCheckIn } from "@/lib/repo/types";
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
const ILLNESS: IllnessSymptom[] = ["fever", "chills", "body_aches", "vomiting_diarrhoea", "chest_cough", "head_cold"];
const RED_FLAGS: RedFlagSymptom[] = ["chest_pain", "fainting", "unusual_breathlessness", "palpitations", "dizziness", "confusion"];
const PAIN_FLAGS = ["altersGait", "cannotBearWeight", "swelling", "numbness", "worsening"] as const;

function Chip({ pressed, onClick, disabled, children, testId }: { pressed: boolean; onClick: () => void; disabled?: boolean; children: ReactNode; testId?: string }) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={pressed}
      onClick={onClick}
      data-testid={testId}
      className={cn(
        "min-h-11 rounded-full border px-4 text-sm font-medium transition active:scale-95 disabled:opacity-60",
        pressed ? "border-foreground bg-foreground text-background" : "bg-background",
      )}
    >
      {children}
    </button>
  );
}

/**
 * Pre-session check-in. One tap on a feeling saves it. For feelings 1–2 optional
 * reason chips appear (second tap). Safety inputs are one or two taps away:
 * "Dolor" (1 tap, then optional intensity), "Malalt/a" (1 tap + symptom),
 * "Calor" (1 tap), and red-flag symptoms behind "Símptomes d'alerta".
 * Skippable, no nagging, no streaks.
 */
export function CheckinCard() {
  const { data, repo, reload } = useStride();
  const [skipped, setSkipped] = useState(false);
  const [editing, setEditing] = useState(false);
  const [painNote, setPainNote] = useState("");
  const [panel, setPanel] = useState<"none" | "ill" | "alert">("none");
  const [busy, setBusy] = useState(false);
  if (!data || skipped) return null;

  const today = data.today;
  const current: CheckIn | undefined = [...data.checkins].reverse().find((c) => c.date === today && c.kind === "pre" && !isAttestation(c));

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

  /** Update today's check-in, creating it when missing. */
  const upsert = (patch: Partial<NewCheckIn>) =>
    current
      ? repo.updateCheckin(current.id, patch)
      : repo.addCheckin({ date: today, kind: "pre", feeling: null, reasons: [], pain: false, painNote: null, rpe: null, activityId: null, ...patch });

  const pickFeeling = (feeling: Feeling) =>
    run(async () => {
      await upsert(current ? { feeling, reasons: feeling <= 2 ? current.reasons : [] } : { feeling });
      setEditing(false);
    }, t.checkin.done);

  const toggleReason = (r: FeelingReason) => {
    if (!current) return;
    const reasons = current.reasons.includes(r) ? current.reasons.filter((x) => x !== r) : [...current.reasons, r];
    return run(() => repo.updateCheckin(current.id, { reasons }));
  };

  const markPain = () => run(() => upsert({ pain: true }), t.checkin.painSaved);
  const savePainNote = () => current && run(() => repo.updateCheckin(current.id, { painNote: painNote.trim() || null }), t.app.saved);
  const setPainDetail = (patch: NonNullable<CheckIn["painDetails"]>) =>
    current && run(() => repo.updateCheckin(current.id, { painDetails: { ...(current.painDetails ?? {}), ...patch } }));

  const toggleIllness = (s: IllnessSymptom) => {
    const list = current?.illness ?? [];
    const next = list.includes(s) ? list.filter((x) => x !== s) : [...list, s];
    return run(() => upsert({ illness: next }), next.length > list.length ? t.checkin.illSaved : undefined);
  };
  const toggleRedFlag = (s: RedFlagSymptom) => {
    const list = current?.symptoms ?? [];
    const next = list.includes(s) ? list.filter((x) => x !== s) : [...list, s];
    return run(() => upsert({ symptoms: next }), next.length > list.length ? t.checkin.alertSaved : undefined);
  };
  const markHeat = () => run(() => upsert({ heat: true }), t.checkin.heatSaved);

  const showPicker = !current || current.feeling == null || editing;
  const summary = [
    current?.feeling != null ? t.checkin.options[current.feeling - 1] : null,
    current?.pain ? t.checkin.pain : null,
    current?.illness?.length ? t.checkin.ill : null,
    current?.heat ? t.checkin.heat : null,
  ].filter(Boolean);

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
          <p className="text-sm text-muted-foreground">{summary.join(" · ")}</p>
        )}

        {current && current.feeling != null && current.feeling <= 2 && !editing && (
          <div>
            <p className="mb-2 text-sm text-muted-foreground">{t.checkin.reasonTitle}</p>
            <div className="flex flex-wrap gap-2">
              {REASONS.map((r) => (
                <Chip key={r} disabled={busy} pressed={current.reasons.includes(r)} onClick={() => void toggleReason(r)}>
                  {t.checkin.reasons[r]}
                </Chip>
              ))}
            </div>
          </div>
        )}

        <div className="grid grid-cols-3 gap-2">
          <Button
            type="button"
            variant="destructive"
            size="lg"
            className="min-h-11"
            disabled={busy || current?.pain === true}
            aria-pressed={current?.pain === true}
            onClick={() => void markPain()}
          >
            {t.checkin.pain}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="lg"
            className="min-h-11"
            disabled={busy}
            aria-pressed={panel === "ill" || !!current?.illness?.length}
            aria-expanded={panel === "ill"}
            onClick={() => setPanel(panel === "ill" ? "none" : "ill")}
          >
            {t.checkin.ill}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="lg"
            className="min-h-11"
            disabled={busy || current?.heat === true}
            aria-pressed={current?.heat === true}
            onClick={() => void markHeat()}
          >
            {t.checkin.heat}
          </Button>
        </div>

        {panel === "ill" && (
          <div>
            <p className="mb-2 text-sm text-muted-foreground">{t.checkin.illTitle}</p>
            <div className="flex flex-wrap gap-2" role="group" aria-label={t.checkin.illTitle}>
              {ILLNESS.map((s) => (
                <Chip key={s} disabled={busy} pressed={!!current?.illness?.includes(s)} onClick={() => void toggleIllness(s)}>
                  {t.checkin.illness[s]}
                </Chip>
              ))}
            </div>
          </div>
        )}

        {current?.pain && (
          <div className="space-y-3">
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
            <div>
              <p className="mb-2 text-sm text-muted-foreground">{t.checkin.painSeverity}</p>
              <div className="grid grid-cols-6 gap-1.5" role="group" aria-label={t.checkin.painSeverity}>
                {Array.from({ length: 11 }, (_, n) => n).map((n) => (
                  <button
                    key={n}
                    type="button"
                    disabled={busy}
                    aria-pressed={current.painDetails?.severity === n}
                    aria-label={`Dolor ${n}`}
                    onClick={() => void setPainDetail({ severity: n })}
                    className={cn(
                      "min-h-11 rounded-lg border text-sm font-semibold tabular transition active:scale-95",
                      current.painDetails?.severity === n ? "border-foreground bg-foreground text-background" : "bg-background",
                    )}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {PAIN_FLAGS.map((f) => (
                <Chip key={f} disabled={busy} pressed={current.painDetails?.[f] === true} onClick={() => void setPainDetail({ [f]: !current.painDetails?.[f] })}>
                  {t.checkin.painFlags[f]}
                </Chip>
              ))}
            </div>
          </div>
        )}

        <div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-destructive"
            aria-expanded={panel === "alert"}
            onClick={() => setPanel(panel === "alert" ? "none" : "alert")}
          >
            {t.checkin.alert}
          </Button>
          {panel === "alert" && (
            <div className="mt-2">
              <p className="mb-2 text-sm text-muted-foreground">{t.checkin.redFlagsTitle}</p>
              <div className="flex flex-wrap gap-2" role="group" aria-label={t.checkin.alert}>
                {RED_FLAGS.map((s) => (
                  <Chip key={s} disabled={busy} pressed={!!current?.symptoms?.includes(s)} onClick={() => void toggleRedFlag(s)}>
                    {t.checkin.redFlags[s]}
                  </Chip>
                ))}
              </div>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

/** Attestation-only check-ins (clearance, symptom-free, re-checks) are kept separate from the daily check-in. */
function isAttestation(c: CheckIn): boolean {
  return (c.medicalClearance || c.symptomFree || c.walkingPainFree || c.painFreeRun) === true && c.feeling == null && !c.pain;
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
