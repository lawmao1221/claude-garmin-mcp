// Turns Garmin Personal API responses into database rows.
// Rule: a value Garmin didn't provide becomes NULL. Nothing here invents or fills in a metric.

import { scrub } from "../mcp";
import { garminGmtToIso, msToIso } from "./time";

export type SqlValue = string | number | null;
export type TableName = "daily_summary" | "sleep_night" | "hrv_day" | "activity" | "vo2max_day" | "weight_day";

export interface Row {
  table: TableName;
  /** Primary-key columns. */
  key: Record<string, string | number>;
  /** Every other column we extract. */
  values: Record<string, SqlValue>;
  /** Garmin's own record for this row, scrubbed of names and GPS. */
  raw: string;
  /** Day this row is about, for coverage and "latest data" tracking. */
  date: string;
  /** False for placeholder rows Garmin returns for days without data. */
  hasData: boolean;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const int = (v: unknown): number | null => {
  const n = num(v);
  return n === null ? null : Math.round(n);
};
/** Garmin uses negative numbers (-1, -2) for "no reading" in stress and similar fields. */
const nonNeg = (v: unknown): number | null => {
  const n = int(v);
  return n === null || n < 0 ? null : n;
};
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const isDateStr = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v);
const raw = (v: unknown) => JSON.stringify(scrub(v));

/** Daily summaries: {data:[...]} from Garmin, or a bare array. */
export function normalizeDailySummaries(json: unknown): Row[] {
  const items = Array.isArray(json) ? json : arr(obj(json).data);
  const rows: Row[] = [];
  for (const it of items.map(obj)) {
    const date = it.calendarDate;
    if (!isDateStr(date)) continue;
    const chron = obj(it.wellnessChronology);
    const hr = obj(it.heartRate);
    const steps = obj(obj(it.movement).steps);
    const cal = obj(it.calories);
    const im = obj(it.intensityMinutes);
    const stress = obj(it.stress);
    const bb = obj(it.bodyBattery);
    const resp = obj(it.respiration);
    const uncategorized = num(stress.uncategorizedProportion);
    const bbMin = nonNeg(bb.minValue);
    const bbMax = nonNeg(bb.maxValue);
    const bbKnown = bbMin !== null || bbMax !== null;
    const values: Record<string, SqlValue> = {
      window_start_utc: garminGmtToIso(chron.startTimestampGmt),
      window_end_utc: garminGmtToIso(chron.endTimestampGmt),
      window_ms: int(chron.totalDurationInMillis),
      monitored_frac: uncategorized === null ? null : Math.max(0, Math.min(1, 1 - uncategorized)),
      resting_hr: nonNeg(hr.restingValue) || null,
      min_hr: nonNeg(hr.minValue) || null,
      max_hr: nonNeg(hr.maxValue) || null,
      steps: nonNeg(steps.value),
      kcal_active: nonNeg(cal.burnedActive),
      kcal_total: nonNeg(cal.burnedTotal),
      intensity_moderate: nonNeg(im.moderate),
      intensity_vigorous: nonNeg(im.vigorous),
      stress_avg: nonNeg(stress.avgLevel),
      stress_max: nonNeg(stress.maxLevel),
      bb_min: bbMin,
      bb_max: bbMax,
      // Charged/drained of 0 are real only when Garmin also has Body Battery readings that day.
      bb_charged: bbKnown ? nonNeg(bb.chargedValue) : null,
      bb_drained: bbKnown ? nonNeg(bb.drainedValue) : null,
      bb_latest: nonNeg(bb.latestValue),
      resp_avg: num(resp.avgValue),
      includes_activity: it.includesActivityData === true ? 1 : it.includesActivityData === false ? 0 : null,
    };
    const hasData = values.resting_hr !== null || values.steps !== null || bbKnown || values.stress_avg !== null;
    rows.push({ table: "daily_summary", key: { calendar_date: date.slice(0, 10) }, values, raw: raw(it), date: date.slice(0, 10), hasData });
  }
  return rows;
}

/** Sleep summaries. Missing nights come back with calendarDate null; their day is in sleepNeed. */
export function normalizeSleep(json: unknown): Row[] {
  const rows: Row[] = [];
  for (const it of arr(json).map(obj)) {
    const date = isDateStr(it.calendarDate) ? it.calendarDate : obj(it.sleepNeed).calendarDate;
    if (!isDateStr(date)) continue;
    const sleepS = nonNeg(it.sleepTimeSeconds);
    const overall = obj(obj(it.sleepScores).overall);
    const recorded = sleepS !== null && sleepS > 0;
    rows.push({
      table: "sleep_night",
      key: { calendar_date: date.slice(0, 10) },
      values: {
        status: recorded ? "recorded" : "not_recorded",
        sleep_start_utc: msToIso(it.sleepStartTimestampGMT),
        sleep_end_utc: msToIso(it.sleepEndTimestampGMT),
        sleep_s: recorded ? sleepS : null,
        deep_s: recorded ? nonNeg(it.deepSleepSeconds) : null,
        light_s: recorded ? nonNeg(it.lightSleepSeconds) : null,
        rem_s: recorded ? nonNeg(it.remSleepSeconds) : null,
        awake_s: recorded ? nonNeg(it.awakeSleepSeconds) : null,
        nap_s: nonNeg(it.napTimeSeconds),
        score: recorded ? nonNeg(overall.value) : null,
        score_qualifier: recorded ? str(overall.qualifierKey) : null,
        avg_hr: nonNeg(it.avgHeartRate),
        avg_resp: num(it.averageRespirationValue),
        avg_sleep_stress: num(it.avgSleepStress),
      },
      raw: raw(it),
      date: date.slice(0, 10),
      hasData: recorded,
    });
  }
  return rows;
}

