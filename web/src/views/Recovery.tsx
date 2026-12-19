import { useState } from "react";
import { Area, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ChartOrTable, Empty, ErrorText, Loading, SourceTag } from "../components";
import { fmtDay, fmtHours, fmtNum, fmtShortDay } from "../format";
import type { Band, RecoveryData, RecoveryDay } from "../types";
import { useApi } from "../useApi";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type TipProps = { active?: boolean; payload?: ReadonlyArray<any>; label?: unknown };

interface MetricDef {
  key: "resting_hr" | "hrv" | "sleep_h";
  band: "resting_hr_band" | "hrv_band" | "sleep_band";
  status: "resting_hr_status" | "hrv_status" | "sleep_status";
  title: string;
  unit: string;
  fmt: (n: number) => string;
  note?: string;
}

const METRICS: MetricDef[] = [
  { key: "resting_hr", band: "resting_hr_band", status: "resting_hr_status", title: "Resting heart rate", unit: "bpm", fmt: (n) => fmtNum(n) },
  { key: "hrv", band: "hrv_band", status: "hrv_status", title: "Overnight HRV", unit: "ms", fmt: (n) => fmtNum(n) },
  { key: "sleep_h", band: "sleep_band", status: "sleep_status", title: "Sleep duration", unit: "h", fmt: (n) => fmtHours(n * 3600) },
];

const STATUS_TEXT: Record<string, string> = { not_recorded: "Not recorded", not_fetched: "No data from Garmin", recorded: "" };

function RecTooltip({ active, payload, m }: TipProps & { m: MetricDef }) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload as RecoveryDay & { _band: Band };
  const v = d[m.key];
  const b = d[m.band];
  return (
    <div className="tt">
      <div className="tt-title">{fmtDay(d.date)}</div>
      <div className="tt-row">
        <span>{m.title}</span>
        <span className="num">{v === null ? STATUS_TEXT[d[m.status]] || "—" : `${m.fmt(v)} ${m.unit}`}</span>
      </div>
      {m.key === "resting_hr" && d.resting_hr_low_wear && v !== null ? (
        <div className="tt-row attn">
          <span>Low wear day</span>
          <span>excluded from baseline</span>
        </div>
      ) : null}
      <div className="tt-row">
        <span>Usual range</span>
        <span className="num">{b.p25 !== null && b.p75 !== null ? `${m.fmt(b.p25)}–${m.fmt(b.p75)}` : `needs 14 days (${b.n})`}</span>
      </div>
      {m.key === "hrv" && d.hrv_garmin_status ? (
        <div className="tt-row">
          <span>Garmin status</span>
          <span>{d.hrv_garmin_status}</span>
        </div>
      ) : null}
    </div>
  );
}

