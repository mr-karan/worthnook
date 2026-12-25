import { AsyncLocalStorage } from "node:async_hooks";

import { inArray, sql } from "drizzle-orm";
import { transactions } from "../db/schema.ts";
import type { Db } from "../db/index.ts";
import { type TransactionScope, validateProjectedState } from "../db/integrity.ts";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export type DbOrTx = Db | Tx;

type CommandContext = { tx: DbOrTx; scope?: TransactionScope };
export const ledgerOperation = new AsyncLocalStorage<string>();
type Listener = (operation?: string) => void;
const observers = new WeakMap<DbOrTx, Set<Listener>>();

export function onLedgerChange(db: DbOrTx, listener: Listener) {
  const listeners = observers.get(db) ?? new Set();
  observers.set(db, listeners);
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function changeCount(db: DbOrTx) {
  return db.all<{ n: number }>(sql`SELECT total_changes() AS n`)[0]!.n;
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

/** A nested call joins the outer transaction, so one command commits, rolls back and validates once. */
export function recordCommand<T>(
  db: DbOrTx,
  callback: (tx: DbOrTx) => Synchronous<T>,
  scope?: TransactionScope,
): T;
export function recordCommand<T>(db: DbOrTx, callback: (tx: DbOrTx) => T, scope?: TransactionScope): T {
  const parent = commandContext.getStore();
  if (parent !== undefined) {
    includeScope(parent, scope);
    return runInCommand(parent.tx, callback);
  }
  const listeners = observers.get(db);
  const before = listeners?.size ? changeCount(db) : undefined;
  const result = db.transaction(tx => {
    const context: CommandContext = { tx, scope: { transactionIds: [] } };
    includeScope(context, scope);
    return commandContext.run(context, () => {
      const value = runInCommand(tx, callback);
      validateProjectedState(tx, context.scope);
      return value;
    });
  });
  if (listeners && before !== undefined && changeCount(db) !== before) {
    for (const notify of listeners) {
      try { notify(ledgerOperation.getStore()); } catch { /* A disconnected observer cannot undo a commit. */ }
    }
  }
  return result;
}

export function newId(): string {
  return crypto.randomUUID();
}