/** HRV summaries: {hrvSummaries:[...]}. */
export function normalizeHrv(json: unknown): Row[] {
  const rows: Row[] = [];
  for (const it of arr(obj(json).hrvSummaries).map(obj)) {
    if (!isDateStr(it.calendarDate)) continue;
    const date = it.calendarDate.slice(0, 10);
    const lastNight = nonNeg(it.lastNightAvg);
    const baseline = obj(it.baseline);
    rows.push({
      table: "hrv_day",
      key: { calendar_date: date },
      values: {
        status: lastNight !== null ? "recorded" : "not_recorded",
        last_night_avg: lastNight,
        last_night_5min_high: nonNeg(it.lastNight5MinHigh),
        weekly_avg: nonNeg(it.weeklyAvg),
        garmin_status: str(it.status),
        garmin_feedback: str(it.feedbackPhrase),
        garmin_baseline_low: nonNeg(baseline.balancedLow),
        garmin_baseline_high: nonNeg(baseline.balancedUpper),
      },
      raw: raw(it),
      date,
      hasData: lastNight !== null,
    });
  }
  return rows;
}

const DISTANCE_SPORTS = /running|walking|hiking|cycling|biking|swim|rowing|ski|elliptical/;

/** One item from activitylist-service search. */
export function normalizeActivity(item: unknown): Row | null {
  const it = obj(item);
  const id = num(it.activityId);
  const type = obj(it.activityType);
  const typeKey = str(type.typeKey) ?? "unknown";
  const startUtc = garminGmtToIso(it.startTimeGMT);
  const startLocal = str(it.startTimeLocal);
  if (id === null || !startUtc || !startLocal) return null;
  const distance = num(it.distance);
  const zones = [1, 2, 3, 4, 5].map((z) => num(it[`hrTimeInZone_${z}`]));
  const localDay = startLocal.slice(0, 10);
  return {
    table: "activity",
    key: { activity_id: id },
    values: {
      name: str(it.activityName),
      type_key: typeKey,
      parent_type_id: int(type.parentTypeId),
      start_utc: startUtc,
      start_local: startLocal.replace(" ", "T"),
      local_date: localDay,
      duration_s: num(it.duration),
      moving_s: num(it.movingDuration) || null,
      elapsed_s: num(it.elapsedDuration),
      // Garmin reports 0 m for indoor sessions where distance doesn't apply. That isn't a measured 0.
      distance_m: distance === 0 && !DISTANCE_SPORTS.test(typeKey) ? null : distance,
      avg_hr: nonNeg(it.averageHR),
      max_hr: nonNeg(it.maxHR),
      calories: nonNeg(it.calories),
      aerobic_te: num(it.aerobicTrainingEffect),
      anaerobic_te: num(it.anaerobicTrainingEffect),
      te_label: str(it.trainingEffectLabel),
      vo2max: num(it.vO2MaxValue),
      avg_cadence: num(it.averageRunningCadenceInStepsPerMinute),
      elevation_gain_m: num(it.elevationGain),
      avg_power_w: num(it.avgPower),
      hr_zone_s_json: zones.some((z) => z !== null) ? JSON.stringify(zones) : null,
      // A new or changed activity gets its details (RPE, sets) fetched again.
      details_fetched_utc: null,
    },
    raw: raw(it),
    date: localDay,
    hasData: true,
  };
}

/** Extra fields from /activity-service/activity/{id}: the watch's RPE and "feel" prompts. */
export function activityDetails(json: unknown): { garmin_rpe: number | null; garmin_feel: number | null; details_json: string } {
  const it = obj(json);
  const summary = obj(it.summaryDTO);
  const rpe = num(summary.directWorkoutRpe);
  return {
    // Garmin stores RPE as 10-100; the watch shows it as 1-10.
    garmin_rpe: rpe === null ? null : rpe / 10,
    garmin_feel: int(summary.directWorkoutFeel),
    details_json: raw({ summaryDTO: it.summaryDTO, splitSummaries: it.splitSummaries, lapCount: obj(it.metadataDTO).lapCount }),
  };
}

/** /activity/{id}/workouts returns [] for activities without logged sets. */
export function activitySets(json: unknown): string | null {
  const items = arr(json);
  return items.length ? raw(items) : null;
}

export function normalizeVo2max(json: unknown): Row[] {
  const rows: Row[] = [];
  for (const it of arr(json).map(obj)) {
    for (const [sport, part] of [["running", obj(it.generic)], ["cycling", obj(it.cycling)]] as const) {
      if (!isDateStr(part.calendarDate)) continue;
      const precise = num(part.vo2MaxPreciseValue);
      const value = int(part.vo2MaxValue);
      if (precise === null && value === null) continue;
      const date = part.calendarDate.slice(0, 10);
      rows.push({
        table: "vo2max_day",
        key: { calendar_date: date, sport },
        values: { value_precise: precise, value },
        raw: raw(part),
        date,
        hasData: true,
      });
    }
  }
  return rows;
}

export function normalizeWeight(json: unknown): Row[] {
  const rows: Row[] = [];
  for (const day of arr(obj(json).dailyWeightSummaries).map(obj)) {
    if (!isDateStr(day.summaryDate)) continue;
    const latest = obj(day.latestWeight);
    const grams = num(latest.weight);
    if (grams === null) continue;
    const date = day.summaryDate.slice(0, 10);
    rows.push({
      table: "weight_day",
      key: { calendar_date: date },
      values: {
        measured_utc: msToIso(latest.timestampGMT ?? latest.date),
        weight_kg: Math.round(grams / 10) / 100,
        body_fat_pct: num(latest.bodyFat),
        entries: int(day.numOfWeightEntries),
      },
      raw: raw(day),
      date,
      hasData: true,
    });
  }
  return rows;
}
