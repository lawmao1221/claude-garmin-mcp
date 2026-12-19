import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { personalBaseline } from "../src/journal/baseline";
import { normalizeActivity, normalizeDailySummaries, normalizeSleep, activityDetails } from "../src/journal/normalize";
import { coverage, recoveryView, todayView, toCsv } from "../src/journal/queries";
import { ensureSchema } from "../src/journal/schema";
import { loadSettings, saveSettings } from "../src/journal/settings";
import { runSync } from "../src/journal/sync";
import { addDays } from "../src/journal/time";
import { FakeGarmin, noSleep } from "./fake-garmin";

const E = env as unknown as Env;
const NOW = new Date("2026-12-19T03:00:00Z"); // 11:00 in Asia/Taipei
const TODAY = "2026-12-19";
const TABLES = ["daily_summary", "sleep_night", "hrv_day", "activity", "vo2max_day", "weight_day", "data_change", "checkin", "session_log", "plan_session", "goal", "setting", "stream_state", "sync_run"];

let fake: FakeGarmin;

beforeEach(async () => {
  await ensureSchema(E.DB);
  await E.DB.batch([...TABLES.map((t) => E.DB.prepare(`DELETE FROM ${t}`)), E.DB.prepare("UPDATE sync_lock SET holder = NULL, expires_utc = '1970-01-01T00:00:00Z'")]);
  await E.OAUTH_KV.delete("garmin:bearer");
  await saveSettings(E.DB, { display_tz: "Asia/Taipei", backfill_days: 14 });
  fake = new FakeGarmin();
  for (let i = 0; i < 20; i++) fake.day(addDays(TODAY, -i), { restingHr: 50 + (i % 5), sleepS: 27000, hrv: 55 });
  fake.install();
});
afterEach(() => vi.restoreAllMocks());

const count = async (table: string) => (await E.DB.prepare(`SELECT COUNT(*) n FROM ${table}`).first<{ n: number }>())!.n;
const sync = (opts: Partial<Parameters<typeof runSync>[1]> = {}) => runSync(E, { trigger: "cron", now: NOW, sleep: noSleep, ...opts });
/** Runs hourly syncs until the 14-day backfill is complete. */
async function syncUntilBackfilled() {
  for (let i = 0; i < 6; i++) await sync({ now: new Date(NOW.getTime() + i * 3_600_000) });
  const pending = await E.DB.prepare("SELECT COUNT(*) n FROM stream_state WHERE backfill_done = 0 AND stream != '_regular'").first<{ n: number }>();
  expect(pending!.n).toBe(0);
}
const LATER = new Date(NOW.getTime() + 7 * 3_600_000);

describe("normalizers keep missing data missing", () => {
  it("turns Garmin's -1 stress into NULL and keeps real zeros", () => {
    const [row] = normalizeDailySummaries({
      data: [{ calendarDate: "2026-12-19", stress: { avgLevel: -1, uncategorizedProportion: 1 }, movement: { steps: { value: 0 } }, heartRate: {}, bodyBattery: {} }],
    });
    expect(row.values.stress_avg).toBeNull();
    expect(row.values.steps).toBe(0); // a genuine zero
    expect(row.values.resting_hr).toBeNull();
    expect(row.values.bb_charged).toBeNull(); // no Body Battery readings -> not "0 charged"
    expect(row.values.monitored_frac).toBe(0);
  });

  it("stores Garmin's empty sleep placeholder as not_recorded on the right day", () => {
    const [row] = normalizeSleep([{ id: null, calendarDate: null, sleepTimeSeconds: null, sleepNeed: { calendarDate: "2026-12-10" } }]);
    expect(row.key.calendar_date).toBe("2026-12-10");
    expect(row.values.status).toBe("not_recorded");
    expect(row.values.sleep_s).toBeNull();
    expect(row.hasData).toBe(false);
  });

  it("drops 0 m for indoor sessions but keeps run distance, converts times to UTC, scrubs names and GPS", () => {
    const indoor = normalizeActivity({ activityId: 1, activityType: { typeKey: "indoor_cardio" }, startTimeGMT: "2026-12-03 08:40:24", startTimeLocal: "2026-12-03 16:40:24", distance: 0, ownerFullName: "X", startLatitude: 1 })!;
    const run = normalizeActivity({ activityId: 2, activityType: { typeKey: "running" }, startTimeGMT: "2026-12-17 23:16:45", startTimeLocal: "2026-12-18 07:16:45", distance: 5828.8 })!;
    expect(indoor.values.distance_m).toBeNull();
    expect(run.values.distance_m).toBe(5828.8);
    expect(run.values.start_utc).toBe("2026-12-17T23:16:45.000Z");
    expect(run.values.local_date).toBe("2026-12-18");
    expect(indoor.raw).not.toContain("ownerFullName");
    expect(indoor.raw).not.toContain("Latitude");
    expect(activityDetails({ summaryDTO: { directWorkoutRpe: 30 }, metadataDTO: { userInfoDto: { fullname: "X" } } }).garmin_rpe).toBe(3);
    expect(activityDetails({ metadataDTO: { userInfoDto: { fullname: "X" } } }).details_json).not.toContain("fullname");
  });
});

