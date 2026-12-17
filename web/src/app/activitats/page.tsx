"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";
import { ViewOnStrava } from "@/lib/strava/view-on-strava";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { BottomSheet, SheetFooter, SheetTitle } from "@/components/stride/bottom-sheet";
import { EffortButton } from "@/components/stride/effort-sheet";
import { PainHistory } from "@/components/stride/pain";
import { RunDetailView } from "@/components/stride/run-detail";
import { TypeIcon, toneStyle } from "@/components/stride/session";
import { weeklyVolume } from "@/lib/engine";
import { maybeTest } from "@/lib/day-activity";
import { EmptyState, PageTitle, WithData } from "@/components/stride/states";
import { saveEarlierRun } from "@/lib/earlier-runs";
import { useStride, type StrideData } from "@/components/stride/stride-provider";
import { validateActivityForm, type ActivityFormValues } from "@/lib/activity-form";
import { DASH, formatDuration, formatKm, formatPace, paceSecPerKm } from "@/lib/format";
import { formatShortDate, dateInTz, weekdayOf } from "@/lib/time";
import type { Activity, NewActivityInput, SessionType } from "@/lib/types";

function nowLocal(): string {
  const d = new Date();
  const date = dateInTz(d);
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Europe/Madrid" });
  return `${date}T${time}`;
}

const EMPTY: Omit<ActivityFormValues, "startLocal"> = { distanceKm: "", time: "", avgHr: "", rpeMin: null, rpeMax: null, notes: "" };

function rpeLabel(a: Activity, postRpe: number | undefined): string {
  if (a.rpeMin != null) return a.rpeMax != null ? `${a.rpeMin}–${a.rpeMax}` : String(a.rpeMin);
  return postRpe != null ? String(postRpe) : DASH;
}

function ActivityForm({ onDone }: { onDone: () => void }) {
  const { repo, reload, data } = useStride();
  const [v, setV] = useState<ActivityFormValues>({ ...EMPTY, startLocal: nowLocal() });
  const [isRange, setIsRange] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<keyof ActivityFormValues, true>>>({});
  const [dup, setDup] = useState<{ input: NewActivityInput; existing: Activity } | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(input: NewActivityInput, allowDuplicate = false) {
    setBusy(true);
    try {
      const res = await repo.addActivity(input, { allowDuplicate });
      if (res.status === "duplicate") {
        setDup({ input, existing: res.duplicateOf });
        return;
      }
      const replanned = data != null && (await saveEarlierRun(repo, data, res.activity));
      toast.success(replanned ? t.setup.replanned : t.app.saved);
      await reload();
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t.app.error);
    } finally {
      setBusy(false);
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const r = validateActivityForm({ ...v, rpeMax: isRange ? v.rpeMax : null });
    if (!r.ok) {
      setErrors(r.errors);
      toast.error(t.activities.invalid);
      return;
    }
    setErrors({});
    void save(r.value);
  }

  const field = (k: keyof ActivityFormValues) => (errors[k] ? "aria-invalid" : undefined);

  if (dup) {
    return (
      <div className="space-y-3" role="alertdialog" aria-labelledby="dup-title">
        <p id="dup-title" className="font-semibold">{t.activities.duplicateTitle}</p>
        <p className="text-sm text-muted-foreground">{t.activities.duplicateBody}</p>
        <div className="rounded-2xl bg-surface-2 p-3 text-sm tabular">
          {dup.existing.startLocal.replace("T", " ")} · {formatKm(dup.existing.distanceM)} · {formatDuration(dup.existing.movingTimeSec)}
        </div>
        <SheetFooter>
          <Button variant="outline" size="lg" className="h-12 flex-1" onClick={() => setDup(null)}>{t.app.cancel}</Button>
          <Button size="lg" className="h-12 flex-1" disabled={busy} onClick={() => void save(dup.input, true)}>{t.activities.saveAnyway}</Button>
        </SheetFooter>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <div className="space-y-1.5">
        <Label htmlFor="a-date">{t.activities.date}</Label>
        <Input id="a-date" type="datetime-local" className="h-12 rounded-xl" value={v.startLocal} aria-invalid={!!field("startLocal")}
          onChange={(e) => setV({ ...v, startLocal: e.target.value })} required />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="a-dist">{t.activities.distance}</Label>
          <Input id="a-dist" inputMode="decimal" className="h-12 rounded-xl" placeholder="10,0" value={v.distanceKm} aria-invalid={!!field("distanceKm")}
            onChange={(e) => setV({ ...v, distanceKm: e.target.value })} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="a-time">{t.activities.time}</Label>
          <Input id="a-time" inputMode="numeric" className="h-12 rounded-xl" placeholder="50:00" value={v.time} aria-invalid={!!field("time")}
            onChange={(e) => setV({ ...v, time: e.target.value })} />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="a-hr">{t.activities.avgHr}</Label>
        <Input id="a-hr" inputMode="numeric" className="h-12 rounded-xl" placeholder="—" value={v.avgHr} aria-invalid={!!field("avgHr")}
          onChange={(e) => setV({ ...v, avgHr: e.target.value })} />
      </div>
      <fieldset className="space-y-2">
        <div className="flex items-center justify-between">
          <legend className="text-sm font-medium">{t.activities.rpe}</legend>
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={isRange} onCheckedChange={(c) => setIsRange(c)} />
            {t.activities.rpeRange}
          </label>
        </div>
        <div className="grid grid-cols-10 gap-1" role="group" aria-label={t.activities.rpe}>
          {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => {
            const selected = v.rpeMin === n || (isRange && v.rpeMin != null && v.rpeMax != null && n > v.rpeMin && n <= v.rpeMax);
            return (
              <button
                type="button"
                key={n}
                aria-pressed={selected}
                aria-label={`RPE ${n}`}
                onClick={() => {
                  if (!isRange || v.rpeMin == null || n < v.rpeMin) setV({ ...v, rpeMin: v.rpeMin === n && !isRange ? null : n, rpeMax: null });
                  else setV({ ...v, rpeMax: n === v.rpeMin ? null : n });
                }}
                className={cn("h-11 rounded-lg text-sm font-semibold tabular transition", selected ? "bg-foreground text-background" : "bg-surface-2 hover:bg-surface-3")}
              >
                {n}
              </button>
            );
          })}
        </div>
        {errors.rpeMax && <p className="text-xs text-destructive">{"L'esforç màxim ha de ser igual o més gran que el mínim."}</p>}
      </fieldset>
      <div className="space-y-1.5">
        <Label htmlFor="a-notes">{t.activities.notes}</Label>
        <Textarea id="a-notes" placeholder={t.activities.notesPlaceholder} value={v.notes} maxLength={2000}
          onChange={(e) => setV({ ...v, notes: e.target.value })} />
      </div>
      <SheetFooter>
        <Button type="button" variant="outline" size="lg" className="h-12 flex-1" onClick={onDone}>{t.app.cancel}</Button>
        <Button type="submit" size="lg" className="h-12 flex-1" disabled={busy}>{t.app.save}</Button>
      </SheetFooter>
    </form>
  );
}

