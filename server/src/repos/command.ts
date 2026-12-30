import { AsyncLocalStorage } from "node:async_hooks";

import { and, eq, inArray, max } from "drizzle-orm";
import { canonicalCreditCardPaymentsGroupId } from "../canonical_ids.ts";
import { categories, changes, transactions } from "../db/schema.ts";
import type { User } from "../auth/owner.ts";
import type { Db } from "../db/index.ts";
import { ProjectionValidationError, type TransactionScope, validateProjectedState } from "../db/integrity.ts";
import { DomainError } from "../errors.ts";
import { dependencies } from "../ledger/undo_reasons.ts";
import { refuseCurrencyChange, refuseMemberSettings } from "../ledger/settings.ts";
import { readJournal, type RowChange, startJournal } from "../ledger/journal.ts";
import { nowMs } from "../time.ts";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export type DbOrTx = Db | Tx;

type CommandContext = { tx: DbOrTx; scope?: TransactionScope };
interface LedgerOperation {
  name: string;
  actor: () => string | null;
  /** Set when somebody signed in did it, and not an app or token. */
  person?: User;
  change?: { requestId?: string; requestHash?: string; undoes?: number; accessId?: string; fileName?: string };
}
export const ledgerOperation = new AsyncLocalStorage<LedgerOperation>();
type Listener = (operation?: string) => void;
const observers = new WeakMap<DbOrTx, Set<Listener>>();

