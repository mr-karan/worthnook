import { useEffect, useRef, useState } from "react";

/**
 * Deleting a row, or replacing a form with what it saved, takes the focused control off the page. The browser then
 * focuses nothing, and a screen reader starts again at the top. This watches for that and focuses what now stands in
 * the control's place: its replacement, or else the next row, the one before, or the nearest heading.
 */

const PORTAL = "[data-base-ui-portal]";
const POPUP = '[data-slot="toast-viewport"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';
const DIALOG = '[role="dialog"], [role="alertdialog"]';
const ROW = '[data-row-id], [data-slot="item"], li, tr';
const TABBABLE = ':is(a[href], button, input, select, textarea, summary, [tabindex]):not([tabindex="-1"], :disabled, [aria-disabled="true"])';
/** A dialog marks the page behind it as hidden, until just after it closes. */
const HIDDEN = '[inert], [aria-hidden="true"], [data-slot="toast-viewport"], [data-base-ui-focus-guard]';

/** Where each removed node stood. A later removal can take the parent, or the sibling, off the page too. */
const gaps = new WeakMap<Node, { parent: Node; before: Node | null }>();
let last: HTMLElement | null = null;
let lastOnPage: HTMLElement | null = null;
let heading: Element | null = null;
let placed: HTMLElement | null = null;
let watching: MutationObserver | null = null;

const pageHeading = () => document.querySelector<HTMLElement>("main h1") ?? document.querySelector<HTMLElement>("main");
const usable = (element: Element) => !element.closest(HIDDEN) && (element.checkVisibility?.() ?? true);
/** Null while a dialog covers the page. */
const topOfPage = () => { const top = pageHeading(); return top && usable(top) ? top : null; };

function firstIn(element: Element): HTMLElement | null {
  const found = [...(element.matches(TABBABLE) ? [element] : []), ...element.querySelectorAll("[data-row-open]"), ...element.querySelectorAll(TABBABLE)];
  return (found.find(usable) as HTMLElement | undefined) ?? null;
}

function note(records: MutationRecord[]) {
  for (const { target, removedNodes, previousSibling } of records) {
    removedNodes.forEach((node) => gaps.set(node, { parent: target, before: previousSibling }));
  }
}

/** Whether a menu, dialog or message went, and this control went with it. */
function leftWithPopup(lost: Element) {
  if (lost.isConnected) return false;
  const parent = gaps.get(lost.getRootNode())?.parent;
  return parent instanceof Element && parent.closest(PORTAL) ? !parent.closest(DIALOG) : !!lost.closest(`${PORTAL}, ${POPUP}`);
}

/** What to focus instead of a control that is gone. The control itself if it can still take focus. */
export function nearest(lost: Element): HTMLElement | null {
  // An effect can ask before the observer has been told.
  note(watching?.takeRecords() ?? []);
  if (leftWithPopup(lost)) return lastOnPage && nearest(lastOnPage);
  if (lost.isConnected) return usable(lost) && !lost.matches(":disabled") ? lost as HTMLElement : null;
  let node: Node = lost;
  let gap;
  do {
    gap = gaps.get(node.getRootNode());
    if (!gap) return topOfPage();
    node = gap.parent;
  } while (!node.isConnected);

  const row = node instanceof Element ? node.closest(ROW) : null;
  const inRow = row && firstIn(row);
  if (inRow) return inRow;

  let { before } = gap;
  while (before && before.parentNode !== node) before = gaps.get(before)?.before ?? null;
  for (let place = node as Element | null; place && place !== document.body; before = place, place = place.parentElement) {
    const at = before;
    const children = [...place.children];
    const after = children.findIndex((child) => !at || !!(at.compareDocumentPosition(child) & Node.DOCUMENT_POSITION_FOLLOWING));
    const split = after < 0 ? children.length : after;
    for (const child of [...children.slice(split), ...children.slice(0, split).reverse()]) {
      const found = firstIn(child);
      if (found) return found;
    }
    if (place.matches(`main, section, form, [data-slot="card"], ${DIALOG}`)) {
      const title = [...place.querySelectorAll<HTMLElement>("h1, h2, h3")].find(usable);
      if (title) return title;
    }
    if (place.matches(DIALOG)) return place as HTMLElement;
  }
  return topOfPage();
}

export function focusOn(element: HTMLElement | null) {
  if (!element) return;
  // On a phone this would open the keyboard.
  if (element.matches("input, textarea") && window.matchMedia("(pointer: coarse)").matches) return;
  if (element.tabIndex < 0 && !element.hasAttribute("tabindex")) element.tabIndex = -1;
  element.focus();
  placed = element;
}

/** Back to where somebody was on the page, for a message or dialog that is about to close. */
export function focusPage() {
  if (lastOnPage) focusOn(nearest(lastOnPage));
}

function isLost() {
  const active = document.activeElement;
  // A dialog takes the focus itself when the control inside it goes.
  return !active || active === document.body || (active !== last && !last?.isConnected && active.matches(DIALOG));
}

function restore() {
  if (!last || !isLost()) return;
  // Unavailable while something saves. It is ready again, or gone, afterwards.
  if (last.isConnected) return focusOn(nearest(last));
  if (heading && pageHeading() !== heading) return focusOn(topOfPage());
  if (!leftWithPopup(last)) return focusOn(nearest(last));
  // A closing popup returns the focus itself, right after this. If what opened it is gone too, nothing has it.
  setTimeout(() => {
    if (!isLost() || !lastOnPage) return;
    last = lastOnPage;
    focusOn(nearest(lastOnPage));
  });
}

export function keepFocus() {
  if (watching) return;
  document.addEventListener("focusin", ({ target, relatedTarget }) => {
    if (!(target instanceof HTMLElement)) return;
    // Base UI focuses the dialog a frame after a control in it goes, which would undo this.
    if (target.matches(DIALOG) && placed?.isConnected && relatedTarget === placed) return placed.focus();
    if (last && !last.isConnected && target.matches(DIALOG)) return;
    last = target;
    heading = pageHeading();
    if (!target.closest(`${PORTAL}, ${POPUP}`)) lastOnPage = target;
  });
  // Somebody who clicks an empty part of the page left the control on purpose.
  document.addEventListener("pointerdown", () => {
    placed = null;
    if (isLost()) last = null;
  }, true);
  document.addEventListener("keydown", () => { placed = null; }, true);
  document.addEventListener("focusout", () => queueMicrotask(() => {
    if (last?.isConnected && !last.matches(":disabled") && usable(last) && isLost()) last = null;
  }));
  watching = new MutationObserver((records) => {
    note(records);
    restore();
  });
  watching.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled", "aria-hidden", "inert"] });
}

/** Focuses what a saved form gave way to, when that is something to read. */
export function useArrival<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => focusOn(ref.current), []);
  return ref;
}

/** Takes the keyboard to the first field with a problem, once the form shows it. */
export function useFirstInvalid() {
  const form = useRef<HTMLFormElement>(null);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (asked) form.current?.querySelector<HTMLElement>('[aria-invalid="true"], [data-invalid] :is(input, select, textarea, button)')?.focus();
  }, [asked]);
  return { form, focusInvalid: () => setAsked((count) => count + 1) };
}
