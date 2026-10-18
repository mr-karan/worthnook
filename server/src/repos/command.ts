import { AsyncLocalStorage } from "node:async_hooks";

import type { Db } from "../db/index.ts";
import { validateProjectedState } from "../db/integrity.ts";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export type DbOrTx = Db | Tx;

type CommandContext = { tx: DbOrTx };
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
): T;
export function recordCommand<T>(db: DbOrTx, callback: (tx: DbOrTx) => T): T {
  const parent = commandContext.getStore();
  if (parent !== undefined) return runInCommand(parent.tx, callback);
  return db.transaction((tx) =>
    commandContext.run({ tx }, () => {
      const value = runInCommand(tx, callback);
      validateProjectedState(tx);
      return value;
    }),
  );
}

export function newId(): string {
  return crypto.randomUUID();
}