function MetricChart({ data, m }: { data: RecoveryData; m: MetricDef }) {
  const lastWithValue = data.series.reduce((last, d) => (d[m.key] !== null ? d.date : last), "");
  const rows = data.series.map((d) => ({
    ...d,
    value: m.key === "resting_hr" && d.resting_hr_low_wear ? null : d[m.key],
    lowWear: m.key === "resting_hr" && d.resting_hr_low_wear ? d.resting_hr : null,
    // The range is drawn up to the last day with a value, so it never suggests data that isn't there.
    range: d.date <= lastWithValue && d[m.band].p25 !== null && d[m.band].p75 !== null ? [d[m.band].p25, d[m.band].p75] : null,
    median: d[m.band].median,
  }));
  const withValue = data.series.filter((d) => d[m.key] !== null);
  const latest = withValue.at(-1);
  const recorded = withValue.length;
  const hasBand = rows.some((r) => r.range);
  // Sleep gets whole-hour ticks; other metrics use the chart's own rounded ticks.
  const vals = rows.flatMap((r) => [r.value, r.lowWear, ...(r.range ?? [])]).filter((v): v is number => typeof v === "number");
  const hourTicks =
    m.key === "sleep_h" && vals.length
      ? Array.from({ length: Math.ceil(Math.max(...vals)) - Math.floor(Math.min(...vals)) + 1 }, (_, i) => Math.floor(Math.min(...vals)) + i)
      : undefined;
  return (
    <section className="block">
      <div className="chart-head">
        <h2 className="section">
          {m.title} <span className="muted" style={{ fontSize: "0.9rem" }}>({m.unit})</span>
        </h2>
        <span>
          <SourceTag source="garmin" /> {hasBand ? <SourceTag source="calculated" title={data.baseline_method} /> : null}
        </span>
      </div>
      <p className="section-sub">
        {latest ? (
          <>
            Latest <span className="num">{m.fmt(latest[m.key] as number)} {m.unit}</span> on {fmtDay(latest.date)} · {recorded} of {data.days} days recorded
          </>
        ) : (
          <>No values in this period.</>
        )}
      </p>
      {recorded === 0 ? (
        <Empty title={`No ${m.title.toLowerCase()} in the last ${data.days} days.`}>
          {m.key === "resting_hr" ? "Resting HR needs the watch worn through the day." : "This needs the watch worn overnight."}
        </Empty>
      ) : (
        <>
          <ul className="legend">
            <li>
              <span className="swatch line" aria-hidden="true" />
              Daily value (gaps = no data)
            </li>
            {hasBand ? (
              <li>
                <span className="swatch band" aria-hidden="true" />
                Your usual range
              </li>
            ) : null}
            {m.key === "resting_hr" && rows.some((r) => r.lowWear !== null) ? (
              <li>
                <span className="swatch" style={{ background: "transparent", border: "2px solid var(--ink-3)", borderRadius: "50%" }} aria-hidden="true" />
                Low-wear day (less reliable)
              </li>
            ) : null}
          </ul>
          <ChartOrTable
            label={m.title}
            chart={
              <ResponsiveContainer width="100%" height={230}>
                <ComposedChart data={rows} margin={{ top: 8, right: 22, left: -12, bottom: 0 }}>
                  <CartesianGrid vertical={false} stroke="var(--rule)" />
                  <XAxis dataKey="date" tickFormatter={fmtShortDay} tickLine={false} axisLine={false} tickMargin={8} minTickGap={36} />
                  <YAxis
                    tickLine={false}
                    axisLine={false}
                    width={48}
                    domain={hourTicks ? [hourTicks[0], hourTicks.at(-1)!] : ["auto", "auto"]}
                    ticks={hourTicks}
                    tickFormatter={(v) => (hourTicks ? `${v} h` : m.fmt(Number(v)))}
                  />
                  <Tooltip content={(p) => <RecTooltip {...p} m={m} />} cursor={{ stroke: "var(--rule-strong)" }} />
                  {hasBand ? <Area dataKey="range" stroke="none" fill="var(--band)" connectNulls={false} isAnimationActive={false} activeDot={false} /> : null}
                  <Line
                    dataKey="value"
                    stroke="var(--line)"
                    strokeWidth={2}
                    dot={data.days <= 45 ? { r: 3, fill: "var(--line)", stroke: "var(--surface)", strokeWidth: 1.5 } : { r: 1.8, fill: "var(--line)", stroke: "none" }}
                    activeDot={{ r: 5, stroke: "var(--surface)", strokeWidth: 2 }}
                    connectNulls={false}
                    isAnimationActive={false}
                  />
                  {m.key === "resting_hr" ? (
                    <Line dataKey="lowWear" stroke="none" dot={{ r: 4, fill: "var(--surface)", stroke: "var(--ink-3)", strokeWidth: 2 }} activeDot={false} isAnimationActive={false} legendType="none" />
                  ) : null}
                </ComposedChart>
              </ResponsiveContainer>
            }
            table={
              <table className="data">
                <thead>
                  <tr>
                    <th>Day</th>
                    <th className="n">
                      {m.title} ({m.unit})
                    </th>
                    <th className="n">Usual range</th>
                    <th>Note</th>
                  </tr>
                </thead>
                <tbody>
                  {[...data.series].reverse().map((d) => (
                    <tr key={d.date}>
                      <td>{fmtDay(d.date)}</td>
                      <td className="n">{d[m.key] === null ? "—" : m.fmt(d[m.key] as number)}</td>
                      <td className="n">{d[m.band].p25 !== null ? `${m.fmt(d[m.band].p25!)}–${m.fmt(d[m.band].p75!)}` : "—"}</td>
                      <td className="small muted">{d[m.key] === null ? STATUS_TEXT[d[m.status]] : m.key === "resting_hr" && d.resting_hr_low_wear ? "Low wear" : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            }
          />
        </>
      )}
    </section>
  );
}

export function RecoveryView() {
  const [days, setDays] = useState(90);
  const { data, error, loading } = useApi<RecoveryData>(`/api/recovery?days=${days}`);
  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorText error={error} />;
  if (!data) return null;
  return (
    <>
      <h1 className="page">Recovery</h1>
      <div className="btn-row" style={{ justifyContent: "space-between" }}>
        <p className="lede" style={{ margin: 0 }}>
          Garmin's daily values against your own usual range.
        </p>
        <div className="seg" role="group" aria-label="Period">
          {[30, 90, 180].map((d) => (
            <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)}>
              {d} days
            </button>
          ))}
        </div>
      </div>
      {METRICS.map((m) => (
        <MetricChart key={m.key} data={data} m={m} />
      ))}
      <section className="block">
        <h2 className="section">How the usual range is calculated</h2>
        <p className="small">{data.baseline_method}</p>
        <p className="small">
          For each day, the range uses only the 28 days before it, so a single bad night doesn't move its own baseline. Until 14 of those 28 days have a value, no range is drawn and the dashboard says
          the baseline is still building. This is the dashboard's calculation, not Garmin's. Garmin's own HRV status and balanced range are shown separately when Garmin provides them.
        </p>
        <p className="small">{data.low_wear_rule} Those resting HR values are drawn as hollow dots and left out of the baseline.</p>
        <p className="small muted">
          Gaps: “{data.statuses.not_recorded}” · “{data.statuses.not_fetched}”
        </p>
      </section>
    </>
  );
}
