// Read models for the dashboard. Every value says where it came from:
//   source "garmin"     – measured or reported by Garmin, unchanged
//   source "calculated" – worked out here from Garmin data (baselines, weekly totals)
//   source "you"        – entered in a check-in or plan
// There is no readiness score and no AI text in these responses.

import { compare, personalBaseline, BASELINE_METHOD, type Point } from "./baseline";
import { categorize, type Category, type Settings } from "./settings";
import { STREAMS, loadStreamStates } from "./sync";
import { addDays, eachDay, localDate, weekStart } from "./time";

/** A day where Garmin covered less than 20 hours, or measured stress for under 15% of it, is "low wear". */
export const LOW_WEAR_RULE = "Low wear: Garmin covered under 20 h of the day, or could measure stress for under 15% of it.";
const isLowWear = (windowMs: number | null, monitored: number | null) =>
  (windowMs !== null && windowMs < 20 * 3_600_000) || (monitored !== null && monitored < 0.15);

interface DailyRow {
  calendar_date: string;
  resting_hr: number | null;
  window_ms: number | null;
  monitored_frac: number | null;
  stress_avg: number | null;
  bb_min: number | null;
  bb_max: number | null;
  bb_latest: number | null;
  bb_charged: number | null;
  bb_drained: number | null;
  steps: number | null;
  intensity_moderate: number | null;
  intensity_vigorous: number | null;
}
interface SleepRow {
  calendar_date: string;
  status: string;
  sleep_s: number | null;
  score: number | null;
  deep_s: number | null;
  rem_s: number | null;
  light_s: number | null;
  awake_s: number | null;
}
interface HrvRow {
  calendar_date: string;
  status: string;
  last_night_avg: number | null;
  weekly_avg: number | null;
  garmin_status: string | null;
  garmin_baseline_low: number | null;
  garmin_baseline_high: number | null;
}
export interface ActivityRow {
  activity_id: number;
  name: string | null;
  type_key: string;
  start_utc: string;
  start_local: string | null;
  local_date: string;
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
  hr_zone_s_json: string | null;
  garmin_rpe: number | null;
  garmin_feel: number | null;
  sets_json: string | null;
  revision: number;
}

async function rangeRows<T>(db: D1Database, table: string, start: string, end: string, cols = "*"): Promise<T[]> {
  const { results } = await db
    .prepare(`SELECT ${cols} FROM ${table} WHERE calendar_date BETWEEN ? AND ? ORDER BY calendar_date`)
    .bind(start, end)
    .all<T>();
  return results;
}

function latest<T extends { calendar_date: string }>(rows: T[], ok: (r: T) => boolean): T | null {
  for (let i = rows.length - 1; i >= 0; i--) if (ok(rows[i])) return rows[i];
  return null;
}

export async function freshness(db: D1Database, settings: Settings, now = new Date()) {
  const states = await loadStreamStates(db);
  const streams = STREAMS.map((s) => {
    const st = states.get(s.key);
    return {
      stream: s.key,
      label: s.label,
      last_attempt_utc: st?.last_attempt_utc ?? null,
      last_success_utc: st?.last_success_utc ?? null,
      latest_source_date: st?.latest_source_date ?? null,
      last_error: st?.last_error ?? null,
      last_error_utc: st?.last_error_utc ?? null,
      consecutive_failures: st?.consecutive_failures ?? 0,
      backfill_done: !!st?.backfill_done,
      backfill_cursor: st?.backfill_cursor ?? null,
    };
  });
  const successes = streams.map((s) => s.last_success_utc).filter(Boolean) as string[];
  const lastSuccess = successes.length ? successes.sort().at(-1)! : null;
  const attempts = streams.map((s) => s.last_attempt_utc).filter(Boolean) as string[];
  const staleAfterMs = (settings.sync_interval_hours * 2 + 1) * 3_600_000;
  return {
    last_attempt_utc: attempts.length ? attempts.sort().at(-1)! : null,
    last_success_utc: lastSuccess,
    stale: !lastSuccess || now.getTime() - Date.parse(lastSuccess) > staleAfterMs,
    stale_rule: `Stale when there has been no successful sync for ${settings.sync_interval_hours * 2 + 1} hours.`,
    streams,
  };
}

