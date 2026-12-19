// Scheduled collection from the Garmin Personal API into D1.
//
// One hourly timer drives three jobs, each only when it is due:
//   1. Regular sync (every `sync_interval_hours`): from the last successful day (minus one, for
//      late data) through today. After missed runs this window simply grows (capped at 28 days),
//      so the next run catches up.
//   2. Nightly reconcile (once per local day after `reconcile_hour_local`): the last
//      `reconcile_days` days again, to pick up delayed or corrected records.
//   3. Backfill: one chunk per stream per run, walking back to `backfill_days`. Progress is saved
//      after every chunk, so it resumes where it stopped.
// A request budget keeps each run inside the Free plan's 50-subrequest limit. A 429 from Garmin
// stops the run; the next run continues.

import type { Env } from "../env";
import { BudgetExhausted, garminGet, GarminError, RequestBudget, type GetOptions } from "../garmin";
import { chunkRange } from "../ranges";
import {
  activityDetails,
  activitySets,
  normalizeActivity,
  normalizeDailySummaries,
  normalizeHrv,
  normalizeSleep,
  normalizeVo2max,
  normalizeWeight,
  type Row,
} from "./normalize";
import { loadSettings } from "./settings";
import { upsertRows, type UpsertResult } from "./store";
import { addDays, daysBetween, localDate, localHour, nowIso } from "./time";

export type StreamKey = "daily" | "sleep" | "hrv" | "activities" | "vo2max" | "weight";

interface Stream {
  key: StreamKey;
  label: string;
  chunkDays: number;
  fetch(env: Env, start: string, end: string, opts: GetOptions): Promise<Row[]>;
}

const ACTIVITY_PAGE = 50;
const ACTIVITY_MAX_PAGES = 5;

export const STREAMS: Stream[] = [
  {
    key: "daily",
    label: "Daily summary (resting HR, stress, Body Battery, steps)",
    chunkDays: 14,
    fetch: async (env, startDate, endDate, o) =>
      normalizeDailySummaries(await garminGet(env, "/usersummary-service/v2/dailysummaries", { startDate, endDate }, o)),
  },
  {
    key: "sleep",
    label: "Sleep",
    chunkDays: 28,
    fetch: async (env, startDate, endDate, o) =>
      normalizeSleep(await garminGet(env, "/sleep-service/sleep/dailySleepSummariesByDate", { startDate, endDate }, o)),
  },
  {
    key: "hrv",
    label: "HRV",
    chunkDays: 28,
    fetch: async (env, s, e, o) => normalizeHrv(await garminGet(env, `/hrv-service/hrv/daily/${s}/${e}`, {}, o)),
  },
  {
    key: "activities",
    label: "Activities",
    chunkDays: 28,
    fetch: async (env, startDate, endDate, o) => {
      const rows: Row[] = [];
      for (let page = 0; page < ACTIVITY_MAX_PAGES; page++) {
        const items = await garminGet(
          env,
          "/activitylist-service/activities/search/activities",
          { startDate, endDate, start: page * ACTIVITY_PAGE, limit: ACTIVITY_PAGE },
          o,
        );
        const list = Array.isArray(items) ? items : [];
        for (const it of list) {
          const row = normalizeActivity(it);
          if (row) rows.push(row);
        }
        if (list.length < ACTIVITY_PAGE) return rows;
      }
      throw new GarminError(500, `More than ${ACTIVITY_PAGE * ACTIVITY_MAX_PAGES} activities in ${startDate}..${endDate}; use a shorter chunk.`);
    },
  },
  {
    key: "vo2max",
    label: "VO2max",
    chunkDays: 28,
    fetch: async (env, s, e, o) => normalizeVo2max(await garminGet(env, `/metrics-service/metrics/maxmet/daily/${s}/${e}`, {}, o)),
  },
  {
    key: "weight",
    label: "Weight",
    chunkDays: 28,
    fetch: async (env, s, e, o) => normalizeWeight(await garminGet(env, `/weight-service/weight/range/${s}/${e}`, {}, o)),
  },
];

export interface StreamState {
  stream: StreamKey;
  last_attempt_utc: string | null;
  last_success_utc: string | null;
  last_success_through: string | null;
  latest_source_date: string | null;
  last_error: string | null;
  last_error_utc: string | null;
  consecutive_failures: number;
  backfill_cursor: string | null;
  backfill_done: number;
  last_reconcile_date: string | null;
}

type TaskKind = "recent" | "reconcile" | "backfill";
interface Task {
  stream: Stream;
  kind: TaskKind;
  start: string;
  end: string;
}

