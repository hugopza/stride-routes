"use client";

import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Bandage, Check, ChevronRight, HeartPulse, Phone, Siren, Sun, Thermometer, type LucideIcon } from "lucide-react";
import { BottomSheet, SheetDescription, SheetTitle } from "./bottom-sheet";
import type { CheckIn, Feeling, FeelingReason, IllnessSymptom, RedFlagSymptom } from "@/lib/types";
import type { NewCheckIn } from "@/lib/repo/types";
import { keySessionOf } from "@/lib/engine";
import { MAYBE_TEST_RPE, pendingPostWorkout } from "@/lib/day-activity";
import { actualSummary } from "./actual-workout";
import { saveEffort } from "./effort-sheet";
import { PainFields } from "./pain";
import { useStride, type StrideData } from "./stride-provider";

const FEELING_COLOR: Record<Feeling, string> = {
  1: "color-mix(in oklch, var(--foreground) 40%, transparent)",
  2: "color-mix(in oklch, var(--foreground) 55%, transparent)",
  3: "color-mix(in oklch, var(--foreground) 70%, transparent)",
  4: "color-mix(in oklch, var(--foreground) 85%, transparent)",
  5: "var(--foreground)",
};

const REASONS: FeelingReason[] = ["legs", "tired", "sleep", "niggle", "other"];
const ILLNESS: IllnessSymptom[] = ["fever", "chills", "body_aches", "vomiting_diarrhoea", "chest_cough", "head_cold"];
const RED_FLAGS: RedFlagSymptom[] = ["chest_pain", "fainting", "unusual_breathlessness", "palpitations", "dizziness", "confusion", "collapse"];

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
  const [sheet, setSheet] = useState(false);
  const [panel, setPanel] = useState<IssuePanel>("none");
  const [busy, setBusy] = useState(false);
  if (!data) return null;

  const today = data.today;
  const current: CheckIn | undefined = [...data.checkins].reverse().find((c) => c.date === today && c.kind === "pre" && !isAttestation(c) && !c.painDetails?.followUp);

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
    // Added after a medical clearance: a report of its own, so that its time says it came later.
    const cleared = next.length > list.length && current && data.checkins.some((c) => c.medicalClearance && c.createdAt >= current.createdAt);
    const save = () =>
      cleared
        ? repo.addCheckin({ date: today, kind: "pre", feeling: current.feeling, reasons: current.reasons, pain: false, painNote: null, rpe: null, activityId: null, symptoms: [s] })
        : upsert({ symptoms: next });
    return run(save, next.length > list.length ? t.checkin.alertSaved : undefined);
  };

  const showPicker = !skipped && (!current || current.feeling == null || editing);
  // Plain sentences only (never internal codes).
  const extras = [
    current?.pain ? t.checkin.extrasText.pain : null,
    current?.illness?.length ? t.checkin.extrasText.ill : null,
    current?.heat ? t.checkin.extrasText.heat : null,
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
              <PainFields
                details={current.painDetails ?? {}}
                note={current.painNote}
                disabled={busy}
                onDetails={(d) => void setPainDetail(d)}
                onNote={(painNote) => void run(() => repo.updateCheckin(current.id, { painNote }))}
              />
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
            id="issue-heat"
            icon={Sun}
            tone="var(--type-long)"
            title={t.checkin.issues.heat.title}
            desc={t.checkin.issues.heat.desc}
            pressed={current?.heat === true}
            disabled={busy}
            onClick={() => void run(() => upsert({ heat: !current?.heat }), current?.heat ? undefined : t.checkin.heatSaved)}
          />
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
  return (c.medicalClearance || c.symptomFree || c.walkingPainFree || c.painFreeRun || c.painDetails?.heatReturn != null || c.painDetails?.setAside != null) === true && c.feeling == null && !c.pain;
}

/** Low-feeling reasons offered after a workout (pain has its own chip, it feeds the safety rules). */
const POST_REASONS: FeelingReason[] = ["legs", "tired", "sleep", "other"];

