import { useEffect, useRef, useState, type MouseEvent, type RefObject, type TouchEvent } from "react";

/**
 * Keeps --keyboard at the height an on-screen keyboard covers. Phones draw it over the page and
 * say so only here, so a sheet at the bottom of the screen would lose its button under it.
 */
export function followKeyboard(view = window.visualViewport, root = document.documentElement) {
  if (!view) return;
  const measure = () => {
    // Zooming in also makes the visible part smaller.
    const covered = view.scale > 1.01 ? 0 : Math.round(window.innerHeight - view.height - view.offsetTop);
    // Less than this is a browser bar.
    root.style.setProperty("--keyboard", `${covered > 100 ? covered : 0}px`);
  };
  view.addEventListener("resize", measure);
  view.addEventListener("scroll", measure);
}

const CLOSE_AFTER_PX = 110;
const FLICK_PX_PER_MS = 0.5;
const CONTROL = 'button:not([data-slot="dialog-close"]), [role="option"], [role="checkbox"], [role="switch"], [role="radio"]';
const isSheet = () => window.matchMedia("(max-width: 40rem)").matches;

/**
 * On a phone a dialog is a sheet. Pulling its top down closes it, the same way its Close button does.
 * Closing drops what is in the form, and a pull is easy to make by accident, so the sheet goes back up
 * once somebody has used a field or button in it. `data-changed` is for a form that opens with unsaved values.
 */
export function pullToClose() {
  let from: { y: number; at: number } | null = null;
  let changed = false;
  const move = (popup: HTMLElement, y: number) => { popup.style.translate = y ? `0 ${y}px` : ""; };
  const pulled = (event: TouchEvent<HTMLElement>) => Math.max(0, event.changedTouches[0]!.clientY - from!.y);
  return {
    // While capturing, so that a picker's list, which is drawn outside the sheet, counts too.
    onChangeCapture() { changed = true; },
    onClickCapture(event: MouseEvent<HTMLElement>) {
      const control = (event.target as Element).closest(CONTROL);
      // Opening a list or a section changes nothing yet.
      if (control && !control.hasAttribute("aria-expanded")) changed = true;
    },
    onTouchStart(event: TouchEvent<HTMLElement>) {
      const { clientY } = event.touches[0]!;
      const target = event.target as Element;
      const top = event.currentTarget.getBoundingClientRect().top;
      const grabbed = clientY - top < 32 || target.closest('[data-slot="dialog-header"]');
      from = event.touches.length === 1 && isSheet() && grabbed && !target.closest("button, a, input") ? { y: clientY, at: event.timeStamp } : null;
      if (from) event.currentTarget.style.transition = "none";
    },
    onTouchMove(event: TouchEvent<HTMLElement>) {
      if (from) move(event.currentTarget, pulled(event));
    },
    onTouchEnd(event: TouchEvent<HTMLElement>) {
      if (!from) return;
      const popup = event.currentTarget;
      const distance = pulled(event);
      const flicked = distance > 24 && distance / Math.max(1, event.timeStamp - from.at) > FLICK_PX_PER_MS;
      from = null;
      popup.style.transition = "";
      const keep = changed || popup.hasAttribute("data-changed");
      if (!keep && (distance > CLOSE_AFTER_PX || flicked)) popup.querySelector<HTMLElement>('[data-slot="dialog-close"]')?.click();
      // The sheet goes back unless it is closing. A form that is saving stays open too.
      requestAnimationFrame(() => { if (!popup.hasAttribute("data-closed")) move(popup, 0); });
    },
    onTouchCancel(event: TouchEvent<HTMLElement>) {
      from = null;
      event.currentTarget.style.transition = "";
      move(event.currentTarget, 0);
    },
  };
}

const REFRESH_AFTER_PX = 72;
const MOST_PX = 104;

/** Pulling the top of the page down refreshes it. An installed app has no reload button. */
export function usePullToRefresh(ref: RefObject<HTMLElement | null>, refresh: () => Promise<unknown>) {
  const [pull, setPull] = useState(0);
  const [busy, setBusy] = useState(false);
  const run = useRef(refresh);
  useEffect(() => { run.current = refresh; });
  useEffect(() => {
    const page = ref.current;
    if (!page) return;
    let from: { x: number; y: number } | null = null;
    let distance = 0;
    const set = (next: number) => { if (next !== distance) setPull(distance = next); };
    const start = (event: globalThis.TouchEvent) => {
      const touch = event.touches[0]!;
      from = event.touches.length === 1 && page.scrollTop <= 0 ? { x: touch.clientX, y: touch.clientY } : null;
    };
    const move = (event: globalThis.TouchEvent) => {
      if (!from) return;
      const touch = event.touches[0]!;
      const down = touch.clientY - from.y;
      // The page scrolled, or the finger moves sideways through a table.
      if (page.scrollTop > 0 || (distance === 0 && Math.abs(touch.clientX - from.x) > Math.abs(down))) { from = null; return set(0); }
      set(Math.min(MOST_PX, Math.max(0, (down - 12) * 0.5)));
    };
    const end = () => {
      const far = from !== null && distance >= REFRESH_AFTER_PX;
      from = null;
      set(0);
      if (!far) return;
      setBusy(true);
      void run.current().finally(() => setBusy(false));
    };
    page.addEventListener("touchstart", start, { passive: true });
    page.addEventListener("touchmove", move, { passive: true });
    page.addEventListener("touchend", end);
    page.addEventListener("touchcancel", end);
    return () => {
      page.removeEventListener("touchstart", start);
      page.removeEventListener("touchmove", move);
      page.removeEventListener("touchend", end);
      page.removeEventListener("touchcancel", end);
    };
  }, [ref]);
  return { pull, busy, ready: pull >= REFRESH_AFTER_PX };
}
