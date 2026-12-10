"use client";

import { useState } from "react";
import { useTheme } from "next-themes";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Download, Trash2 } from "lucide-react";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PageTitle, WithData } from "@/components/stride/states";
import { engineFor, useStride, type StrideData } from "@/components/stride/stride-provider";
import { splitByConsent } from "@/lib/safety-consent";
import { rebuildPlan } from "@/lib/engine";
import { clearPrivateCaches } from "@/lib/pwa/cache";
import type { Availability, Preferences, Profile, Weekday } from "@/lib/types";

const selectCls = "h-11 w-full rounded-lg border border-input bg-background px-2 text-sm";

function optionalInt(v: string, min: number, max: number): number | null | "invalid" {
  if (!v.trim()) return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : "invalid";
}

function Settings({ data }: { data: StrideData }) {
  const { repo, reload } = useStride();
  const { setTheme } = useTheme();
  const router = useRouter();
  const [profile, setProfile] = useState<Profile | null>(data.profile);
  const [maxHr, setMaxHr] = useState(data.profile?.maxHr?.toString() ?? "");
  const [restHr, setRestHr] = useState(data.profile?.restingHr?.toString() ?? "");
  const [availability, setAvailability] = useState<Availability>(data.availability);
  const [prefs, setPrefs] = useState<Preferences>(data.preferences);
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!profile) return;
    const mx = optionalInt(maxHr, 100, 250);
    const rs = optionalInt(restHr, 25, 120);
    if (mx === "invalid" || rs === "invalid") {
      toast.error(t.activities.invalid);
      return;
    }
    await repo.saveProfile({ ...profile, maxHr: mx, restingHr: rs });
    await reload();
    toast.success(t.app.saved);
  }

  async function saveTraining() {
    await repo.saveAvailability(availability);
    await repo.savePreferences(prefs);
    // Re-plan so the calendar respects the new availability/preferences.
    // Past days are history: core keeps them verbatim; today/future are rebuilt.
    // Same consent rule as the provider: unanswered or declined safety reports are not applied.
    const engine = engineFor({ ...data, availability, preferences: prefs, checkins: splitByConsent(data.checkins, data.decisions).planCheckins });
    await repo.savePlanVersion(rebuildPlan(engine, data.plan, data.history, new Date().toISOString(), "Disponibilitat o preferències actualitzades").next);
    setTheme(prefs.theme);
    await reload();
    toast.success(t.plan.applied);
  }

  async function exportJson() {
    const bundle = await repo.exportAll();
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `stride-export-${data.today}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function deleteLocal() {
    await repo.deleteAllLocal();
    await clearPrivateCaches();
    setConfirmDelete(false);
    toast(t.settings.deleted);
    await reload();
    router.push("/");
  }

  const setDay = (wd: Weekday, patch: Partial<Availability[number]>) =>
    setAvailability(availability.map((d) => (d.weekday === wd ? { ...d, ...patch } : d)));

  return (
    <div className="space-y-3">
      {profile && (
        <Card>
          <CardHeader><CardTitle>{t.settings.profile}</CardTitle></CardHeader>
          <CardContent>
            <form className="space-y-3" onSubmit={saveProfile}>
              <div className="space-y-1.5">
                <Label htmlFor="s-name">{t.settings.displayName}</Label>
                <Input id="s-name" className="h-11" value={profile.displayName} maxLength={80}
                  onChange={(e) => setProfile({ ...profile, displayName: e.target.value })} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="s-max">{t.settings.maxHr}</Label>
                  <Input id="s-max" inputMode="numeric" className="h-11" value={maxHr} onChange={(e) => setMaxHr(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="s-rest">{t.settings.restingHr}</Label>
                  <Input id="s-rest" inputMode="numeric" className="h-11" value={restHr} onChange={(e) => setRestHr(e.target.value)} />
                </div>
              </div>
              <Button type="submit" size="lg" className="h-11 w-full">{t.app.save}</Button>
            </form>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader><CardTitle>{t.settings.availability}</CardTitle></CardHeader>
        <CardContent>
          <ul className="divide-y">
            {availability.map((d) => (
              <li key={d.weekday} className="flex min-h-14 items-center gap-3 py-2">
                <span className="w-24 text-sm font-medium">{t.settings.weekdays[d.weekday]}</span>
                <label className="flex items-center gap-2 text-xs">
                  <Switch checked={d.available} onCheckedChange={(c) => setDay(d.weekday, { available: c })} aria-label={`${t.settings.available} ${t.settings.weekdays[d.weekday]}`} />
                </label>
                <Input
                  aria-label={`${t.settings.maxMinutes} ${t.settings.weekdays[d.weekday]}`}
                  inputMode="numeric"
                  placeholder="min"
                  className="h-10 w-16"
                  disabled={!d.available}
                  value={d.maxMinutes ?? ""}
                  onChange={(e) => setDay(d.weekday, { maxMinutes: e.target.value ? Math.max(1, Number(e.target.value) || 0) || null : null })}
                />
                <label className="ml-auto flex items-center gap-2 text-xs">
                  {t.settings.gym}
                  <Switch checked={d.gym} disabled={!d.available} onCheckedChange={(c) => setDay(d.weekday, { gym: c })} />
                </label>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>{t.settings.preferences}</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="p-long">{t.settings.longRunDay}</Label>
            <select id="p-long" className={selectCls} value={prefs.longRunWeekday}
              onChange={(e) => setPrefs({ ...prefs, longRunWeekday: Number(e.target.value) as Weekday })}>
              {t.settings.weekdays.map((w, i) => <option key={w} value={i}>{w}</option>)}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="p-run">{t.settings.runDays}</Label>
              <select id="p-run" className={selectCls} value={prefs.runDaysPerWeek}
                onChange={(e) => setPrefs({ ...prefs, runDaysPerWeek: Number(e.target.value) })}>
                {[2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="p-gym">{t.settings.gymSessions}</Label>
              <select id="p-gym" className={selectCls} value={prefs.gymSessionsPerWeek}
                onChange={(e) => setPrefs({ ...prefs, gymSessionsPerWeek: Number(e.target.value) })}>
                {[0, 1, 2, 3].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="p-theme">{t.settings.theme}</Label>
            <select id="p-theme" className={selectCls} value={prefs.theme}
              onChange={(e) => setPrefs({ ...prefs, theme: e.target.value as Preferences["theme"] })}>
              {(["system", "light", "dark"] as const).map((th) => <option key={th} value={th}>{t.settings.themes[th]}</option>)}
            </select>
          </div>
          <Button size="lg" className="h-11 w-full" onClick={() => void saveTraining()}>{t.app.save}</Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>{t.settings.strava}</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">{t.settings.stravaPending}</p>
          <Button size="lg" variant="outline" className="h-11 w-full" disabled aria-disabled>
            {t.settings.stravaConnect}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>{t.settings.data}</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">{t.settings.privacy}</p>
          <Button size="lg" variant="outline" className="h-11 w-full" onClick={() => void exportJson()}>
            <Download aria-hidden /> {t.settings.export}
          </Button>
          <Button size="lg" variant="destructive" className="h-11 w-full" onClick={() => setConfirmDelete(true)}>
            <Trash2 aria-hidden /> {t.settings.deleteLocal}
          </Button>
        </CardContent>
      </Card>

      <details className="rounded-2xl border border-border bg-card px-4 py-3 text-sm" data-testid="tech-info">
        <summary className="cursor-pointer font-semibold">{t.settings.techInfo}</summary>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <dt>{t.settings.techPlanVersion}</dt>
          <dd className="tabular break-all">{data.plan ? data.plan.version : "—"}</dd>
          <dt>{t.settings.techEngine}</dt>
          <dd className="break-all">{data.plan?.engineVersion ?? "—"}</dd>
          <dt>{t.settings.techPlanId}</dt>
          <dd className="break-all">{data.plan?.id ?? "—"}</dd>
        </dl>
      </details>

      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t.settings.deleteLocal}</DialogTitle>
            <DialogDescription>{t.settings.deleteConfirm}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" size="lg" onClick={() => setConfirmDelete(false)}>{t.app.cancel}</Button>
            <Button variant="destructive" size="lg" onClick={() => void deleteLocal()}>{t.app.confirm}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function SettingsPage() {
  return (
    <>
      <PageTitle>{t.settings.title}</PageTitle>
      <WithData>{(data) => <Settings data={data} />}</WithData>
    </>
  );
}
