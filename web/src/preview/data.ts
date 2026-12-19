// DESIGN PREVIEW ONLY. Synthetic sample data for `npm run preview:web`, so the layout can be
// reviewed without a backend. None of it comes from Garmin, and it is never included in the
// production build (the import is behind the build-time constant __PREVIEW__).

import type { Activity, Category, GoalsData, RecoveryData, RecoveryDay, Settings, SystemData, TodayData, TrainingData } from "../types";

const TODAY = "2026-12-19";
const TZ = "Asia/Taipei";
const add = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

function percentileBand(vals: (number | null)[], i: number) {
  const win = vals.slice(Math.max(0, i - 28), i).filter((v): v is number => v !== null).sort((a, b) => a - b);
  if (win.length < 14) return { median: null, p25: null, p75: null, n: win.length };
  const q = (p: number) => {
    const idx = (win.length - 1) * p;
    const lo = Math.floor(idx);
    return Math.round((win[lo] + (win[Math.ceil(idx)] - win[lo]) * (idx - lo)) * 10) / 10;
  };
  return { median: q(0.5), p25: q(0.25), p75: q(0.75), n: win.length };
}

function recovery(days: number): RecoveryData {
  const total = days + 28;
  const dates = Array.from({ length: total }, (_, i) => add(TODAY, i - total + 1));
  const rhr = dates.map((_, i) => (i % 23 === 5 ? null : Math.round(52 + rnd() * 5 + (i > total - 20 ? 2 : 0))));
  const sleep = dates.map((_, i) => (i > total - 15 || i % 17 === 3 ? null : Math.round((6.3 + rnd() * 1.8) * 100) / 100));
  const hrv = dates.map((_, i) => (i < total - 30 || i > total - 15 ? null : Math.round(48 + rnd() * 12)));
  const series: RecoveryDay[] = dates.slice(28).map((date, j) => {
    const i = j + 28;
    const lowWear = i === total - 1 || i === total - 5;
    return {
      date,
      resting_hr: rhr[i],
      resting_hr_low_wear: lowWear,
      resting_hr_status: rhr[i] === null ? "not_recorded" : "recorded",
      resting_hr_band: percentileBand(rhr.map((v, k) => (k === total - 1 || k === total - 5 ? null : v)), i),
      sleep_h: sleep[i],
      sleep_score: sleep[i] === null ? null : Math.round(60 + rnd() * 25),
      sleep_status: sleep[i] === null ? "not_recorded" : "recorded",
      sleep_band: percentileBand(sleep, i),
      hrv: hrv[i],
      hrv_status: hrv[i] === null ? (i < total - 30 ? "not_fetched" : "not_recorded") : "recorded",
      hrv_garmin_status: hrv[i] === null ? null : "NONE",
      hrv_band: percentileBand(hrv, i),
      body_battery_max: Math.round(60 + rnd() * 35),
      body_battery_min: Math.round(10 + rnd() * 20),
      stress_avg: Math.round(25 + rnd() * 15),
    };
  });
  return {
    today: TODAY,
    time_zone: TZ,
    days,
    series,
    baseline_method: "Median of your previous 28 days with data (today excluded); usual range = 25th to 75th percentile. Needs at least 14 days.",
    low_wear_rule: "Low wear: Garmin covered under 20 h of the day, or could measure stress for under 15% of it.",
    statuses: {
      recorded: "Garmin returned a value.",
      not_recorded: "Garmin returned the day but no value (watch not worn, or the feature was off).",
      not_fetched: "This day hasn't been fetched from Garmin yet, or Garmin returned nothing for it.",
    },
  };
}

const TYPES: Array<[string, Category, string]> = [
  ["running", "run", "Sample easy run"],
  ["strength_training", "strength", "Sample lower body"],
  ["indoor_cardio", "hyrox", "Sample HYROX conditioning"],
  ["running", "run", "Sample long run"],
];
function activities(): Activity[] {
  const out: Activity[] = [];
  let id = 900;
  for (let d = 0; d < 84; d++) {
    if (d % 7 === 1 || rnd() < 0.35) continue;
    const [type, category, name] = TYPES[Math.floor(rnd() * TYPES.length)];
    const dur = category === "run" ? 1800 + rnd() * 2400 : 2400 + rnd() * 1800;
    out.push({
      activity_id: id++,
      name,
      type_key: type,
      category,
      local_date: add(TODAY, -d - 1),
      start_utc: `${add(TODAY, -d - 2)}T23:10:00.000Z`,
      duration_s: dur,
      moving_s: category === "run" ? dur - 30 : null,
      distance_m: category === "run" ? (dur / 360) * 1000 : null,
      avg_hr: Math.round(135 + rnd() * 25),
      max_hr: Math.round(160 + rnd() * 20),
      calories: Math.round(300 + rnd() * 500),
      aerobic_te: Math.round((2 + rnd() * 2.5) * 10) / 10,
      anaerobic_te: Math.round(rnd() * 25) / 10,
      te_label: "AEROBIC_BASE",
      avg_cadence: category === "run" ? 158 : null,
      elevation_gain_m: category === "run" ? Math.round(rnd() * 60) : null,
      hr_zone_s: [300, 1200, 500, 120, 0],
      garmin_rpe: rnd() < 0.4 ? Math.round(2 + rnd() * 6) : null,
      garmin_feel: 50,
      has_sets: category === "strength",
      revision: 1,
      your_log: null,
    });
  }
  return out;
}
const ACTS = activities();

