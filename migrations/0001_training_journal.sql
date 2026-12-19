-- Training Journal: storage for scheduled Garmin collection, check-ins, plans and goals.
-- Conventions:
--   * All *_utc columns are ISO-8601 UTC strings ending in "Z".
--   * calendar_date / local_date are the YYYY-MM-DD day Garmin assigns (your device's local day).
--   * NULL means "not available from Garmin". It is never used for a genuine zero, and 0 is
--     never stored to mean "missing".
--   * content_hash lets the sync skip unchanged rows and count corrections. revision goes up by
--     one each time Garmin returns different content for the same key.

-- One row per day from /usersummary-service/v2/dailysummaries.
CREATE TABLE IF NOT EXISTS daily_summary (
  calendar_date        TEXT PRIMARY KEY,
  window_start_utc     TEXT,
  window_end_utc       TEXT,
  window_ms            INTEGER,     -- length of the day Garmin has covered so far (86400000 = full day)
  monitored_frac       REAL,        -- 1 - Garmin's "uncategorized" stress share: a rough wear estimate
  resting_hr           INTEGER,
  min_hr               INTEGER,
  max_hr               INTEGER,
  steps                INTEGER,
  kcal_active          INTEGER,
  kcal_total           INTEGER,
  intensity_moderate   INTEGER,
  intensity_vigorous   INTEGER,
  stress_avg           INTEGER,     -- Garmin returns -1 for "no data"; stored as NULL
  stress_max           INTEGER,
  bb_min               INTEGER,
  bb_max               INTEGER,
  bb_charged           INTEGER,
  bb_drained           INTEGER,
  bb_latest            INTEGER,
  resp_avg             REAL,
  includes_activity    INTEGER,
  raw_json             TEXT NOT NULL,
  content_hash         TEXT NOT NULL,
  revision             INTEGER NOT NULL DEFAULT 1,
  first_seen_utc       TEXT NOT NULL,
  updated_utc          TEXT NOT NULL
);

-- One row per wake-up day from /sleep-service/sleep/dailySleepSummariesByDate.
-- Garmin returns a placeholder (all nulls) for nights without sleep data; those are stored with
-- status = 'not_recorded' so a gap is a known gap, not an unknown one.
CREATE TABLE IF NOT EXISTS sleep_night (
  calendar_date        TEXT PRIMARY KEY,
  status               TEXT NOT NULL CHECK (status IN ('recorded','not_recorded')),
  sleep_start_utc      TEXT,
  sleep_end_utc        TEXT,
  sleep_s              INTEGER,
  deep_s               INTEGER,
  light_s              INTEGER,
  rem_s                INTEGER,
  awake_s              INTEGER,
  nap_s                INTEGER,
  score                INTEGER,
  score_qualifier      TEXT,
  avg_hr               INTEGER,
  avg_resp             REAL,
  avg_sleep_stress     REAL,
  raw_json             TEXT NOT NULL,
  content_hash         TEXT NOT NULL,
  revision             INTEGER NOT NULL DEFAULT 1,
  first_seen_utc       TEXT NOT NULL,
  updated_utc          TEXT NOT NULL
);

-- One row per day from /hrv-service/hrv/daily/{start}/{end}.
CREATE TABLE IF NOT EXISTS hrv_day (
  calendar_date        TEXT PRIMARY KEY,
  status               TEXT NOT NULL CHECK (status IN ('recorded','not_recorded')),
  last_night_avg       INTEGER,
  last_night_5min_high INTEGER,
  weekly_avg           INTEGER,
  garmin_status        TEXT,        -- Garmin's own label, e.g. NONE, BALANCED, UNBALANCED, LOW
  garmin_feedback      TEXT,
  garmin_baseline_low  INTEGER,     -- Garmin's balanced range, when Garmin has set one
  garmin_baseline_high INTEGER,
  raw_json             TEXT NOT NULL,
  content_hash         TEXT NOT NULL,
  revision             INTEGER NOT NULL DEFAULT 1,
  first_seen_utc       TEXT NOT NULL,
  updated_utc          TEXT NOT NULL
);

-- One row per activity, keyed by Garmin's activityId.
CREATE TABLE IF NOT EXISTS activity (
  activity_id          INTEGER PRIMARY KEY,
  name                 TEXT,
  type_key             TEXT NOT NULL,
  parent_type_id       INTEGER,
  start_utc            TEXT NOT NULL,
  start_local          TEXT,
  local_date           TEXT NOT NULL,
  duration_s           REAL,
  moving_s             REAL,
  elapsed_s            REAL,
  distance_m           REAL,        -- NULL for activities where Garmin reports 0 but distance doesn't apply
  avg_hr               INTEGER,
  max_hr               INTEGER,
  calories             INTEGER,
  aerobic_te           REAL,
  anaerobic_te         REAL,
  te_label             TEXT,
  vo2max               REAL,
  avg_cadence          REAL,
  elevation_gain_m     REAL,
  avg_power_w          REAL,
  hr_zone_s_json       TEXT,        -- [z1..z5] seconds
  garmin_rpe           REAL,        -- from the watch's post-workout prompt (0-10), when answered
  garmin_feel          INTEGER,     -- 0, 25, 50, 75, 100 = very weak .. very strong
  sets_json            TEXT,        -- strength sets from /activity/{id}/workouts, when present
  details_fetched_utc  TEXT,
  raw_json             TEXT NOT NULL,
  details_json         TEXT,
  content_hash         TEXT NOT NULL,
  revision             INTEGER NOT NULL DEFAULT 1,
  first_seen_utc       TEXT NOT NULL,
  updated_utc          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS activity_local_date ON activity(local_date);

CREATE TABLE IF NOT EXISTS vo2max_day (
  calendar_date        TEXT NOT NULL,
  sport                TEXT NOT NULL,
  value_precise        REAL,
  value                INTEGER,
  raw_json             TEXT NOT NULL,
  content_hash         TEXT NOT NULL,
  revision             INTEGER NOT NULL DEFAULT 1,
  first_seen_utc       TEXT NOT NULL,
  updated_utc          TEXT NOT NULL,
  PRIMARY KEY (calendar_date, sport)
);

CREATE TABLE IF NOT EXISTS weight_day (
  calendar_date        TEXT PRIMARY KEY,
  measured_utc         TEXT,
  weight_kg            REAL,
  body_fat_pct         REAL,
  entries              INTEGER,
  raw_json             TEXT NOT NULL,
  content_hash         TEXT NOT NULL,
  revision             INTEGER NOT NULL DEFAULT 1,
  first_seen_utc       TEXT NOT NULL,
  updated_utc          TEXT NOT NULL
);

-- Log of corrections: Garmin returned different content for a row we already had.
CREATE TABLE IF NOT EXISTS data_change (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  table_name           TEXT NOT NULL,
  row_key              TEXT NOT NULL,
  changed_utc          TEXT NOT NULL,
  new_revision         INTEGER NOT NULL
);

-- What you enter yourself.
CREATE TABLE IF NOT EXISTS checkin (
  local_date           TEXT PRIMARY KEY,
  fatigue              INTEGER CHECK (fatigue BETWEEN 1 AND 5),
  soreness             INTEGER CHECK (soreness BETWEEN 0 AND 10),
  pain                 INTEGER CHECK (pain BETWEEN 0 AND 10),
  pain_location        TEXT,
  notes                TEXT,
  created_utc          TEXT NOT NULL,
  updated_utc          TEXT NOT NULL
);

-- Session RPE for a recorded activity, or a session the watch didn't record.
CREATE TABLE IF NOT EXISTS session_log (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  local_date           TEXT NOT NULL,
  activity_id          INTEGER UNIQUE,   -- set when this rates a Garmin activity
  category             TEXT CHECK (category IN ('run','strength','hyrox','other')),
  duration_min         REAL,
  rpe                  INTEGER CHECK (rpe BETWEEN 1 AND 10),
  notes                TEXT,
  created_utc          TEXT NOT NULL,
  updated_utc          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS session_log_date ON session_log(local_date);

CREATE TABLE IF NOT EXISTS plan_session (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  local_date           TEXT NOT NULL,
  slot                 TEXT NOT NULL DEFAULT 'any' CHECK (slot IN ('am','pm','any')),
  category             TEXT NOT NULL CHECK (category IN ('run','strength','hyrox','other','rest')),
  title                TEXT NOT NULL,
  target_min           REAL,
  notes                TEXT,
  source               TEXT NOT NULL DEFAULT 'manual',
  UNIQUE (local_date, slot, title)
);

CREATE TABLE IF NOT EXISTS goal (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  kind                 TEXT NOT NULL CHECK (kind IN ('race','performance','body','other')),
  title                TEXT NOT NULL,
  target               TEXT,
  current              TEXT,
  target_date          TEXT,        -- YYYY-MM-DD, NULL until a race is booked
  notes                TEXT,
  sort_order           INTEGER NOT NULL DEFAULT 0,
  updated_utc          TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS setting (
  key                  TEXT PRIMARY KEY,
  value_json           TEXT NOT NULL,
  updated_utc          TEXT NOT NULL
);

-- Per-stream sync bookkeeping.
CREATE TABLE IF NOT EXISTS stream_state (
  stream               TEXT PRIMARY KEY,
  last_attempt_utc     TEXT,
  last_success_utc     TEXT,
  last_success_through TEXT,        -- newest calendar day covered by a successful fetch
  latest_source_date   TEXT,        -- newest day that actually had data
  last_error           TEXT,
  last_error_utc       TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  backfill_cursor      TEXT,        -- oldest day fetched so far by the backfill
  backfill_done        INTEGER NOT NULL DEFAULT 0,
  last_reconcile_date  TEXT         -- local date of the last nightly 7-day reconcile
);

CREATE TABLE IF NOT EXISTS sync_run (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  trigger              TEXT NOT NULL,   -- cron | manual
  started_utc          TEXT NOT NULL,
  finished_utc         TEXT,
  status               TEXT NOT NULL,   -- running | ok | partial | error | skipped
  garmin_requests      INTEGER NOT NULL DEFAULT 0,
  rows_inserted        INTEGER NOT NULL DEFAULT 0,
  rows_corrected       INTEGER NOT NULL DEFAULT 0,
  rows_unchanged       INTEGER NOT NULL DEFAULT 0,
  log_json             TEXT
);

-- Single-row lock so a manual retry and the timer never run at the same time.
CREATE TABLE IF NOT EXISTS sync_lock (
  id                   INTEGER PRIMARY KEY CHECK (id = 1),
  holder               TEXT,
  expires_utc          TEXT NOT NULL
);
INSERT OR IGNORE INTO sync_lock (id, holder, expires_utc) VALUES (1, NULL, '1970-01-01T00:00:00Z');