/**
 * Post-workout questions for the latest activity (manual, imported or synced):
 * how it felt (one tap), why if it went badly, and effort 1–10. Answers are
 * stored against the activity and its day; low feelings and pain go through
 * the same consent flow as the daily check-in. Skippable.
 */
export function PostWorkoutCard() {
  const { data, repo, reload } = useStride();
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [keepOpen, setKeepOpen] = useState<string | null>(null);
  const [askTest, setAskTest] = useState<string | null>(null);
  const [askBlocks, setAskBlocks] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!data) return null;
  // After a low feeling the card stays on that activity (reasons, pain) even if nothing else is missing.
  const kept = keepOpen ? data.activities.find((a) => a.id === keepOpen) : undefined;
  const keptPending = kept && pendingPostWorkout([kept], data.checkins, data.today);
  const pending = kept
    ? (keptPending ?? { activity: kept, checkin: data.checkins.find((c) => c.kind === "post" && c.activityId === kept.id), needsFeeling: false, needsRpe: false })
    : pendingPostWorkout(data.activities, data.checkins, data.today, skipped);
  if (!pending) return null;
  const { activity, checkin, needsFeeling, needsRpe } = pending;

  async function save(patch: Partial<NewCheckIn>, message?: string) {
    setBusy(true);
    if (patch.feeling != null && patch.feeling <= 2) setKeepOpen(activity.id);
    // Only a 9 or 10 can have been all-out: ask once. Anything lower is training.
    if (patch.rpe != null && patch.rpe >= MAYBE_TEST_RPE && activity.sport === "run" && activity.effort !== "test" && activity.effort !== "race") {
      setKeepOpen(activity.id);
      setAskTest(activity.id);
    }
    // A key session: the effort of its blocks is asked apart from the effort of the whole run. It is optional: other runs without an answer come first.
    const d = data as StrideData;
    const others = pendingPostWorkout(d.activities.filter((a) => a.id !== activity.id), d.checkins, d.today, skipped);
    if ((patch.rpe != null || patch.feeling != null) && !others && keySessionOf(d.plan?.core, activity)) {
      setKeepOpen(activity.id);
      setAskBlocks(activity.id);
    }
    try {
      if (checkin) await repo.updateCheckin(checkin.id, patch);
      else
        await repo.addCheckin({
          date: activity.startLocal.slice(0, 10),
          kind: "post",
          feeling: null,
          reasons: [],
          pain: false,
          painNote: null,
          rpe: null,
          activityId: activity.id,
          ...patch,
        });
      if (message) toast.success(message);
      await reload();
    } catch {
      toast.error(t.checkin.saveError, { action: { label: t.app.retry, onClick: () => void save(patch, message) } });
    } finally {
      setBusy(false);
    }
  }

  async function answerTest(effort: "test" | "race" | null) {
    setBusy(true);
    try {
      if (effort) {
        await saveEffort(repo, data as StrideData, activity.id, { effort });
        await reload();
        toast.success(t.app.saved);
        setAskBlocks(null);
      }
      setAskTest(null);
      if (!low && (effort || askBlocks !== activity.id)) setKeepOpen(null);
    } catch {
      toast.error(t.checkin.saveError, { action: { label: t.app.retry, onClick: () => void answerTest(effort) } });
    } finally {
      setBusy(false);
    }
  }

  const low = checkin?.feeling != null && checkin.feeling <= 2;
  const asking = askTest === activity.id && !needsFeeling && !needsRpe;
  const blocks = askBlocks === activity.id && !asking && !needsFeeling && !needsRpe && checkin?.painDetails?.blockEffort == null;
  const answerBlocks = async (n: number) => {
    await save({ painDetails: { ...(checkin?.painDetails ?? {}), blockEffort: n } }, t.checkin.rpeSaved);
    if (!low) setKeepOpen(null);
  };
  const toggleReason = (r: FeelingReason) => {
    const list = checkin?.reasons ?? [];
    return save({ reasons: list.includes(r) ? list.filter((x) => x !== r) : [...list, r] });
  };

  return (
    <Card data-testid="post-workout-card">
      <CardHeader className="flex flex-row items-center justify-between">
        <div>
          <CardTitle className="text-lg">{asking ? t.effort.ask : blocks ? t.checkin.blocksTitle : needsFeeling || !needsRpe ? t.postWorkout.title : t.checkin.rpeTitle}</CardTitle>
          <p className="text-sm tabular text-muted-foreground">{[t.actual.sport[activity.sport], actualSummary(activity)].filter(Boolean).join(" · ")}</p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => {
            setKeepOpen(null);
            setAskTest(null);
            setSkipped(new Set([...skipped, activity.id]));
          }}>
          {needsFeeling || needsRpe ? t.app.skip : t.actual.done}
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {needsFeeling && (
          <div role="group" aria-label={t.postWorkout.title} className="grid grid-cols-5 gap-1.5">
            {([1, 2, 3, 4, 5] as Feeling[]).map((f) => (
              <button
                key={f}
                type="button"
                disabled={busy}
                onClick={() => void save({ feeling: f }, t.checkin.done)}
                aria-label={t.postWorkout.feelingAria(t.checkin.options[f - 1])}
                className="flex min-h-[3.75rem] flex-col items-center justify-center gap-1 rounded-xl bg-surface-2 px-0.5 text-center text-[11px] leading-tight font-semibold transition hover:bg-surface-3 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
              >
                <MoodGlyph level={f} active={false} />
                {t.checkin.options[f - 1]}
              </button>
            ))}
          </div>
        )}
        {asking && (
          <div role="group" aria-label={t.effort.ask} className="grid gap-2">
            {([null, "test", "race"] as const).map((e) => (
              <Button key={e ?? "none"} type="button" variant="outline" size="lg" className="h-12 justify-start" disabled={busy} onClick={() => void answerTest(e)}>
                {t.effort.answers[e ?? "none"]}
              </Button>
            ))}
          </div>
        )}
        {blocks && (
          <div data-testid="block-effort">
            <div role="group" aria-label={t.checkin.blocksTitle} className="grid grid-cols-5 gap-2">
              {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                <Button key={n} type="button" variant="secondary" className="h-12 text-lg tabular" disabled={busy} onClick={() => void answerBlocks(n)} aria-label={`RPE ${n}`}>
                  {n}
                </Button>
              ))}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">{t.checkin.blocksHint}</p>
          </div>
        )}
        {low && (
          <div>
            <p className="mb-2 text-xs font-medium text-muted-foreground">{t.checkin.reasonTitle}</p>
            <div className="flex flex-wrap gap-2">
              {POST_REASONS.map((r) => (
                <Chip key={r} disabled={busy} pressed={!!checkin?.reasons.includes(r)} onClick={() => void toggleReason(r)}>
                  {t.checkin.reasons[r]}
                </Chip>
              ))}
              <Chip disabled={busy} pressed={checkin?.pain === true} onClick={() => void save({ pain: !checkin?.pain })}>
                {t.postWorkout.pain}
              </Chip>
            </div>
            {checkin?.pain && (
              <div className="mt-3 rounded-2xl bg-surface-2 p-3">
                <PainFields
                  details={checkin.painDetails ?? {}}
                  note={checkin.painNote}
                  disabled={busy}
                  onDetails={(d) => void save({ painDetails: { ...(checkin.painDetails ?? {}), ...d } })}
                  onNote={(painNote) => void save({ painNote })}
                />
              </div>
            )}
          </div>
        )}
        {!needsFeeling && needsRpe && (
          <div>
            <div role="group" aria-label={t.checkin.rpeTitle} className="grid grid-cols-5 gap-2">
              {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                <button
                  key={n}
                  type="button"
                  disabled={busy}
                  onClick={() => void save({ rpe: n }, t.checkin.rpeSaved)}
                  className="min-h-12 rounded-xl bg-secondary text-lg font-semibold tabular text-secondary-foreground transition active:scale-95 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                  aria-label={`RPE ${n}`}
                >
                  {n}
                </button>
              ))}
            </div>
            <p className="mt-2 text-xs text-muted-foreground">{t.checkin.rpeHint}</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
