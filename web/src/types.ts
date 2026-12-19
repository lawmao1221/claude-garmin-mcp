// Shapes returned by the Worker's /api endpoints (see src/journal/queries.ts).

export type Category = "run" | "strength" | "hyrox" | "other";
export type Source = "garmin" | "calculated" | "you";

export interface Baseline {
  source: "calculated";
  status: "ok" | "insufficient";
  method: string;
  window_start: string;
  window_end: string;
  window_days: number;
  min_days: number;
  n: number;
  median: number | null;
  p25: number | null;
  p75: number | null;
}

export interface StreamFreshness {
  stream: string;
  label: string;
  last_attempt_utc: string | null;
  last_success_utc: string | null;
  latest_source_date: string | null;
  last_error: string | null;
  last_error_utc: string | null;
  consecutive_failures: number;
  backfill_done: boolean;
  backfill_cursor: string | null;
}

export interface Freshness {
  last_attempt_utc: string | null;
  last_success_utc: string | null;
  stale: boolean;
  stale_rule: string;
  streams: StreamFreshness[];
}

export interface PlanSession {
  id: number;
  local_date: string;
  slot: "am" | "pm" | "any";
  category: Category | "rest";
  title: string;
  target_min: number | null;
  notes: string | null;
  status?: "completed" | "missed" | "today" | "upcoming";
}

export interface Activity {
  activity_id: number;
  name: string | null;
  type_key: string;
  category: Category;
  local_date: string;
  start_utc: string;
  duration_s: number | null;
  moving_s: number | null;
  distance_m: number | null;
  avg_hr: number | null;
  max_hr: number | null;
  calories: number | null;
  aerobic_te: number | null;
  anaerobic_te: number | null;
  te_label: string | null;
  avg_cadence: number | null;
  elevation_gain_m: number | null;
  hr_zone_s: (number | null)[] | null;
  garmin_rpe: number | null;
  garmin_feel: number | null;
  has_sets: boolean;
  revision: number;
  your_log?: SessionLog | null;
}

export interface ActivityDetail extends Activity {
  sets: unknown;
  splits: Array<Record<string, unknown>> | null;
  lap_count: number | null;
}

export interface SessionLog {
  id: number;
  local_date: string;
  activity_id: number | null;
  category: Category | null;
  duration_min: number | null;
  rpe: number | null;
  notes: string | null;
}

export interface Checkin {
  local_date: string;
  fatigue: number | null;
  soreness: number | null;
  pain: number | null;
  pain_location: string | null;
  notes: string | null;
  updated_utc: string;
}

export interface TodayData {
  today: string;
  time_zone: string;
  generated_utc: string;
  planned: PlanSession[];
  completed: Activity[];
  logged: SessionLog[];
  checkin: Checkin | null;
  recovery: {
    resting_hr: { value: number | null; date: string | null; baseline: Baseline; vs_baseline: string | null; note: string };
    hrv: { value: number | null; date: string | null; garmin_status: string | null; garmin_range: { low: number; high: number } | null; baseline: Baseline; vs_baseline: string | null };
    sleep: { value: number | null; score: number | null; date: string | null; baseline: Baseline; vs_baseline: string | null };
    body_battery: { date: string | null; max: number | null; min: number | null; latest: number | null };
    stress: { date: string | null; avg: number | null };
  };
  freshness: Freshness;
}

export interface Week {
  week_start: string;
  in_progress: boolean;
  run_km: number;
  minutes_by_category: Record<Category, number>;
  sessions_by_category: Record<Category, number>;
  total_minutes: number;
  planned_sessions: number;
}

export interface TrainingData {
  today: string;
  time_zone: string;
  weeks: Week[];
  plan: (PlanSession & { status: "completed" | "missed" | "today" | "upcoming"; matched: string | null })[];
  plan_rule: string;
  recent: Activity[];
  manual_sessions: SessionLog[];
}

export interface Band {
  median: number | null;
  p25: number | null;
  p75: number | null;
  n: number;
}
export interface RecoveryDay {
  date: string;
  resting_hr: number | null;
  resting_hr_low_wear: boolean | null;
  resting_hr_status: string;
  resting_hr_band: Band;
  sleep_h: number | null;
  sleep_score: number | null;
  sleep_status: string;
  sleep_band: Band;
  hrv: number | null;
  hrv_status: string;
  hrv_garmin_status: string | null;
  hrv_band: Band;
  body_battery_max: number | null;
  body_battery_min: number | null;
  stress_avg: number | null;
}
export interface RecoveryData {
  today: string;
  time_zone: string;
  days: number;
  series: RecoveryDay[];
  baseline_method: string;
  low_wear_rule: string;
  statuses: Record<string, string>;
}

export interface Goal {
  id: number;
  kind: "race" | "performance" | "body" | "other";
  title: string;
  target: string | null;
  current: string | null;
  target_date: string | null;
  notes: string | null;
  sort_order: number;
  updated_utc: string;
}
export interface Availability {
  training_days_per_week: number | null;
  max_double_days: number | null;
  rest_days: string[];
  max_hyrox_sessions_per_week: number | null;
  notes: string;
}
export interface GoalsData {
  goals: Goal[];
  availability: Availability;
  today: string;
}

export interface Settings {
  display_tz: string;
  sync_interval_hours: number;
  reconcile_hour_local: number;
  reconcile_days: number;
  backfill_days: number;
  category_map: Record<string, Category>;
  availability: Availability;
}

export interface CoverageMetric {
  key: string;
  label: string;
  kind: "daily" | "sparse" | "count";
  days_with_data: number | null;
  days_fetched: number | null;
  count: number | null;
  percent: number | null;
  first_date: string | null;
  last_date: string | null;
}
export interface SyncRun {
  id: number;
  trigger: string;
  started_utc: string;
  finished_utc: string | null;
  status: string;
  garmin_requests: number;
  rows_inserted: number;
  rows_corrected: number;
  rows_unchanged: number;
  log: { reason: string | null; log: Array<{ stream: string; kind: string; ok: boolean; error?: string; start?: string; end?: string }> } | null;
}
export interface SystemData {
  now_utc: string;
  settings: Settings;
  freshness: Freshness;
  coverage: { window_start: string; window_end: string; window_days: number; metrics: CoverageMetric[]; note: string };
  sync_running: boolean;
  runs: SyncRun[];
  corrections: Array<{ id: number; table_name: string; row_key: string; changed_utc: string; new_revision: number }>;
}
