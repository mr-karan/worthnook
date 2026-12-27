import { useSyncExternalStore } from "react";

/** Whether the last request got an answer from Worthnook itself. A proxy in front of a stopped server does not count. */
let reachable = true;
const listeners = new Set<() => void>();

export function setReachable(now: boolean) {
  if (reachable === now) return;
  reachable = now;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const isReachable = () => reachable;
export const useReachable = () => useSyncExternalStore(subscribe, () => reachable);
