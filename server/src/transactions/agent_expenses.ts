import { createHash } from "node:crypto";

import { and, asc, between, desc, eq, gte, inArray, isNull, ne, sql } from "drizzle-orm";

import type { ExpenseToken } from "../auth/expense_tokens.ts";
import { canonicalCreditCardPaymentsGroupId } from "../canonical_ids.ts";
import type { Db } from "../db/index.ts";
import { accounts, categories, categoryGroups, changes, expenseTokens, payeeCategories, transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { householdToday, moneyFormat, readSettings } from "../ledger/settings.ts";
import { undoChange } from "../ledger/undo.ts";
import { type DbOrTx, ledgerOperation, newId, recordChange } from "../repos/command.ts";
import { addDays, nowMs, todayInTimezone } from "../time.ts";
import { normalizePayeeKey } from "./payee_memory.ts";
import { listTags, tagSpelling } from "./tags.ts";

const DAILY_TRIES = 30;
const DAYS_BACK = 60;
const RETRY_MS = 10 * 60_000;
const UNDO_MS = 7 * 86_400_000;
export const EXPENSE_NOTE_MAX_CHARS = 200;

export interface NewExpense {
  amountCents: number;
  payee: string;
  account?: string;
  category?: string;
  date?: string;
  note?: string;
  tags?: string[];
  another?: boolean;
}

/** The names an expense can be filed under. Nothing here says how much money there is. */
export function expenseChoices(db: DbOrTx, access: ExpenseToken) {
  const open = db.select({ id: accounts.id, name: accounts.name }).from(accounts)
    .where(and(inArray(accounts.id, access.accountIds), eq(accounts.archived, false))).all();
  const { currencyCode, minorDigits } = readSettings(db);
  return {
    today: householdToday(db), currencyCode, minorDigits,
    accounts: access.accountIds.flatMap(id => open.filter(account => account.id === id)),
    categories: db.select({ id: categories.id, name: categories.name, group: categoryGroups.name }).from(categories)
      .innerJoin(categoryGroups, eq(categoryGroups.id, categories.groupId))
      .where(and(eq(categories.hidden, false), eq(categoryGroups.isIncome, false), eq(categoryGroups.isInvesting, false), ne(categoryGroups.id, canonicalCreditCardPaymentsGroupId())))
      .orderBy(asc(categoryGroups.sortOrder), asc(categories.sortOrder), asc(categories.name)).all(),
    tags: listTags(db).map(tag => tag.name),
  };
}

/** Finds one by ID or by name in any case. It never guesses. */
function find<T extends { id: string; name: string }>(kind: "account" | "category", wanted: string, choices: T[]): T {
  const fold = (text: string) => text.trim().toLocaleLowerCase("en-US");
  const byId = choices.find(choice => choice.id === wanted);
  const named = byId ? [byId] : choices.filter(choice => fold(choice.name) === fold(wanted));
  if (named.length === 1) return named[0]!;
  throw new DomainError(named.length ? `More than one ${kind} has this name. Send its ID.` : `This access has no ${kind} with this name.`,
    400, "unknown_" + kind, { choices });
}

/** Counts a try before anything is checked, because an "already logged" answer also says something about the ledger. */
function countTry(db: Db, access: ExpenseToken, today: string) {
  const { tries } = db.update(expenseTokens).set({
    triesOn: today, tries: sql`CASE WHEN ${expenseTokens.triesOn} = ${today} THEN ${expenseTokens.tries} + 1 ELSE 1 END`,
  }).where(eq(expenseTokens.id, access.id)).returning({ tries: expenseTokens.tries }).get()!;
  if (tries > DAILY_TRIES) throw new DomainError(`This access has reached its limit of ${DAILY_TRIES} tries for today. Log it in the app.`, 429, "daily_limit");
}

const addedId = sql<string>`json_extract(${changes.rows}, '$[0].after.id')`;
/** The changes in which this access added an expense. */
const addedBy = (accessId: string) => and(eq(changes.accessId, accessId), eq(changes.operation, "add_expense"));

export function addExpense(db: Db, access: ExpenseToken, input: NewExpense) {
  const { today, accounts: open, categories: spending, currencyCode, minorDigits } = expenseChoices(db, access);
  const money = moneyFormat({ currencyCode, minorDigits });
  countTry(db, access, today);
  if (input.amountCents > access.maxAmountCents) {
    throw new DomainError(`This access can add at most ${money(access.maxAmountCents)} at a time. Log it in the app.`, 400, "amount_too_large");
  }
  const date = input.date ?? today;
  if (date > today || date < addDays(today, -DAYS_BACK)) {
    throw new DomainError(`The date must be from ${addDays(today, -DAYS_BACK)} to ${today}.`, 400, "date_out_of_range");
  }
  if (!input.account && !open.length) throw new DomainError("This access has no account left to use. Ask an owner to choose one in Settings.", 409, "no_account");
  const account = input.account ? find("account", input.account, open) : open[0]!;
  const payeeKey = normalizePayeeKey(input.payee)!;
  const remembered = db.select({ id: payeeCategories.categoryId }).from(payeeCategories).where(eq(payeeCategories.normalizedPayee, payeeKey)).get()?.id;
  const category = input.category ? find("category", input.category, spending) : spending.find(choice => choice.id === remembered);
  const { has, set } = tagSpelling(db);
  const unknown = input.tags?.find(tag => !has(tag));
  if (unknown !== undefined) throw new DomainError("No transaction has one of these tags. Use one from the list, or leave it out.", 400, "unknown_tag", { choices: listTags(db).map(tag => tag.name) });

  // `another` is part of it, so a second bus ticket is not taken for a retry of the first.
  const requestHash = createHash("sha256").update(JSON.stringify([input.amountCents, date, payeeKey, account.id, input.note ?? "", input.another ?? false])).digest("hex");
  const at = nowMs();
  const id = newId();
  const { value } = ledgerOperation.run({ ...ledgerOperation.getStore()!, change: { accessId: access.id, requestHash } }, () => recordChange(db, tx => {
    const first = tx.select({ row: transactions }).from(changes).innerJoin(transactions, eq(transactions.id, addedId))
      .where(and(addedBy(access.id), eq(changes.requestHash, requestHash), gte(changes.at, at - RETRY_MS))).get();
    if (first) return { row: first.row, repeated: true };
    if (!input.another) {
      const same = tx.select({ date: transactions.date }).from(transactions)
        .where(and(eq(transactions.amountCents, -input.amountCents), isNull(transactions.transferGroupId), between(transactions.date, addDays(date, -1), addDays(date, 1)))).get();
      if (same) {
        throw new DomainError(`An expense of ${money(input.amountCents)} is already logged for ${same.date}. Ask whether this is another one. If it is, send it again with another: true.`,
          409, "already_logged", { date: same.date });
      }
    }
    // Inserted here and not with createTransaction, which can turn it into a card payment and changes the category remembered for the payee.
    const row = tx.insert(transactions).values({
      id, accountId: account.id, categoryId: category?.id ?? null, payeeName: input.payee, amountCents: -input.amountCents, date,
      notes: input.note || null, cleared: true, origin: "manual", tags: set(input.tags ?? []), createdAt: at, updatedAt: at,
    }).returning().get();
    return { row, repeated: false };
  }, { transactionIds: [id] }));
  const { row, repeated } = value;
  const named = (list: { id: string; name: string }[], wanted: string | null) => list.find(({ id }) => id === wanted)?.name ?? null;
  const expense = {
    id: row.id, amountCents: -row.amountCents, date: row.date, payee: row.payeeName, note: row.notes, tags: row.tags,
    account: named(open, row.accountId), category: named(spending, row.categoryId),
  };
  return {
    expense, repeated,
    summary: `${repeated ? "Already saved: " : ""}${money(expense.amountCents)} at ${expense.payee} on ${expense.date}, from ${expense.account ?? "another account"}, ${expense.category ?? "uncategorised"}.`,
  };
}

const isSuperseded = (error: unknown) => error instanceof DomainError && error.code === "change_superseded";
const live = (tx: DbOrTx, id: string) => tx.select().from(transactions).where(eq(transactions.id, id)).get();

/** Takes back one expense this access added. Saying it twice is fine. */
export function undoExpense(db: Db, access: ExpenseToken, id: string) {
  const change = db.select().from(changes).where(and(addedBy(access.id), eq(addedId, id))).get();
  if (!change) throw new DomainError("This access did not add an expense with this ID.", 404, "expense_not_found");
  if (change.at < nowMs() - UNDO_MS) throw new DomainError("This expense is more than 7 days old. Change it in the app.", 409, "expense_too_old");
  try {
    ledgerOperation.run({ ...ledgerOperation.getStore()!, change: { accessId: access.id, undoes: change.id } }, () => recordChange(db, tx => {
      if (live(tx, id)) undoChange(tx, change);
    }));
  } catch (error) {
    // The details name other rows of the ledger, which this access may not see.
    if (isSuperseded(error)) throw new DomainError("Somebody has changed this expense since. Change it in the app.", 409, "expense_changed");
    if (error instanceof DomainError) throw new DomainError("This expense can't be undone here. Change it in the app.", 409, "expense_changed");
    throw error;
  }
  return { id, undone: true };
}

/** Takes back everything an access added, in one change. An expense somebody has changed since stays, and is listed. */
export function undoAccess(db: Db, accessId: string) {
  const { value, changeId } = recordChange(db, tx => {
    let undone = 0;
    const kept: Array<{ id: string; date: string; payeeName: string | null; amountCents: number }> = [];
    for (const change of tx.select().from(changes).where(addedBy(accessId)).orderBy(desc(changes.id)).all()) {
      const row = live(tx, String(change.rows[0]!.after!.id));
      if (!row) continue;
      try {
        undoChange(tx, change);
        undone += 1;
      } catch (error) {
        // It checks the one row before it writes, so nothing is half undone.
        if (!isSuperseded(error)) throw error;
        kept.push({ id: row.id, date: row.date, payeeName: row.payeeName, amountCents: row.amountCents });
      }
    }
    return { undone, kept };
  });
  return { ...value, changeId };
}

/** How many expenses an access added today. */
export function addedToday(db: DbOrTx, accessId: string): number {
  const { timezone } = readSettings(db);
  const today = todayInTimezone(timezone);
  return db.select({ at: changes.at }).from(changes).where(and(addedBy(accessId), gte(changes.at, nowMs() - 2 * 86_400_000))).all()
    .filter(({ at }) => todayInTimezone(timezone, new Date(at)) === today).length;
}

/** The name of the access that added a transaction, as it was then. Null for one added any other way. */
export function accessThatAdded(db: DbOrTx, id: string): string | null {
  return db.select({ actor: changes.actor }).from(changes)
    .where(and(sql`${changes.accessId} IS NOT NULL`, eq(changes.operation, "add_expense"), eq(addedId, id))).get()?.actor ?? null;
}