export interface RunLogEntry {
  stream: StreamKey;
  kind: TaskKind | "details";
  start?: string;
  end?: string;
  ok: boolean;
  inserted?: number;
  corrected?: number;
  unchanged?: number;
  error?: string;
}

export interface SyncSummary {
  runId: number | null;
  status: "ok" | "partial" | "error" | "skipped";
  reason?: string;
  garminRequests: number;
  inserted: number;
  corrected: number;
  unchanged: number;
  log: RunLogEntry[];
}

export interface SyncOptions {
  trigger: "cron" | "manual";
  now?: Date;
  /**
   * Garmin requests allowed in this run. The Free plan allows 50 subrequests per run, and D1 and
   * KV calls count too (about 2 per chunk plus ~10 fixed), so 12 Garmin requests keeps a margin.
   */
  budget?: number;
  /** Activities whose details (RPE, sets) are fetched per run. */
  detailsPerRun?: number;
  sleep?: (ms: number) => Promise<void>;
}

const LOCK_MS = 10 * 60_000;
const MAX_CATCH_UP_DAYS = 28;
const LAST_REGULAR_KEY = "_regular";

async function acquireLock(db: D1Database, holder: string, now: Date): Promise<boolean> {
  const res = await db
    .prepare("UPDATE sync_lock SET holder = ?, expires_utc = ? WHERE id = 1 AND (holder IS NULL OR expires_utc < ?)")
    .bind(holder, new Date(now.getTime() + LOCK_MS).toISOString(), now.toISOString())
    .run();
  return res.meta.changes === 1;
}

async function releaseLock(db: D1Database, holder: string): Promise<void> {
  await db.prepare("UPDATE sync_lock SET holder = NULL, expires_utc = ? WHERE id = 1 AND holder = ?").bind(nowIso(), holder).run();
}

export async function loadStreamStates(db: D1Database): Promise<Map<string, StreamState>> {
  const { results } = await db.prepare("SELECT * FROM stream_state").all<StreamState>();
  return new Map(results.map((r) => [r.stream, r]));
}

function blankState(stream: StreamKey): StreamState {
  return {
    stream,
    last_attempt_utc: null,
    last_success_utc: null,
    last_success_through: null,
    latest_source_date: null,
    last_error: null,
    last_error_utc: null,
    consecutive_failures: 0,
    backfill_cursor: null,
    backfill_done: 0,
    last_reconcile_date: null,
  };
}

const maxDate = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b);

