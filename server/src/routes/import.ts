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
import { actualSource, readActual } from "../imports/actual.ts";
import { comparePlans } from "../imports/actual_plan.ts";
import { IMPORTS } from "../imports/kinds.ts";
import { decisions, type Entry, type Issue, writeImport } from "../imports/write.ts";
import { currencyLocked, readSettings } from "../ledger/settings.ts";
import { undoneChanges } from "../ledger/undo.ts";
import { checkCommand, type DbOrTx, ledgerOperation, recordChange } from "../repos/command.ts";
import { ownerConfig } from "../server_settings.ts";
import { latestTransactionDate, todayInTimezone } from "../time.ts";
import { operation } from "./operation.ts";

export const importRouter = new Hono<AppEnv>();
importRouter.use("*", async (c, next) => {
  if (signedIn(c).user.role !== "owner" || requestCredential(c)?.via !== "cookie") {
    throw new DomainError("Log in as an owner in the web app.", 403, "forbidden");
  }
  if (c.get("config").demo) throw new DomainError("Import is off in the demo.", 403, "demo");
  return next();
});
importRouter.use("*", bodyLimit({
  maxSize: 16 * 1024 * 1024,
  onError: c => jsonError(c, 413, "payload_too_large", "Upload at most 16 MB."),
}));

const fingerprinted = { fingerprint: z.string().regex(/^[a-f0-9]{64}\.[a-f0-9]{64}$/) };
const hash = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const stale = () => new DomainError("The file, choices or ledger changed. Preview again.", 409, "preview_changed");

function revision(tx: DbOrTx, input: string) {
  return hash([input, tx.select({ id: max(changes.id) }).from(changes).get()!.id, readSettings(tx).currencyCode]);
}

type Decisions = z.output<z.ZodObject<typeof decisions>>;
/** One kind of file. `open` reads what it can before the ledger is locked, and gives back the step that writes. */
interface Source<C extends Decisions> {
  choices: z.ZodType<C>;
  open: (bytes: Uint8Array, choices: C) => Promise<(tx: DbOrTx) => object & { refused: Issue[]; count: number; ready: boolean }>;
}

const sum = (amounts: number[]) => amounts.reduce((total, cents) => total + cents, 0);
/** The part of the report that every file has. */
function summary(entries: Entry[], choices: Decisions) {
  const left = new Set(choices.accounts.filter(a => a.action === "skip").map(a => a.name));
  return { samples: entries.slice(0, 5),
    moneyInCents: sum(entries.map(e => Math.max(e.amountCents, 0))), moneyOutCents: sum(entries.map(e => Math.max(-e.amountCents, 0))),
    sourceAccounts: [...new Set(entries.map(e => e.account))],
    sourceCategories: [...new Set(entries.flatMap(e => e.category && !left.has(e.account) ? [e.category] : []))],
    categoryGroups: Object.fromEntries(entries.flatMap(e => e.grouped && !left.has(e.account) ? [[e.category!, e.grouped]] : [])) };
}

const csvChoices = z.strictObject({ csv: csvOptions, ...decisions,
  startingBalances: z.boolean().default(false).describe("Set the opening balance from a row whose payee is Starting Balance, instead of saving it as an entry") });
const csvSource: Source<z.output<typeof csvChoices>> = {
  choices: csvChoices,
  open: async (bytes, choices) => tx => {
    const { currencyCode, minorDigits } = readSettings(tx);
    if (choices.csv.currency !== currencyCode) throw new DomainError(`Only ${currencyCode} can be imported.`, 422, "currency_mismatch");
    const { columns, entries, total, refused, skipped } =
      readCsv(bytes, choices.csv, minorDigits, latestTransactionDate(), choices.leaveOut);
    const { place: _, addedMonth: __, ...result } = writeImport(tx, entries, choices);
    refused.push(...result.refused);
    skipped.push(...result.skipped);
    const taken = new Set(result.startingBalances.taken.map(e => e.row));
    return { ...result, refused, skipped, columns, total, ...summary(entries, choices),
      sourceCategories: summary(entries.filter(e => !taken.has(e.row)), choices).sourceCategories, ready: Boolean(choices.csv.columns) };
  },
};

