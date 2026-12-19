import { useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "../api";
import { ChartOrTable, Empty, ErrorText, Loading, SourceTag } from "../components";
import { CATEGORY_COLOR, CATEGORY_LABEL, fmtDay, fmtDuration, fmtKm, fmtNum, fmtPace, fmtShortDay, feelLabel } from "../format";
import type { Activity, ActivityDetail, Category, TrainingData } from "../types";
import { useApi } from "../useApi";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type TipProps = { active?: boolean; payload?: ReadonlyArray<any>; label?: unknown };

const CATS: Category[] = ["run", "strength", "hyrox", "other"];

function WeekTooltip({ active, payload, label, unit }: TipProps & { unit: string }) {
  if (!active || !payload?.length) return null;
  const rows = payload.filter((p) => Number(p.value) > 0);
  return (
    <div className="tt">
      <div className="tt-title">Week of {fmtShortDay(String(label))}</div>
      {(rows.length ? rows : payload).map((p) => (
        <div className="tt-row" key={String(p.dataKey)}>
          <span>
            {payload.length > 1 ? <span className="cat-dot" style={{ background: String(p.color) }} aria-hidden="true" /> : null}
            {p.name}
          </span>
          <span className="num">
            {fmtNum(Number(p.value), unit === "km" ? 1 : 0)} {unit}
          </span>
        </div>
      ))}
    </div>
  );
}

const axisProps = { tickLine: false, axisLine: false, tickMargin: 8 } as const;

function WeeklyCharts({ data }: { data: TrainingData }) {
  const weeks = data.weeks.map((w) => ({ ...w, label: w.week_start, ...Object.fromEntries(CATS.map((c) => [c, w.minutes_by_category[c]])) }));
  const any = data.weeks.some((w) => w.total_minutes > 0);
  if (!any) return <Empty title="No training recorded in this period yet.">Activities appear here after the first sync from Garmin.</Empty>;
  const lastFull = data.weeks.filter((w) => !w.in_progress).at(-1);
  return (
    <div className="grid-2">
      <div className="chart">
        <div className="chart-head">
          <h3 className="label">Running distance per week (km)</h3>
          <SourceTag source="calculated" title="Sum of Garmin run distances per Monday-to-Sunday week." />
        </div>
        {lastFull ? (
          <p className="small muted" style={{ margin: "0 0 8px" }}>
            Last full week: <span className="num">{fmtNum(lastFull.run_km, 1)} km</span>
          </p>
        ) : null}
        <ChartOrTable
          label="Running distance per week"
          chart={
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={weeks} margin={{ top: 8, right: 18, left: 0, bottom: 0 }} barCategoryGap="28%">
                <CartesianGrid vertical={false} stroke="var(--rule)" />
                <XAxis dataKey="label" tickFormatter={(d) => fmtShortDay(d)} {...axisProps} interval="preserveStartEnd" minTickGap={24} />
                <YAxis {...axisProps} allowDecimals={false} width={44} />
                <Tooltip cursor={{ fill: "var(--olive-wash)", opacity: 0.6 }} content={(p) => <WeekTooltip {...p} unit="km" />} />
                <Bar dataKey="run_km" name="Running" fill="var(--series-run)" radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          }
          table={
            <table className="data">
              <thead>
                <tr>
                  <th>Week of</th>
                  <th className="n">Run km</th>
                </tr>
              </thead>
              <tbody>
                {data.weeks.map((w) => (
                  <tr key={w.week_start}>
                    <td>{fmtDay(w.week_start)}{w.in_progress ? " (this week)" : ""}</td>
                    <td className="n">{fmtNum(w.run_km, 1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          }
        />
      </div>
      <div className="chart">
        <div className="chart-head">
          <h3 className="label">Training time per week (minutes)</h3>
          <SourceTag source="calculated" title="Garmin activity durations plus sessions you logged, grouped by category." />
        </div>
        <ul className="legend" aria-label="Categories">
          {CATS.map((c) => (
            <li key={c}>
              <span className="swatch" style={{ background: CATEGORY_COLOR[c] }} aria-hidden="true" />
              {CATEGORY_LABEL[c]}
            </li>
          ))}
        </ul>
        <ChartOrTable
          label="Training time per week"
          chart={
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={weeks} margin={{ top: 8, right: 18, left: 0, bottom: 0 }} barCategoryGap="28%">
                <CartesianGrid vertical={false} stroke="var(--rule)" />
                <XAxis dataKey="label" tickFormatter={(d) => fmtShortDay(d)} {...axisProps} interval="preserveStartEnd" minTickGap={24} />
                <YAxis {...axisProps} allowDecimals={false} width={44} />
                <Tooltip cursor={{ fill: "var(--olive-wash)", opacity: 0.6 }} content={(p) => <WeekTooltip {...p} unit="min" />} />
                {CATS.map((c) => (
                  <Bar key={c} dataKey={c} name={CATEGORY_LABEL[c]} stackId="t" fill={CATEGORY_COLOR[c]} stroke="var(--surface)" strokeWidth={2} maxBarSize={28} isAnimationActive={false} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          }
          table={
            <table className="data">
              <thead>
                <tr>
                  <th>Week of</th>
                  {CATS.map((c) => (
                    <th key={c} className="n">
                      {CATEGORY_LABEL[c]}
                    </th>
                  ))}
                  <th className="n">Total</th>
                </tr>
              </thead>
              <tbody>
                {data.weeks.map((w) => (
                  <tr key={w.week_start}>
                    <td>{fmtDay(w.week_start)}</td>
                    {CATS.map((c) => (
                      <td key={c} className="n">
                        {w.minutes_by_category[c]}
                      </td>
                    ))}
                    <td className="n">{w.total_minutes}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          }
        />
      </div>
    </div>
  );
}

function Distribution({ data }: { data: TrainingData }) {
  const recent = data.weeks.slice(-4);
  const totals = Object.fromEntries(CATS.map((c) => [c, recent.reduce((s, w) => s + w.minutes_by_category[c], 0)])) as Record<Category, number>;
  const sessions = Object.fromEntries(CATS.map((c) => [c, recent.reduce((s, w) => s + w.sessions_by_category[c], 0)])) as Record<Category, number>;
  const all = CATS.reduce((s, c) => s + totals[c], 0);
  if (!all) return <Empty title="No sessions in the last 4 weeks." />;
  return (
    <div>
      <div className="dist" role="img" aria-label={CATS.map((c) => `${CATEGORY_LABEL[c]} ${Math.round((totals[c] / all) * 100)}%`).join(", ")}>
        {CATS.filter((c) => totals[c] > 0).map((c) => (
          <div key={c} style={{ flex: totals[c], background: CATEGORY_COLOR[c] }} title={`${CATEGORY_LABEL[c]}: ${totals[c]} min`} />
        ))}
      </div>
      <table className="data">
        <thead>
          <tr>
            <th>Category</th>
            <th className="n">Sessions</th>
            <th className="n">Minutes</th>
            <th className="n">Share</th>
          </tr>
        </thead>
        <tbody>
          {CATS.map((c) => (
            <tr key={c}>
              <td>
                <span className="cat-dot" style={{ background: CATEGORY_COLOR[c] }} aria-hidden="true" />
                {CATEGORY_LABEL[c]}
              </td>
              <td className="n">{sessions[c]}</td>
              <td className="n">{totals[c]}</td>
              <td className="n">{Math.round((totals[c] / all) * 100)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PlanVsDone({ data }: { data: TrainingData }) {
  const days = data.plan.filter((p) => p.local_date >= addWeeks(data.today, -1) && p.local_date <= addWeeks(data.today, 1));
  if (!data.plan.length) return <Empty title="No plan imported.">Once a plan is loaded, each planned session is matched with what Garmin recorded or you logged.</Empty>;
  const past = data.plan.filter((p) => p.status === "completed" || p.status === "missed");
  const done = past.filter((p) => p.status === "completed").length;
  return (
    <div>
      {past.length ? (
        <p className="small">
          <span className="num">{done}</span> of <span className="num">{past.length}</span> planned sessions completed so far <SourceTag source="calculated" title={data.plan_rule} />
        </p>
      ) : null}
      <ul className="list">
        {days.map((p) => (
          <li key={p.id}>
            <span>
              <span className="cat-dot" style={{ background: CATEGORY_COLOR[p.category] ?? "var(--series-other)" }} aria-hidden="true" />
              <span className="muted small">{fmtDay(p.local_date)} · </span>
              {p.title}
            </span>
            <span className={`status ${p.status === "completed" ? "done" : p.status === "missed" ? "missed" : ""}`}>
              {p.status === "completed" ? "✓ Done" : p.status === "missed" ? "Not recorded" : p.status === "today" ? "Today" : "Upcoming"}
            </span>
          </li>
        ))}
      </ul>
      <p className="small muted">{data.plan_rule}</p>
    </div>
  );
}
const addWeeks = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 7 * 86_400_000).toISOString().slice(0, 10);

function Zones({ zones }: { zones: (number | null)[] }) {
  const total = zones.reduce<number>((s, z) => s + (z ?? 0), 0);
  if (!total) return null;
  return (
    <div>
      <div className="label">Time in heart-rate zones</div>
      <table className="data">
        <tbody>
          {zones.map((z, i) => (
            <tr key={i}>
              <td>Zone {i + 1}</td>
              <td className="n">{fmtDuration(z ?? 0)}</td>
              <td className="n">{Math.round(((z ?? 0) / total) * 100)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function WorkoutRow({ a }: { a: Activity }) {
  const [detail, setDetail] = useState<ActivityDetail | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const pace = a.category === "run" ? fmtPace(a.distance_m, a.moving_s ?? a.duration_s) : null;
  return (
    <details
      className="workout"
      onToggle={(e) => {
        if ((e.target as HTMLDetailsElement).open && !detail) api<ActivityDetail>(`/api/activities/${a.activity_id}`).then(setDetail, setErr);
      }}
    >
      <summary>
        <span className="w-title">
          <span className="chev" aria-hidden="true">
            ›
          </span>
          <span className="cat-dot" style={{ background: CATEGORY_COLOR[a.category] }} aria-hidden="true" />
          {a.name ?? a.type_key}
        </span>
        <span className="w-stats">
          {a.distance_m ? `${fmtKm(a.distance_m)} · ` : ""}
          {fmtDuration(a.duration_s)}
        </span>
        <span className="w-meta">
          {fmtDay(a.local_date)} · {CATEGORY_LABEL[a.category]}
          {a.avg_hr ? ` · avg ${a.avg_hr} bpm` : ""}
          {pace ? ` · ${pace}` : ""}
          {a.your_log?.rpe ? ` · your RPE ${a.your_log.rpe}` : a.garmin_rpe !== null ? ` · watch RPE ${a.garmin_rpe}` : ""}
        </span>
      </summary>
      <div className="w-body">
        <div>
          <div className="label">
            Garmin summary <SourceTag source="garmin" />
          </div>
          <dl className="kv">
            <dt>Activity type</dt>
            <dd>{a.type_key}</dd>
            <dt>Duration</dt>
            <dd>{fmtDuration(a.duration_s)}</dd>
            {a.moving_s ? (
              <>
                <dt>Moving time</dt>
                <dd>{fmtDuration(a.moving_s)}</dd>
              </>
            ) : null}
            {a.distance_m !== null ? (
              <>
                <dt>Distance</dt>
                <dd>{fmtKm(a.distance_m)}</dd>
              </>
            ) : null}
            <dt>Heart rate</dt>
            <dd>{a.avg_hr ? `${a.avg_hr} avg / ${a.max_hr ?? "—"} max bpm` : "—"}</dd>
            {a.avg_cadence ? (
              <>
                <dt>Cadence</dt>
                <dd>{Math.round(a.avg_cadence)} spm</dd>
              </>
            ) : null}
            {a.elevation_gain_m !== null ? (
              <>
                <dt>Elevation gain</dt>
                <dd>{fmtNum(a.elevation_gain_m)} m</dd>
              </>
            ) : null}
            <dt>Training effect</dt>
            <dd>
              {a.aerobic_te !== null ? `${a.aerobic_te.toFixed(1)} aerobic` : "—"}
              {a.anaerobic_te !== null ? `, ${a.anaerobic_te.toFixed(1)} anaerobic` : ""}
            </dd>
            <dt>Calories</dt>
            <dd>{fmtNum(a.calories)}</dd>
            {a.garmin_rpe !== null ? (
              <>
                <dt>Watch RPE / feel</dt>
                <dd>
                  {a.garmin_rpe}
                  {feelLabel(a.garmin_feel) ? ` · ${feelLabel(a.garmin_feel)}` : ""}
                </dd>
              </>
            ) : null}
            {a.revision > 1 ? (
              <>
                <dt>Corrections</dt>
                <dd>Garmin updated this record {a.revision - 1}×</dd>
              </>
            ) : null}
          </dl>
        </div>
        <div>
          {a.hr_zone_s ? <Zones zones={a.hr_zone_s} /> : null}
          {err ? <ErrorText error={err} /> : null}
          {detail?.sets ? (
            <p className="small">
              Strength sets are logged for this session ({Array.isArray(detail.sets) ? detail.sets.length : 0} entries). <SourceTag source="garmin" />
            </p>
          ) : detail && a.category === "strength" ? (
            <p className="small muted">No sets were logged on the watch for this session.</p>
          ) : null}
          {a.your_log ? (
            <p className="small">
              Your log: {a.your_log.rpe ? `RPE ${a.your_log.rpe}` : ""} {a.your_log.notes ?? ""} <SourceTag source="you" />
            </p>
          ) : null}
        </div>
      </div>
    </details>
  );
}

export function TrainingView() {
  const [weeks, setWeeks] = useState(12);
  const { data, error, loading } = useApi<TrainingData>(`/api/training?weeks=${weeks}`);
  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorText error={error} />;
  if (!data) return null;
  return (
    <>
      <h1 className="page">Training</h1>
      <div className="btn-row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
        <p className="lede" style={{ margin: 0 }}>
          Weeks run Monday to Sunday. Indoor cardio counts as HYROX.
        </p>
        <div className="seg" role="group" aria-label="Period">
          {[8, 12, 26].map((w) => (
            <button key={w} type="button" aria-pressed={weeks === w} onClick={() => setWeeks(w)}>
              {w} weeks
            </button>
          ))}
        </div>
      </div>
      <section className="block">
        <WeeklyCharts data={data} />
      </section>
      <section className="block grid-2">
        <div>
          <h2 className="section">Mix, last 4 weeks</h2>
          <p className="section-sub">Running, strength and HYROX share of training time.</p>
          <Distribution data={data} />
        </div>
        <div>
          <h2 className="section">Planned vs completed</h2>
          <p className="section-sub">Last week and the week ahead.</p>
          <PlanVsDone data={data} />
        </div>
      </section>
      <section className="block">
        <h2 className="section">Recent workouts</h2>
        <p className="section-sub">Tap a workout for details.</p>
        {data.recent.length === 0 ? <Empty title="No workouts yet." /> : data.recent.map((a) => <WorkoutRow key={a.activity_id} a={a} />)}
        {data.manual_sessions.length ? (
          <>
            <h3 className="label" style={{ marginTop: 20 }}>
              Sessions you logged <SourceTag source="you" />
            </h3>
            <ul className="list">
              {data.manual_sessions.map((m) => (
                <li key={m.id}>
                  <span>
                    <span className="cat-dot" style={{ background: CATEGORY_COLOR[m.category ?? "other"] }} aria-hidden="true" />
                    {fmtDay(m.local_date)} · {CATEGORY_LABEL[m.category ?? "other"]}
                    {m.notes ? <span className="muted"> · {m.notes}</span> : null}
                  </span>
                  <span className="num small">
                    {m.duration_min} min{m.rpe ? ` · RPE ${m.rpe}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </section>
    </>
  );
}
