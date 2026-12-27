import { eq, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";

import { withBalances } from "../accounts/balances.ts";
import { canonicalCreditCardPaymentsGroupId, stableId } from "../canonical_ids.ts";
import { ACCOUNT_KINDS, accounts, categories, categoryGroups, changes, payeeCategories, transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { undoneChanges } from "../ledger/undo.ts";
import { saveCardEnvelope } from "../repos/budget.ts";
import type { DbOrTx } from "../repos/command.ts";
import { nameField, moneyField } from "../routes/_fields.ts";
import { normalizePayeeKey } from "../transactions/payee_memory.ts";
import { transfers } from "./transfers.ts";

export interface Entry {
  row: number; account: string; date: string; amountCents: number; cleared: boolean;
  payeeName: string | null; notes: string | null; category: string | null; transferAccount: string | null;
}
export interface Pending extends Entry { id: string; accountId: string }
export type RefusedCode =
  | "bad_row"
  | "unclosed_quote"
  | "bad_header"
  | "no_rows"
  | "account_needed"
  | "account_exists"
  | "balance_mode_needed"
  | "balance_mismatch"
  | "inflow_needs_category"
  | "inflow_category_kind"
  | "invalid_category"
  | "possible_transfer"
  | "transfer_notes_too_long"
  | "transfer_missing_pair"
  | "invalid_transfer_pair";

export interface Issue { row: number; reason: string; code?: RefusedCode; entry?: Entry; text?: string }

const row = z.int().positive();
const account = z.discriminatedUnion("action", [
  z.strictObject({ name: nameField, action: z.literal("skip") }),
  z.strictObject({ name: nameField, action: z.literal("new"), kind: z.enum(ACCOUNT_KINDS),
    openingBalanceCents: moneyField.default(0), balanceCents: moneyField.optional() }),
  z.strictObject({ name: nameField, action: z.literal("add"), accountId: z.uuid(),
    balance: z.enum(["keep", "add"]).optional() }),
]);
export const decisions = {
  accounts: z.array(account).refine(rows => new Set(rows.map(r => r.name)).size === rows.length, "Choose each account once").default([]),
  categories: z.array(z.strictObject({ name: nameField, categoryId: z.uuid().optional(), income: z.boolean().optional() }))
    .refine(rows => new Set(rows.map(r => r.name)).size === rows.length, "Choose each category once").default([]),
  inflows: z.array(z.strictObject({ row, category: nameField.optional(), categoryId: z.uuid().optional(), kind: z.enum(["income", "refund"]) })
      .refine(i => (i.category === undefined) !== (i.categoryId === undefined), "Choose an existing category or name a new one"))
    .refine(rows => new Set(rows.map(r => r.row)).size === rows.length, "Choose each inflow once").default([]),
  keepDuplicates: z.array(row).default([]), restoreDeleted: z.array(row).default([]),
  pairs: z.array(z.tuple([row, row])).default([]), ordinary: z.array(row).default([]),
  leaveOut: z.array(row).default([]),
};
type Choices = z.output<z.ZodObject<typeof decisions>>;

function safe(cents: number) {
  if (!Number.isSafeInteger(cents)) throw new DomainError("The total is out of range.", 422, "amount_out_of_range");
  return cents;
}

function previousImports(tx: DbOrTx, missing: string[]) {
  if (!missing.length) return new Set<string>();
  const undone = undoneChanges(tx);
  const rows = tx.all<{ id: string }>(sql`
    SELECT item.value ->> '$.after.id' AS id
    FROM ${changes}, json_each(${changes.rows}) AS item
    WHERE ${changes.operation} = 'import_csv'
      AND ${changes.id} NOT IN (SELECT value FROM json_each(${JSON.stringify([...undone])}))
      AND item.value ->> '$.table' = 'transactions' AND item.value ->> '$.before' IS NULL
      AND item.value ->> '$.after.id' IN (SELECT value FROM json_each(${JSON.stringify(missing)}))`);
  return new Set(rows.map(r => r.id));
}

function selectEntries(tx: DbOrTx, rows: Pending[], choices: Choices, skipped: Issue[]) {
  const already = new Set<string>(), matches = new Map<string, string[]>();
  const key = (r: { accountId: string; date: string; amountCents: number }) => r.accountId + ":" + r.date + ":" + r.amountCents;
  const wanted = new Set(rows.map(r => r.id));
  const accountIds = [...new Set(rows.map(r => r.accountId))];
  for (const r of tx.select({ id: transactions.id, accountId: transactions.accountId, date: transactions.date, amountCents: transactions.amountCents })
    .from(transactions).where(or(inArray(transactions.accountId, accountIds),
      sql`${transactions.id} IN (SELECT value FROM json_each(${JSON.stringify([...wanted])}))`)).orderBy(transactions.id).all()) {
    if (wanted.has(r.id)) already.add(r.id);
    else {
      const list = matches.get(key(r)) ?? [];
      list.push(r.id);
      matches.set(key(r), list);
    }
  }
  const previous = previousImports(tx, [...wanted].filter(id => !already.has(id)));
  const restore = new Set(choices.restoreDeleted), keep = new Set(choices.keepDuplicates);
  const deleted: Pending[] = [], duplicates: (Pending & { matchId: string })[] = [];
  let totalCents = 0, alreadyImported = 0;
  const entries = rows.filter(e => {
    if (already.has(e.id)) {
      alreadyImported++;
      skipped.push({ row: e.row, reason: "Already imported." });
      return false;
    }
    if (previous.has(e.id) && !restore.has(e.row)) {
      deleted.push(e);
      skipped.push({ row: e.row, reason: "Deleted since the last import." });
      return false;
    }
    const matchId = matches.get(key(e))?.pop();
    if (!matchId || keep.has(e.row)) return true;
    duplicates.push({ ...e, matchId });
    totalCents = safe(totalCents + Math.abs(e.amountCents));
    skipped.push({ row: e.row, reason: "Likely duplicate." });
    return false;
  });
  return { entries, alreadyImported, deleted, likelyDuplicates: { count: duplicates.length, totalCents, rows: duplicates } };
}

function categoryWriter(tx: DbOrTx, entries: Entry[], choices: Choices, refused: Issue[]) {
  const spent = new Set(entries.filter(e => e.amountCents < 0).map(e => e.category));
  const mapping = new Map(choices.categories.map(c => [c.name, c]));
  const inflows = new Map(choices.inflows.map(i => [i.row, i]));
  const existing = new Map(tx.select({ id: categories.id, group: categories.groupId, income: categoryGroups.isIncome })
    .from(categories).innerJoin(categoryGroups, eq(categories.groupId, categoryGroups.id)).all().map(c => [c.id, c]));
  const made = new Set<string>();
  const cardGroup = canonicalCreditCardPaymentsGroupId();
  return (entry: Entry) => {
    function refuse(code: RefusedCode, reason: string) {
      refused.push({ row: entry.row, code, reason, entry });
    }
    const inflow = entry.amountCents > 0 && !entry.category ? inflows.get(entry.row) : undefined;
    const name = entry.category ?? inflow?.category;
    if (!name && !inflow) {
      if (entry.amountCents > 0) return refuse("inflow_needs_category", "Choose income or refund and its category.");
      return null;
    }
    const choice = inflow ? undefined : mapping.get(name!);
    const categoryId = inflow?.categoryId ?? choice?.categoryId;
    if (!inflow && !spent.has(name!) && !choice?.categoryId && choice?.income === undefined) {
      return refuse("inflow_category_kind", `Choose whether ${name} is income or refunds.`);
    }
    const income = inflow ? inflow.kind === "income" : choice?.income ?? false;
    const groupId = stableId("import:group:" + income);
    const id = categoryId ?? stableId("import:category:" + groupId + ":" + name);
    const found = existing.get(id);
    if (found && found.group !== cardGroup &&
        ((choice?.categoryId && choice.income === undefined) || found.income === income)) return id;
    if (categoryId || found) return refuse("invalid_category", "Choose a matching category outside the card payment group.");
    if (!made.has(id)) {
      tx.insert(categoryGroups).values({ id: groupId, name: income ? "Imported income" : "Imported expenses", isIncome: income }).onConflictDoNothing().run();
      tx.insert(categories).values({ id, groupId, name: name! }).run();
      made.add(id);
    }
    return id;
  };
}

/** The caller owns the command and rolls it back for a preview or any refusal. */
export function writeImport(tx: DbOrTx, source: Entry[], choices: Choices) {
  const refused: Issue[] = [], skipped: Issue[] = [];
  const before = new Map(withBalances(tx, tx.select().from(accounts).all()).map(a => [a.id, a]));
  const targets = new Map(choices.accounts.map(c => [c.name, c]));
  const grouped = Map.groupBy(source, e => e.account);
  const plans = new Map<string, Exclude<Choices["accounts"][number], { action: "skip" }>>();
  const rows: Pending[] = [];
  const seen = new Map<string, number>();
  for (const [name, entries] of grouped) {
    const choice = targets.get(name);
    if (!choice || choice.action === "skip") {
      for (const { row } of entries) {
        if (choice) skipped.push({ row, reason: "Account skipped." });
        else refused.push({ row, code: "account_needed", reason: "Choose an account." });
      }
      continue;
    }
    const id = choice.action === "new" ? stableId("import:account:" + name) : choice.accountId;
    if (choice.action === "add" && !before.has(id)) throw new DomainError("Choose an existing account.", 400, "unknown_account");
    if (plans.has(id)) throw new DomainError("Choose a different destination for each account.", 400, "repeated_account");
    plans.set(id, choice);
    for (const e of entries) {
      const content = JSON.stringify([id, e.date, e.amountCents, e.payeeName, e.notes, e.category, e.transferAccount]);
      const occurrence = (seen.get(content) ?? 0) + 1;
      seen.set(content, occurrence);
      rows.push({ ...e, accountId: id, id: stableId("import:entry:" + content + ":" + occurrence) });
    }
  }
  const { entries, alreadyImported, deleted, likelyDuplicates } = selectEntries(tx, rows, choices, skipped);
  const { totals, undecided, count, transfers } = writeEntries(tx, entries, choices, refused);
  const updated = [];
  for (const [id, choice] of plans) {
    const old = before.get(id);
    if (!old && choice.action === "new") {
      const created = { id, name: choice.name, kind: choice.kind, openingBalanceCents: choice.openingBalanceCents, sortOrder: 0 };
      tx.insert(accounts).values(created).run();
      if (created.kind === "credit_card") saveCardEnvelope(tx, created);
      updated.push(created);
    } else if (old) {
      const balance = choice.action === "add" ? choice.balance : undefined;
      if (!balance && (choice.action === "add" || totals.has(id) || undecided.has(id))) {
        refused.push({ row: grouped.get(choice.name)![0]!.row,
          code: choice.action === "new" ? "account_exists" : "balance_mode_needed",
          reason: choice.action === "new"
            ? `${old.name} was imported before${old.archived ? " and is archived. Bring it back, then add to it" : ". Add to it"} instead of making a new account.`
            : "Choose whether to keep today's balance or add on top." });
      }
      const openingBalanceCents = safe(old.openingBalanceCents - (balance === "keep" ? totals.get(id) ?? 0 : 0));
      if (old.openingBalanceCents !== openingBalanceCents) tx.update(accounts).set({ openingBalanceCents }).where(eq(accounts.id, id)).run();
      updated.push({ ...old, openingBalanceCents });
    }
  }
  const balances = withBalances(tx, updated).map(a => {
    const old = before.get(a.id), choice = plans.get(a.id)!;
    const total = totals.get(a.id) ?? 0;
    const expected = choice.action === "new" && !old ? choice.balanceCents ?? safe(choice.openingBalanceCents + total)
      : safe(old!.balanceCents + (choice.action === "add" && choice.balance === "keep" ? 0 : total));
    if (expected !== a.balanceCents) refused.push({ row: grouped.get(choice.name)![0]!.row,
      code: "balance_mismatch",
      reason: `The balance for ${choice.name} does not match the file.` });
    return { id: a.id, name: choice.name, kind: a.kind, beforeCents: old?.balanceCents ?? 0, afterCents: safe(a.balanceCents),
      oldOpeningBalanceCents: old?.openingBalanceCents ?? 0, openingBalanceCents: a.openingBalanceCents,
      clearedBalanceCents: safe(a.clearedBalanceCents),
      // With the entries that still need a decision, so a choice about the balance shows the real result.
      addedCents: safe(total + (undecided.get(a.id) ?? 0)) };
  });
  return { accounts: balances, refused, skipped, alreadyImported, deleted, likelyDuplicates, count, transfers };
}

function writeEntries(tx: DbOrTx, entries: Pending[], choices: Choices, refused: Issue[]) {
  const links = transfers(entries, choices.pairs, choices.ordinary, refused);
  const categoryFor = categoryWriter(tx, entries, choices, refused);
  const unresolved = new Set(refused.map(issue => issue.row));
  let count = 0;
  const memories = new Map<string, { date: string; categoryId: string }>();
  const totals = new Map<string, number>(), undecided = new Map<string, number>();
  const add = (sums: Map<string, number>, e: Pending) => sums.set(e.accountId, safe((sums.get(e.accountId) ?? 0) + e.amountCents));
  const insert = tx.insert(transactions).values({
    id: sql.placeholder("id"), accountId: sql.placeholder("accountId"), date: sql.placeholder("date"),
    payeeName: sql.placeholder("payeeName"), amountCents: sql.placeholder("amountCents"), notes: sql.placeholder("notes"),
    cleared: sql.placeholder("cleared"), categoryId: sql.placeholder("categoryId"), transferAccountId: sql.placeholder("transferAccountId"),
    transferGroupId: sql.placeholder("transferGroupId"),
  }).prepare();
  for (const e of entries) {
    const link = links.get(e.row);
    const categoryId = link ? null : unresolved.has(e.row) ? undefined : categoryFor(e);
    if (categoryId === undefined) {
      add(undecided, e);
      continue;
    }
    count++;
    insert.run({ ...e, categoryId, transferAccountId: null, transferGroupId: null, ...link });
    add(totals, e);
    const key = normalizePayeeKey(e.payeeName);
    if (key && categoryId && (memories.get(key)?.date ?? "") <= e.date) memories.set(key, { date: e.date, categoryId });
  }
  const remember = tx.insert(payeeCategories).values({
    normalizedPayee: sql.placeholder("normalizedPayee"), categoryId: sql.placeholder("categoryId"),
  }).onConflictDoNothing().prepare();
  for (const [normalizedPayee, { categoryId }] of memories) remember.run({ normalizedPayee, categoryId });
  return { totals, undecided, count, transfers: links.size / 2 };
}
