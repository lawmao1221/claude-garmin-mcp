// Settings stored in D1 so they can change without a redeploy.

import { isValidTimeZone, nowIso } from "./time";

export type Category = "run" | "strength" | "hyrox" | "other";

export interface Availability {
  training_days_per_week: number | null;
  max_double_days: number | null;
  rest_days: string[];
  max_hyrox_sessions_per_week: number | null;
  notes: string;
}

export interface Settings {
  /** Time zone used for "today" and for every date and time shown. */
  display_tz: string;
  /** How often the regular sync runs. The timer fires hourly and skips until this much time has passed. */
  sync_interval_hours: number;
  /** Local hour after which the nightly reconcile runs once a day. */
  reconcile_hour_local: number;
  /** How many recent days the nightly reconcile re-fetches. */
  reconcile_days: number;
  /** How far back the one-off backfill goes. */
  backfill_days: number;
  /** Garmin activity type -> dashboard category. Anything not listed is "other". */
  category_map: Record<string, Category>;
  availability: Availability;
}

export const DEFAULT_SETTINGS: Settings = {
  display_tz: "UTC",
  sync_interval_hours: 2,
  reconcile_hour_local: 3,
  reconcile_days: 7,
  backfill_days: 90,
  category_map: {
    running: "run",
    trail_running: "run",
    treadmill_running: "run",
    track_running: "run",
    indoor_running: "run",
    street_running: "run",
    virtual_run: "run",
    strength_training: "strength",
    indoor_cardio: "hyrox",
    hiit: "hyrox",
  },
  availability: {
    training_days_per_week: null,
    max_double_days: null,
    rest_days: [],
    max_hyrox_sessions_per_week: null,
    notes: "",
  },
};

export async function loadSettings(db: D1Database): Promise<Settings> {
  const { results } = await db.prepare("SELECT key, value_json FROM setting").all<{ key: string; value_json: string }>();
  const out = structuredClone(DEFAULT_SETTINGS) as unknown as Record<string, unknown>;
  for (const r of results) {
    if (r.key in DEFAULT_SETTINGS) {
      try {
        out[r.key] = JSON.parse(r.value_json);
      } catch {
        /* keep default */
      }
    }
  }
  return out as unknown as Settings;
}

/** Validates a partial update. Returns an error message, or null if it's fine. */
export function validateSettings(patch: Record<string, unknown>): string | null {
  for (const [k, v] of Object.entries(patch)) {
    switch (k) {
      case "display_tz":
        if (typeof v !== "string" || !isValidTimeZone(v)) return "display_tz must be an IANA time zone, e.g. Asia/Taipei";
        break;
      case "sync_interval_hours":
        if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 24) return "sync_interval_hours must be a whole number from 1 to 24";
        break;
      case "reconcile_hour_local":
        if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 23) return "reconcile_hour_local must be 0-23";
        break;
      case "reconcile_days":
        if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 28) return "reconcile_days must be 1-28";
        break;
      case "backfill_days":
        if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 366) return "backfill_days must be 1-366";
        break;
      case "category_map":
        if (!v || typeof v !== "object" || Object.values(v).some((c) => !["run", "strength", "hyrox", "other"].includes(c as string)))
          return "category_map values must be run, strength, hyrox or other";
        break;
      case "availability":
        if (!v || typeof v !== "object") return "availability must be an object";
        break;
      default:
        return `Unknown setting: ${k}`;
    }
  }
  return null;
}

export async function saveSettings(db: D1Database, patch: Record<string, unknown>): Promise<void> {
  const now = nowIso();
  await db.batch(
    Object.entries(patch).map(([k, v]) =>
      db
        .prepare("INSERT INTO setting (key, value_json, updated_utc) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_utc = excluded.updated_utc")
        .bind(k, JSON.stringify(v), now),
    ),
  );
}

export function categorize(typeKey: string, map: Record<string, Category>): Category {
  return map[typeKey] ?? "other";
}
