// Creates the Training Journal tables on first use, so a Deploy-button or Git-connected deploy
// works without a separate migration step. The same SQL lives in migrations/ for
// `wrangler d1 migrations apply`, and every statement is idempotent (IF NOT EXISTS).

import m0001 from "../../migrations/0001_training_journal.sql";

const MIGRATIONS: Array<[number, string]> = [[1, m0001]];

export function splitSql(sql: string): string[] {
  return sql
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n")
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
}

let ready: Promise<void> | null = null;

export function ensureSchema(db: D1Database): Promise<void> {
  ready ??= (async () => {
    await db.prepare("CREATE TABLE IF NOT EXISTS schema_migration (version INTEGER PRIMARY KEY, applied_utc TEXT NOT NULL)").run();
    const { results } = await db.prepare("SELECT version FROM schema_migration").all<{ version: number }>();
    const done = new Set(results.map((r) => r.version));
    for (const [version, sql] of MIGRATIONS) {
      if (done.has(version)) continue;
      await db.batch([
        ...splitSql(sql).map((s) => db.prepare(s)),
        db.prepare("INSERT OR IGNORE INTO schema_migration (version, applied_utc) VALUES (?, ?)").bind(version, new Date().toISOString()),
      ]);
    }
  })().catch((err) => {
    ready = null; // try again on the next request
    throw err;
  });
  return ready;
}