export async function todayView(db: D1Database, settings: Settings, now = new Date()) {
  const today = localDate(settings.display_tz, now);
  const from = addDays(today, -35);
  const [daily, sleep, hrv, plan, acts, logs, checkin, fresh] = await Promise.all([
    rangeRows<DailyRow>(db, "daily_summary", from, today),
    rangeRows<SleepRow>(db, "sleep_night", from, today),
    rangeRows<HrvRow>(db, "hrv_day", from, today),
    db.prepare("SELECT * FROM plan_session WHERE local_date = ? ORDER BY CASE slot WHEN 'am' THEN 0 WHEN 'any' THEN 1 ELSE 2 END, id").bind(today).all(),
    db.prepare("SELECT * FROM activity WHERE local_date = ? ORDER BY start_utc").bind(today).all<ActivityRow>(),
    db.prepare("SELECT * FROM session_log WHERE local_date = ? ORDER BY id").bind(today).all(),
    db.prepare("SELECT * FROM checkin WHERE local_date = ?").bind(today).first(),
    freshness(db, settings, now),
  ]);

  const reliableRhr = (r: DailyRow) => r.resting_hr !== null && !isLowWear(r.window_ms, r.monitored_frac);
  const rhrSeries: Point[] = daily.map((r) => ({ date: r.calendar_date, value: reliableRhr(r) ? r.resting_hr : null }));
  const rhr = latest(daily, reliableRhr);
  const rhrBase = rhr ? personalBaseline(rhrSeries, rhr.calendar_date) : personalBaseline(rhrSeries, today);

  const sleepSeries: Point[] = sleep.map((r) => ({ date: r.calendar_date, value: r.status === "recorded" ? r.sleep_s : null }));
  const lastSleep = latest(sleep, (r) => r.status === "recorded");
  const sleepBase = personalBaseline(sleepSeries, lastSleep?.calendar_date ?? today);

  const hrvSeries: Point[] = hrv.map((r) => ({ date: r.calendar_date, value: r.last_night_avg }));
  const lastHrv = latest(hrv, (r) => r.last_night_avg !== null);
  const hrvBase = personalBaseline(hrvSeries, lastHrv?.calendar_date ?? today);

  const lastBb = latest(daily, (r) => r.bb_max !== null);
  const lastStress = latest(daily, (r) => r.stress_avg !== null);

  return {
    today,
    time_zone: settings.display_tz,
    generated_utc: now.toISOString(),
    planned: plan.results,
    completed: acts.results.map((a) => ({ ...summarizeActivity(a, settings.category_map) })),
    logged: logs.results,
    checkin: checkin ?? null,
    recovery: {
      resting_hr: {
        source: "garmin",
        unit: "bpm",
        value: rhr?.resting_hr ?? null,
        date: rhr?.calendar_date ?? null,
        baseline: { source: "calculated", ...rhrBase },
        vs_baseline: compare(rhr?.resting_hr ?? null, rhrBase),
        note: LOW_WEAR_RULE + " Low-wear days are left out here and in the baseline.",
      },
      hrv: {
        source: "garmin",
        unit: "ms",
        value: lastHrv?.last_night_avg ?? null,
        date: lastHrv?.calendar_date ?? null,
        garmin_status: lastHrv?.garmin_status ?? null,
        garmin_range:
          lastHrv?.garmin_baseline_low != null && lastHrv?.garmin_baseline_high != null
            ? { source: "garmin", low: lastHrv.garmin_baseline_low, high: lastHrv.garmin_baseline_high }
            : null,
        baseline: { source: "calculated", ...hrvBase },
        vs_baseline: compare(lastHrv?.last_night_avg ?? null, hrvBase),
      },
      sleep: {
        source: "garmin",
        unit: "s",
        value: lastSleep?.sleep_s ?? null,
        score: lastSleep?.score ?? null,
        date: lastSleep?.calendar_date ?? null,
        baseline: { source: "calculated", ...sleepBase },
        vs_baseline: compare(lastSleep?.sleep_s ?? null, sleepBase),
      },
      body_battery: {
        source: "garmin",
        date: lastBb?.calendar_date ?? null,
        max: lastBb?.bb_max ?? null,
        min: lastBb?.bb_min ?? null,
        latest: lastBb?.bb_latest ?? null,
      },
      stress: { source: "garmin", date: lastStress?.calendar_date ?? null, avg: lastStress?.stress_avg ?? null },
    },
    freshness: fresh,
  };
}

