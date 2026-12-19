import { useEffect, useState } from "react";
import { api } from "../api";
import { BaselineLine, Empty, ErrorText, FreshnessLine, Loading, Scale, SourceTag } from "../components";
import { ago, CATEGORY_COLOR, CATEGORY_LABEL, fmtDay, fmtDuration, fmtHours, fmtKm, fmtLongDay, fmtTime } from "../format";
import type { Activity, Checkin, TodayData } from "../types";
import { useApi } from "../useApi";

function Metric({ label, value, unit, date, today, children, empty }: { label: string; value: string | null; unit?: string; date: string | null; today: string; children?: React.ReactNode; empty: string }) {
  const old = date !== null && ago(date, today) !== "today" && ago(date, today) !== "yesterday";
  return (
    <div className="metric">
      <div className="metric-label">
        <span>{label}</span>
        <SourceTag source="garmin" />
      </div>
      {value === null ? (
        <div className="metric-value empty" aria-label={`${label}: no data`}>
          —
        </div>
      ) : (
        <div className="metric-value">
          {value}
          {unit ? <small>{unit}</small> : null}
        </div>
      )}
      {value === null ? (
        <div className="metric-meta muted">{empty}</div>
      ) : (
        <div className={`metric-meta ${old ? "attn" : ""}`}>
          {old ? "Last recorded " : ""}
          {fmtDay(date)}
          {old ? ` (${ago(date, today)})` : ""}
        </div>
      )}
      {children}
    </div>
  );
}

function CheckinForm({ today, initial, onSaved }: { today: string; initial: Checkin | null; onSaved: () => void }) {
  const [fatigue, setFatigue] = useState<number | null>(initial?.fatigue ?? null);
  const [soreness, setSoreness] = useState<number | null>(initial?.soreness ?? null);
  const [pain, setPain] = useState<number | null>(initial?.pain ?? null);
  const [where, setWhere] = useState(initial?.pain_location ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(initial ? `Saved ${fmtDay(initial.local_date)}` : null);
  const [err, setErr] = useState<unknown>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setErr(null);
    try {
      await api("/api/checkin", { method: "PUT", body: { local_date: today, fatigue, soreness, pain, pain_location: where || null, notes: notes || null } });
      setMsg("Saved");
      onSaved();
    } catch (e2) {
      setErr(e2);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} aria-label="Daily check-in">
      <Scale label="Fatigue" min={1} max={5} value={fatigue} onChange={setFatigue} low="1 fresh" high="5 exhausted" />
      <Scale label="Muscle soreness" min={0} max={10} value={soreness} onChange={setSoreness} low="0 none" high="10 worst" />
      <Scale label="Pain (e.g. your shin)" min={0} max={10} value={pain} onChange={setPain} low="0 none" high="10 worst" />
      {pain !== null && pain > 0 ? (
        <fieldset>
          <label className="label" htmlFor="pain-where">
            Where?
          </label>
          <input id="pain-where" type="text" maxLength={120} value={where} onChange={(e) => setWhere(e.target.value)} placeholder="e.g. left shin, inner edge" />
        </fieldset>
      ) : null}
      <fieldset>
        <label className="label" htmlFor="notes">
          Notes (optional)
        </label>
        <textarea id="notes" maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </fieldset>
      <div className="btn-row">
        <button className="btn" type="submit" disabled={saving}>
          {saving ? "Saving…" : "Save check-in"}
        </button>
        {msg && !err ? <span className="saved">{msg}</span> : null}
        {err ? <ErrorText error={err} /> : null}
      </div>
    </form>
  );
}

function RateSession({ a, onSaved }: { a: Activity; onSaved: () => void }) {
  const [rpe, setRpe] = useState<number | null>(a.your_log?.rpe ?? null);
  const [busy, setBusy] = useState(false);
  async function set(v: number | null) {
    setRpe(v);
    setBusy(true);
    try {
      await api("/api/sessions", { method: "POST", body: { activity_id: a.activity_id, rpe: v } });
      onSaved();
    } finally {
      setBusy(false);
    }
  }
  return (
    <div aria-busy={busy}>
      <Scale label={`Session RPE: ${a.name ?? CATEGORY_LABEL[a.category]}`} min={1} max={10} value={rpe} onChange={set} low="1 very easy" high="10 maximal" />
      {a.garmin_rpe !== null ? (
        <p className="small muted">
          Your watch recorded RPE {a.garmin_rpe} for this session <SourceTag source="garmin" />
        </p>
      ) : null}
    </div>
  );
}

