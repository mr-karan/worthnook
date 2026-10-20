import { createHash } from "node:crypto";

import { eq } from "drizzle-orm";

import { categoriseWithModel } from "../ai/category_suggestions.ts";
import { listUsers } from "../auth/users.ts";
import type { AppConfig } from "../config.ts";
import type { Db } from "../db/index.ts";
import { accounts, categories, categoryGroups } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { currencyDigits } from "../ledger/currencies.ts";
import { log } from "../log.ts";
import { compileEnabled, runRulesTraced } from "../rules/engine.ts";
import { resolveCategory } from "../transactions/category_suggester.ts";
import { detectCardPayment } from "../transactions/card_payments.ts";
import { readDocument, type StatementFile } from "./extract/document.ts";
import { readRowsFromImages, readRowsFromText } from "./extract/model_rows.ts";
import type { ReadRows, RefusalReason, StatementRow } from "./extract/types.ts";
import { buildStatementReconciliation, type ReconcileLineInput, type ReconciledLine } from "./reconciliation.ts";

const MAX_STATEMENT_ROWS = 2_000;
const MODEL_CATEGORY_BATCH = 50;

export type CategorySource = "rule" | "learned" | "dictionary" | "history" | "model" | "none";

/** What a person decides about a read row. Only `new` and `card_payment` can be booked. */
export type ReadRowStatus = "new" | "card_payment" | "recorded" | "possible_duplicate";

export interface ReadStatementRow {
  status: ReadRowStatus;
  /** Send unchanged to `/import/confirm`. */
  line: ReconcileLineInput;
  source: number;
  description: string;
  balanceCents: number | null;
  reference: string | null;
  /** False when no extracted text confirms the row; a person checks it before booking. */
  verified: boolean;
  categoryId: string | null;
  categorySource: CategorySource;
  /** The ledger rows it is (`recorded`) or may be (`possible_duplicate`); empty otherwise. */
  transactionIds: string[];
  bookable: boolean;
  selectedByDefault: boolean;
}

export interface RefusedStatementRow {
  status: "refused";
  source: number;
  /** The text the server read on that line. */
  description: string;
  reason: RefusalReason;
  /** Why the server refused the line, for a person. */
  refusal: string;
  bookable: false;
  selectedByDefault: false;
}

export interface StatementUpload {
  accountId: string;
  currency: string;
  /** What the model read: extracted text it was grounded against, or page images it was not. */
  source: "text" | "images";
  /** Every line the model read, in file order: rows to judge and rows the server refused. */
  rows: (ReadStatementRow | RefusedStatementRow)[];
  balanceCheck: BalanceCheck;
}

export interface BalanceCheck {
  openingBalanceCents: number | null;
  closingBalanceCents: number | null;
  /** Signed sum of every read row; negative is money out. */
  netCents: number;
  status: "agrees" | "differs" | "unknown";
  /** Printed closing balance minus the one the rows lead to. Zero unless `differs`. */
  differenceCents: number;
}

const REFUSAL_TEXT: Record<RefusalReason, string> = {
  date_unreadable: "The date is not readable.",
  amount_unreadable: "The amount is not readable.",
  line_not_in_text: "The line is not in the file.",
  amount_not_in_text: "The amount is not on this line.",
  balance_not_in_text: "The balance is not on this line.",
  date_not_in_text: "The date is not on this line.",
  sign_conflicts_with_balance: "The running balance shows the other direction.",
  sign_conflicts_with_marker: "The Dr or Cr after the amount shows the other direction.",
};

/** A card payment is a stored counterpart reconciliation proposes to pair, or the shared classifier's signal on the line. */
function readRowStatus(item: ReconciledLine, cardPayment: boolean): { status: ReadRowStatus; transactionIds: string[] } {
  switch (item.status) {
    case "matched":
      return { status: "recorded", transactionIds: item.transactionIds };
    case "ambiguous":
      return { status: "possible_duplicate", transactionIds: item.candidateTransactionIds.flat() };
    case "missing":
      return { status: item.proposedTransfer || cardPayment ? "card_payment" : "new", transactionIds: [] };
  }
}

/** Whole-row sign of balance change against amount: +1 for a bank account, -1 for a card that prints what is owed. */
type Polarity = 1 | -1;

function chronological(rows: StatementRow[]): StatementRow[] {
  const first = rows[0]?.date ?? "";
  const last = rows.at(-1)?.date ?? "";
  return first > last ? [...rows].reverse() : rows;
}

