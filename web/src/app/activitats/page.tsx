"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState, PageTitle, WithData } from "@/components/stride/states";
import { useStride, type StrideData } from "@/components/stride/stride-provider";
import { validateActivityForm, type ActivityFormValues } from "@/lib/activity-form";
import { DASH, formatDuration, formatKm, formatPace, paceSecPerKm } from "@/lib/format";
import { formatShortDate, dateInTz } from "@/lib/time";
import type { Activity, NewActivityInput } from "@/lib/types";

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
  const { repo, reload } = useStride();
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
      toast.success(t.app.saved);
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
        <div className="rounded-lg border p-3 text-sm tabular">
          {dup.existing.startLocal.replace("T", " ")} · {formatKm(dup.existing.distanceM)} · {formatDuration(dup.existing.movingTimeSec)}
        </div>
        <DialogFooter>
          <Button variant="outline" size="lg" onClick={() => setDup(null)}>{t.app.cancel}</Button>
          <Button size="lg" disabled={busy} onClick={() => void save(dup.input, true)}>{t.activities.saveAnyway}</Button>
        </DialogFooter>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <div className="space-y-1.5">
        <Label htmlFor="a-date">{t.activities.date}</Label>
        <Input id="a-date" type="datetime-local" className="h-11" value={v.startLocal} aria-invalid={!!field("startLocal")}
          onChange={(e) => setV({ ...v, startLocal: e.target.value })} required />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="a-dist">{t.activities.distance}</Label>
          <Input id="a-dist" inputMode="decimal" className="h-11" placeholder="10,0" value={v.distanceKm} aria-invalid={!!field("distanceKm")}
            onChange={(e) => setV({ ...v, distanceKm: e.target.value })} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="a-time">{t.activities.time}</Label>
          <Input id="a-time" inputMode="numeric" className="h-11" placeholder="50:00" value={v.time} aria-invalid={!!field("time")}
            onChange={(e) => setV({ ...v, time: e.target.value })} />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="a-hr">{t.activities.avgHr}</Label>
        <Input id="a-hr" inputMode="numeric" className="h-11" placeholder="—" value={v.avgHr} aria-invalid={!!field("avgHr")}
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
                className={cn("h-11 rounded-lg border text-sm font-medium tabular", selected ? "bg-foreground text-background" : "bg-background")}
              >
                {n}
              </button>
            );
          })}
        </div>
        {errors.rpeMax && <p className="text-xs text-destructive">RPE màxim ha de ser ≥ mínim.</p>}
      </fieldset>
      <div className="space-y-1.5">
        <Label htmlFor="a-notes">{t.activities.notes}</Label>
        <Textarea id="a-notes" placeholder={t.activities.notesPlaceholder} value={v.notes} maxLength={2000}
          onChange={(e) => setV({ ...v, notes: e.target.value })} />
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" size="lg" onClick={onDone}>{t.app.cancel}</Button>
        <Button type="submit" size="lg" disabled={busy}>{t.app.save}</Button>
      </DialogFooter>
    </form>
  );
}

function ActivityList({ data }: { data: StrideData }) {
  const { repo, reload } = useStride();
  const postRpe = new Map(data.checkins.filter((c) => c.kind === "post" && c.activityId && c.rpe != null).map((c) => [c.activityId as string, c.rpe as number]));
  if (data.activities.length === 0) return <EmptyState>{t.activities.empty}</EmptyState>;
  return (
    <ul className="space-y-2" data-testid="activity-list">
      {data.activities.map((a) => (
        <li key={a.id} className="flex items-center gap-3 rounded-xl border bg-card p-3">
          <div className="w-12 shrink-0 text-center text-xs text-muted-foreground">
            {formatShortDate(a.startLocal.slice(0, 10))}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <p className="font-medium">{a.sport === "run" ? formatKm(a.distanceM) : a.notes ?? "Gimnàs"}</p>
              <Badge variant="outline" className="text-[10px]">{t.activities.provenance[a.provenance]}</Badge>
            </div>
            <p className="text-xs tabular text-muted-foreground">
              {formatDuration(a.movingTimeSec)}
              {a.sport === "run" && ` · ${formatPace(paceSecPerKm(a.distanceM, a.movingTimeSec))}`}
              {` · ${t.activities.hr} ${a.avgHr ?? DASH}`}
              {` · ${t.activities.rpeShort} ${rpeLabel(a, postRpe.get(a.id))}`}
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon-lg"
            aria-label={`${t.activities.delete} ${a.startLocal.slice(0, 10)}`}
            onClick={async () => {
              await repo.deleteActivity(a.id);
              await reload();
              toast(t.activities.deleted);
            }}
          >
            <Trash2 aria-hidden />
          </Button>
        </li>
      ))}
    </ul>
  );
}

export default function ActivitiesPage() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <PageTitle
        action={
          <Button size="lg" onClick={() => setOpen(true)} data-testid="add-activity">
            <Plus aria-hidden /> {t.activities.add}
          </Button>
        }
      >
        {t.activities.title}
      </PageTitle>
      <WithData>{(data) => <ActivityList data={data} />}</WithData>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t.activities.formTitle}</DialogTitle>
            <DialogDescription className="sr-only">{t.activities.formTitle}</DialogDescription>
          </DialogHeader>
          {open && <ActivityForm onDone={() => setOpen(false)} />}
        </DialogContent>
      </Dialog>
    </>
  );
}
