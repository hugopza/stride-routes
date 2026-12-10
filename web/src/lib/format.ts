/** Formatting/parsing helpers. Null in → "—" out; never coerce missing to 0. */

export const DASH = "—";

/** 5400 → "1:30:00"; 754 → "12:34". */
export function formatDuration(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec)) return DASH;
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = String(m).padStart(h > 0 ? 2 : 1, "0");
  const ss = String(r).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Seconds per km → "4:15 /km". */
export function formatPace(secPerKm: number | null | undefined): string {
  if (secPerKm == null || !Number.isFinite(secPerKm) || secPerKm <= 0) return DASH;
  const s = Math.round(secPerKm);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} /km`;
}

export function formatKm(m: number | null | undefined, digits = 1): string {
  if (m == null || !Number.isFinite(m)) return DASH;
  return `${(m / 1000).toLocaleString("ca-ES", { minimumFractionDigits: digits, maximumFractionDigits: digits })} km`;
}

export function paceSecPerKm(distanceM: number | null, timeSec: number | null): number | null {
  if (distanceM == null || timeSec == null || distanceM <= 0 || timeSec <= 0) return null;
  return timeSec / (distanceM / 1000);
}

/**
 * Parse "h:mm:ss", "mm:ss" or plain minutes ("45") into seconds.
 * Returns null for empty/invalid input.
 */
export function parseDuration(input: string): number | null {
  const v = input.trim();
  if (!v) return null;
  if (/^\d+([.,]\d+)?$/.test(v)) {
    const min = Number(v.replace(",", "."));
    return min > 0 ? Math.round(min * 60) : null;
  }
  const parts = v.split(":");
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !/^\d+$/.test(p))) return null;
  const nums = parts.map(Number);
  const [h, m, s] = nums.length === 3 ? nums : [0, nums[0], nums[1]];
  if (m >= 60 && nums.length === 3) return null;
  if (s >= 60) return null;
  const total = h * 3600 + m * 60 + s;
  return total > 0 ? total : null;
}

/** "10,5" or "10.5" km → metres. */
export function parseKmToMetres(input: string): number | null {
  const v = input.trim().replace(",", ".");
  if (!v) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0 || n > 400) return null;
  return Math.round(n * 1000);
}