export function LogSession({ today, onSaved }: { today: string; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState("strength");
  const [minutes, setMinutes] = useState("");
  const [rpe, setRpe] = useState<number | null>(null);
  const [notes, setNotes] = useState("");
  const [date, setDate] = useState(today);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setDate(today), [today]);
  if (!open)
    return (
      <button className="btn quiet" type="button" onClick={() => setOpen(true)}>
        Log a session the watch didn't record
      </button>
    );
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api("/api/sessions", { method: "POST", body: { local_date: date, category, duration_min: Number(minutes), rpe, notes: notes || null } });
      setOpen(false);
      setMinutes("");
      setNotes("");
      setRpe(null);
      onSaved();
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={save} aria-label="Log an unrecorded session">
      <div className="row">
        <div>
          <label className="label" htmlFor="ls-date">
            Day
          </label>
          <input id="ls-date" type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="ls-cat">
            Type
          </label>
          <select id="ls-cat" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="strength">Strength</option>
            <option value="hyrox">HYROX</option>
            <option value="run">Running</option>
            <option value="other">Other</option>
          </select>
        </div>
        <div>
          <label className="label" htmlFor="ls-min">
            Minutes
          </label>
          <input id="ls-min" type="number" min={1} max={600} required value={minutes} onChange={(e) => setMinutes(e.target.value)} />
        </div>
      </div>
      <div style={{ marginTop: 14 }}>
        <Scale label="Session RPE" min={1} max={10} value={rpe} onChange={setRpe} low="1 very easy" high="10 maximal" />
      </div>
      <fieldset>
        <label className="label" htmlFor="ls-notes">
          What you did (optional)
        </label>
        <textarea id="ls-notes" maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. squat 4×6 @ 62.5 kg" />
      </fieldset>
      <div className="btn-row">
        <button className="btn" type="submit" disabled={busy}>
          {busy ? "Saving…" : "Save session"}
        </button>
        <button className="btn quiet" type="button" onClick={() => setOpen(false)}>
          Cancel
        </button>
        {err ? <ErrorText error={err} /> : null}
      </div>
    </form>
  );
}