/** Each consecutive pair whose balance moved by exactly the row's amount votes on polarity; a row voting against the majority has the wrong sign. */
function balanceVotes(rows: StatementRow[]): { polarity: Polarity | null; against: Set<StatementRow> } {
  const votes: { row: StatementRow; vote: Polarity }[] = [];
  for (let i = 1; i < rows.length; i++) {
    const previous = rows[i - 1]!.balanceCents;
    const current = rows[i]!.balanceCents;
    if (previous === null || current === null) continue;
    const delta = current - previous;
    if (delta === 0 || Math.abs(delta) !== Math.abs(rows[i]!.amountCents)) continue;
    votes.push({ row: rows[i]!, vote: Math.sign(delta) === Math.sign(rows[i]!.amountCents) ? 1 : -1 });
  }
  const positive = votes.filter((item) => item.vote === 1).length;
  const negative = votes.length - positive;
  if (votes.length < 2 || positive === negative) return { polarity: null, against: new Set() };
  const polarity: Polarity = positive > negative ? 1 : -1;
  return { polarity, against: new Set(votes.filter((item) => item.vote !== polarity).map((item) => item.row)) };
}

function balanceCheck(read: ReadRows, polarity: Polarity): BalanceCheck {
  const rows = chronological(read.rows);
  const netCents = rows.reduce((sum, row) => sum + row.amountCents, 0);
  const first = rows[0];
  const last = rows.at(-1);
  const openingBalanceCents = read.openingBalanceCents
    ?? (first?.balanceCents != null ? first.balanceCents - polarity * first.amountCents : null);
  const closingBalanceCents = read.closingBalanceCents ?? last?.balanceCents ?? null;
  if (openingBalanceCents === null || closingBalanceCents === null) {
    return { openingBalanceCents, closingBalanceCents, netCents, status: "unknown", differenceCents: 0 };
  }
  const differenceCents = closingBalanceCents - (openingBalanceCents + polarity * netCents);
  return { openingBalanceCents, closingBalanceCents, netCents, status: differenceCents === 0 ? "agrees" : "differs", differenceCents };
}

/** A text row's id is what its line prints, so a re-read never mints a second id and a PDF line and its CSV twin share one; a scan falls back to the model's reading. An occurrence count separates identical lines. */
function importedIds(rows: StatementRow[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    // Unchanged since stored rows hold ids built from this exact string.
    const key = row.printed !== null
      ? [row.amountCents, `${row.printed.dates.join(",")}|${row.printed.figures.join(",")}`].join("|")
      : [row.date, row.amountCents, row.balanceCents ?? "", row.reference ?? "", row.description.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")].join("|");
    const occurrence = (seen.get(key) ?? 0) + 1;
    seen.set(key, occurrence);
    const hash = createHash("sha256").update(occurrence === 1 ? key : `${key}#${occurrence}`).digest("hex").slice(0, 32);
    return `statement:${hash}`;
  });
}

async function suggestCategories(
  db: Db,
  config: AppConfig,
  accountKind: string,
  lines: ReconcileLineInput[],
): Promise<Map<string, { categoryId: string | null; source: CategorySource }>> {
  const categoryList = db.select({ id: categories.id, name: categories.name, group: categoryGroups.name })
    .from(categories).innerJoin(categoryGroups, eq(categories.groupId, categoryGroups.id)).all();
  const compiled = compileEnabled(db);
  const answers = new Map<string, { categoryId: string | null; source: CategorySource }>();
  const unresolved: ReconcileLineInput[] = [];
  for (const line of lines) {
    const { txn: ruled, trace } = runRulesTraced(db, { payeeName: line.payee, notes: line.notes, amountCents: line.amountCents, categoryId: null }, compiled);
    const resolved = resolveCategory(db, { ruledCategoryId: ruled.categoryId, payeeName: ruled.payeeName, categories: categoryList,
      charge: { notes: ruled.notes ?? null, amountCents: line.amountCents, accountKind } });
    if (resolved.categoryId === null || resolved.source === "none" || resolved.source === "hint") {
      unresolved.push(line);
      continue;
    }
    const learned = resolved.source === "rule" && trace.findLast((application) => application.changes.some(
      (change) => change.field === "categoryId" && change.after === resolved.categoryId))?.triggerType === "learned";
    answers.set(line.lineId, { categoryId: resolved.categoryId, source: learned ? "learned" : resolved.source });
  }
  if (!config.ai.enabled || unresolved.length === 0) return answers;
  for (let start = 0; start < unresolved.length; start += MODEL_CATEGORY_BATCH) {
    const batch = unresolved.slice(start, start + MODEL_CATEGORY_BATCH);
    try {
      const { suggestions } = await categoriseWithModel(config, categoryList, batch.map((line) => ({
        transactionId: line.lineId, payee: line.payee, notes: line.notes, amountCents: line.amountCents,
        accountKind, date: line.date, examples: [], corrections: [],
      })));
      for (const suggestion of suggestions) {
        if (suggestion.categoryId) answers.set(suggestion.transactionId, { categoryId: suggestion.categoryId, source: "model" });
      }
    } catch (error) {
      log.warn("statement_categories_failed", { error: error instanceof Error ? error.name : "unknown" });
    }
  }
  return answers;
}

