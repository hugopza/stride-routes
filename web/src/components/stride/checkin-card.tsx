"use client";

import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Bandage, Check, ChevronRight, HeartPulse, Phone, Siren, Thermometer, type LucideIcon } from "lucide-react";
import { BottomSheet, SheetDescription, SheetTitle } from "./bottom-sheet";
import { Input } from "@/components/ui/input";
import type { Activity, CheckIn, Feeling, FeelingReason, IllnessSymptom, RedFlagSymptom } from "@/lib/types";
import type { NewCheckIn } from "@/lib/repo/types";
import { addDays } from "@/lib/time";
import { formatKm } from "@/lib/format";
import { useStride } from "./stride-provider";

const FEELING_COLOR: Record<Feeling, string> = {
  1: "color-mix(in oklch, var(--foreground) 40%, transparent)",
  2: "color-mix(in oklch, var(--foreground) 55%, transparent)",
  3: "color-mix(in oklch, var(--foreground) 70%, transparent)",
  4: "color-mix(in oklch, var(--foreground) 85%, transparent)",
  5: "var(--foreground)",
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
        "inline-flex min-h-11 items-center gap-1.5 rounded-full border px-4 text-sm font-medium transition active:scale-95 disabled:opacity-60",
        pressed ? "border-foreground bg-foreground text-background" : "border-border bg-surface-2 hover:bg-surface-3",
      )}
    >
      {pressed && <Check className="size-3.5" strokeWidth={3} aria-hidden />}
      {children}
    </button>
  );
}

/** Five ascending bars, filled up to the level: a non-emoji mood glyph. */
function MoodGlyph({ level, active }: { level: Feeling; active: boolean }) {
  return (
    <span className="flex h-5 items-end gap-[3px]" aria-hidden>
      {[1, 2, 3, 4, 5].map((n) => (
        <span
          key={n}
          className="w-[5px] rounded-full transition-all duration-300"
          style={{
            height: `${30 + n * 14}%`,
            background: n <= level ? (active ? "currentColor" : FEELING_COLOR[level]) : "color-mix(in oklch, currentColor 18%, transparent)",
          }}
        />
      ))}
    </span>
  );
}

type IssuePanel = "none" | "pain" | "ill" | "alert";

