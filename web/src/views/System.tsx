import { useState } from "react";
import { api, IS_PREVIEW } from "../api";
import { ErrorText, FreshnessLine, Loading, SourceTag } from "../components";
import { fmtDay, fmtTime } from "../format";
import type { Settings, SystemData } from "../types";
import { useApi } from "../useApi";

const EXPORT_TABLES = ["daily_summary", "sleep_night", "hrv_day", "activity", "vo2max_day", "weight_day", "checkin", "session_log", "plan_session", "goal"];

function SettingsForm({ s, onSaved }: { s: Settings; onSaved: () => void }) {
  const [tz, setTz] = useState(s.display_tz);
  const [interval, setInterval] = useState(String(s.sync_interval_hours));
  const [hour, setHour] = useState(String(s.reconcile_hour_local));
  const [err, setErr] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    try {
      await api("/api/settings", { method: "PATCH", body: { display_tz: tz, sync_interval_hours: Number(interval), reconcile_hour_local: Number(hour) } });
      setMsg("Saved");
      onSaved();
    } catch (e2) {
      setErr(e2);
    }
  }
  return (
    <form onSubmit={save}>
      <div className="row">
        <div>
          <label className="label" htmlFor="s-tz">
            Display time zone
          </label>
          <input id="s-tz" type="text" value={tz} onChange={(e) => setTz(e.target.value)} placeholder="Asia/Taipei" />
        </div>
        <div>
          <label className="label" htmlFor="s-int">
            Sync every (hours)
          </label>
          <input id="s-int" type="number" min={1} max={24} value={interval} onChange={(e) => setInterval(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="s-hour">
            Nightly reconcile after (local hour)
          </label>
          <input id="s-hour" type="number" min={0} max={23} value={hour} onChange={(e) => setHour(e.target.value)} />
        </div>
      </div>
      <div className="btn-row" style={{ marginTop: 12 }}>
        <button className="btn quiet" type="submit">
          Save settings
        </button>
        {msg && !err ? <span className="saved">{msg}</span> : null}
        {err ? <ErrorText error={err} /> : null}
      </div>
      <p className="small muted">
        Garmin is checked by an hourly timer; a regular sync runs when {s.sync_interval_hours} h have passed. The nightly reconcile re-reads the last {s.reconcile_days} days. Backfill covers {s.backfill_days} days.
      </p>
    </form>
  );
}

export function SystemView() {
  const { data, error, loading, reload } = useApi<SystemData>("/api/system");
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [syncErr, setSyncErr] = useState<unknown>(null);
  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorText error={error} />;
  if (!data) return null;
  const tz = data.settings.display_tz;

  async function retry() {
    setSyncing(true);
    setSyncErr(null);
    setSyncMsg(null);
    try {
      const r = await api<{ status: string; garminRequests: number; inserted: number; corrected: number; reason?: string }>("/api/sync", { method: "POST" });
      setSyncMsg(`Sync ${r.status}: ${r.garminRequests} Garmin requests, ${r.inserted} new, ${r.corrected} corrected.${r.reason ? ` ${r.reason}` : ""}`);
      await reload();
    } catch (e) {
      setSyncErr(e);
    } finally {
      setSyncing(false);
    }
  }

  return (
    <>
      <h1 className="page">System</h1>
      <p className="lede">
        <FreshnessLine f={data.freshness} tz={tz} />
      </p>

      <section className="block">
        <h2 className="section">Sync status</h2>
        <p className="section-sub">Times shown in {tz}. “Latest data” is the newest day Garmin actually had a value for.</p>
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Source</th>
                <th>Last attempt</th>
                <th>Last success</th>
                <th>Latest data</th>
                <th>Backfill</th>
                <th>Problem</th>
              </tr>
            </thead>
            <tbody>
              {data.freshness.streams.map((s) => (
                <tr key={s.stream}>
                  <td>{s.label}</td>
                  <td>{fmtTime(s.last_attempt_utc, tz)}</td>
                  <td>{fmtTime(s.last_success_utc, tz)}</td>
                  <td>{s.latest_source_date ? fmtDay(s.latest_source_date) : "—"}</td>
                  <td>{s.backfill_done ? "Done" : s.backfill_cursor ? `Back to ${fmtDay(s.backfill_cursor)}` : "Not started"}</td>
                  <td className={s.last_error ? "attn small" : "small muted"}>
                    {s.last_error ? `${s.consecutive_failures}× · ${s.last_error.slice(0, 140)}` : "None"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="btn-row" style={{ marginTop: 16 }}>
          <button className="btn" type="button" onClick={retry} disabled={syncing || data.sync_running || IS_PREVIEW}>
            {syncing ? "Syncing…" : data.sync_running ? "A sync is running" : "Sync now"}
          </button>
          <span className="small muted">Limited to once every 5 minutes. Runs the same steps as the timer.</span>
        </div>
        {syncMsg ? <p className="saved">{syncMsg}</p> : null}
        {syncErr ? <ErrorText error={syncErr} /> : null}
      </section>

      <section className="block">
        <h2 className="section">Coverage</h2>
        <p className="section-sub">
          {fmtDay(data.coverage.window_start)} to {fmtDay(data.coverage.window_end)} ({data.coverage.window_days} days). {data.coverage.note}
        </p>
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Metric</th>
                <th className="n">Days with a value</th>
                <th className="n">Coverage</th>
                <th>First</th>
                <th>Latest</th>
              </tr>
            </thead>
            <tbody>
              {data.coverage.metrics.map((m) => (
                <tr key={m.key}>
                  <td>{m.label}</td>
                  <td className="n">{m.kind === "daily" ? m.days_with_data : m.kind === "count" ? `${m.count} activities` : `${m.count} day${m.count === 1 ? "" : "s"}`}</td>
                  <td className={`n ${m.percent !== null && m.percent < 50 ? "attn" : ""}`}>{m.percent === null ? "—" : `${m.percent}%`}</td>
                  <td>{m.first_date ? fmtDay(m.first_date) : "—"}</td>
                  <td>{m.last_date ? fmtDay(m.last_date) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="small muted">
          Not available from your Garmin server at all: training readiness, training load and status, and Garmin's calendar. They are not shown or estimated.
        </p>
      </section>

      <section className="block grid-2">
        <div>
          <h2 className="section">Recent runs</h2>
          <ul className="list">
            {data.runs.slice(0, 12).map((r) => (
              <li key={r.id}>
                <span className="small">
                  {fmtTime(r.started_utc, tz)} · {r.trigger}
                  {r.log?.reason ? <span className="attn"> · {r.log.reason.slice(0, 90)}</span> : null}
                </span>
                <span className={`status ${r.status === "ok" ? "done" : r.status === "skipped" ? "" : "missed"}`}>
                  {r.status} · {r.garmin_requests} req · +{r.rows_inserted}
                  {r.rows_corrected ? ` · ${r.rows_corrected} corrected` : ""}
                </span>
              </li>
            ))}
          </ul>
          {data.runs.length === 0 ? <p className="muted">No sync has run yet.</p> : null}
        </div>
        <div>
          <h2 className="section">Corrections from Garmin</h2>
          <p className="section-sub">Records Garmin changed after they were first stored.</p>
          <ul className="list">
            {data.corrections.slice(0, 12).map((c) => (
              <li key={c.id}>
                <span className="small">
                  {c.table_name} · {c.row_key}
                </span>
                <span className="status">
                  rev {c.new_revision} · {fmtTime(c.changed_utc, tz)}
                </span>
              </li>
            ))}
          </ul>
          {data.corrections.length === 0 ? <p className="muted small">None so far.</p> : null}
        </div>
      </section>

      <section className="block">
        <h2 className="section">Export</h2>
        <p className="section-sub">
          Everything stored, as JSON or one CSV per table. Empty cells mean Garmin had no value. <SourceTag source="garmin" /> <SourceTag source="you" />
        </p>
        <div className="btn-row">
          <a className="btn quiet" href="/api/export?format=json" download>
            Download all (JSON)
          </a>
          <a className="btn quiet" href="/api/export?format=json&raw=1" download>
            JSON with Garmin's raw records
          </a>
        </div>
        <p className="small" style={{ marginTop: 12 }}>
          CSV:{" "}
          {EXPORT_TABLES.map((t, i) => (
            <span key={t}>
              {i ? " · " : ""}
              <a href={`/api/export?format=csv&table=${t}`} download>
                {t}
              </a>
            </span>
          ))}
        </p>
      </section>

      <section className="block">
        <h2 className="section">Settings</h2>
        <SettingsForm s={data.settings} onSaved={reload} />
        <form method="post" action="/logout" style={{ marginTop: 24 }}>
          <button className="btn quiet" type="submit">
            Sign out
          </button>
        </form>
      </section>
    </>
  );
}
