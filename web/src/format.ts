// Formatting in the display time zone. Stored times are UTC; days are Garmin's local days.

export const CATEGORY_LABEL: Record<string, string> = { run: "Running", strength: "Strength", hyrox: "HYROX", other: "Other", rest: "Rest" };
export const CATEGORY_COLOR: Record<string, string> = {
  run: "var(--series-run)",
  strength: "var(--series-strength)",
  hyrox: "var(--series-hyrox)",
  other: "var(--series-other)",
};

const dayFmt = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const longDayFmt = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const shortFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** A YYYY-MM-DD day, shown as e.g. "Fri 18 Dec". */
export const fmtDay = (d: string | null) => (d ? dayFmt.format(new Date(`${d}T00:00:00Z`)) : "—");
export const fmtLongDay = (d: string) => longDayFmt.format(new Date(`${d}T00:00:00Z`));
export const fmtShortDay = (d: string) => shortFmt.format(new Date(`${d}T00:00:00Z`));

/** A UTC timestamp in the display zone, e.g. "Sat 19 Dec, 10:52". */
export function fmtTime(iso: string | null, tz: string): string {
  if (!iso) return "never";
  return new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: tz }).format(new Date(iso));
}

export function fmtDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return "—";
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}
export function fmtHours(seconds: number | null): string {
  if (seconds === null) return "—";
  const m = Math.round(seconds / 60);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
}
export const fmtKm = (m: number | null) => (m === null ? "—" : `${(m / 1000).toFixed(2)} km`);
export function fmtPace(distanceM: number | null, seconds: number | null): string | null {
  if (!distanceM || !seconds) return null;
  const sPerKm = seconds / (distanceM / 1000);
  return `${Math.floor(sPerKm / 60)}:${String(Math.round(sPerKm % 60)).padStart(2, "0")} /km`;
}
export const fmtNum = (n: number | null, digits = 0) => (n === null || n === undefined ? "—" : n.toLocaleString("en-GB", { maximumFractionDigits: digits, minimumFractionDigits: digits }));

export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}
export function addDays(d: string, n: number): string {
  return new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** "today", "yesterday" or "4 days ago" relative to the display-zone today. */
export function ago(date: string | null, today: string): string {
  if (!date) return "no data yet";
  const n = daysBetween(date, today);
  if (n <= 0) return "today";
  if (n === 1) return "yesterday";
  return `${n} days ago`;
}

export const FEEL = ["Very weak", "Weak", "Normal", "Strong", "Very strong"];
export const feelLabel = (f: number | null) => (f === null ? null : FEEL[Math.round(f / 25)] ?? null);