function IssueOption({
  icon: Icon,
  title,
  desc,
  tone,
  onClick,
  pressed,
  expanded,
  disabled,
  children,
  id,
}: {
  icon: LucideIcon;
  title: string;
  desc: string;
  tone: string;
  onClick: () => void;
  pressed?: boolean;
  expanded?: boolean;
  disabled?: boolean;
  children?: ReactNode;
  id: string;
}) {
  return (
    <li className={cn("overflow-hidden rounded-2xl border transition", pressed || expanded ? "border-foreground/25 bg-surface-2" : "border-border bg-card")}>
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-pressed={pressed}
        aria-expanded={expanded}
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-desc`}
        className="flex min-h-16 w-full items-center gap-3 px-3.5 py-3 text-left disabled:opacity-70"
      >
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl" style={{ background: `color-mix(in oklch, ${tone} 16%, transparent)`, color: tone }} aria-hidden>
          <Icon className="size-5" strokeWidth={2.25} />
        </span>
        <span className="min-w-0 flex-1">
          <span id={`${id}-title`} className="block font-semibold">
            {title}
          </span>
          <span id={`${id}-desc`} className="block text-xs leading-snug text-muted-foreground">
            {desc}
          </span>
        </span>
        {pressed ? (
          <span className="flex size-6 items-center justify-center rounded-full bg-foreground text-background" aria-hidden>
            <Check className="size-3.5" strokeWidth={3} />
          </span>
        ) : (
          <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground transition", expanded && "rotate-90")} aria-hidden />
        )}
      </button>
      {children && <div className="space-y-3 px-3.5 pb-3.5">{children}</div>}
    </li>
  );
}

/**
 * Pre-session check-in. One tap on a feeling saves it. For feelings 1–2 optional
 * reason chips appear (second tap). Once done it collapses to a one-line chip.
 * Pain, illness and red-flag symptoms live behind one always-visible
 * entry point, "Alguna cosa no va bé?", which opens a sheet with
 * self-explanatory options. Skippable, no nagging, no streaks.
 */
export function CheckinCard() {
  const { data, repo, reload } = useStride();
  const [skipped, setSkipped] = useState(false);
  const [editing, setEditing] = useState(false);
  const [painNote, setPainNote] = useState("");
  const [sheet, setSheet] = useState(false);
  const [panel, setPanel] = useState<IssuePanel>("none");
  const [busy, setBusy] = useState(false);
  if (!data) return null;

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

  const showPicker = !skipped && (!current || current.feeling == null || editing);
  // Plain sentences only (never internal codes).
  const extras = [
    current?.pain ? t.checkin.extrasText.pain : null,
    current?.illness?.length ? t.checkin.extrasText.ill : null,
    current?.symptoms?.length ? t.checkin.extrasText.alert : null,
  ].filter(Boolean) as string[];

  const somethingWrong = (variant: "button" | "link") => (
    <button
      type="button"
      onClick={() => setSheet(true)}
      aria-haspopup="dialog"
      data-testid="something-wrong"
      className={cn(
        "inline-flex items-center gap-1.5 font-semibold transition active:scale-[0.98]",
        variant === "button"
          ? "min-h-10 w-full justify-center rounded-xl border border-border bg-card px-3 text-sm hover:bg-surface-2"
          : "min-h-9 rounded-full px-2 text-xs text-muted-foreground hover:text-foreground",
      )}
    >
      <HeartPulse className={variant === "button" ? "size-4" : "size-3.5"} aria-hidden />
      {t.checkin.somethingWrong}
    </button>
  );

  const painOpen = panel === "pain" && current?.pain === true;
  const issuesSheet = (
    <BottomSheet open={sheet} onOpenChange={setSheet} testId="issues-sheet">
      <div className="space-y-4 pt-2 pb-2">
        <div className="space-y-1">
          <SheetTitle>{t.checkin.somethingWrongTitle}</SheetTitle>
          <SheetDescription>{t.checkin.somethingWrongHelp}</SheetDescription>
        </div>
        <ul className="space-y-2">
          <IssueOption
            id="issue-pain"
            icon={Bandage}
            tone="var(--type-intervals)"
            title={t.checkin.issues.pain.title}
            desc={t.checkin.issues.pain.desc}
            pressed={current?.pain === true}
            disabled={busy}
            onClick={() => {
              if (current?.pain !== true) void markPain();
              setPanel(panel === "pain" && current?.pain ? "none" : "pain");
            }}
          >
            {(painOpen || (panel === "pain" && current?.pain)) && current && (
              <>
                <div className="flex gap-2">
                  <label className="sr-only" htmlFor="pain-note">
                    {t.checkin.painTitle}
                  </label>
                  <Input
                    id="pain-note"
                    className="h-11 rounded-xl"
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
                  <p className="mb-2 text-xs font-medium text-muted-foreground">{t.checkin.painSeverity}</p>
                  <div className="grid grid-cols-11 gap-1" role="group" aria-label={t.checkin.painSeverity}>
                    {Array.from({ length: 11 }, (_, n) => n).map((n) => (
                      <button
                        key={n}
                        type="button"
                        disabled={busy}
                        aria-pressed={current.painDetails?.severity === n}
                        aria-label={`Dolor ${n}`}
                        onClick={() => void setPainDetail({ severity: n })}
                        className={cn(
                          "min-h-11 rounded-lg text-sm font-bold tabular transition active:scale-95",
                          current.painDetails?.severity === n ? "bg-foreground text-background" : "bg-card ring-1 ring-border",
                        )}
                        style={current.painDetails?.severity === n ? undefined : { boxShadow: `inset 0 -3px 0 color-mix(in oklch, var(--type-intervals) ${n * 9}%, transparent)` }}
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
              </>
            )}
          </IssueOption>
          <IssueOption
            id="issue-ill"
            icon={Thermometer}
            tone="var(--type-tempo)"
            title={t.checkin.issues.ill.title}
            desc={t.checkin.issues.ill.desc}
            expanded={panel === "ill"}
            disabled={busy}
            onClick={() => setPanel(panel === "ill" ? "none" : "ill")}
          >
            {panel === "ill" && (
              <div className="flex flex-wrap gap-2" role="group" aria-label={t.checkin.illTitle}>
                {ILLNESS.map((s) => (
                  <Chip key={s} disabled={busy} pressed={!!current?.illness?.includes(s)} onClick={() => void toggleIllness(s)}>
                    {t.checkin.illness[s]}
                  </Chip>
                ))}
              </div>
            )}
          </IssueOption>
          <IssueOption
            id="issue-alert"
            icon={Siren}
            tone="var(--destructive)"
            title={t.checkin.issues.alert.title}
            desc={t.checkin.issues.alert.desc}
            expanded={panel === "alert"}
            disabled={busy}
            onClick={() => setPanel(panel === "alert" ? "none" : "alert")}
          >
            {panel === "alert" && (
              <>
                <p className="text-xs text-muted-foreground">{t.checkin.redFlagsTitle}</p>
                <div className="flex flex-wrap gap-2" role="group" aria-label={t.checkin.alert}>
                  {RED_FLAGS.map((s) => (
                    <Chip key={s} disabled={busy} pressed={!!current?.symptoms?.includes(s)} onClick={() => void toggleRedFlag(s)}>
                      {t.checkin.redFlags[s]}
                    </Chip>
                  ))}
                </div>
                <a href="tel:112" className="flex min-h-11 items-center gap-2 rounded-xl border border-destructive/40 px-3 text-sm font-semibold text-destructive">
                  <Phone className="size-4" aria-hidden /> {t.checkin.alertEmergency}
                </a>
              </>
            )}
          </IssueOption>
        </ul>
        <Button variant="secondary" size="lg" className="h-12 w-full" onClick={() => setSheet(false)}>
          {t.app.close}
        </Button>
      </div>
    </BottomSheet>
  );

  if (skipped && !current) {
    return (
      <div className="flex justify-end" data-testid="checkin-skipped">
        {somethingWrong("link")}
        {issuesSheet}
      </div>
    );
  }

  if (!showPicker && current) {
    const feelingText = current.feeling != null ? t.checkin.chip(t.checkin.feelingPhrase[current.feeling - 1]) : t.checkin.chipNoFeeling;
    const motives = [...current.reasons.map((r) => t.checkin.reasons[r].toLowerCase()), ...extras];
    return (
      <div className="space-y-1.5" data-testid="checkin-card">
        <div className="flex items-center gap-2 rounded-2xl border border-border bg-card py-1.5 pr-1.5 pl-2 shadow-(--shadow-card)" data-testid="checkin-chip">
          <span
            className="flex size-7 shrink-0 items-center justify-center rounded-full"
            style={{ background: "var(--foreground)", color: "var(--background)" }}
            aria-hidden
          >
            <Check className="size-3.5" strokeWidth={3} />
          </span>
          <div className="min-w-0 flex-1 leading-tight">
            <p className="text-[13px] font-semibold">{feelingText}</p>
            {motives.length > 0 && <p className="text-xs text-muted-foreground">{t.checkin.motive(motives.join(", "))}</p>}
          </div>
          <button type="button" onClick={() => setEditing(true)} className="min-h-8 rounded-full bg-surface-2 px-3 text-xs font-semibold hover:bg-surface-3">
            {t.checkin.change}
          </button>
        </div>
        <div className="flex justify-end">{somethingWrong("link")}</div>
        {current.feeling != null && current.feeling <= 2 && (
          <div className="rounded-2xl border border-border bg-card p-3">
            <p className="mb-2 text-xs font-medium text-muted-foreground">{t.checkin.reasonTitle}</p>
            <div className="flex flex-wrap gap-2">
              {REASONS.map((r) => (
                <Chip key={r} disabled={busy} pressed={current.reasons.includes(r)} onClick={() => void toggleReason(r)}>
                  {t.checkin.reasons[r]}
                </Chip>
              ))}
            </div>
          </div>
        )}
        {issuesSheet}
      </div>
    );
  }

  return (
    <section aria-labelledby="checkin-title" data-testid="checkin-card" className="surface rounded-2xl p-3.5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 id="checkin-title" className="text-base font-bold tracking-tight">
          {t.checkin.title}
        </h2>
        {!current && (
          <Button variant="ghost" size="sm" onClick={() => setSkipped(true)}>
            {t.app.skip}
          </Button>
        )}
        {current && editing && (
          <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
            {t.app.cancel}
          </Button>
        )}
      </div>
      <div role="group" aria-label={t.checkin.title} className="grid grid-cols-5 gap-1.5">
        {([1, 2, 3, 4, 5] as Feeling[]).map((f) => {
          const active = current?.feeling === f;
          return (
            <button
              key={f}
              type="button"
              disabled={busy}
              onClick={() => void pickFeeling(f)}
              aria-pressed={active}

              className={cn(
                "flex min-h-[3.75rem] flex-col items-center justify-center gap-1 rounded-xl px-0.5 text-center text-[11px] leading-tight font-semibold transition-all duration-200 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
                active ? "animate-pop bg-foreground text-background shadow-lg" : "bg-surface-2 hover:bg-surface-3",
              )}
            >
              <MoodGlyph level={f} active={active} />
              {t.checkin.options[f - 1]}
            </button>
          );
        })}
      </div>
      <div className="mt-3">{somethingWrong("button")}</div>
      {issuesSheet}
    </section>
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
