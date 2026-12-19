// Writes normalized rows to D1 with upserts keyed on Garmin's own IDs/dates.
// A re-fetch of the same record never creates a second row. If Garmin's content changed
// (a corrected or late-synced record), the row is updated, its revision goes up, and the
// change is logged in data_change.

import type { Row, SqlValue, TableName } from "./normalize";

const KEY_EXPR: Record<TableName, string> = {
  daily_summary: "calendar_date",
  sleep_night: "calendar_date",
  hrv_day: "calendar_date",
  activity: "CAST(activity_id AS TEXT)",
  vo2max_day: "calendar_date || '|' || sport",
  weight_day: "calendar_date",
};

export const rowKey = (row: Row): string => Object.values(row.key).join("|");

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface UpsertResult {
  inserted: number;
  corrected: number;
  unchanged: number;
  /** Keys of rows that were inserted or changed. */
  touched: string[];
}

const IN_CHUNK = 50;

export async function upsertRows(db: D1Database, rows: Row[], now: string): Promise<UpsertResult> {
  const result: UpsertResult = { inserted: 0, corrected: 0, unchanged: 0, touched: [] };
  if (!rows.length) return result;

  // Last one wins if a response repeats a key (chunk boundaries can overlap).
  const byKey = new Map<string, Row>();
  for (const r of rows) byKey.set(`${r.table}:${rowKey(r)}`, r);
  const unique = [...byKey.values()];
  const hashes = await Promise.all(unique.map((r) => sha256Hex(r.raw)));

  const existing = new Map<string, { hash: string; revision: number }>();
  const tables = [...new Set(unique.map((r) => r.table))];
  const lookups: D1PreparedStatement[] = [];
  for (const table of tables) {
    const keys = unique.filter((r) => r.table === table).map(rowKey);
    for (let i = 0; i < keys.length; i += IN_CHUNK) {
      const part = keys.slice(i, i + IN_CHUNK);
      lookups.push(
        db
          .prepare(`SELECT '${table}' AS t, ${KEY_EXPR[table]} AS k, content_hash AS h, revision AS r FROM ${table} WHERE ${KEY_EXPR[table]} IN (${part.map(() => "?").join(",")})`)
          .bind(...part),
      );
    }
  }
  for (const res of await db.batch<{ t: string; k: string; h: string; r: number }>(lookups)) {
    for (const row of res.results) existing.set(`${row.t}:${row.k}`, { hash: row.h, revision: row.r });
  }

  const writes: D1PreparedStatement[] = [];
  unique.forEach((row, i) => {
    const id = `${row.table}:${rowKey(row)}`;
    const prev = existing.get(id);
    const hash = hashes[i];
    if (prev && prev.hash === hash) {
      result.unchanged++;
      return;
    }
    const cols: Record<string, SqlValue> = { ...row.key, ...row.values, raw_json: row.raw, content_hash: hash, updated_utc: now };
    const names = Object.keys(cols);
    const keyNames = Object.keys(row.key);
    const updates = names.filter((n) => !keyNames.includes(n)).map((n) => `${n} = excluded.${n}`);
    writes.push(
      db
        .prepare(
          `INSERT INTO ${row.table} (${names.join(", ")}, revision, first_seen_utc) VALUES (${names.map(() => "?").join(", ")}, 1, ?)
           ON CONFLICT (${keyNames.join(", ")}) DO UPDATE SET ${updates.join(", ")}, revision = ${row.table}.revision + 1
           WHERE ${row.table}.content_hash IS NOT excluded.content_hash`,
        )
        .bind(...names.map((n) => cols[n]), now),
    );
    if (prev) {
      result.corrected++;
      writes.push(
        db
          .prepare("INSERT INTO data_change (table_name, row_key, changed_utc, new_revision) VALUES (?, ?, ?, ?)")
          .bind(row.table, rowKey(row), now, prev.revision + 1),
      );
    } else {
      result.inserted++;
    }
    result.touched.push(rowKey(row));
  });
  if (writes.length) await db.batch(writes);
  return result;
}