const actualChoices = z.strictObject({ currency: z.string().regex(/^[A-Z]{3}$/), ...decisions });
const actualBudget: Source<z.output<typeof actualChoices>> = {
  choices: actualChoices,
  open: async (bytes, choices) => {
    const file = await readActual(bytes);
    return tx => {
      const { currencyCode, minorDigits, salaryDay, timezone } = readSettings(tx);
      if (choices.currency !== currencyCode) throw new DomainError(`Only ${currencyCode} can be imported.`, 422, "currency_mismatch");
      const skip = new Set(choices.accounts.filter(a => a.action === "skip").map(a => a.name));
      const { entries, refused, skipped, total, known, offBudget, schedules, rules } =
        actualSource(file, { currency: currencyCode, digits: minorDigits, latest: latestTransactionDate(), leaveOut: choices.leaveOut, skip });
      // Two plans mixed together give figures nobody can explain, and Actual's months always start on the 1st.
      const withoutPlan = !known.plan ? "tracking" : !known.plan.assigned.some(a => a.cents) ? "none" : currencyLocked(tx) ? "ledger_in_use" : salaryDay !== 1 ? "month_start" : null;
      const { place, ...result } = writeImport(tx, entries, choices, known, !withoutPlan);
      refused.push(...result.refused);
      skipped.push(...result.skipped);
      const today = todayInTimezone(timezone);
      const comparison = withoutPlan || refused.length ? null
        : comparePlans(tx, entries, known, result.accounts.filter(a => a.kind === "credit_card"), place, skip,
          today.slice(0, 7), today);
      return { ...result, refused, skipped, total, ...summary(entries, choices), sourceAccounts: [...known.accounts.keys()],
        incomeCategories: [...known.categories.values()].filter(c => c.group.isIncome).map(c => c.name), offBudget, schedules, rules, withoutPlan, comparison,
        fileAccounts: [...known.accounts].map(([name, { archived, openingBalanceCents }]) => ({ name, closed: archived, openingBalanceCents,
          count: entries.filter(e => e.account === name).length,
          balanceCents: openingBalanceCents + sum(entries.filter(e => e.account === name).map(e => e.amountCents)) })),
        ready: true };
    };
  },
};

function run(tx: DbOrTx, input: string, write: Awaited<ReturnType<Source<any>["open"]>>) {
  const { ready, ...report } = write(tx);
  return { ...report, fingerprint: ready && !report.refused.length ? revision(tx, input) + "." + hash(report) : null };
}

async function prepare<C extends Decisions>(source: Source<C>, { file, choices }: { file: File; choices: C }) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const input = createHash("sha256").update(bytes).update(hash(choices)).digest("hex");
  return { input, write: await source.open(bytes, choices) };
}

class Preview { constructor(readonly report: ReturnType<typeof run>) {} }

operation(importRouter, "GET", "/", "list_imports",
  "List the imports that still have something to undo, newest first, with the name of the file and how many entries each one added.", null, c => {
    const db = c.get("db");
    return c.json({ imports: db.all<{ id: number; at: number; operation: string; count: number; fileName: string | null }>(sql`
      SELECT id, at, operation, file_name AS fileName, (SELECT count(*) FROM json_each(${changes.rows}) WHERE value ->> '$.table' = 'transactions') AS count
      FROM ${changes} WHERE ${changes.operation} IN (SELECT value FROM json_each(${JSON.stringify(IMPORTS)}))
        AND ${changes.id} NOT IN (SELECT value FROM json_each(${JSON.stringify([...undoneChanges(db)])}))
        AND EXISTS (SELECT 1 FROM json_each(${changes.rows}) WHERE value ->> '$.after.id' IN (
          SELECT id FROM transactions UNION ALL SELECT id FROM accounts UNION ALL SELECT id FROM categories UNION ALL SELECT id FROM category_groups))
      ORDER BY id DESC`) });
  });

function importer<C extends Decisions>(source: Source<C>, path: "" | "/actual", preview: string, save: string, what: string) {
  const upload = z.strictObject({ file: z.file(), choices: source.choices });

  operation(importRouter, "POST", `${path}/preview`, preview,
    `Check ${what} and show what would be saved. Only an owner signed in on the web can import.`, upload, async (c, body) => {
      const { input, write } = await prepare(source, body);
      try {
        return recordChange(c.get("db"), tx => {
          assertLive(tx, signedIn(c));
          const report = run(tx, input, write);
          checkCommand(tx);
          throw new Preview(report);
        }).value;
      } catch (error) {
        if (error instanceof Preview) return c.json(error.report);
        throw error;
      }
    }, { multipart: true });

  operation(importRouter, "POST", path || "/", save,
    `Back up the ledger and save ${what} as previewed, as one change.`, upload.extend(fingerprinted), async (c, body) => {
      const db = c.get("db"), session = signedIn(c);
      const { input, write } = await prepare(source, body);
      assertLive(db, session);
      if (!body.fingerprint.startsWith(revision(db, input) + ".")) throw stale();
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
        if (!body.fingerprint.startsWith(revision(tx, input) + ".")) throw stale();
        const report = run(tx, input, write);
        if (report.fingerprint !== body.fingerprint) throw stale();
        ledgerOperation.getStore()!.change = { fileName: body.file.name.slice(-200) };
        return report.count;
      });
      return c.json({ changeId, count, backupAt });
    }, { multipart: true });
}

importer(csvSource, "", "preview_import", "import_csv", "a CSV");
importer(actualBudget, "/actual", "preview_actual_import", "import_actual", "an Actual export");
