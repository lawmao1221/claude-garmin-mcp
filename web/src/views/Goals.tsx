import { useState } from "react";
import { api } from "../api";
import { Empty, ErrorText, Loading, SourceTag } from "../components";
import { daysBetween, fmtDay } from "../format";
import type { Availability, Goal, GoalsData } from "../types";
import { useApi } from "../useApi";

const KINDS: Goal["kind"][] = ["race", "performance", "body", "other"];
const KIND_LABEL: Record<Goal["kind"], string> = { race: "Race", performance: "Performance", body: "Body", other: "Other" };
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function Countdown({ date, today }: { date: string; today: string }) {
  const n = daysBetween(today, date);
  if (n < 0) return <span className="small muted">{fmtDay(date)} (passed)</span>;
  return (
    <span>
      <span className="countdown">{n}</span> <span className="small muted">days · {Math.floor(n / 7)} weeks to {fmtDay(date)}</span>
    </span>
  );
}

function GoalEditor({ goal, onDone }: { goal: Partial<Goal>; onDone: () => void }) {
  const [g, setG] = useState<Partial<Goal>>(goal);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof Goal, v: string) => setG({ ...g, [k]: v === "" ? null : v });
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api("/api/goals", { method: "POST", body: g });
      onDone();
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!g.id) return;
    setBusy(true);
    try {
      await api(`/api/goals/${g.id}`, { method: "DELETE" });
      onDone();
    } catch (e2) {
      setErr(e2);
      setBusy(false);
    }
  }
  return (
    <form onSubmit={save} style={{ padding: "12px 0 20px" }}>
      <div className="row">
        <div>
          <label className="label" htmlFor="g-title">
            Goal
          </label>
          <input id="g-title" type="text" required maxLength={120} value={g.title ?? ""} onChange={(e) => set("title", e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="g-kind">
            Kind
          </label>
          <select id="g-kind" value={g.kind ?? "performance"} onChange={(e) => set("kind", e.target.value)}>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="row" style={{ marginTop: 12 }}>
        <div>
          <label className="label" htmlFor="g-target">
            Target
          </label>
          <input id="g-target" type="text" maxLength={120} value={g.target ?? ""} onChange={(e) => set("target", e.target.value)} placeholder="e.g. 1:15:00" />
        </div>
        <div>
          <label className="label" htmlFor="g-current">
            Current best
          </label>
          <input id="g-current" type="text" maxLength={120} value={g.current ?? ""} onChange={(e) => set("current", e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="g-date">
            Race or target date
          </label>
          <input id="g-date" type="date" value={g.target_date ?? ""} onChange={(e) => set("target_date", e.target.value)} />
        </div>
      </div>
      <fieldset style={{ marginTop: 12 }}>
        <label className="label" htmlFor="g-notes">
          Notes
        </label>
        <textarea id="g-notes" maxLength={1000} value={g.notes ?? ""} onChange={(e) => set("notes", e.target.value)} />
      </fieldset>
      <div className="btn-row">
        <button className="btn" type="submit" disabled={busy}>
          Save goal
        </button>
        <button className="btn quiet" type="button" onClick={onDone}>
          Cancel
        </button>
        {g.id ? (
          <button className="btn quiet" type="button" onClick={remove} disabled={busy}>
            Delete
          </button>
        ) : null}
        {err ? <ErrorText error={err} /> : null}
      </div>
    </form>
  );
}

function AvailabilityEditor({ a, onSaved }: { a: Availability; onSaved: () => void }) {
  const [v, setV] = useState<Availability>(a);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const num = (s: string) => (s === "" ? null : Number(s));
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    try {
      await api("/api/settings", { method: "PATCH", body: { availability: v } });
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
          <label className="label" htmlFor="a-days">
            Training days a week
          </label>
          <input id="a-days" type="number" min={0} max={7} value={v.training_days_per_week ?? ""} onChange={(e) => setV({ ...v, training_days_per_week: num(e.target.value) })} />
        </div>
        <div>
          <label className="label" htmlFor="a-doubles">
            Double days, max
          </label>
          <input id="a-doubles" type="number" min={0} max={7} value={v.max_double_days ?? ""} onChange={(e) => setV({ ...v, max_double_days: num(e.target.value) })} />
        </div>
        <div>
          <label className="label" htmlFor="a-hyrox">
            HYROX sessions a week, max
          </label>
          <input id="a-hyrox" type="number" min={0} max={14} value={v.max_hyrox_sessions_per_week ?? ""} onChange={(e) => setV({ ...v, max_hyrox_sessions_per_week: num(e.target.value) })} />
        </div>
      </div>
      <fieldset style={{ marginTop: 14 }}>
        <legend>Preferred rest days</legend>
        <div className="scale">
          {DAYS.map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={v.rest_days.includes(d)}
              onClick={() => setV({ ...v, rest_days: v.rest_days.includes(d) ? v.rest_days.filter((x) => x !== d) : [...v.rest_days, d] })}
              style={{ minWidth: 52 }}
            >
              {d}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <label className="label" htmlFor="a-notes">
          Schedule notes
        </label>
        <textarea id="a-notes" maxLength={1000} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />
      </fieldset>
      <div className="btn-row">
        <button className="btn" type="submit">
          Save availability
        </button>
        {msg && !err ? <span className="saved">{msg}</span> : null}
        {err ? <ErrorText error={err} /> : null}
      </div>
    </form>
  );
}

export function GoalsView() {
  const { data, error, loading, reload } = useApi<GoalsData>("/api/goals");
  const [editing, setEditing] = useState<number | "new" | null>(null);
  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorText error={error} />;
  if (!data) return null;
  const done = () => {
    setEditing(null);
    void reload();
  };
  return (
    <>
      <h1 className="page">Goals</h1>
      <p className="lede">What you're training for. Progress here is what you enter: the dashboard doesn't predict race times.</p>
      <section className="block">
        {data.goals.length === 0 && editing !== "new" ? <Empty title="No goals yet." /> : null}
        <ul className="list">
          {data.goals.map((g) =>
            editing === g.id ? (
              <li key={g.id} style={{ display: "block" }}>
                <GoalEditor goal={g} onDone={done} />
              </li>
            ) : (
              <li key={g.id} className="goal-row">
                <div>
                  <div className="small muted">{KIND_LABEL[g.kind]}</div>
                  <div style={{ fontFamily: "var(--serif)", fontSize: "1.2rem" }}>{g.title}</div>
                  <div className="small">
                    {g.target ? (
                      <>
                        Target <span className="num">{g.target}</span>
                      </>
                    ) : null}
                    {g.current ? (
                      <>
                        {" "}
                        · current <span className="num">{g.current}</span> <SourceTag source="you" />
                      </>
                    ) : null}
                  </div>
                  {g.notes ? <div className="small muted">{g.notes}</div> : null}
                </div>
                <div className="goal-when">
                  {g.target_date ? <Countdown date={g.target_date} today={data.today} /> : <span className="small muted">No date set</span>}
                  <div>
                    <button className="toggle" type="button" onClick={() => setEditing(g.id)}>
                      Edit
                    </button>
                  </div>
                </div>
              </li>
            ),
          )}
        </ul>
        {editing === "new" ? (
          <GoalEditor goal={{ kind: "race" }} onDone={done} />
        ) : (
          <button className="btn quiet" type="button" onClick={() => setEditing("new")} style={{ marginTop: 12 }}>
            Add a goal
          </button>
        )}
      </section>
      <section className="block">
        <h2 className="section">Training availability</h2>
        <p className="section-sub">Used as reference when planning. Changing it here doesn't change any plan automatically.</p>
        <AvailabilityEditor a={data.availability} onSaved={reload} />
      </section>
    </>
  );
}
