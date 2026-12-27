import { createHash } from "node:crypto";
import { join } from "node:path";
import { max, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { assertLive, requestCredential, signedIn } from "../auth/sessions.ts";
import { createOnlineBackup } from "../backup/online_backup.ts";
import { pruneGenerations } from "../backup/retention.ts";
import { changes } from "../db/schema.ts";
import { DomainError, jsonError } from "../errors.ts";
import { csvOptions, readCsv } from "../imports/csv.ts";
import { decisions, writeImport } from "../imports/write.ts";
import { readSettings } from "../ledger/settings.ts";
import { undoneChanges } from "../ledger/undo.ts";
import { checkCommand, type DbOrTx, recordChange } from "../repos/command.ts";
import { ownerConfig } from "../server_settings.ts";
import { latestTransactionDate } from "../time.ts";
import { operation } from "./operation.ts";

export const importRouter = new Hono<AppEnv>();
importRouter.use("*", async (c, next) => {
  if (signedIn(c).user.role !== "owner" || requestCredential(c)?.via !== "cookie") {
    throw new DomainError("Sign in as an owner in the web app.", 403, "forbidden");
  }
  if (c.get("config").demo) throw new DomainError("Import is off in the demo.", 403, "demo");
  return next();
});
importRouter.use("*", bodyLimit({
  maxSize: 16 * 1024 * 1024,
  onError: c => jsonError(c, 413, "payload_too_large", "Upload at most 16 MB."),
}));

const upload = z.strictObject({ file: z.file(), choices: z.strictObject({ csv: csvOptions, ...decisions }) });
const confirm = upload.extend({ fingerprint: z.string().regex(/^[a-f0-9]{64}\.[a-f0-9]{64}$/) });
const hash = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const stale = () => new DomainError("The file, choices or ledger changed. Preview again.", 409, "preview_changed");

function revision(tx: DbOrTx, input: string) {
  return hash([input, tx.select({ id: max(changes.id) }).from(changes).get()!.id, readSettings(tx).currencyCode]);
}

async function prepare({ file, choices }: z.output<typeof upload>) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const input = createHash("sha256").update(bytes).update(hash(choices)).digest("hex");
  return { bytes, choices, input };
}

function run(tx: DbOrTx, { bytes, choices, input }: Awaited<ReturnType<typeof prepare>>) {
  const { currencyCode, minorDigits } = readSettings(tx);
  if (choices.csv.currency !== currencyCode) throw new DomainError(`Only ${currencyCode} can be imported.`, 422, "currency_mismatch");
  const { columns, entries, total, refused, skipped } =
    readCsv(bytes, choices.csv, minorDigits, latestTransactionDate(), choices.leaveOut);
  const result = writeImport(tx, entries, choices);
  refused.push(...result.refused);
  skipped.push(...result.skipped);
  const left = new Set(choices.accounts.filter(a => a.action === "skip").map(a => a.name));
  const sum = (amounts: number[]) => amounts.reduce((total, cents) => total + cents, 0);
  const report = { ...result, refused, skipped, columns, total, samples: entries.slice(0, 5),
    moneyInCents: sum(entries.map(e => Math.max(e.amountCents, 0))), moneyOutCents: sum(entries.map(e => Math.max(-e.amountCents, 0))),
    sourceAccounts: [...new Set(entries.map(e => e.account))],
    sourceCategories: [...new Set(entries.flatMap(e => e.category && !left.has(e.account) ? [e.category] : []))] };
  const fingerprint = choices.csv.columns && !refused.length ? revision(tx, input) + "." + hash(report) : null;
  return { ...report, fingerprint };
}

class Preview { constructor(readonly report: ReturnType<typeof run>) {} }

operation(importRouter, "GET", "/", "list_imports",
  "List the imports that still have something to undo, newest first, with how many entries each one added.", null, c => {
    const db = c.get("db");
    return c.json({ imports: db.all<{ id: number; at: number; count: number }>(sql`
      SELECT id, at, (SELECT count(*) FROM json_each(${changes.rows}) WHERE value ->> '$.table' = 'transactions') AS count
      FROM ${changes} WHERE ${changes.operation} = 'import_csv'
        AND ${changes.id} NOT IN (SELECT value FROM json_each(${JSON.stringify([...undoneChanges(db)])}))
        AND EXISTS (SELECT 1 FROM json_each(${changes.rows}) WHERE value ->> '$.after.id' IN (
          SELECT id FROM transactions UNION ALL SELECT id FROM accounts UNION ALL SELECT id FROM categories UNION ALL SELECT id FROM category_groups))
      ORDER BY id DESC`) });
  });

operation(importRouter, "POST", "/preview", "preview_import",
  "Check a CSV and show what would be saved. Only an owner signed in on the web can import.", upload, async (c, body) => {
    const prepared = await prepare(body);
    try {
      return recordChange(c.get("db"), tx => {
        assertLive(tx, signedIn(c));
        const report = run(tx, prepared);
        checkCommand(tx);
        throw new Preview(report);
      }).value;
    } catch (error) {
      if (error instanceof Preview) return c.json(error.report);
      throw error;
    }
  }, { multipart: true });

operation(importRouter, "POST", "/", "import_csv",
  "Back up the ledger and save the previewed CSV as one change.", confirm, async (c, body) => {
    const db = c.get("db"), session = signedIn(c);
    const prepared = await prepare(body);
    assertLive(db, session);
    if (!body.fingerprint.startsWith(revision(db, prepared.input) + ".")) throw stale();
    const { backup, dbPath } = ownerConfig(db, c.get("config"));
    const outputDir = join(backup.dir, "imports");
    let backupAt: number;
    try {
      const manifest = await createOnlineBackup({ outputDir, databases: [dbPath] });
      backupAt = Date.parse(manifest.createdAt);
      await pruneGenerations(outputDir, 3);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Check the backup directory.";
      throw new DomainError(`Nothing imported. The backup failed. ${reason}`, 503, "backup_failed");
    }
    const { changeId, value: count } = recordChange(db, tx => {
      assertLive(tx, session);
      if (!body.fingerprint.startsWith(revision(tx, prepared.input) + ".")) throw stale();
      const report = run(tx, prepared);
      if (report.fingerprint !== body.fingerprint) throw stale();
      return report.count;
    });
    return c.json({ changeId, count, backupAt });
  }, { multipart: true });