export function onLedgerChange(db: DbOrTx, listener: Listener) {
  const listeners = observers.get(db) ?? new Set();
  observers.set(db, listeners);
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Save old groups too, so detaching a leg cannot leave an unchecked orphan.
function includeScope(context: CommandContext, scope?: TransactionScope) {
  if (!context.scope || !scope?.transactionIds.length) {
    context.scope = undefined;
    return;
  }
  if (scope.transactionIds.every(id => context.scope!.transactionIds.includes(id)) && !scope.transferGroupIds?.length) return;
  const old = context.tx.select({ group: transactions.transferGroupId }).from(transactions)
    .where(inArray(transactions.id, [...scope.transactionIds])).all();
  context.scope = {
    transactionIds: [...context.scope.transactionIds, ...scope.transactionIds],
    transferGroupIds: [...context.scope.transferGroupIds ?? [], ...scope.transferGroupIds ?? [],
      ...old.flatMap(row => row.group === null ? [] : [row.group])],
  };
}

const commandContext = new AsyncLocalStorage<CommandContext>();

const ASYNC_CALLBACK =
  "a recordCommand callback must be synchronous and cannot return a Promise";

/** An async callback's continuation would write outside the transaction and past `validateProjectedState`, so the type bans it. */
type Synchronous<T> = T extends PromiseLike<unknown> ? typeof ASYNC_CALLBACK : T;

function isThenable(value: unknown): boolean {
  if (value === null) return false;
  if (typeof value !== "object" && typeof value !== "function") return false;
  return typeof (value as { then?: unknown }).then === "function";
}

/** Anything that outlives the command (closure, timer, escaped async continuation) throws instead of writing. */
function sealHandle(tx: DbOrTx): { handle: DbOrTx; seal: () => void } {
  let open = true;
  const handle = new Proxy(tx, {
    get(target, property) {
      if (!open) {
        throw new Error(
          `command handle used after the command has ended (.${String(property)})`,
        );
      }
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return {
    handle,
    seal: () => {
      open = false;
    },
  };
}

function runInCommand<T>(tx: DbOrTx, callback: (tx: DbOrTx) => T): T {
  const { handle, seal } = sealHandle(tx);
  let value: T;
  try {
    value = callback(handle);
  } finally {
    // Sealed before the throw so a later microtask finds a dead handle.
    seal();
  }
  if (isThenable(value)) throw new Error(ASYNC_CALLBACK);
  return value;
}

/** A card payment envelope takes its activity from the card, so a purchase filed there would go uncounted and leave Ready to Assign short. */
function refusePaymentEnvelopes(tx: DbOrTx, rows: RowChange[]) {
  const filed = rows.flatMap(({ table, before, after }) => ["transactions", "recurrences", "payee_categories"].includes(table)
    && after?.categoryId && after.categoryId !== before?.categoryId ? [String(after.categoryId)] : []);
  if (filed.length && tx.select({ id: categories.id }).from(categories)
    .where(and(inArray(categories.id, [...new Set(filed)]), eq(categories.groupId, canonicalCreditCardPaymentsGroupId()))).get()) {
    throw new DomainError("This category only holds money for the card's bill. Choose what the money was spent on. Record a card payment as a transfer to the card.", 409, "card_payment_category");
  }
}

/** Every check a command must pass before it commits, and the rows it changed. */
export function checkCommand(tx: DbOrTx, scope?: TransactionScope): RowChange[] {
  try {
    validateProjectedState(tx, scope);
  } catch (error) {
    if (error instanceof ProjectionValidationError && ledgerOperation.getStore()?.change?.undoes) throw dependencies(tx);
    throw error;
  }
  const rows = readJournal(tx);
  refusePaymentEnvelopes(tx, rows);
  refuseCurrencyChange(tx, rows);
  refuseMemberSettings(rows, ledgerOperation.getStore()?.person);
  return rows;
}

/** A nested call joins the outer transaction, so one command commits, rolls back and validates once. */
export function recordCommand<T>(db: DbOrTx, callback: (tx: DbOrTx) => Synchronous<T>, scope?: TransactionScope): T {
  return recordChange(db, callback, scope).value;
}

/** `recordCommand`, with the ID to undo it by. Null if nothing changed, or inside another command, whose change covers this one. */
export function recordChange<T>(
  db: DbOrTx,
  callback: (tx: DbOrTx) => Synchronous<T>,
  scope?: TransactionScope,
): { value: T; changeId: number | null };
export function recordChange<T>(db: DbOrTx, callback: (tx: DbOrTx) => T, scope?: TransactionScope): { value: T; changeId: number | null } {
  const parent = commandContext.getStore();
  if (parent !== undefined) {
    includeScope(parent, scope);
    return { value: runInCommand(parent.tx, callback), changeId: null };
  }
  let changeId: number | null = null;
  startJournal(db);
  const value = db.transaction(tx => {
    const context: CommandContext = { tx, scope: { transactionIds: [] } };
    includeScope(context, scope);
    return commandContext.run(context, () => {
      const value = runInCommand(tx, callback);
      const rows = checkCommand(tx, context.scope);
      const operation = ledgerOperation.getStore();
      if (rows.length) {
        changeId = tx.insert(changes).values({ ...operation?.change, at: nowMs(), actor: operation?.actor(), operation: operation?.name, rows })
          .returning({ id: changes.id }).get().id;
      }
      return value;
    });
    // Take the write lock before the first read. A command that reads first fails at once if another process writes in between.
  }, { behavior: "immediate" });
  if (changeId !== null) notifyObservers(db);
  return { value, changeId };
}

/** Commits several `recordChange` calls on `tx` together. Each is checked, recorded and undone on its own, and one that throws leaves nothing. */
export function recordTogether<T>(db: Db, callback: (tx: DbOrTx) => Synchronous<T>): T;
export function recordTogether<T>(db: Db, callback: (tx: DbOrTx) => T): T {
  if (commandContext.getStore()) throw new Error("recordTogether cannot run inside a command");
  const last = () => db.select({ id: max(changes.id) }).from(changes).get()!.id;
  const before = last();
  const value = db.transaction(tx => runInCommand(tx, callback), { behavior: "immediate" });
  if (last() !== before) notifyObservers(db);
  return value;
}

/** For a commit outside the ledger that open pages show, such as who is in the household. */
export function notifyObservers(db: DbOrTx) {
  for (const notify of observers.get(db) ?? []) {
    try { notify(ledgerOperation.getStore()?.name); } catch { /* A disconnected observer cannot undo a commit. */ }
  }
}

export function newId(): string {
  return crypto.randomUUID();
}
