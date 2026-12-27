import { useSyncExternalStore } from "react";
import type { QueryClient } from "@tanstack/react-query";

import { invalidateLedger } from "@/api/ledger";
import { createTransaction, SAVED_DIFFERENTLY, type NewTransaction } from "@/api/transactions";
import { ApiError } from "./api";

/*
 * New expenses made while the server cannot be reached. They wait on the device, encrypted by offlineCopy.ts, and are
 * sent when it answers. The server refuses a second transaction with the same ID, so sending twice saves once.
 */
export interface Waiting extends NewTransaction { problem?: string }

interface State {
  /** Who may keep expenses here: the person who turned on offline figures. */
  username?: string;
  /** Everything kept on this device. */
  ids: readonly string[];
  /** Those that can be read now. The passkey opens the rest. */
  open: readonly Waiting[];
}

const NOTHING: State = { ids: [], open: [] };
let state = NOTHING;
const listeners = new Set<() => void>();
function set(next: State) {
  state = next;
  for (const listener of listeners) listener();
}
const vault = () => import("./offlineCopy");

export const useWaiting = () => useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => state);

/** Follows who is signed in. Without somebody, nothing stays readable. */
export async function syncWaiting(username: string | undefined) {
  if (typeof caches === "undefined" || !await caches.has("worthnook-offline")) return set(NOTHING);
  const { forgetUnless, isOn, isUnlocked, waitingIds } = await vault();
  await forgetUnless(username);
  if (!username || !await isOn(username)) return set(NOTHING);
  set({ username, ids: await waitingIds(), open: state.username === username ? state.open : [] });
  if (state.open.length < state.ids.length && isUnlocked()) await unlockWaiting();
}

export async function keepExpense(expense: NewTransaction) {
  if (!state.username) throw new Error("Could not keep this expense on the device.");
  await (await vault()).putWaiting(state.username, expense);
  set({ ...state, ids: [...state.ids.filter((id) => id !== expense.id), expense.id], open: [...state.open.filter(({ id }) => id !== expense.id), expense] });
}

/** Asks for the passkey if some cannot be read yet. */
export async function unlockWaiting() {
  const found = await (await vault()).openWaiting();
  set({ ...state, ids: found.map(({ id }) => id), open: found.map((expense) => ({ ...state.open.find(({ id }) => id === expense.id), ...expense })) });
}

const forget = (id: string) => set({ ...state, ids: state.ids.filter((other) => other !== id), open: state.open.filter((other) => other.id !== id) });

export async function dropWaiting(id: string) {
  await (await vault()).deleteWaiting(id);
  forget(id);
}

let sending = false;

/** Sends what can be read, oldest first. Resolves to how many the server saved. One that it refuses stays, and says why. */
export async function sendWaiting(client: QueryClient, again = false): Promise<number> {
  if (sending) return 0;
  sending = true;
  let sent = 0;
  try {
    const tried = new Set<string>();
    for (;;) {
      const next = state.open.find(({ id, problem }) => !tried.has(id) && (again || !problem));
      if (!next) break;
      const { problem: _, ...expense } = next;
      tried.add(expense.id);
      // Another tab may have sent or deleted it.
      if (!(await (await vault()).waitingIds()).includes(expense.id)) {
        forget(expense.id);
        continue;
      }
      try {
        await createTransaction(expense);
      } catch (error) {
        const refused = error instanceof ApiError ? error : new ApiError("Could not send this. Try again.", 500);
        // No answer, or signed out. It goes when that changes.
        if (refused.status === 0 || refused.status === 401 || (refused.status >= 502 && !refused.details)) break;
        const problem = refused.details?.code === SAVED_DIFFERENTLY
          ? "Already saved with other details. Correct it in Activity, then delete it here." : refused.message;
        set({ ...state, open: state.open.map((other) => other.id === expense.id ? { ...other, problem } : other) });
        continue;
      }
      await dropWaiting(expense.id);
      sent += 1;
    }
  } finally {
    sending = false;
  }
  if (sent) void invalidateLedger(client);
  return sent;
}