export async function runSync(env: Env, opts: SyncOptions): Promise<SyncSummary> {
  const db = env.DB;
  const now = opts.now ?? new Date();
  const nowStr = now.toISOString();
  const summary: SyncSummary = { runId: null, status: "ok", garminRequests: 0, inserted: 0, corrected: 0, unchanged: 0, log: [] };

  const holder = crypto.randomUUID();
  if (!(await acquireLock(db, holder, now))) {
    await db
      .prepare("INSERT INTO sync_run (trigger, started_utc, finished_utc, status, log_json) VALUES (?, ?, ?, 'skipped', ?)")
      .bind(opts.trigger, nowStr, nowStr, JSON.stringify({ reason: "another sync is running" }))
      .run();
    return { ...summary, status: "skipped", reason: "Another sync is already running." };
  }

  try {
    const settings = await loadSettings(db);
    const tz = settings.display_tz;
    const today = localDate(tz, now);
    const states = await loadStreamStates(db);
    const regular = states.get(LAST_REGULAR_KEY);
    const hoursSinceRegular = regular?.last_attempt_utc ? (now.getTime() - Date.parse(regular.last_attempt_utc)) / 3_600_000 : Infinity;
    // A few minutes of slack so an hourly timer doesn't drift past a 2-hour interval.
    const regularDue = opts.trigger === "manual" || hoursSinceRegular >= settings.sync_interval_hours - 0.1;
    const reconcileWindow = localHour(tz, now) >= settings.reconcile_hour_local;

    const oldestBackfillDay = addDays(today, -(settings.backfill_days - 1));
    const tasks: Task[] = [];
    const backfills: Task[] = [];
    for (const stream of STREAMS) {
      const st = states.get(stream.key) ?? blankState(stream.key);
      const reconcileDue = reconcileWindow && st.last_reconcile_date !== today;
      if (reconcileDue || regularDue) {
        let start = st.last_success_through ? addDays(st.last_success_through, -1) : addDays(today, -1);
        if (daysBetween(start, today) > MAX_CATCH_UP_DAYS) start = addDays(today, -MAX_CATCH_UP_DAYS);
        if (reconcileDue) {
          const r = addDays(today, -(settings.reconcile_days - 1));
          if (r < start) start = r;
        }
        tasks.push({ stream, kind: reconcileDue ? "reconcile" : "recent", start, end: today });
      }
      if (!st.backfill_done) {
        const cursor = st.backfill_cursor ?? addDays(today, -1);
        if (cursor > oldestBackfillDay) {
          const end = addDays(cursor, -1);
          const start = maxDate(oldestBackfillDay, addDays(end, -(stream.chunkDays - 1)))!;
          backfills.push({ stream, kind: "backfill", start, end });
        }
      }
    }

    const run = await db
      .prepare("INSERT INTO sync_run (trigger, started_utc, status) VALUES (?, ?, 'running') RETURNING id")
      .bind(opts.trigger, nowStr)
      .first<{ id: number }>();
    summary.runId = run?.id ?? null;

    const budget = new RequestBudget(opts.budget ?? 12);
    const getOpts: GetOptions = { budget, attempts: 3, sleep: opts.sleep };
    const touched = new Map<StreamKey, StreamState>();
    const stateOf = (k: StreamKey) => {
      if (!touched.has(k)) touched.set(k, { ...(states.get(k) ?? blankState(k)) });
      return touched.get(k)!;
    };
    let stopAll: string | null = null;
    const failedStreams = new Set<StreamKey>();

    const add = (r: UpsertResult) => {
      summary.inserted += r.inserted;
      summary.corrected += r.corrected;
      summary.unchanged += r.unchanged;
    };

    const runTask = async (task: Task) => {
      const st = stateOf(task.stream.key);
      st.last_attempt_utc = nowStr;
      const totals = { inserted: 0, corrected: 0, unchanged: 0 };
      try {
        for (const [s, e] of chunkRange(task.start, task.end, task.stream.chunkDays)) {
          const rows = await task.stream.fetch(env, s, e, getOpts);
          const res = await upsertRows(db, rows, nowStr);
          add(res);
          totals.inserted += res.inserted;
          totals.corrected += res.corrected;
          totals.unchanged += res.unchanged;
          for (const r of rows) if (r.hasData) st.latest_source_date = maxDate(st.latest_source_date, r.date);
          if (task.kind === "backfill") {
            st.backfill_cursor = s;
          } else {
            st.last_success_through = maxDate(st.last_success_through, e);
          }
        }
        if (task.kind === "reconcile") st.last_reconcile_date = today;
        if (task.kind === "backfill" && st.backfill_cursor && st.backfill_cursor <= oldestBackfillDay) st.backfill_done = 1;
        st.last_success_utc = nowStr;
        st.consecutive_failures = 0;
        st.last_error = null;
        summary.log.push({ stream: task.stream.key, kind: task.kind, start: task.start, end: task.end, ok: true, ...totals });
      } catch (err) {
        if (err instanceof BudgetExhausted) {
          stopAll = err.message;
          summary.log.push({ stream: task.stream.key, kind: task.kind, start: task.start, end: task.end, ok: false, error: err.message, ...totals });
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        st.last_error = message.slice(0, 500);
        st.last_error_utc = nowStr;
        st.consecutive_failures += 1;
        failedStreams.add(task.stream.key);
        summary.log.push({ stream: task.stream.key, kind: task.kind, start: task.start, end: task.end, ok: false, error: message.slice(0, 300), ...totals });
        if (err instanceof GarminError && (err.status === 429 || err.status === 401 || err.status === 403)) {
          // Rate-limited or the key is bad: don't keep calling Garmin this run.
          stopAll = message;
        }
      }
    };

    for (const t of tasks) {
      if (stopAll) break;
      await runTask(t);
    }
    // Backfill: keep taking one chunk per stream, round after round, while the budget lasts.
    let round = backfills;
    while (round.length && !stopAll && budget.left >= 2) {
      const next: Task[] = [];
      for (const t of round) {
        if (stopAll || failedStreams.has(t.stream.key) || budget.left < 2) break;
        await runTask(t);
        const st = stateOf(t.stream.key);
        if (!st.backfill_done && st.backfill_cursor === t.start && t.start > oldestBackfillDay) {
          const end = addDays(t.start, -1);
          next.push({ ...t, end, start: maxDate(oldestBackfillDay, addDays(end, -(t.stream.chunkDays - 1)))! });
        }
      }
      round = next;
    }

    // Details for new or changed activities: the watch's RPE/feel prompt and strength sets.
    if (!stopAll && budget.left > 0) {
      const limit = Math.min(opts.detailsPerRun ?? 8, budget.left);
      const { results } = await db
        .prepare("SELECT activity_id, type_key FROM activity WHERE details_fetched_utc IS NULL ORDER BY start_utc DESC LIMIT ?")
        .bind(limit)
        .all<{ activity_id: number; type_key: string }>();
      const writes: D1PreparedStatement[] = [];
      for (const a of results) {
        try {
          const details = activityDetails(await garminGet(env, `/activity-service/activity/${a.activity_id}`, {}, getOpts));
          let sets: string | null = null;
          if (a.type_key === "strength_training" && budget.left > 0) {
            sets = activitySets(await garminGet(env, `/activity-service/activity/${a.activity_id}/workouts`, {}, getOpts));
          }
          writes.push(
            db
              .prepare("UPDATE activity SET garmin_rpe = ?, garmin_feel = ?, details_json = ?, sets_json = ?, details_fetched_utc = ? WHERE activity_id = ?")
              .bind(details.garmin_rpe, details.garmin_feel, details.details_json, sets, nowStr, a.activity_id),
          );
        } catch (err) {
          if (err instanceof BudgetExhausted) break;
          summary.log.push({ stream: "activities", kind: "details", ok: false, error: `activity ${a.activity_id}: ${(err as Error).message}`.slice(0, 300) });
          if (err instanceof GarminError && err.status === 429) break;
        }
      }
      if (writes.length) await db.batch(writes);
      if (results.length) summary.log.push({ stream: "activities", kind: "details", ok: true, inserted: writes.length });
    }

    if (regularDue) stateOf(LAST_REGULAR_KEY as StreamKey).last_attempt_utc = nowStr;
    summary.garminRequests = budget.used;
    const failures = summary.log.filter((l) => !l.ok).length;
    summary.status = failures === 0 ? "ok" : failures < summary.log.length ? "partial" : "error";
    if (stopAll && failures === 0) summary.status = "partial";
    if (stopAll) summary.reason = stopAll;

    const writes: D1PreparedStatement[] = [...touched.values()].map((s) =>
      db
        .prepare(
          `INSERT INTO stream_state (stream, last_attempt_utc, last_success_utc, last_success_through, latest_source_date, last_error, last_error_utc,
             consecutive_failures, backfill_cursor, backfill_done, last_reconcile_date)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(stream) DO UPDATE SET last_attempt_utc = excluded.last_attempt_utc, last_success_utc = excluded.last_success_utc,
             last_success_through = excluded.last_success_through, latest_source_date = excluded.latest_source_date,
             last_error = excluded.last_error, last_error_utc = excluded.last_error_utc, consecutive_failures = excluded.consecutive_failures,
             backfill_cursor = excluded.backfill_cursor, backfill_done = excluded.backfill_done, last_reconcile_date = excluded.last_reconcile_date`,
        )
        .bind(
          s.stream,
          s.last_attempt_utc,
          s.last_success_utc,
          s.last_success_through,
          s.latest_source_date,
          s.last_error,
          s.last_error_utc,
          s.consecutive_failures,
          s.backfill_cursor,
          s.backfill_done,
          s.last_reconcile_date,
        ),
    );
    writes.push(
      db
        .prepare(
          "UPDATE sync_run SET finished_utc = ?, status = ?, garmin_requests = ?, rows_inserted = ?, rows_corrected = ?, rows_unchanged = ?, log_json = ? WHERE id = ?",
        )
        .bind(
          new Date().toISOString(),
          summary.status,
          summary.garminRequests,
          summary.inserted,
          summary.corrected,
          summary.unchanged,
          JSON.stringify({ reason: summary.reason ?? null, log: summary.log }),
          summary.runId,
        ),
    );
    await db.batch(writes);
    return summary;
  } catch (err) {
    // Something outside a single stream failed (e.g. D1). Record it so the System view shows it.
    const message = err instanceof Error ? err.message : String(err);
    if (summary.runId !== null) {
      await db
        .prepare("UPDATE sync_run SET finished_utc = ?, status = 'error', log_json = ? WHERE id = ?")
        .bind(new Date().toISOString(), JSON.stringify({ reason: message, log: summary.log }), summary.runId)
        .run()
        .catch(() => {});
    }
    return { ...summary, status: "error", reason: message };
  } finally {
    await releaseLock(db, holder).catch(() => {});
  }
}
