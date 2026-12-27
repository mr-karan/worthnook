import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { afterEach, expect, vi } from "vitest";
import { createSession } from "../auth/sessions.ts";
import { configureSqliteConnection } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { seedSettings } from "../db/test_database.ts";
import { send, testApp } from "../test_support.ts";

const base = "/api/v1/auth/import";
const cleanup: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0)) close();
});

/** A ledger on disk with an owner signed in, and ways to upload a file to one of the import routes. */
export function importLedger({ demo = false, currency = "INR", path = "", name = "data.csv" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "worthnook-import-"));
  const dbPath = join(dir, "test.db"), scheduled = join(dir, "backups");
  const sqlite = new Database(dbPath);
  cleanup.push(() => { sqlite.close(); rmSync(dir, { recursive: true }); });
  configureSqliteConnection(sqlite);
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  seedSettings(db, currency);
  const { app } = testApp({ dbPath, requireAuth: true, backup: { dir: scheduled, intervalHours: 0, keep: 1 },
    demo: demo ? { username: "demo", password: "test" } : undefined }, db);
  for (const role of ["owner", "member"] as const) db.insert(schema.users).values({ id: role, username: role, name: role, role }).run();
  const session = createSession(db, "owner").token;
  const owner = { cookie: "worthnook_session=" + session };
  const call = (path: string, body: unknown, method = "POST") => send(app, method, "/api/v1/" + path, body, owner);
  const upload = async (data: string | Uint8Array<ArrayBuffer>, options: object, fingerprint?: string) => {
    const body = new FormData();
    body.set("file", new File([data], name));
    body.set("choices", JSON.stringify(options));
    if (fingerprint !== undefined) body.set("fingerprint", fingerprint);
    const result = await app.request(base + path + (fingerprint === undefined ? "/preview" : ""), { method: "POST", headers: owner, body });
    return { status: result.status, body: await result.json() as any };
  };
  async function save(data: string | Uint8Array<ArrayBuffer>, options: object) {
    const preview = await upload(data, options);
    expect(preview.status).toBe(200);
    expect(preview.body.refused).toEqual([]);
    expect(preview.body.fingerprint).toBeTruthy();
    const result = await upload(data, options, preview.body.fingerprint);
    expect(result.status, result.body.error).toBe(200);
    return { ...result.body, preview: preview.body };
  }
  const dump = () => ["settings", "accounts", "category_groups", "categories", "category_targets", "budgets", "transactions",
    "recurrences", "payee_categories", "bootstrap_receipts", "saved_reports"].map(name => db.all(sql.raw("SELECT * FROM " + name)));
  const list = async () => (await send(app, "GET", base, undefined, owner)).body.imports as { id: number; operation: string; count: number }[];
  const hour = 3_600_000;
  /** Moves the ledger and its history an hour back, so the next step comes later. Returns `rows` moved the same way. */
  const later = (rows: unknown[][]) => {
    const back = (row: any) => row && Object.fromEntries(Object.entries(row).map(([field, value]) =>
      [field, /^(created|updated)(_a|A)t$/.test(field) ? Number(value) - hour : value]));
    for (const { name, field } of db.all<{ name: string; field: string }>(sql`SELECT m.name, c.name AS field FROM sqlite_master m, pragma_table_info(m.name) c
      WHERE m.type = 'table' AND c.name IN ('created_at', 'updated_at')`)) db.run(sql.raw(`UPDATE "${name}" SET ${field} = ${field} - ${hour}`));
    for (const { id, rows } of db.select().from(schema.changes).all()) {
      db.update(schema.changes).set({ rows: rows.map(r => ({ ...r, before: back(r.before), after: back(r.after) })) }).where(eq(schema.changes.id, id)).run();
    }
    return rows.map(table => table.map(back));
  };
  const entries = () => db.select().from(schema.transactions).all();
  const history = () => db.select().from(schema.changes).all();
  const undo = (id: number) => call("changes/undo", { id });
  return { app, db, dir, dbPath, scheduled, session, owner, call, upload, save, dump, entries, history, undo, list, later };
}
