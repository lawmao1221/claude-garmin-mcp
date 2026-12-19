import { useState, type ReactNode } from "react";
import type { Baseline, Freshness, Source } from "./types";
import { fmtTime } from "./format";

export function SourceTag({ source, title }: { source: Source; title?: string }) {
  const label = source === "garmin" ? "Garmin" : source === "calculated" ? "Calculated" : "You";
  const tip =
    title ??
    (source === "garmin"
      ? "Measured or reported by Garmin, unchanged."
      : source === "calculated"
        ? "Worked out by this dashboard from your Garmin data. Not a Garmin number."
        : "Entered by you.");
  return (
    <span className={`tag ${source === "calculated" ? "calc" : source === "you" ? "you" : ""}`} title={tip}>
      {label}
    </span>
  );
}

export function FreshnessLine({ f, tz }: { f: Freshness; tz: string }) {
  const failing = f.streams.filter((s) => s.consecutive_failures > 0);
  return (
    <span className={`fresh ${f.stale || failing.length ? "stale" : ""}`} role="status">
      <span className="dot" aria-hidden="true" />
      {f.last_success_utc ? <>Last synced {fmtTime(f.last_success_utc, tz)}</> : <>Not synced yet</>}
      {f.stale && f.last_success_utc ? " · out of date" : null}
      {failing.length ? ` · ${failing.length} source${failing.length > 1 ? "s" : ""} failing` : null}
    </span>
  );
}

export function BaselineLine({ b, unit, format = (n: number) => String(n) }: { b: Baseline; unit: string; format?: (n: number) => string }) {
  if (b.status !== "ok" || b.p25 === null || b.p75 === null || b.median === null) {
    return (
      <div className="metric-meta muted">
        Baseline needs {b.min_days} days in the last {b.window_days}; {b.n} so far.
      </div>
    );
  }
  return (
    <div className="metric-meta" title={b.method}>
      Usual {format(b.p25)}–{format(b.p75)} {unit}, median {format(b.median)} <SourceTag source="calculated" />
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty-state">
      <strong>{title}</strong>
      {children ? <div className="small">{children}</div> : null}
    </div>
  );
}

export function Scale({ label, min, max, value, onChange, low, high }: { label: string; min: number; max: number; value: number | null; onChange: (v: number | null) => void; low: string; high: string }) {
  const values = Array.from({ length: max - min + 1 }, (_, i) => min + i);
  return (
    <fieldset>
      <legend>{label}</legend>
      <div className="scale" role="group" aria-label={label}>
        {values.map((v) => (
          <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(value === v ? null : v)}>
            {v}
          </button>
        ))}
      </div>
      <div className="scale-ends" aria-hidden="true">
        <span>{low}</span>
        <span>{high}</span>
      </div>
    </fieldset>
  );
}

/** Shows a chart, with a button to swap to the same numbers as a table. */
export function ChartOrTable({ chart, table, label }: { chart: ReactNode; table: ReactNode; label: string }) {
  const [asTable, setAsTable] = useState(false);
  return (
    <div>
      {asTable ? <div className="table-wrap">{table}</div> : chart}
      <button className="toggle" type="button" onClick={() => setAsTable(!asTable)} aria-label={`${asTable ? "Show chart" : "Show table"}: ${label}`}>
        {asTable ? "Show chart" : "Show as table"}
      </button>
    </div>
  );
}

export function Loading() {
  return <p className="muted">Loading…</p>;
}
export function ErrorText({ error }: { error: unknown }) {
  return <p className="error">{error instanceof Error ? error.message : String(error)}</p>;
}