function training(weeks: number): TrainingData {
  const monday = add(TODAY, -((new Date(`${TODAY}T00:00:00Z`).getUTCDay() + 6) % 7));
  const first = add(monday, -7 * (weeks - 1));
  const ws = Array.from({ length: weeks }, (_, i) => add(first, 7 * i)).map((w) => {
    const inW = ACTS.filter((a) => a.local_date >= w && a.local_date <= add(w, 6));
    const m = { run: 0, strength: 0, hyrox: 0, other: 0 } as Record<Category, number>;
    const s = { run: 0, strength: 0, hyrox: 0, other: 0 } as Record<Category, number>;
    inW.forEach((a) => {
      m[a.category] += Math.round((a.duration_s ?? 0) / 60);
      s[a.category]++;
    });
    return {
      week_start: w,
      in_progress: TODAY >= w && TODAY <= add(w, 6),
      run_km: Math.round(inW.filter((a) => a.category === "run").reduce((t, a) => t + (a.distance_m ?? 0), 0) / 100) / 10,
      minutes_by_category: m,
      sessions_by_category: s,
      total_minutes: m.run + m.strength + m.hyrox + m.other,
      planned_sessions: 6,
    };
  });
  const plan = Array.from({ length: 10 }, (_, i) => {
    const date = add(TODAY, i - 6);
    const [, category, title] = TYPES[i % TYPES.length];
    const status = date < TODAY ? (i % 3 ? "completed" : "missed") : date === TODAY ? "today" : "upcoming";
    return { id: i + 1, local_date: date, slot: "am" as const, category, title: title.replace("Sample ", "Sample plan: "), target_min: 40, notes: null, source: "preview", status: status as "completed", matched: null };
  });
  return {
    today: TODAY,
    time_zone: TZ,
    weeks: ws,
    plan,
    plan_rule: "Planned session counts as completed when a Garmin activity or a logged session of the same category is on the same day.",
    recent: ACTS.slice(0, 15),
    manual_sessions: [{ id: 1, local_date: add(TODAY, -3), activity_id: null, category: "strength", duration_min: 45, rpe: 7, notes: "Sample: squat 4×6" }],
  };
}

function today(): TodayData {
  const rec = recovery(30).series;
  const last = rec.at(-2)!;
  const base = (status: "ok" | "insufficient", median: number | null, p25: number | null, p75: number | null, n: number) => ({
    source: "calculated" as const,
    status,
    method: "Median of previous 28 days",
    window_start: add(TODAY, -28),
    window_end: add(TODAY, -1),
    window_days: 28,
    min_days: 14,
    n,
    median,
    p25,
    p75,
  });
  return {
    today: TODAY,
    time_zone: TZ,
    generated_utc: "2026-12-19T03:00:00.000Z",
    planned: [
      { id: 1, local_date: TODAY, slot: "am", category: "hyrox", title: "Sample plan: HYROX conditioning", target_min: 45, notes: null },
      { id: 2, local_date: TODAY, slot: "pm", category: "strength", title: "Sample plan: upper body", target_min: 35, notes: null },
    ],
    completed: [{ ...ACTS[0], local_date: TODAY, category: "hyrox", name: "Sample HYROX conditioning", distance_m: null }],
    logged: [],
    checkin: null,
    recovery: {
      resting_hr: { value: last.resting_hr, date: last.date, baseline: base("ok", 54, 53, 56, 26), vs_baseline: "within", note: "Low wear: Garmin covered under 20 h of the day, or could measure stress for under 15% of it. Low-wear days are left out here and in the baseline." },
      hrv: { value: 52, date: add(TODAY, -15), garmin_status: "NONE", garmin_range: null, baseline: base("insufficient", null, null, null, 9), vs_baseline: null },
      sleep: { value: 25200, score: 74, date: add(TODAY, -15), baseline: base("ok", 26100, 24300, 27500, 20), vs_baseline: "within" },
      body_battery: { date: TODAY, max: 72, min: 31, latest: 58 },
      stress: { date: add(TODAY, -1), avg: 31 },
    },
    freshness: system().freshness,
  };
}

function settings(): Settings {
  return {
    display_tz: TZ,
    sync_interval_hours: 2,
    reconcile_hour_local: 3,
    reconcile_days: 7,
    backfill_days: 90,
    category_map: { running: "run", strength_training: "strength", indoor_cardio: "hyrox" },
    availability: { training_days_per_week: 6, max_double_days: 2, rest_days: ["Mon"], max_hyrox_sessions_per_week: 2, notes: "Sample availability" },
  };
}

