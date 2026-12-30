import { useLayoutEffect, useRef, type RefObject } from "react";

/** The router's own state, plus the mark on the entry that Back uses up. */
type EntryState = { idx?: number; dialog?: true } | null;

const dialogs: RefObject<() => void>[] = [];
/** Set while the extra entry is in the history. It has the router position of the page under it. */
let guard: { idx?: number } | null = null;
let removing = false;
let replaced: { state: unknown; url: string } | null = null;
let position = 0;

const entry = () => window.history.state as EntryState;

/** After the current event, because one press can close a dialog and open another or follow a link. */
const settle = () => setTimeout(() => {
  if (typeof window === "undefined" || removing) return;
  const state = entry();
  const samePage = guard !== null && state?.idx === guard.idx;
  if (dialogs.length > 0) {
    if (samePage) return;
    guard = { idx: state?.idx };
    position = state?.idx ?? 0;
    if (!state?.dialog) window.history.pushState({ ...state, dialog: true }, "");
  } else if (guard) {
    guard = null;
    position = state?.idx ?? 0;
    // A link was followed from the dialog, so the extra entry is now below the new page.
    if (!samePage) return;
    // The router rewrote the extra entry instead of the page's own.
    if (!state?.dialog) replaced = { state, url: window.location.href };
    removing = true;
    window.history.back();
  }
});

function onPopState(event: PopStateEvent) {
  const state = event.state as EntryState;
  if (removing) {
    event.stopImmediatePropagation();
    removing = false;
    if (replaced) window.history.replaceState(replaced.state, "", replaced.url);
    replaced = null;
    settle();
  } else if (guard && !state?.dialog && state?.idx === guard.idx) {
    event.stopImmediatePropagation();
    guard = null;
    dialogs.at(-1)?.current();
    // A dialog that stays open, to ask about unsaved work, needs the entry again.
    settle();
  } else if (state?.dialog && dialogs.length === 0) {
    event.stopImmediatePropagation();
    window.history.go(position > (state.idx ?? 0) ? -1 : 1);
  } else {
    guard = null;
    position = state?.idx ?? 0;
    settle();
  }
}

/**
 * Back closes the dialog on top and leaves the page where it is. While one is open, an extra history entry
 * for the same address waits for Back to use up. The router must not hear about that entry.
 */
export function useBackToClose(open: boolean | undefined, close: () => void) {
  const latest = useRef(close);
  useLayoutEffect(() => { latest.current = close; });
  useLayoutEffect(() => {
    if (!open) return;
    // Capturing, so it runs before the router's own listener.
    window.addEventListener("popstate", onPopState, true);
    dialogs.push(latest);
    settle();
    return () => {
      dialogs.splice(dialogs.indexOf(latest), 1);
      settle();
    };
  }, [open]);
}
