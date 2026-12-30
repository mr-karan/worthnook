import { useSyncExternalStore } from "react";

import { ApiError } from "./api";

/** An edit waiting for a person to say whether it may change a balance they already checked. */
interface Question { reconciledAt: number; several: boolean; answer: (goAhead: boolean) => void }

let question: Question | null = null;
const listeners = new Set<() => void>();
function set(next: Question | null) {
  question = next;
  for (const listener of listeners) listener();
}

export const useReconciledQuestion = () =>
  useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => question);

const ask = (reconciledAt: number, several: boolean) => new Promise<boolean>((resolve) => {
  question?.answer(false);
  set({ reconciledAt, several, answer: (goAhead) => { set(null); resolve(goAhead); } });
});

/** Sends an edit or delete. If the server refuses because a checked balance counts the entry, asks, then sends it again confirmed. `several` when it covers more than one entry. */
export async function withReconciled<T extends object>(send: (changeReconciled?: true) => Promise<T>, several = false): Promise<T & { confirmed?: true }> {
  try {
    const saved: T & { confirmed?: true } = await send();
    return saved;
  } catch (error) {
    if (!(error instanceof ApiError && error.details?.code === "entry_reconciled")) throw error;
    if (!await ask(Number(error.details.reconciledAt), several)) throw new ApiError("Nothing was changed.", 409, error.details);
    return { ...await send(true), confirmed: true };
  }
}