function system(): SystemData {
  const streams = ["Daily summary (resting HR, stress, Body Battery, steps)", "Sleep", "HRV", "Activities", "VO2max", "Weight"].map((label, i) => ({
    stream: ["daily", "sleep", "hrv", "activities", "vo2max", "weight"][i],
    label,
    last_attempt_utc: "2026-12-19T02:00:04.000Z",
    last_success_utc: i === 2 ? "2026-12-18T22:00:03.000Z" : "2026-12-19T02:00:04.000Z",
    latest_source_date: i === 1 || i === 2 ? add(TODAY, -15) : i === 5 ? add(TODAY, -19) : TODAY,
    last_error: i === 2 ? "Garmin API 503 for /hrv-service/hrv/daily (sample error)" : null,
    last_error_utc: i === 2 ? "2026-12-19T02:00:04.000Z" : null,
    consecutive_failures: i === 2 ? 1 : 0,
    backfill_done: i !== 0,
    backfill_cursor: i === 0 ? add(TODAY, -62) : add(TODAY, -89),
  }));
  return {
    now_utc: "2026-12-19T03:00:00.000Z",
    settings: settings(),
    freshness: { last_attempt_utc: "2026-12-19T02:00:04.000Z", last_success_utc: "2026-12-19T02:00:04.000Z", stale: false, stale_rule: "Stale when there has been no successful sync for 5 hours.", streams },
    coverage: {
      window_start: add(TODAY, -89),
      window_end: TODAY,
      window_days: 90,
      metrics: [
        { key: "resting_hr", label: "Resting heart rate", kind: "daily", days_with_data: 84, days_fetched: 90, count: null, percent: 93, first_date: add(TODAY, -89), last_date: TODAY },
        { key: "sleep", label: "Sleep", kind: "daily", days_with_data: 61, days_fetched: 90, count: null, percent: 68, first_date: add(TODAY, -89), last_date: add(TODAY, -15) },
        { key: "hrv", label: "HRV", kind: "daily", days_with_data: 14, days_fetched: 30, count: null, percent: 16, first_date: add(TODAY, -29), last_date: add(TODAY, -15) },
        { key: "body_battery", label: "Body Battery", kind: "daily", days_with_data: 88, days_fetched: 90, count: null, percent: 98, first_date: add(TODAY, -89), last_date: TODAY },
        { key: "vo2max", label: "VO2max", kind: "sparse", days_with_data: 21, days_fetched: null, count: 21, percent: null, first_date: add(TODAY, -85), last_date: add(TODAY, -1) },
        { key: "weight", label: "Weight", kind: "sparse", days_with_data: 1, days_fetched: null, count: 1, percent: null, first_date: add(TODAY, -19), last_date: add(TODAY, -19) },
        { key: "activities", label: "Activities", kind: "count", days_with_data: null, days_fetched: null, count: ACTS.length, percent: null, first_date: ACTS.at(-1)!.local_date, last_date: ACTS[0].local_date },
      ],
      note: "Percent = days with a Garmin value out of the whole window.",
    },
    sync_running: false,
    runs: [
      { id: 3, trigger: "cron", started_utc: "2026-12-19T02:00:00.000Z", finished_utc: "2026-12-19T02:00:04.000Z", status: "partial", garmin_requests: 9, rows_inserted: 2, rows_corrected: 1, rows_unchanged: 20, log: { reason: null, log: [] } },
      { id: 2, trigger: "cron", started_utc: "2026-12-19T00:00:00.000Z", finished_utc: "2026-12-19T00:00:03.000Z", status: "ok", garmin_requests: 11, rows_inserted: 14, rows_corrected: 0, rows_unchanged: 40, log: null },
    ],
    corrections: [{ id: 1, table_name: "daily_summary", row_key: add(TODAY, -1), changed_utc: "2026-12-19T02:00:04.000Z", new_revision: 2 }],
  };
}

export async function previewFetch<T>(path: string, init: { method?: string; body?: unknown }): Promise<T> {
  await new Promise((r) => setTimeout(r, 120));
  const url = new URL(path, "https://preview.invalid");
  if (init.method && init.method !== "GET") return {} as T;
  switch (url.pathname) {
    case "/api/today":
      return today() as T;
    case "/api/training":
      return training(Number(url.searchParams.get("weeks")) || 12) as T;
    case "/api/recovery":
      seed = 7;
      return recovery(Number(url.searchParams.get("days")) || 90) as T;
    case "/api/goals":
      return {
        today: TODAY,
        availability: settings().availability,
        goals: [
          { id: 1, kind: "race", title: "Sample: spring HYROX", target: "1:15:00", current: "1:22:00", target_date: "2027-04-17", notes: "Sample goal", sort_order: 0, updated_utc: "" },
          { id: 2, kind: "race", title: "Sample: autumn marathon", target: "3:20:00", current: "3:45:00", target_date: null, notes: null, sort_order: 1, updated_utc: "" },
        ],
      } satisfies GoalsData as T;
    case "/api/system":
      return system() as T;
  }
  const m = url.pathname.match(/^\/api\/activities\/(\d+)$/);
  if (m) {
    const a = ACTS.find((x) => x.activity_id === Number(m[1]));
    return { ...a, sets: a?.has_sets ? [{}, {}, {}] : null, splits: null, lap_count: 3 } as T;
  }
  throw new Error(`Preview has no data for ${url.pathname}`);
}
