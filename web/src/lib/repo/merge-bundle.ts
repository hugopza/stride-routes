import type { SupabaseClient } from "@supabase/supabase-js";
import { findDuplicate } from "../duplicates";
import type { Activity, ExportBundle } from "../types";
import type { MergeResult } from "./types";

type Row = Record<string, unknown>;
const CHUNK = 100;
const round = (v: number | null | undefined) => (v == null ? null : Math.round(v));
const at = (v: unknown) => String(v).replace(" ", "T").slice(0, 16);
/** A bare date means "time unknown"; the column needs one, and 00:00 is read back as unknown. */
const timestamp = (startLocal: string) => (startLocal.length === 10 ? `${startLocal}T00:00` : startLocal);

/**
 * Adds to the account what a JSON copy has and the account has not. INSERTs
 * only; the sole UPDATEs fill profile values that are null and preferences the
 * user never touched. Repeating it (also after a half-finished run) adds nothing
 * twice. Demo rows are never imported, nor plans and predictions: the engine
 * derives those from the data. RLS applies (user's own session).
 */
export async function mergeBundle(sb: SupabaseClient, userId: string, b: ExportBundle): Promise<MergeResult> {
  const ok = <T,>(res: { data: T; error: { message: string } | null }): T => {
    if (res.error) throw new Error(res.error.message);
    return res.data;
  };

  // ---- activities -------------------------------------------------------
  // Deleted synced rows included, so that they are not brought back.
  const existing = ok(
    await sb.from("activities").select("id,provenance,external_id,start_local,sport,distance_m,moving_time_sec,notes").eq("user_id", userId).limit(1000),
  ) as Row[];
  const manual = existing
    .filter((r) => r.provenance === "manual")
    .map((r) => {
      const start = at(r.start_local);
      return {
        id: String(r.id), startLocal: start.endsWith("T00:00") ? start.slice(0, 10) : start, sport: r.sport, notes: r.notes ?? null,
        distanceM: r.distance_m == null ? null : Number(r.distance_m), movingTimeSec: r.moving_time_sec == null ? null : Number(r.moving_time_sec),
      } as Activity;
    });
  const byId = new Set(existing.map((r) => String(r.id)));
  const byKey = new Map(existing.filter((r) => r.external_id != null).map((r) => [`${r.provenance}|${r.external_id}`, String(r.id)]));
  const keyOf = (a: Activity) => a.externalId ?? `stride-copy:${a.id}`;

  /** Id in the copy → id in the account, to keep check-ins attached. */
  const idOf = new Map<string, string>();
  const pending: Activity[] = [];
  for (const a of b.activities) {
    if (a.provenance !== "manual" && a.provenance !== "intervals") continue;
    const known = byId.has(a.id) ? a.id : byKey.get(`${a.provenance}|${keyOf(a)}`);
    // Compared with typed entries only: a synced twin must not cost the user their RPE and notes.
    const twin =
      known || a.provenance !== "manual"
        ? null
        : (findDuplicate(a, manual.filter((m) => m.sport === a.sport)) ??
          manual.find((m) => m.sport === a.sport && m.startLocal === a.startLocal && m.distanceM == null && m.movingTimeSec == null && a.distanceM == null && a.movingTimeSec == null && m.notes === a.notes));
    if (known || twin) idOf.set(a.id, known ?? twin!.id);
    else pending.push(a);
  }
  for (let i = 0; i < pending.length; i += CHUNK) {
    const chunk = pending.slice(i, i + CHUNK);
    const rows = ok(
      await sb
        .from("activities")
        .upsert(
          chunk.map((a) => ({
            user_id: userId, provenance: a.provenance, external_id: keyOf(a), sport: a.sport, start_local: timestamp(a.startLocal),
            distance_m: a.distanceM, moving_time_sec: round(a.movingTimeSec), elapsed_time_sec: round(a.elapsedTimeSec),
            avg_hr: round(a.avgHr), max_hr: round(a.maxHr), rpe_min: a.rpeMin ?? a.rpeMax, rpe_max: a.rpeMax, notes: a.notes,
            // The account may not have the "stopped early" column yet: such an effort is never copied as a finished test or race.
            declared_effort: a.stoppedEarly && a.effort ? "controlled" : (a.effort ?? null),
          })),
          { onConflict: "user_id,provenance,external_id", ignoreDuplicates: true },
        )
        .select("id,provenance,external_id"),
    ) as Row[];
    for (const a of chunk) {
      const row = rows.find((r) => r.provenance === a.provenance && r.external_id === keyOf(a));
      if (row) idOf.set(a.id, String(row.id));
    }
  }

  // ---- check-ins --------------------------------------------------------
  const key = (date: unknown, kind: unknown, activityId: unknown) => `${date}|${kind}|${kind === "post" ? (activityId ?? "") : ""}`;
  const answered = new Set((ok(await sb.from("manual_checkins").select("date,kind,activity_id").eq("user_id", userId).limit(1000)) as Row[]).map((c) => key(c.date, c.kind, c.activity_id)));
  const checkins = b.checkins
    .map((c) => ({ c, activityId: (c.activityId && idOf.get(c.activityId)) || null }))
    .filter(({ c, activityId }) => !answered.has(key(c.date, c.kind, activityId)));
  if (checkins.length) {
    ok(
      await sb.from("manual_checkins").insert(
        checkins.map(({ c, activityId }) => ({
          user_id: userId, date: c.date, kind: c.kind, feeling: c.feeling, reasons: c.reasons, pain: c.pain, pain_note: c.painNote ?? null, rpe: round(c.rpe),
          activity_id: activityId, pain_details: c.painDetails ?? null, symptoms: c.symptoms ?? [], illness: c.illness ?? [], heat: c.heat ?? false,
          symptom_free: c.symptomFree ?? false, medical_clearance: c.medicalClearance ?? false, walking_pain_free: c.walkingPainFree ?? false, pain_free_run: c.painFreeRun ?? false,
          created_at: Number.isNaN(Date.parse(c.createdAt)) ? `${c.date}T12:00:00Z` : c.createdAt,
        })),
      ),
    );
  }

  // ---- profile, race, availability, preferences -------------------------
  if (b.profile) {
    const p = b.profile;
    const row = ok(await sb.from("profiles").select("display_name,birth_year,max_hr,resting_hr").eq("user_id", userId).maybeSingle()) as Row | null;
    const values: Row = { display_name: p.displayName.slice(0, 80) || null, birth_year: p.birthYear, max_hr: p.maxHr, resting_hr: p.restingHr };
    if (!row) ok(await sb.from("profiles").insert({ user_id: userId, timezone: p.timezone, locale: p.locale, ...values }));
    else {
      const missing = Object.fromEntries(Object.entries(values).filter(([k, v]) => v != null && (row[k] == null || row[k] === "")));
      if (Object.keys(missing).length) ok(await sb.from("profiles").update(missing).eq("user_id", userId));
    }
  }
  if (b.race && !(ok(await sb.from("races").select("id").eq("user_id", userId).limit(1)) as Row[]).length) {
    const r = b.race;
    ok(await sb.from("races").insert({ user_id: userId, name: r.name, start_local: r.startLocal, timezone: r.timezone, distance_m: r.distanceM, goal_time_sec: round(r.goalTimeSec), notes: r.notes, is_primary: true }));
  }
  if (!(ok(await sb.from("availability").select("weekday").eq("user_id", userId).limit(1)) as Row[]).length) {
    ok(await sb.from("availability").insert(b.availability.map((d) => ({ user_id: userId, weekday: d.weekday, available: d.available, max_minutes: d.maxMinutes, gym: d.gym }))));
  }
  const prefs = ok(await sb.from("preferences").select("created_at,updated_at").eq("user_id", userId).maybeSingle()) as Row | null;
  const values = { long_run_weekday: b.preferences.longRunWeekday, run_days_per_week: b.preferences.runDaysPerWeek, gym_sessions_per_week: b.preferences.gymSessionsPerWeek, theme: b.preferences.theme };
  if (!prefs) ok(await sb.from("preferences").insert({ user_id: userId, ...values }));
  // Never edited since sign-up: still the database defaults, not a choice.
  else if (prefs.created_at === prefs.updated_at) ok(await sb.from("preferences").update(values).eq("user_id", userId));

  return { activities: pending.length, checkins: checkins.length };
}
