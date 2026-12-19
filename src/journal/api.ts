// Authenticated JSON API for the dashboard. The dashboard never talks to Garmin or to Claude's
// MCP tools: it only calls these endpoints, and these read from D1. Garmin credentials stay in
// Worker secrets.

import type { Env } from "../env";
import { publicOrigin } from "../env";
import { SECURITY_HEADERS } from "./dashboard-auth";
import {
  activityDetail,
  EXPORT_TABLES,
  exportTable,
  recoveryView,
  systemView,
  todayView,
  toCsv,
  trainingView,
  type ExportTable,
} from "./queries";
import { currentUser } from "./session";
import { loadSettings, saveSettings, validateSettings } from "./settings";
import { runSync } from "./sync";
import { isDate, localDate, nowIso } from "./time";

const MANUAL_SYNC_COOLDOWN_MS = 5 * 60_000;

export const json = (data: unknown, status = 200, extra: HeadersInit = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS, ...extra } });
const bad = (message: string, status = 400) => json({ error: message }, status);

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function body(request: Request): Promise<Record<string, unknown>> {
  if (!(request.headers.get("Content-Type") ?? "").includes("application/json")) throw new HttpError(415, "Send JSON");
  const text = await request.text();
  if (text.length > 100_000) throw new HttpError(413, "Too large");
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error();
    return v as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "Invalid JSON");
  }
}

const optInt = (v: unknown, min: number, max: number, name: string): number | null => {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new HttpError(400, `${name} must be a whole number from ${min} to ${max}`);
  return v;
};
const optNum = (v: unknown, min: number, max: number, name: string): number | null => {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) throw new HttpError(400, `${name} must be a number from ${min} to ${max}`);
  return v;
};
const optStr = (v: unknown, max: number, name: string): string | null => {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "string" || v.length > max) throw new HttpError(400, `${name} must be text up to ${max} characters`);
  return v;
};
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], name: string): T => {
  if (typeof v !== "string" || !allowed.includes(v as T)) throw new HttpError(400, `${name} must be one of ${allowed.join(", ")}`);
  return v as T;
};
const dateOr = (v: unknown, fallback: string, name = "date"): string => {
  if (v === undefined || v === null || v === "") return fallback;
  if (!isDate(v)) throw new HttpError(400, `${name} must be YYYY-MM-DD`);
  return v;
};