export function summarizeActivity(a: ActivityRow, map: Record<string, Category>) {
  return {
    activity_id: a.activity_id,
    name: a.name,
    type_key: a.type_key,
    category: categorize(a.type_key, map),
    local_date: a.local_date,
    start_utc: a.start_utc,
    duration_s: a.duration_s,
    moving_s: a.moving_s,
    distance_m: a.distance_m,
    avg_hr: a.avg_hr,
    max_hr: a.max_hr,
    calories: a.calories,
    aerobic_te: a.aerobic_te,
    anaerobic_te: a.anaerobic_te,
    te_label: a.te_label,
    avg_cadence: a.avg_cadence,
    elevation_gain_m: a.elevation_gain_m,
    hr_zone_s: a.hr_zone_s_json ? (JSON.parse(a.hr_zone_s_json) as (number | null)[]) : null,
    garmin_rpe: a.garmin_rpe,
    garmin_feel: a.garmin_feel,
    has_sets: !!a.sets_json,
    revision: a.revision,
  };
}

const CATS: Category[] = ["run", "strength", "hyrox", "other"];

export async function trainingView(db: D1Database, settings: Settings, weeks = 12, now = new Date()) {
  const today = localDate(settings.display_tz, now);
  const firstWeek = addDays(weekStart(today), -7 * (weeks - 1));
  const [acts, logs, plans] = await Promise.all([
    db.prepare("SELECT * FROM activity WHERE local_date >= ? ORDER BY start_utc DESC").bind(firstWeek).all<ActivityRow>(),
    db.prepare("SELECT * FROM session_log WHERE local_date >= ? ORDER BY local_date DESC, id DESC").bind(firstWeek).all<{
      id: number;
      local_date: string;
      activity_id: number | null;
      category: Category | null;
      duration_min: number | null;
      rpe: number | null;
      notes: string | null;
    }>(),
    db.prepare("SELECT * FROM plan_session WHERE local_date >= ? ORDER BY local_date, slot").bind(firstWeek).all<{
      id: number;
      local_date: string;
      slot: string;
      category: Category | "rest";
      title: string;
      target_min: number | null;
    }>(),
  ]);
  const activities = acts.results.map((a) => summarizeActivity(a, settings.category_map));
  const rpeByActivity = new Map(logs.results.filter((l) => l.activity_id !== null).map((l) => [l.activity_id!, l]));
  const manual = logs.results.filter((l) => l.activity_id === null);

  const weekKeys = Array.from({ length: weeks }, (_, i) => addDays(firstWeek, 7 * i));
  const weekly = weekKeys.map((wk) => {
    const end = addDays(wk, 6);
    const inWeek = activities.filter((a) => a.local_date >= wk && a.local_date <= end);
    const manualInWeek = manual.filter((m) => m.local_date >= wk && m.local_date <= end);
    const minutes: Record<Category, number> = { run: 0, strength: 0, hyrox: 0, other: 0 };
    const sessions: Record<Category, number> = { run: 0, strength: 0, hyrox: 0, other: 0 };
    for (const a of inWeek) {
      minutes[a.category] += (a.duration_s ?? 0) / 60;
      sessions[a.category]++;
    }
    for (const m of manualInWeek) {
      const c = m.category ?? "other";
      minutes[c] += m.duration_min ?? 0;
      sessions[c]++;
    }
    const runKm = inWeek.filter((a) => a.category === "run").reduce((s, a) => s + (a.distance_m ?? 0) / 1000, 0);
    const planned = plans.results.filter((p) => p.local_date >= wk && p.local_date <= end && p.category !== "rest");
    return {
      week_start: wk,
      in_progress: today >= wk && today <= end,
      run_km: Math.round(runKm * 10) / 10,
      minutes_by_category: Object.fromEntries(CATS.map((c) => [c, Math.round(minutes[c])])),
      sessions_by_category: sessions,
      total_minutes: Math.round(CATS.reduce((s, c) => s + minutes[c], 0)),
      planned_sessions: planned.length,
      source: "calculated",
    };
  });

  // Planned vs completed: a planned session counts as done when an activity or a logged session of
  // the same category exists on that day. Each completed session satisfies at most one plan entry.
  const used = new Set<string>();
  const planStatus = plans.results
    .filter((p) => p.category !== "rest")
    .map((p) => {
      const candidates = [
        ...activities.filter((a) => a.local_date === p.local_date && a.category === p.category).map((a) => `a${a.activity_id}`),
        ...manual.filter((m) => m.local_date === p.local_date && (m.category ?? "other") === p.category).map((m) => `m${m.id}`),
      ];
      const match = candidates.find((c) => !used.has(c)) ?? null;
      if (match) used.add(match);
      return {
        ...p,
        status: match ? "completed" : p.local_date < today ? "missed" : p.local_date === today ? "today" : "upcoming",
        matched: match,
      };
    });

  return {
    today,
    time_zone: settings.display_tz,
    weeks: weekly,
    plan: planStatus,
    plan_rule: "Planned session counts as completed when a Garmin activity or a logged session of the same category is on the same day.",
    category_map: settings.category_map,
    recent: activities.slice(0, 40).map((a) => ({ ...a, your_log: rpeByActivity.get(a.activity_id) ?? null })),
    manual_sessions: manual.slice(0, 40),
  };
}