const KIND_TYPE: Record<string, SessionType> = {
  easy: "easy",
  long: "long",
  quality: "tempo",
  test: "race",
  trail: "long",
  bike: "recovery",
  walk: "recovery",
  strength: "gym",
  unknown: "rest",
};

const WD = ["Dl", "Dt", "Dc", "Dj", "Dv", "Ds", "Dg"];

function EffortMeter({ min, max }: { min: number; max: number }) {
  return (
    <span className="flex h-2 gap-[2px]" aria-hidden>
      {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
        <span
          key={n}
          className="flex-1 rounded-full"
          style={{
            background: n <= max ? (n >= min ? `color-mix(in oklch, var(--type-intervals) ${30 + n * 7}%, var(--type-easy))` : "color-mix(in oklch, var(--type-easy) 60%, transparent)") : "var(--surface-3)",
          }}
        />
      ))}
    </span>
  );
}

function Summary({ data }: { data: StrideData }) {
  const weeks = weeklyVolume(data.activities, data.today, 4);
  const max = Math.max(1, ...weeks.map((w) => w.distanceKm ?? 0));
  const km = weeks.some((w) => w.distanceKm != null) ? weeks.reduce((s, w) => s + (w.distanceKm ?? 0), 0) : null;
  const runs = weeks.reduce((s, w) => s + w.runs, 0);
  return (
    <section className="surface mb-4 flex items-end justify-between gap-4 rounded-[1.5rem] p-4" aria-label={t.activities.summary4w}>
      <div>
        <p className="eyebrow">{t.activities.summary4w}</p>
        <p className="mt-1 flex items-baseline gap-1">
          <span className="num-display text-[2.2rem]">{km == null ? "—" : km.toLocaleString("ca-ES", { maximumFractionDigits: 0 })}</span>
          <span className="text-sm font-semibold text-muted-foreground">km</span>
        </p>
        <p className="text-xs text-muted-foreground">{t.activities.runs(runs)}</p>
      </div>
      <div className="flex h-16 items-end gap-1.5" role="img" aria-label={weeks.map((w) => `${formatShortDate(w.weekStart)} ${w.distanceKm ?? "sense dades"} km`).join(", ")}>
        {weeks.map((w, i) => (
          <span key={w.weekStart} className="flex flex-col items-center gap-1">
            <span
              className="w-6 rounded-md"
              style={{
                height: w.distanceKm == null ? 4 : `${Math.max(8, (w.distanceKm / max) * 52)}px`,
                background: w.distanceKm == null ? "var(--surface-3)" : i === weeks.length - 1 ? "var(--brand)" : "color-mix(in oklch, var(--type-easy) 70%, transparent)",
              }}
            />
            <span className="text-[9px] font-semibold text-muted-foreground tabular">{formatShortDate(w.weekStart).split(" ")[0]}</span>
          </span>
        ))}
      </div>
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">{label}</dt>
      <dd className="truncate text-sm font-bold tabular">{value}</dd>
    </div>
  );
}