export function TodayView() {
  const { data, error, loading, reload } = useApi<TodayData>("/api/today");
  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorText error={error} />;
  if (!data) return null;
  const r = data.recovery;
  const t = data.today;
  const sleepHours = (s: number) => fmtHours(s * 1);

  return (
    <>
      <h1 className="page">{fmtLongDay(t)}</h1>
      <p className="lede">
        <FreshnessLine f={data.freshness} tz={data.time_zone} />
      </p>
      {data.freshness.stale ? (
        <p className="attn-box">
          Garmin data may be out of date. {data.freshness.stale_rule} Check <a href="#/system">System</a> for errors.
        </p>
      ) : null}

      <section className="block" aria-labelledby="plan-h">
        <h2 className="section" id="plan-h">
          Planned today
        </h2>
        <p className="section-sub">From your training plan.</p>
        {data.planned.length === 0 ? (
          <Empty title="Nothing planned for today.">Plans come from the plan you imported. If today is a rest day, that's the plan working.</Empty>
        ) : (
          <ul className="list">
            {data.planned.map((p) => {
              const done = data.completed.some((a) => a.category === p.category) || data.logged.some((l) => l.category === p.category);
              return (
                <li key={p.id}>
                  <span>
                    {p.category !== "rest" ? <span className="cat-dot" style={{ background: CATEGORY_COLOR[p.category] }} aria-hidden="true" /> : null}
                    <span className="muted small">{p.slot === "any" ? "" : p.slot.toUpperCase() + " · "}</span>
                    {p.title}
                    {p.target_min ? <span className="muted"> · {p.target_min} min</span> : null}
                  </span>
                  <span className={`status ${done ? "done" : ""}`}>{p.category === "rest" ? "Rest" : done ? "✓ Done" : "Not yet"}</span>
                </li>
              );
            })}
          </ul>
        )}
        {data.completed.length ? (
          <>
            <h3 className="label" style={{ marginTop: 18 }}>
              Recorded today <SourceTag source="garmin" />
            </h3>
            <ul className="list">
              {data.completed.map((a) => (
                <li key={a.activity_id}>
                  <span>
                    <span className="cat-dot" style={{ background: CATEGORY_COLOR[a.category] }} aria-hidden="true" />
                    {a.name ?? CATEGORY_LABEL[a.category]}
                  </span>
                  <span className="num small">
                    {fmtDuration(a.duration_s)}
                    {a.distance_m ? ` · ${fmtKm(a.distance_m)}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </section>

      <section className="block" aria-labelledby="rec-h">
        <h2 className="section" id="rec-h">
          Recovery
        </h2>
        <p className="section-sub">Latest Garmin values, compared with your own baseline. No readiness score is calculated.</p>
        <div className="metrics">
          <Metric label="Resting heart rate" value={r.resting_hr.value === null ? null : String(r.resting_hr.value)} unit="bpm" date={r.resting_hr.date} today={t} empty="No reliable reading yet.">
            <BaselineLine b={r.resting_hr.baseline} unit="bpm" />
          </Metric>
          <Metric label="Overnight HRV" value={r.hrv.value === null ? null : String(r.hrv.value)} unit="ms" date={r.hrv.date} today={t} empty="No HRV recorded. Wear the watch overnight.">
            <BaselineLine b={r.hrv.baseline} unit="ms" />
            {r.hrv.garmin_range ? (
              <div className="metric-meta">
                Garmin's balanced range {r.hrv.garmin_range.low}–{r.hrv.garmin_range.high} ms <SourceTag source="garmin" />
              </div>
            ) : r.hrv.garmin_status === "NONE" ? (
              <div className="metric-meta muted">Garmin hasn't set your HRV baseline yet.</div>
            ) : null}
          </Metric>
          <Metric label="Sleep" value={r.sleep.value === null ? null : sleepHours(r.sleep.value)} unit="h" date={r.sleep.date} today={t} empty="No sleep recorded.">
            {r.sleep.score !== null ? <div className="metric-meta">Garmin sleep score {r.sleep.score}</div> : null}
            <BaselineLine b={r.sleep.baseline} unit="h" format={(s) => fmtHours(s)} />
          </Metric>
          <Metric label="Body Battery" value={r.body_battery.max === null ? null : String(r.body_battery.max)} unit="peak" date={r.body_battery.date} today={t} empty="No Body Battery data.">
            {r.body_battery.min !== null ? <div className="metric-meta">Low {r.body_battery.min}{r.body_battery.latest !== null ? `, latest ${r.body_battery.latest}` : ""}</div> : null}
            {r.stress.avg !== null ? (
              <div className="metric-meta">
                Avg stress {r.stress.avg} ({fmtDay(r.stress.date)})
              </div>
            ) : null}
          </Metric>
        </div>
        <p className="small muted" style={{ marginTop: 12 }}>
          {r.resting_hr.note}
        </p>
      </section>

      <section className="block grid-2" aria-label="Check-in">
        <div>
          <h2 className="section">Check-in</h2>
          <p className="section-sub">
            Takes ten seconds. Saved for {fmtDay(t)}
            {data.checkin ? `, last updated ${fmtTime(data.checkin.updated_utc, data.time_zone)}` : ""}.
          </p>
          <CheckinForm key={data.checkin?.updated_utc ?? "new"} today={t} initial={data.checkin} onSaved={reload} />
        </div>
        <div>
          <h2 className="section">Sessions</h2>
          <p className="section-sub">Rate today's sessions, or add one the watch missed.</p>
          {data.completed.map((a) => (
            <RateSession key={a.activity_id} a={{ ...a, your_log: data.logged.find((l) => l.activity_id === a.activity_id) ?? null }} onSaved={reload} />
          ))}
          {data.logged
            .filter((l) => l.activity_id === null)
            .map((l) => (
              <p key={l.id} className="small">
                <span className="cat-dot" style={{ background: CATEGORY_COLOR[l.category ?? "other"] }} aria-hidden="true" />
                {CATEGORY_LABEL[l.category ?? "other"]} · {l.duration_min} min{l.rpe ? ` · RPE ${l.rpe}` : ""} <SourceTag source="you" />
              </p>
            ))}
          <LogSession today={t} onSaved={reload} />
        </div>
      </section>
    </>
  );
}