export async function activityDetail(db: D1Database, settings: Settings, id: number) {
  const a = await db.prepare("SELECT * FROM activity WHERE activity_id = ?").bind(id).first<ActivityRow & { details_json: string | null }>();
  if (!a) return null;
  const log = await db.prepare("SELECT * FROM session_log WHERE activity_id = ?").bind(id).first();
  const details = a.details_json ? JSON.parse(a.details_json) : null;
  return {
    ...summarizeActivity(a, settings.category_map),
    sets: a.sets_json ? JSON.parse(a.sets_json) : null,
    splits: details?.splitSummaries ?? null,
    lap_count: details?.lapCount ?? null,
    your_log: log ?? null,
  };
}

export async function recoveryView(db: D1Database, settings: Settings, days = 90, now = new Date()) {
  const today = localDate(settings.display_tz, now);
  const start = addDays(today, -(days - 1));
  const lookback = addDays(start, -28);
  const [daily, sleep, hrv] = await Promise.all([
    rangeRows<DailyRow>(db, "daily_summary", lookback, today),
    rangeRows<SleepRow>(db, "sleep_night", lookback, today),
    rangeRows<HrvRow>(db, "hrv_day", lookback, today),
  ]);
  const dMap = new Map(daily.map((r) => [r.calendar_date, r]));
  const sMap = new Map(sleep.map((r) => [r.calendar_date, r]));
  const hMap = new Map(hrv.map((r) => [r.calendar_date, r]));
  const allDays = eachDay(lookback, today);
  const rhrPts: Point[] = allDays.map((d) => {
    const r = dMap.get(d);
    return { date: d, value: r && r.resting_hr !== null && !isLowWear(r.window_ms, r.monitored_frac) ? r.resting_hr : null };
  });
  const sleepPts: Point[] = allDays.map((d) => {
    const r = sMap.get(d);
    return { date: d, value: r?.status === "recorded" && r.sleep_s !== null ? r.sleep_s / 3600 : null };
  });
  const hrvPts: Point[] = allDays.map((d) => ({ date: d, value: hMap.get(d)?.last_night_avg ?? null }));

  const series = eachDay(start, today).map((d) => {
    const r = dMap.get(d);
    const s = sMap.get(d);
    const h = hMap.get(d);
    const band = (pts: Point[]) => {
      const b = personalBaseline(pts, d);
      return b.status === "ok" ? { median: b.median, p25: b.p25, p75: b.p75, n: b.n } : { median: null, p25: null, p75: null, n: b.n };
    };
    return {
      date: d,
      // Each status tells the chart why a value is missing.
      resting_hr: r?.resting_hr ?? null,
      resting_hr_low_wear: r ? isLowWear(r.window_ms, r.monitored_frac) : null,
      resting_hr_status: !r ? "not_fetched" : r.resting_hr === null ? "not_recorded" : "recorded",
      resting_hr_band: band(rhrPts),
      sleep_h: s?.status === "recorded" && s.sleep_s !== null ? Math.round((s.sleep_s / 3600) * 100) / 100 : null,
      sleep_score: s?.score ?? null,
      sleep_status: s ? s.status : "not_fetched",
      sleep_band: band(sleepPts),
      hrv: h?.last_night_avg ?? null,
      hrv_status: h ? h.status : "not_fetched",
      hrv_garmin_status: h?.garmin_status ?? null,
      hrv_band: band(hrvPts),
      body_battery_max: r?.bb_max ?? null,
      body_battery_min: r?.bb_min ?? null,
      stress_avg: r?.stress_avg ?? null,
    };
  });
  return {
    today,
    time_zone: settings.display_tz,
    days,
    series,
    baseline_method: BASELINE_METHOD,
    low_wear_rule: LOW_WEAR_RULE,
    statuses: {
      recorded: "Garmin returned a value.",
      not_recorded: "Garmin returned the day but no value (watch not worn, or the feature was off).",
      not_fetched: "This day hasn't been fetched from Garmin yet, or Garmin returned nothing for it.",
    },
  };
}