export async function handleApi(request: Request, env: Env): Promise<Response> {
  const login = await currentUser(request, env);
  if (!login) return bad("Sign in first", 401);

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method;

  // Writes must come from the dashboard's own origin (SameSite cookies already block most
  // cross-site requests; this closes the rest).
  if (method !== "GET" && method !== "HEAD" && request.headers.get("Origin") !== publicOrigin(request, env)) {
    return bad("Cross-origin request refused", 403);
  }

  try {
    const db = env.DB;
    const settings = await loadSettings(db);
    const today = localDate(settings.display_tz);

    if (path === "/api/me" && method === "GET") return json({ login, time_zone: settings.display_tz, today });
    if (path === "/api/today" && method === "GET") return json(await todayView(db, settings));
    if (path === "/api/training" && method === "GET") {
      const weeks = Math.min(52, Math.max(1, Number(url.searchParams.get("weeks")) || 12));
      return json(await trainingView(db, settings, weeks));
    }
    const actMatch = path.match(/^\/api\/activities\/(\d+)$/);
    if (actMatch && method === "GET") {
      const detail = await activityDetail(db, settings, Number(actMatch[1]));
      return detail ? json(detail) : bad("Not found", 404);
    }
    if (path === "/api/recovery" && method === "GET") {
      const days = Math.min(366, Math.max(7, Number(url.searchParams.get("days")) || 90));
      return json(await recoveryView(db, settings, days));
    }
    if (path === "/api/system" && method === "GET") return json(await systemView(db, settings));

    if (path === "/api/sync" && method === "POST") {
      const last = await db
        .prepare("SELECT started_utc FROM sync_run WHERE trigger = 'manual' AND status != 'skipped' ORDER BY id DESC LIMIT 1")
        .first<{ started_utc: string }>();
      if (last && Date.now() - Date.parse(last.started_utc) < MANUAL_SYNC_COOLDOWN_MS) {
        const wait = Math.ceil((MANUAL_SYNC_COOLDOWN_MS - (Date.now() - Date.parse(last.started_utc))) / 1000);
        return json({ error: `A manual sync ran recently. Try again in ${wait} s.`, retry_after_s: wait }, 429, { "Retry-After": String(wait) });
      }
      return json(await runSync(env, { trigger: "manual" }));
    }

    if (path === "/api/checkin" && method === "GET") {
      const date = dateOr(url.searchParams.get("date"), today);
      return json(await db.prepare("SELECT * FROM checkin WHERE local_date = ?").bind(date).first());
    }
    if (path === "/api/checkin" && method === "PUT") {
      const b = await body(request);
      const date = dateOr(b.local_date, today, "local_date");
      const row = {
        fatigue: optInt(b.fatigue, 1, 5, "fatigue"),
        soreness: optInt(b.soreness, 0, 10, "soreness"),
        pain: optInt(b.pain, 0, 10, "pain"),
        pain_location: optStr(b.pain_location, 120, "pain_location"),
        notes: optStr(b.notes, 1000, "notes"),
      };
      const now = nowIso();
      await db
        .prepare(
          `INSERT INTO checkin (local_date, fatigue, soreness, pain, pain_location, notes, created_utc, updated_utc) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(local_date) DO UPDATE SET fatigue = excluded.fatigue, soreness = excluded.soreness, pain = excluded.pain,
             pain_location = excluded.pain_location, notes = excluded.notes, updated_utc = excluded.updated_utc`,
        )
        .bind(date, row.fatigue, row.soreness, row.pain, row.pain_location, row.notes, now, now)
        .run();
      return json(await db.prepare("SELECT * FROM checkin WHERE local_date = ?").bind(date).first());
    }

    if (path === "/api/sessions" && method === "POST") {
      const b = await body(request);
      const activityId = b.activity_id === undefined || b.activity_id === null ? null : Number(b.activity_id);
      if (activityId !== null && !Number.isSafeInteger(activityId)) throw new HttpError(400, "activity_id must be a Garmin activity ID");
      let date = dateOr(b.local_date, today, "local_date");
      if (activityId !== null) {
        const a = await db.prepare("SELECT local_date FROM activity WHERE activity_id = ?").bind(activityId).first<{ local_date: string }>();
        if (!a) throw new HttpError(404, "No such activity");
        date = a.local_date;
      }
      const category = activityId === null ? oneOf(b.category, ["run", "strength", "hyrox", "other"] as const, "category") : null;
      const duration = activityId === null ? optNum(b.duration_min, 1, 600, "duration_min") : null;
      if (activityId === null && duration === null) throw new HttpError(400, "duration_min is required for a session the watch didn't record");
      const rpe = optInt(b.rpe, 1, 10, "rpe");
      const notes = optStr(b.notes, 1000, "notes");
      const now = nowIso();
      const row = await db
        .prepare(
          `INSERT INTO session_log (local_date, activity_id, category, duration_min, rpe, notes, created_utc, updated_utc) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(activity_id) DO UPDATE SET rpe = excluded.rpe, notes = excluded.notes, updated_utc = excluded.updated_utc
           RETURNING *`,
        )
        .bind(date, activityId, category, duration, rpe, notes, now, now)
        .first();
      return json(row, 201);
    }
    const sesMatch = path.match(/^\/api\/sessions\/(\d+)$/);
    if (sesMatch && method === "DELETE") {
      await db.prepare("DELETE FROM session_log WHERE id = ?").bind(Number(sesMatch[1])).run();
      return json({ ok: true });
    }

    if (path === "/api/goals" && method === "GET") {
      const goals = await db.prepare("SELECT * FROM goal ORDER BY sort_order, id").all();
      return json({ goals: goals.results, availability: settings.availability, today });
    }
    if (path === "/api/goals" && method === "POST") {
      const b = await body(request);
      const id = b.id === undefined || b.id === null ? null : Number(b.id);
      const row = {
        kind: oneOf(b.kind, ["race", "performance", "body", "other"] as const, "kind"),
        title: optStr(b.title, 120, "title"),
        target: optStr(b.target, 120, "target"),
        current: optStr(b.current, 120, "current"),
        target_date: b.target_date ? dateOr(b.target_date, "", "target_date") : null,
        notes: optStr(b.notes, 1000, "notes"),
        sort_order: optInt(b.sort_order, 0, 1000, "sort_order") ?? 0,
      };
      if (!row.title) throw new HttpError(400, "title is required");
      const now = nowIso();
      const saved =
        id === null
          ? await db
              .prepare("INSERT INTO goal (kind, title, target, current, target_date, notes, sort_order, updated_utc) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *")
              .bind(row.kind, row.title, row.target, row.current, row.target_date, row.notes, row.sort_order, now)
              .first()
          : await db
              .prepare("UPDATE goal SET kind = ?, title = ?, target = ?, current = ?, target_date = ?, notes = ?, sort_order = ?, updated_utc = ? WHERE id = ? RETURNING *")
              .bind(row.kind, row.title, row.target, row.current, row.target_date, row.notes, row.sort_order, now, id)
              .first();
      return saved ? json(saved) : bad("Not found", 404);
    }
    const goalMatch = path.match(/^\/api\/goals\/(\d+)$/);
    if (goalMatch && method === "DELETE") {
      await db.prepare("DELETE FROM goal WHERE id = ?").bind(Number(goalMatch[1])).run();
      return json({ ok: true });
    }

    if (path === "/api/settings" && method === "GET") return json(settings);
    if (path === "/api/settings" && method === "PATCH") {
      const patch = await body(request);
      const problem = validateSettings(patch);
      if (problem) throw new HttpError(400, problem);
      await saveSettings(db, patch);
      if (typeof patch.backfill_days === "number" && patch.backfill_days > settings.backfill_days) {
        // A longer backfill window restarts the backfill from where it got to.
        await db.prepare("UPDATE stream_state SET backfill_done = 0").run();
      }
      return json(await loadSettings(db));
    }

    if (path === "/api/plan" && method === "GET") {
      const from = dateOr(url.searchParams.get("from"), today, "from");
      const to = dateOr(url.searchParams.get("to"), from, "to");
      return json((await db.prepare("SELECT * FROM plan_session WHERE local_date BETWEEN ? AND ? ORDER BY local_date, slot, id").bind(from, to).all()).results);
    }

    if (path === "/api/export" && method === "GET") {
      const format = url.searchParams.get("format") === "csv" ? "csv" : "json";
      const includeRaw = url.searchParams.get("raw") === "1";
      const stamp = today;
      if (format === "csv") {
        const table = url.searchParams.get("table") as ExportTable;
        if (!EXPORT_TABLES.includes(table)) throw new HttpError(400, `table must be one of ${EXPORT_TABLES.join(", ")}`);
        return new Response(toCsv(await exportTable(db, table, includeRaw)), {
          headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="training-journal-${table}-${stamp}.csv"`, ...SECURITY_HEADERS },
        });
      }
      const all: Record<string, unknown> = { exported_utc: nowIso(), time_zone: settings.display_tz, note: "NULL means Garmin had no value. Times ending in Z are UTC." };
      for (const t of EXPORT_TABLES) all[t] = await exportTable(db, t, includeRaw);
      return json(all, 200, { "Content-Disposition": `attachment; filename="training-journal-${stamp}.json"` });
    }

    return bad("Not found", 404);
  } catch (err) {
    if (err instanceof HttpError) return bad(err.message, err.status);
    console.error("api error", err);
    return bad("Server error", 500);
  }
}
