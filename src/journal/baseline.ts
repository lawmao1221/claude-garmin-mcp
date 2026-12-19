// Personal baselines: calculated by this dashboard from your own Garmin history.
// They are not Garmin's numbers, and the API labels them source: "calculated".
//
// Method: take the previous `windowDays` days (not including the day being compared), drop days
// with no value, and require at least `minDays` values. The baseline is the median, and the
// "usual range" is the middle half of those days (25th to 75th percentile). Fewer days than
// minDays means "insufficient", and no range is shown.

import { addDays } from "./time";

export interface Point {
  date: string;
  value: number | null;
}

export interface Baseline {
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

export const BASELINE_METHOD =
  "Median of your previous 28 days with data (today excluded); usual range = 25th to 75th percentile. Needs at least 14 days.";

/** Linear-interpolated percentile of sorted values (same as spreadsheet PERCENTILE.INC). */
export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return NaN;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export function personalBaseline(series: Point[], asOf: string, windowDays = 28, minDays = 14): Baseline {
  const windowStart = addDays(asOf, -windowDays);
  const windowEnd = addDays(asOf, -1);
  const values = series
    .filter((p) => p.date >= windowStart && p.date <= windowEnd && p.value !== null && Number.isFinite(p.value))
    .map((p) => p.value as number)
    .sort((a, b) => a - b);
  const base = { method: BASELINE_METHOD, window_start: windowStart, window_end: windowEnd, window_days: windowDays, min_days: minDays, n: values.length };
  if (values.length < minDays) return { ...base, status: "insufficient", median: null, p25: null, p75: null };
  return {
    ...base,
    status: "ok",
    median: round1(percentile(values, 0.5)),
    p25: round1(percentile(values, 0.25)),
    p75: round1(percentile(values, 0.75)),
  };
}

/** Where a value sits against a baseline. Calculated, not a Garmin label. */
export function compare(value: number | null, b: Baseline): "below" | "within" | "above" | null {
  if (value === null || b.status !== "ok" || b.p25 === null || b.p75 === null) return null;
  if (value < b.p25) return "below";
  if (value > b.p75) return "above";
  return "within";
}