export async function coverage(db: D1Database, settings: Settings, now = new Date()) {
  const today = localDate(settings.display_tz, now);
  const start = addDays(today, -(settings.backfill_days - 1));
  const q = (sql: string) => db.prepare(sql).bind(start, today);
  const res = await db.batch<{ n: number; fetched: number; first: string | null; last: string | null }>([
    q("SELECT SUM(resting_hr IS NOT NULL) n, COUNT(*) fetched, MIN(CASE WHEN resting_hr IS NOT NULL THEN calendar_date END) first, MAX(CASE WHEN resting_hr IS NOT NULL THEN calendar_date END) last FROM daily_summary WHERE calendar_date BETWEEN ? AND ?"),
    q("SELECT SUM(stress_avg IS NOT NULL) n, COUNT(*) fetched, MIN(CASE WHEN stress_avg IS NOT NULL THEN calendar_date END) first, MAX(CASE WHEN stress_avg IS NOT NULL THEN calendar_date END) last FROM daily_summary WHERE calendar_date BETWEEN ? AND ?"),
    q("SELECT SUM(bb_max IS NOT NULL) n, COUNT(*) fetched, MIN(CASE WHEN bb_max IS NOT NULL THEN calendar_date END) first, MAX(CASE WHEN bb_max IS NOT NULL THEN calendar_date END) last FROM daily_summary WHERE calendar_date BETWEEN ? AND ?"),
    q("SELECT SUM(steps IS NOT NULL) n, COUNT(*) fetched, MIN(CASE WHEN steps IS NOT NULL THEN calendar_date END) first, MAX(CASE WHEN steps IS NOT NULL THEN calendar_date END) last FROM daily_summary WHERE calendar_date BETWEEN ? AND ?"),
    q("SELECT SUM(status = 'recorded') n, COUNT(*) fetched, MIN(CASE WHEN status = 'recorded' THEN calendar_date END) first, MAX(CASE WHEN status = 'recorded' THEN calendar_date END) last FROM sleep_night WHERE calendar_date BETWEEN ? AND ?"),
    q("SELECT SUM(status = 'recorded') n, COUNT(*) fetched, MIN(CASE WHEN status = 'recorded' THEN calendar_date END) first, MAX(CASE WHEN status = 'recorded' THEN calendar_date END) last FROM hrv_day WHERE calendar_date BETWEEN ? AND ?"),
    q("SELECT COUNT(DISTINCT calendar_date) n, COUNT(*) fetched, MIN(calendar_date) first, MAX(calendar_date) last FROM vo2max_day WHERE calendar_date BETWEEN ? AND ?"),
    q("SELECT COUNT(*) n, COUNT(*) fetched, MIN(calendar_date) first, MAX(calendar_date) last FROM weight_day WHERE calendar_date BETWEEN ? AND ?"),
    q("SELECT COUNT(*) n, COUNT(*) fetched, MIN(local_date) first, MAX(local_date) last FROM activity WHERE local_date BETWEEN ? AND ?"),
  ]);
  const names = [
    ["resting_hr", "Resting heart rate", "daily"],
    ["stress", "Stress", "daily"],
    ["body_battery", "Body Battery", "daily"],
    ["steps", "Steps", "daily"],
    ["sleep", "Sleep", "daily"],
    ["hrv", "HRV", "daily"],
    ["vo2max", "VO2max", "sparse"],
    ["weight", "Weight", "sparse"],
    ["activities", "Activities", "count"],
  ] as const;
  const totalDays = settings.backfill_days;
  return {
    window_start: start,
    window_end: today,
    window_days: totalDays,
    metrics: names.map(([key, label, kind], i) => {
      const r = res[i].results[0] ?? { n: 0, fetched: 0, first: null, last: null };
      return {
        key,
        label,
        kind,
        days_with_data: kind === "count" ? null : r.n ?? 0,
        days_fetched: kind === "daily" ? r.fetched : null,
        count: kind === "daily" ? null : r.n ?? 0,
        percent: kind === "daily" ? Math.round(((r.n ?? 0) / totalDays) * 100) : null,
        first_date: r.first,
        last_date: r.last,
      };
    }),
    note: "Percent = days with a Garmin value out of the whole window. VO2max and weight only exist on days Garmin estimates or you weigh in, so they show counts instead.",
  };
}