describe("sync", () => {
  it("prevents duplicates: a second identical sync changes nothing", async () => {
    fake.activities.push({ id: 101, type: "running", startGmt: "2026-12-17 23:16:45", startLocal: "2026-12-18 07:16:45", distance: 5800, duration: 2100, rpe: 30 });
    await syncUntilBackfilled();
    const counts = await Promise.all(["daily_summary", "sleep_night", "hrv_day", "activity"].map(count));
    expect(counts.every((n) => n > 0)).toBe(true);

    const second = await runSync(E, { trigger: "manual", now: LATER, sleep: noSleep });
    expect(second.inserted).toBe(0);
    expect(second.corrected).toBe(0);
    expect(second.unchanged).toBeGreaterThan(0);
    expect(await Promise.all(["daily_summary", "sleep_night", "hrv_day", "activity"].map(count))).toEqual(counts);
    expect(await count("data_change")).toBe(0);

    const act = await E.DB.prepare("SELECT garmin_rpe, raw_json FROM activity WHERE activity_id = 101").first<{ garmin_rpe: number; raw_json: string }>();
    expect(act!.garmin_rpe).toBe(3);
    expect(act!.raw_json).not.toContain("Should Be Scrubbed");
  });

  it("records corrected records: changed Garmin content updates the row and logs a revision", async () => {
    await syncUntilBackfilled();
    // Garmin corrects yesterday (inside the regular window) and 5 days ago (only the nightly reconcile re-reads it).
    fake.day("2026-12-18", { restingHr: 61 });
    fake.day("2026-12-14", { restingHr: 47 });
    const regular = await runSync(E, { trigger: "manual", now: LATER, sleep: noSleep });
    expect(regular.corrected).toBe(1);
    const row = await E.DB.prepare("SELECT resting_hr, revision FROM daily_summary WHERE calendar_date = '2026-12-18'").first<{ resting_hr: number; revision: number }>();
    expect(row).toEqual({ resting_hr: 61, revision: 2 });
    const change = await E.DB.prepare("SELECT table_name, row_key, new_revision FROM data_change").first();
    expect(change).toEqual({ table_name: "daily_summary", row_key: "2026-12-18", new_revision: 2 });

    // Next night (03:00 Taipei on Dec 20 = 19:00 UTC Dec 19) the reconcile picks up the older correction.
    const nightly = await sync({ now: new Date("2026-12-19T19:30:00Z") });
    expect(nightly.log.some((l) => l.kind === "reconcile")).toBe(true);
    const old = await E.DB.prepare("SELECT resting_hr, revision FROM daily_summary WHERE calendar_date = '2026-12-14'").first();
    expect(old).toEqual({ resting_hr: 47, revision: 2 });
    expect(await count("daily_summary")).toBe(14);
  });

  it("keeps missing days as gaps, not zeros", async () => {
    fake.day("2026-12-15", { sleepS: null, hrv: null, restingHr: null, stressAvg: -1, bbMin: null, bbMax: null });
    await sync();
    const sleep = await E.DB.prepare("SELECT status, sleep_s FROM sleep_night WHERE calendar_date = '2026-12-15'").first();
    expect(sleep).toEqual({ status: "not_recorded", sleep_s: null });
    const day = await E.DB.prepare("SELECT resting_hr, stress_avg, bb_max, bb_charged FROM daily_summary WHERE calendar_date = '2026-12-15'").first();
    expect(day).toEqual({ resting_hr: null, stress_avg: null, bb_max: null, bb_charged: null });

    const settings = await loadSettings(E.DB);
    const rec = await recoveryView(E.DB, settings, 14, NOW);
    const d15 = rec.series.find((s) => s.date === "2026-12-15")!;
    expect(d15.sleep_h).toBeNull();
    expect(d15.sleep_status).toBe("not_recorded");
    expect(d15.hrv).toBeNull();
    expect(d15.resting_hr).toBeNull();
    const cov = await coverage(E.DB, settings, NOW);
    expect(cov.metrics.find((m) => m.key === "sleep")!.days_with_data).toBe(13);
  });

  it("backfills in resumable chunks and finishes", async () => {
    // A tight budget: recent data first, backfill waits for the next run.
    const r1 = await sync({ budget: 7 });
    expect(r1.log.filter((l) => l.kind === "backfill").length).toBeLessThan(6);
    const s1 = await E.DB.prepare("SELECT backfill_done FROM stream_state WHERE stream = 'daily'").first<{ backfill_done: number }>();
    expect(s1?.backfill_done ?? 0).toBe(0);
    for (let i = 1; i <= 6; i++) await sync({ now: new Date(NOW.getTime() + i * 3_600_000) });
    const states = await E.DB.prepare("SELECT stream, backfill_done, backfill_cursor FROM stream_state WHERE stream NOT LIKE '\\_%' ESCAPE '\\'").all<{ stream: string; backfill_done: number; backfill_cursor: string }>();
    expect(states.results.length).toBe(6);
    for (const s of states.results) {
      expect(s.backfill_done, s.stream).toBe(1);
      expect(s.backfill_cursor <= addDays(TODAY, -13)).toBe(true);
    }
    expect(await count("daily_summary")).toBe(14); // 14-day window, no duplicates from overlapping chunks
  });

  it("retries a 429 a bounded number of times, then stops calling Garmin until the next run", async () => {
    fake.rateLimitNext = 100;
    const res = await sync();
    expect(res.status).toBe("error");
    expect(res.reason).toMatch(/429/);
    expect(fake.calls.length).toBe(3); // 3 attempts, then stop the whole run
    const st = await E.DB.prepare("SELECT consecutive_failures, last_error FROM stream_state WHERE stream = 'daily'").first<{ consecutive_failures: number; last_error: string }>();
    expect(st!.consecutive_failures).toBe(1);
    fake.rateLimitNext = 0;
    const next = await sync({ now: new Date(NOW.getTime() + 2 * 3_600_000) });
    expect(next.status).toBe("ok");
  });

  it("isolates a failing endpoint: other streams still sync and the error is recorded", async () => {
    fake.failPath = "/hrv-service";
    const res = await sync();
    expect(res.status).toBe("partial");
    expect(await count("daily_summary")).toBeGreaterThan(0);
    expect(await count("hrv_day")).toBe(0);
    const st = await E.DB.prepare("SELECT last_error FROM stream_state WHERE stream = 'hrv'").first<{ last_error: string }>();
    expect(st!.last_error).toMatch(/500/);
  });

  it("catches up after missed runs", async () => {
    await E.DB.prepare(
      "INSERT INTO stream_state (stream, last_success_through, backfill_done, last_reconcile_date) VALUES ('daily', ?, 1, ?)",
    )
      .bind(addDays(TODAY, -5), TODAY)
      .run();
    await sync();
    const days = await E.DB.prepare("SELECT calendar_date FROM daily_summary ORDER BY calendar_date").all<{ calendar_date: string }>();
    expect(days.results.map((d) => d.calendar_date)).toEqual(Array.from({ length: 7 }, (_, i) => addDays(TODAY, -6 + i)));
  });

  it("skips the regular sync until the interval has passed, and never runs two syncs at once", async () => {
    await syncUntilBackfilled(); // last run at NOW + 5 h
    const callsBefore = fake.calls.length;
    await sync({ now: new Date(NOW.getTime() + 5.5 * 3_600_000) }); // 30 min later
    expect(fake.calls.length - callsBefore).toBe(0);
    await sync({ now: new Date(NOW.getTime() + 7 * 3_600_000) }); // 2 h later
    expect(fake.calls.length - callsBefore).toBeGreaterThan(0);

    await E.DB.prepare("UPDATE sync_lock SET holder = 'other', expires_utc = ?").bind(new Date(Date.now() + 60_000).toISOString()).run();
    const skipped = await runSync(E, { trigger: "manual", sleep: noSleep });
    expect(skipped.status).toBe("skipped");
  });

  it("today view separates Garmin values from calculated baselines and reports freshness", async () => {
    fake.day(TODAY, { windowMs: 3 * 3_600_000, restingHr: 79 }); // partial day: low wear
    await sync();
    const settings = await loadSettings(E.DB);
    const t = await todayView(E.DB, settings, NOW);
    expect(t.today).toBe(TODAY);
    expect(t.recovery.resting_hr.source).toBe("garmin");
    expect(t.recovery.resting_hr.date).toBe(addDays(TODAY, -1)); // today's partial value is skipped
    expect(t.recovery.resting_hr.baseline.source).toBe("calculated");
    expect(t.recovery.resting_hr.baseline.status).toBe("insufficient"); // only 13 earlier days
    expect(t.freshness.stale).toBe(false);
    expect(t.freshness.last_success_utc).toBe(NOW.toISOString());
  });
});