/** Read-only: the file, its text and its password live only for this call. */
export async function readStatementUpload(
  db: Db,
  config: AppConfig,
  accountId: string,
  file: StatementFile,
  password: string | undefined,
): Promise<StatementUpload> {
  const account = db.select().from(accounts).where(eq(accounts.id, accountId)).get();
  if (!account) throw new DomainError("Account not found", 404, "not_found");
  const plan = { code: config.defaultCurrency, minorDigits: config.currencyMinorDigits };
  const currency = currencyDigits(db, plan, account.currencyCode ?? plan.code);
  const householdNames = listUsers(db).map((user) => user.name);

  const document = await readDocument(file, password);
  if (!config.ai.enabled) {
    throw new DomainError("Reading a statement needs AI, and AI is not configured on this server.", 503, "ai_not_configured");
  }
  const source: StatementUpload["source"] = document.kind === "lines" ? "text" : "images";
  let read = document.kind === "lines"
    ? await readRowsFromText(config, document.lines, currency.minorDigits, householdNames)
    : await readRowsFromImages(config, document.pngBase64, currency.minorDigits, householdNames);
  if (read.rows.length > MAX_STATEMENT_ROWS) {
    throw new DomainError(`A statement can have at most ${MAX_STATEMENT_ROWS} rows. Split the file by month.`, 413, "statement_too_long");
  }

  const ordered = chronological(read.rows);
  const votes = balanceVotes(ordered);
  const polarity: Polarity = votes.polarity ?? (account.kind === "credit_card" ? -1 : 1);
  if (votes.against.size > 0) {
    read = {
      ...read,
      rows: read.rows.filter((row) => !votes.against.has(row)),
      refused: [...read.refused, ...[...votes.against].map((row) => ({ source: row.source, text: row.description, reason: "sign_conflicts_with_balance" as const }))]
        .sort((a, b) => a.source - b.source),
    };
  }

  const ids = importedIds(read.rows);
  const lines: ReconcileLineInput[] = read.rows.map((row, index) => ({
    lineId: `line-${index + 1}`,
    importedId: ids[index]!,
    date: row.date,
    amountCents: row.amountCents,
    payee: row.payee,
    notes: row.description !== "" && row.description !== row.payee ? row.description.slice(0, 4_096) : null,
  }));
  const printedDates = new Map(lines.flatMap((line, index) => {
    const printed = read.rows[index]!.printed;
    return printed ? [[line.lineId, printed.dates] as const] : [];
  }));
  const report = buildStatementReconciliation(db, accountId, lines, printedDates);
  const missing = report.lines.filter((item) => item.status === "missing").map((item) => item.line);
  const categories = await suggestCategories(db, config, account.kind, missing);

  const readRows = report.lines.map((item, index): ReadStatementRow => {
    const row = read.rows[index]!;
    const line = item.line;
    const category = categories.get(line.lineId);
    const cardPayment = detectCardPayment({ payeeName: line.payee, notes: line.notes, amountCents: line.amountCents, accountKind: account.kind }) !== null;
    const { status, transactionIds } = readRowStatus(item, cardPayment);
    return {
      status,
      line,
      source: row.source,
      description: row.description,
      balanceCents: row.balanceCents,
      reference: row.reference,
      verified: row.verified,
      categoryId: category?.categoryId ?? null,
      categorySource: category?.source ?? "none",
      transactionIds,
      bookable: status === "new" || status === "card_payment",
      selectedByDefault: status === "new" && row.verified,
    };
  });
  const refusedRows = read.refused.map((item): RefusedStatementRow => ({
    status: "refused", source: item.source, description: item.text, reason: item.reason, refusal: REFUSAL_TEXT[item.reason],
    bookable: false, selectedByDefault: false,
  }));

  return {
    accountId,
    currency: currency.code,
    source,
    rows: [...readRows, ...refusedRows].sort((a, b) => a.source - b.source),
    balanceCheck: balanceCheck(read, polarity),
  };
}