export async function systemView(db: D1Database, settings: Settings, now = new Date()) {
  const [fresh, cov, runs, changes, lock] = await Promise.all([
    freshness(db, settings, now),
    coverage(db, settings, now),
    db.prepare("SELECT * FROM sync_run ORDER BY id DESC LIMIT 25").all(),
    db.prepare("SELECT * FROM data_change ORDER BY id DESC LIMIT 25").all(),
    db.prepare("SELECT holder IS NOT NULL AND expires_utc > ? AS running FROM sync_lock WHERE id = 1").bind(now.toISOString()).first<{ running: number }>(),
  ]);
  return {
    now_utc: now.toISOString(),
    settings,
    freshness: fresh,
    coverage: cov,
    sync_running: !!lock?.running,
    runs: runs.results.map((r) => ({ ...r, log_json: undefined, log: safeJson((r as { log_json?: string }).log_json) })),
    corrections: changes.results,
  };
}

function safeJson(text: string | undefined | null): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// ---- Export ----

export const EXPORT_TABLES = [
  "daily_summary",
  "sleep_night",
  "hrv_day",
  "activity",
  "vo2max_day",
  "weight_day",
  "checkin",
  "session_log",
  "plan_session",
  "goal",
] as const;
export type ExportTable = (typeof EXPORT_TABLES)[number];

export async function exportTable(db: D1Database, table: ExportTable, includeRaw: boolean): Promise<Record<string, unknown>[]> {
  const { results } = await db.prepare(`SELECT * FROM ${table}`).all<Record<string, unknown>>();
  if (includeRaw) return results;
  return results.map((r) => {
    const { raw_json: _r, details_json: _d, content_hash: _h, ...rest } = r;
    return rest;
  });
}

export function toCsv(rows: Record<string, unknown>[]): string {
  if (!rows.length) return "";
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return "";
    const s = String(v);
    // Quote when needed, and defuse spreadsheet formulas.
    const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\r\n") + "\r\n";
}