function ActivityList({ data }: { data: StrideData }) {
  const { repo, reload } = useStride();
  const postRpe = new Map(data.checkins.filter((c) => c.kind === "post" && c.activityId && c.rpe != null).map((c) => [c.activityId as string, c.rpe as number]));
  const kinds = new Map(data.engine.classified.map((c) => [c.id, c.classification.kind as string]));
  if (data.activities.length === 0) return <EmptyState>{t.activities.empty}</EmptyState>;
  return (
    <>
      <Summary data={data} />
      <ul className="space-y-2.5" data-testid="activity-list">
        {data.activities.map((a) => {
          const kind = a.sport === "gym" ? "strength" : kinds.get(a.id) ?? "unknown";
          const type = KIND_TYPE[kind] ?? "rest";
          const d = a.startLocal.slice(0, 10);
          const rMin = a.rpeMin ?? postRpe.get(a.id) ?? null;
          const rMax = a.rpeMax ?? rMin;
          return (
            <li key={a.id} style={toneStyle(type)} className="relative overflow-hidden rounded-[1.4rem] border border-border bg-card p-3.5 shadow-(--shadow-card)">
              <span className="absolute inset-y-0 left-0 w-1 bg-(--tone)" aria-hidden />
              <div className="flex items-start gap-3">
                <TypeIcon type={type} size="md" />
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] font-semibold text-muted-foreground tabular">
                    {WD[weekdayOf(d)]} {formatShortDate(d)}{a.startLocal.length > 10 && ` · ${a.startLocal.slice(11, 16)}`}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <p className="text-[0.95rem] font-bold text-(--tone)">{t.activities.kind[kind as keyof typeof t.activities.kind] ?? t.activities.kind.unknown}</p>
                    <Badge variant="outline" className="h-5 rounded-full text-[10px]">{t.activities.provenance[a.provenance]}</Badge>
                    <ViewOnStrava activity={a} />
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="icon-lg"
                  className="-mt-1 -mr-1 text-muted-foreground"
                  aria-label={`${t.activities.delete} ${a.startLocal.slice(0, 10)}`}
                  onClick={async () => {
                    await repo.deleteActivity(a.id);
                    await reload();
                    toast(t.activities.deleted);
                  }}
                >
                  <Trash2 aria-hidden />
                </Button>
              </div>
              <div className="mt-2 flex items-end justify-between gap-3 pl-12">
                <p className="flex items-baseline gap-1">
                  <span className="num-display text-[1.85rem]">
                    {a.sport === "run" && a.distanceM != null ? (a.distanceM / 1000).toLocaleString("ca-ES", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : formatDuration(a.movingTimeSec)}
                  </span>
                  <span className="text-xs font-semibold text-muted-foreground">{a.sport === "run" && a.distanceM != null ? "km" : ""}</span>
                </p>
                {a.sport !== "run" && a.notes && <p className="truncate text-xs text-muted-foreground">{a.notes}</p>}
              </div>
              <dl className="mt-2 grid grid-cols-4 gap-2 pl-12">
                <Stat label={t.activities.time4} value={formatDuration(a.movingTimeSec)} />
                <Stat label={t.activities.pace} value={a.sport === "run" ? formatPace(paceSecPerKm(a.distanceM, a.movingTimeSec)).replace(" /km", "") : DASH} />
                <Stat label={t.activities.hr} value={a.avgHr != null ? String(a.avgHr) : DASH} />
                <Stat label={t.activities.rpeShort} value={rpeLabel(a, postRpe.get(a.id))} />
              </dl>
              <div className="pl-12">
                <RunDetailView activity={a} activities={data.activities} plan={data.plan} />
              </div>
              {maybeTest(a, rMax) && (
                <div className="mt-2.5 pl-12">
                  <EffortButton activity={a} data={data} />
                </div>
              )}
              {rMin != null && rMax != null && (
                <div className="mt-2.5 pl-12">
                  <EffortMeter min={rMin} max={rMax} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

export default function ActivitiesPage() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <PageTitle
        action={
          <Button size="lg" className="rounded-full" onClick={() => setOpen(true)} data-testid="add-activity">
            <Plus aria-hidden /> {t.activities.add}
          </Button>
        }
      >
        {t.activities.title}
      </PageTitle>
      <WithData>{(data) => (
        <div className="space-y-4">
          <PainHistory />
          <ActivityList data={data} />
        </div>
      )}</WithData>
      <BottomSheet open={open} onOpenChange={setOpen}>
        <div className="space-y-4 pt-2">
          <SheetTitle>{t.activities.formTitle}</SheetTitle>
          {open && <ActivityForm onDone={() => setOpen(false)} />}
        </div>
      </BottomSheet>
    </>
  );
}