describe("platform limits", () => {
  it("a 90-day first sync stays under the Free plan's 50 subrequests per run", async () => {
    await saveSettings(E.DB, { backfill_days: 90 });
    for (let i = 0; i < 90; i++) fake.day(addDays(TODAY, -i), { restingHr: 52 });
    const db = E.DB;
    let d1Calls = 0;
    const counted = new Proxy(db, {
      get(target, prop) {
        const v = Reflect.get(target, prop);
        if (prop === "batch") return (...a: unknown[]) => (d1Calls++, (v as Function).apply(target, a));
        if (prop === "prepare")
          return (sql: string) => {
            const stmt = target.prepare(sql);
            const wrap = (s: D1PreparedStatement): D1PreparedStatement =>
              new Proxy(s, {
                get(t, p) {
                  const f = Reflect.get(t, p);
                  if (p === "bind") return (...b: unknown[]) => wrap((f as Function).apply(t, b));
                  if (p === "run" || p === "all" || p === "first" || p === "raw") return (...b: unknown[]) => (d1Calls++, (f as Function).apply(t, b));
                  return typeof f === "function" ? f.bind(t) : f;
                },
              });
            return wrap(stmt);
          };
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    let runs = 0;
    for (; runs < 12; runs++) {
      d1Calls = 0;
      const before = fake.calls.length;
      const res = await runSync({ ...E, DB: counted } as Env, { trigger: "cron", now: new Date(NOW.getTime() + runs * 3_600_000), sleep: noSleep });
      const garmin = fake.calls.length - before + 2; // + token KV read/write
      expect(garmin + d1Calls, `run ${runs}`).toBeLessThanOrEqual(50);
      expect(res.status).not.toBe("error");
      const pending = await db.prepare("SELECT COUNT(*) n FROM stream_state WHERE backfill_done = 0 AND stream != '_regular'").first<{ n: number }>();
      if (pending!.n === 0) break;
    }
    expect(runs).toBeLessThan(8); // the whole 90 days in a few hourly runs
    expect(await count("daily_summary")).toBe(90);
  });
});

describe("baseline and export", () => {
  it("needs 14 days, then gives median and middle-half range", () => {
    const pts = Array.from({ length: 28 }, (_, i) => ({ date: addDays("2026-12-01", i), value: 50 + (i % 7) }));
    const b = personalBaseline(pts, "2026-12-29");
    expect(b).toMatchObject({ status: "ok", n: 28, median: 53, p25: 51, p75: 55 });
    expect(personalBaseline(pts.slice(0, 13), "2026-12-14").status).toBe("insufficient");
  });

  it("CSV quotes and defuses spreadsheet formulas", () => {
    expect(toCsv([{ a: "=1+1", b: 'say "hi"', c: null, d: -3 }])).toBe(`a,b,c,d\r\n'=1+1,"say ""hi""",,-3\r\n`);
  });
});
