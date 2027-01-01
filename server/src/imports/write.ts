import { and, eq, inArray, min, ne, or, sql } from "drizzle-orm";
import { z } from "zod";

import { withBalances } from "../accounts/balances.ts";
import { canonicalCreditCardPaymentsGroupId, stableId } from "../canonical_ids.ts";
import { ACCOUNT_KINDS, accounts, bootstrapReceipts, budgets, categories, categoryGroups, changes, payeeCategories, transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { householdToday, salaryDay } from "../ledger/settings.ts";
import { undoneChanges } from "../ledger/undo.ts";
import { monthContaining } from "../month.ts";
import { CCPAY_GROUP_NAME, computeBudgetPlan, saveCardEnvelope } from "../repos/budget.ts";
import type { DbOrTx } from "../repos/command.ts";
import { nameField, moneyField } from "../routes/_fields.ts";
import { normalizePayeeKey } from "../transactions/payee_memory.ts";
import { IMPORTS } from "./kinds.ts";
import { TRANSFER_PAYEE, transfers } from "./transfers.ts";

export interface Entry {
  row: number; account: string; date: string; amountCents: number; cleared: boolean;
  payeeName: string | null; notes: string | null; category: string | null; transferAccount: string | null;
  /** The bank's own line, when `payeeName` is the shop read from it. It identifies the entry, so a file imported before still matches. */
  printed?: { payeeName: string | null; notes: string | null };
  /** The category as the file names it. `category` then has its group in front, so the same name in two groups stays two categories. */
  grouped?: { group: string; name: string };
  /** The entry's own ID in the app it comes from. Without one, its content identifies it. */
  sourceId?: string;
}
export interface KnownCategory { id: string; name: string; hidden: boolean; sortOrder: number; group: { id: string; name: string; isIncome: boolean; sortOrder: number } }
/** What a budget file says about its entries that a CSV cannot. Accounts and categories go by the names the entries use. */
export interface Known {
  accounts: Map<string, { id: string; archived: boolean; openingBalanceCents: number; sortOrder: number }>;
  categories: Map<string, KnownCategory>;
  pairs: [number, number][];
  /** Transfers whose two sides do not match, so a person has to decide. */
  unclear: Entry[];
  /** Every entry of the file, with the ones a person leaves out. */
  all: Pick<Entry, "row" | "account" | "date" | "amountCents" | "category">[];
  plan: { assigned: { month: string; category: string; cents: number; carries: boolean }[]; held: Map<string, number> } | null;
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
    WHERE ${changes.operation} IN (SELECT value FROM json_each(${JSON.stringify(IMPORTS)}))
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
  for (const { id } of tx.select({ id: bootstrapReceipts.id }).from(bootstrapReceipts).where(eq(bootstrapReceipts.requestHash, STARTING_BALANCE)).all()) {
    if (wanted.has(id)) already.add(id);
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

const STARTING_BALANCE = "starting_balance";

/** Takes out the "Starting Balance" rows that can become an account's opening balance. Those that cannot stay ordinary entries, with the reason. */
function takeStartingBalances(tx: DbOrTx, rows: Pending[], entries: Pending[], choices: Choices, plans: Map<string, Exclude<Choices["accounts"][number], { action: "skip" }>>,
  before: Map<string, { openingBalanceCents: number }>) {
  const first = new Map(tx.select({ id: transactions.accountId, date: sql<string>`min(${transactions.date})` }).from(transactions)
    .where(inArray(transactions.accountId, [...plans.keys()])).groupBy(transactions.accountId).all().map(a => [a.id, a.date]));
  for (const { accountId, date } of rows) if (date < (first.get(accountId) ?? "9999")) first.set(accountId, date);
  const paired = new Set(choices.pairs.flat());
  const found = entries.filter(e => plain(e.payeeName ?? "") === "starting balance" && !paired.has(e.row));
  const perAccount = Map.groupBy(found, e => e.accountId);
  const taken = new Map<string, Pending>(), kept: { row: number; account: string; amountCents: number; reason: string }[] = [];
  const movable = new Map<string, number>();
  for (const e of found) {
    const choice = plans.get(e.accountId)!, old = before.get(e.accountId);
    const opening = choice.action === "new" ? choice.openingBalanceCents : old!.openingBalanceCents;
    let reason = perAccount.get(e.accountId)!.length > 1 ? "The account has more than one of these rows."
      : first.get(e.accountId)! < e.date ? "The account has entries from before that date."
      : !e.cleared ? "The row is still pending." : null;
    if (!reason) {
      movable.set(e.accountId, e.amountCents);
      // Keeping today's balance works the opening balance out again, so there is nothing to count twice.
      if (opening && (choice.action === "new" || choice.balance === "add")) reason = "The account already has a starting balance.";
    }
    if (reason) kept.push({ row: e.row, account: e.account, amountCents: e.amountCents, reason });
    else taken.set(e.accountId, e);
  }
  return { taken, kept, movable, found: found.length };
}

/** Categories with money both in and out. Only a person knows whether such a category is income or spending with refunds. */
function mixedCategories(entries: Entry[]) {
  const all = new Map<string, { name: string; inCount: number; inCents: number; outCount: number; outCents: number }>();
  for (const { category: name, amountCents } of entries) {
    if (!name || !amountCents) continue;
    const c = all.get(name) ?? { name, inCount: 0, inCents: 0, outCount: 0, outCents: 0 };
    all.set(name, c);
    if (amountCents > 0) { c.inCount++; c.inCents = safe(c.inCents + amountCents); }
    else { c.outCount++; c.outCents = safe(c.outCents - amountCents); }
  }
  return [...all.values()].filter(c => c.inCount && c.outCount).map(c => ({ ...c,
    /** The likelier answer, or null when the amounts and the number of entries point different ways. */
    income: c.inCents > c.outCents && c.inCount > c.outCount ? true
      : c.inCents <= c.outCents && c.inCount <= c.outCount ? false : null }));
}

const plain = (name: string) => name.trim().toLowerCase();

/** `entries` includes those left out as duplicates, because money in can still name their categories. */
function categoryWriter(tx: DbOrTx, entries: Entry[], choices: Choices, refused: Issue[], known?: Known) {
  const mapping = new Map(choices.categories.map(c => [c.name, c]));
  const inflows = new Map(choices.inflows.map(i => [i.row, i]));
  const existing = new Map(tx.select({ id: categories.id, group: categories.groupId, income: categoryGroups.isIncome })
    .from(categories).innerJoin(categoryGroups, eq(categories.groupId, categoryGroups.id)).all().map(c => [c.id, c]));
  const made = new Set<string>();
  const cardGroup = canonicalCreditCardPaymentsGroupId();
  const files = new Map(entries.flatMap(e => e.grouped ? [[e.category!, e.grouped] as const] : []));
  const ledgerGroups = files.size ? tx.select().from(categoryGroups).all().filter(g => g.id !== cardGroup) : [];
  /** The group a CSV names. One with spending in it can't hold income too, and the card payment group is the app's own. */
  function groupOf(name: string, income: boolean) {
    const group = files.get(name)?.group;
    if (!group || plain(group) === plain(CCPAY_GROUP_NAME)) return;
    if (income && files.entries().some(([other, f]) => f.group === group && !kindOf(other))) return;
    return ledgerGroups.find(g => g.isIncome === income && plain(g.name) === plain(group))
      ?? { id: stableId("import:group:" + income + ":" + group), name: group, isIncome: income, sortOrder: 0 };
  }
  function make(name: string, income: boolean) {
    const source = known?.categories.get(name);
    const group = source?.group.isIncome === income ? source.group : groupOf(name, income)
      ?? { id: stableId("import:group:" + income), name: income ? "Imported income" : "Imported expenses", isIncome: income, sortOrder: 0 };
    const ownName = files.get(name)?.name ?? name;
    const id = source?.group === group ? source.id : stableId("import:category:" + group.id + ":" + ownName);
    return { id, save() {
      if (made.has(id)) return;
      const { id: groupId, name: groupName, isIncome, sortOrder } = group;
      tx.insert(categoryGroups).values({ id: groupId, name: groupName, isIncome, sortOrder }).onConflictDoNothing().run();
      tx.insert(categories).values({ id, groupId, name: ownName, ...(source && { hidden: source.hidden, sortOrder: source.sortOrder }) }).run();
      made.add(id);
    } };
  }
  /** A budget file knows which categories are income. For a CSV a person says so. */
  const kindOf = (name: string) => known?.categories.get(name)?.group.isIncome ?? mapping.get(name)?.income;
  for (const [name, { categoryId, income }] of mapping) {
    const own = known?.categories.get(name)?.group.isIncome, found = existing.get(categoryId ?? "");
    if (own === undefined || ((income ?? own) === own && (!categoryId || (found?.income === own && found.group !== cardGroup)))) continue;
    refused.push({ row: 1, code: "invalid_category", reason: `${name} is ${own ? "an income" : "a spending"} category in this budget. Choose one of the same kind.` });
  }
  function categoryFor(entry: Entry) {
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
    const told = kindOf(name!);
    if (!inflow && entry.amountCents > 0 && !choice?.categoryId && told === undefined) {
      return refuse("inflow_category_kind", `Choose whether ${name} is income, or spending with refunds.`);
    }
    const income = inflow ? inflow.kind === "income" : told ?? false;
    const fresh = make(name ?? "", income);
    const id = categoryId ?? fresh.id;
    const found = existing.get(id);
    if (found && found.group !== cardGroup &&
        ((choice?.categoryId && told === undefined) || found.income === income)) return id;
    if (categoryId || found) return refuse("invalid_category", "Choose a matching category outside the card payment group.");
    fresh.save();
    return id;
  }
  /** Where a category of the file ended up, made now if no entry needed it. */
  function place(name: string) {
    const mapped = mapping.get(name)?.categoryId;
    if (mapped && existing.has(mapped)) return mapped;
    const own = make(name, kindOf(name)!);
    if (!existing.has(own.id)) own.save();
    return own.id;
  }
  return { categoryFor, place };
}

/** Brings the plan of a budget file into a ledger that has none. Returns the month of a 0 it had to add, if that changes a figure. */
function writePlan(tx: DbOrTx, entries: Entry[], known: Known, place: (name: string) => string) {
  const months = new Map<string, Map<string, number>>();
  const set = (id: string, month: string, cents: number) => {
    const byMonth = months.get(id) ?? new Map<string, number>();
    months.set(id, byMonth.set(month, safe((byMonth.get(month) ?? 0) + cents)));
  };
  for (const name of known.categories.keys()) place(name);
  const assigned = known.plan!.assigned.filter(a => a.cents);
  for (const { month, category, cents } of assigned) set(place(category), month, cents);
  // The plan starts at its first amount. A 0 in the month of the first entry keeps what was left over before that.
  const first = entries.reduce((min, e) => e.date < min ? e.date : min, "9999").slice(0, 7);
  const spending = [...known.categories.values()].find(c => !c.group.isIncome);
  const start = assigned.reduce((min, a) => a.month < min ? a.month : min, "9999");
  const save = tx.insert(budgets).values({ categoryId: sql.placeholder("categoryId"), month: sql.placeholder("month"), assignedCents: sql.placeholder("assignedCents") }).prepare();
  for (const [categoryId, byMonth] of months) for (const [month, assignedCents] of byMonth) save.run({ categoryId, month, assignedCents });
  if (!assigned.length || !spending || start <= first) return null;
  const available = () => JSON.stringify(computeBudgetPlan(tx, start, start + "-01").groups.map(g => g.categories.map(c => c.availableCents)));
  const without = available();
  tx.insert(budgets).values({ categoryId: place(spending.name), month: first, assignedCents: 0 }).run();
  return available() === without ? null : first;
}

/**
 * Without a budget file there is no first amount, and what past months left in a category would vanish once one is assigned.
 * A 0 in each category's first month keeps it, as `writePlan` does. A ledger that already has a plan keeps its figures.
 */
function startPlan(tx: DbOrTx, entries: Pending[]) {
  if (tx.select({ month: budgets.month }).from(budgets).where(ne(budgets.assignedCents, 0)).limit(1).get()) return;
  const startDay = salaryDay(tx);
  const current = monthContaining(householdToday(tx), startDay);
  const firsts = tx.select({ categoryId: categories.id, date: min(transactions.date) }).from(transactions)
    .innerJoin(categories, eq(categories.id, transactions.categoryId)).innerJoin(categoryGroups, eq(categoryGroups.id, categories.groupId))
    .where(and(eq(categoryGroups.isIncome, false), sql`${transactions.id} IN (SELECT value FROM json_each(${JSON.stringify(entries.map(e => e.id))}))`))
    .groupBy(categories.id).all();
  for (const { categoryId, date } of firsts) {
    const month = monthContaining(date!, startDay);
    if (month < current) tx.insert(budgets).values({ categoryId, month, assignedCents: 0 }).onConflictDoNothing().run();
  }
}

/** The caller owns the command and rolls it back for a preview or any refusal. */
export function writeImport(tx: DbOrTx, source: Entry[], choices: Choices & { startingBalances?: boolean }, known?: Known, withPlan = false) {
  const refused: Issue[] = [], skipped: Issue[] = [];
  const before = new Map(withBalances(tx, tx.select().from(accounts).all()).map(a => [a.id, a]));
  const targets = new Map(choices.accounts.map(c => [c.name, c]));
  const grouped = Map.groupBy(source, e => e.account);
  // An account with only an opening balance still counts.
  for (const name of known?.accounts.keys() ?? []) if (!grouped.has(name)) grouped.set(name, []);
  const rowOf = (name: string) => grouped.get(name)![0]?.row ?? 1;
  const plans = new Map<string, Exclude<Choices["accounts"][number], { action: "skip" }>>();
  const rows: Pending[] = [];
  const seen = new Map<string, number>();
  for (const [name, entries] of grouped) {
    const choice = targets.get(name);
    if (!choice || choice.action === "skip") {
      if (choice) for (const { row } of entries) skipped.push({ row, reason: "Account skipped." });
      else for (const row of entries.length ? entries.map(e => e.row) : [1]) refused.push({ row, code: "account_needed", reason: "Choose an account." });
      continue;
    }
    const id = choice.action === "new" ? known?.accounts.get(name)?.id ?? stableId("import:account:" + name) : choice.accountId;
    if (choice.action === "add" && !before.has(id)) throw new DomainError("Choose an existing account.", 400, "unknown_account");
    if (plans.has(id)) throw new DomainError("Choose a different destination for each account.", 400, "repeated_account");
    plans.set(id, choice);
    for (const e of entries) {
      if (e.sourceId) {
        rows.push({ ...e, accountId: id, id: stableId("import:entry:" + e.sourceId) });
        continue;
      }
      const content = JSON.stringify([id, e.date, e.amountCents, e.printed?.payeeName ?? e.payeeName, e.printed ? e.printed.notes : e.notes, e.grouped?.name ?? e.category, e.transferAccount]);
      const occurrence = (seen.get(content) ?? 0) + 1;
      seen.set(content, occurrence);
      rows.push({ ...e, accountId: id, id: stableId("import:entry:" + content + ":" + occurrence) });
    }
  }
  const { entries: selected, alreadyImported, deleted, likelyDuplicates } = selectEntries(tx, rows, choices, skipped);
  const starting = takeStartingBalances(tx, rows, known ? [] : selected, choices, plans, before);
  if (!choices.startingBalances) starting.taken.clear();
  const takenRows = new Set([...starting.taken.values()].map(e => e.row));
  const entries = takenRows.size ? selected.filter(e => !takenRows.has(e.row)) : selected;
  const { totals, undecided, count, transfers, place, mixed } =
    writeEntries(tx, takenRows.size ? rows.filter(e => !takenRows.has(e.row)) : rows, entries, known ? { ...choices, ...knownTransfers(known, entries, choices, refused) } : choices, refused, known);
  const updated = [];
  for (const [id, choice] of plans) {
    const old = before.get(id), startingCents = starting.taken.get(id)?.amountCents ?? 0;
    if (!old && choice.action === "new") {
      const { openingBalanceCents = choice.openingBalanceCents + startingCents, archived = false, sortOrder = 0 } = known?.accounts.get(choice.name) ?? {};
      const created = { id, name: choice.name, kind: choice.kind, openingBalanceCents, archived, sortOrder };
      tx.insert(accounts).values(created).run();
      if (created.kind === "credit_card") saveCardEnvelope(tx, created);
      updated.push(created);
    } else if (old) {
      const balance = choice.action === "add" ? choice.balance : undefined;
      if (!balance && (choice.action === "add" || totals.has(id) || undecided.has(id) || starting.taken.has(id))) {
        refused.push({ row: rowOf(choice.name),
          code: choice.action === "new" ? "account_exists" : "balance_mode_needed",
          reason: choice.action === "new"
            ? `${old.name} was imported before${old.archived ? " and is archived. Bring it back, then add to it" : ". Add to it"} instead of making a new account.`
            : "Choose whether to keep today's balance or add on top." });
      }
      const openingBalanceCents = safe(old.openingBalanceCents + (balance === "keep" ? -(totals.get(id) ?? 0) : startingCents));
      if (old.openingBalanceCents !== openingBalanceCents) tx.update(accounts).set({ openingBalanceCents }).where(eq(accounts.id, id)).run();
      updated.push({ ...old, openingBalanceCents });
    }
  }
  // A starting balance leaves no entry to recognise it by when the same file comes again. Undo takes this back with the rest.
  for (const e of starting.taken.values()) {
    tx.insert(bootstrapReceipts).values({ id: e.id, requestHash: STARTING_BALANCE, ids: { accounts: { [e.account]: e.accountId } }, month: e.date.slice(0, 7) }).run();
  }
  const addedMonth = withPlan ? writePlan(tx, entries, known!, place) : null;
  if (!known) startPlan(tx, entries);
  const balances = withBalances(tx, updated).map(a => {
    const old = before.get(a.id), choice = plans.get(a.id)!;
    const startingCents = starting.taken.get(a.id)?.amountCents ?? 0;
    const total = safe((totals.get(a.id) ?? 0) + (old ? startingCents : 0));
    const expected = choice.action === "new" && !old ? choice.balanceCents ?? safe(a.openingBalanceCents + total)
      : safe(old!.balanceCents + (choice.action === "add" && choice.balance === "keep" ? 0 : total));
    if (expected !== a.balanceCents) refused.push({ row: rowOf(choice.name),
      code: "balance_mismatch",
      reason: `The balance for ${choice.name} does not match the file.` });
    return { id: a.id, name: choice.name, kind: a.kind, beforeCents: old?.balanceCents ?? 0, afterCents: safe(a.balanceCents),
      oldOpeningBalanceCents: old?.openingBalanceCents ?? 0, openingBalanceCents: a.openingBalanceCents,
      clearedBalanceCents: safe(a.clearedBalanceCents),
      // With the entries that still need a decision, so a choice about the balance shows the real result.
      addedCents: safe(total + (old ? 0 : startingCents) + (undecided.get(a.id) ?? 0)),
      // What of that becomes the opening balance if today's balance is kept.
      startingCents: choices.startingBalances ? starting.movable.get(a.id) ?? 0 : 0 };
  });
  return { accounts: balances, refused, skipped, alreadyImported, deleted, likelyDuplicates, count, transfers, addedMonth, place, mixedCategories: mixed,
    startingBalances: { found: starting.found, taken: [...starting.taken.values()].map(e => ({ row: e.row, account: e.account, date: e.date, amountCents: e.amountCents })), kept: starting.kept } };
}

/** The file knows its transfers, so nothing is guessed from amounts. One whose other side stays out is an ordinary entry. */
function knownTransfers(known: Known, entries: Pending[], choices: Choices, refused: Issue[]) {
  const here = new Set(entries.map(e => e.row));
  const decided = new Set([...choices.ordinary, ...choices.pairs.flat()]);
  const pairs = known.pairs.filter(([a, b]) => !decided.has(a) && !decided.has(b) && here.has(a) && here.has(b));
  for (const e of known.unclear) {
    if (!decided.has(e.row) && here.has(e.row)) {
      refused.push({ row: e.row, code: "possible_transfer", reason: "The two sides of this transfer don't match. Choose the matching row or mark this as a separate entry.", entry: e });
    }
  }
  const linked = new Set([...pairs, ...choices.pairs].flat());
  return { pairs: [...pairs, ...choices.pairs], ordinary: entries.map(e => e.row).filter(row => !linked.has(row)) };
}

function writeEntries(tx: DbOrTx, all: Pending[], entries: Pending[], choices: Choices, refused: Issue[], known?: Known) {
  const links = transfers(entries, choices.pairs, choices.ordinary, refused);
  const { categoryFor, place } = categoryWriter(tx, all, choices, refused, known);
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
    insert.run({ ...e, categoryId, transferAccountId: null, transferGroupId: null, ...link, ...(link && (known || TRANSFER_PAYEE.test(e.payeeName ?? "")) && { payeeName: null }) });
    add(totals, e);
    const key = normalizePayeeKey(e.payeeName);
    if (key && categoryId && (memories.get(key)?.date ?? "") <= e.date) memories.set(key, { date: e.date, categoryId });
  }
  const remember = tx.insert(payeeCategories).values({
    normalizedPayee: sql.placeholder("normalizedPayee"), categoryId: sql.placeholder("categoryId"),
  }).onConflictDoNothing().prepare();
  for (const [normalizedPayee, { categoryId }] of memories) remember.run({ normalizedPayee, categoryId });
  const mixed = known ? [] : mixedCategories(entries.filter(e => !links.has(e.row)));
  return { totals, undecided, count, transfers: links.size / 2, place, mixed };
}
