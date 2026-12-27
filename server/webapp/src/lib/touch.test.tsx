/** @vitest-environment jsdom */
import { useRef } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { MobileBottomBar } from "@/components/shell/MobileNav";
import { QuickAddDialog } from "@/components/shell/QuickAddDialog";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { authStatus, bootstrap, deferred, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { followKeyboard, usePullToRefresh } from "./touch";

let phone = true;
beforeEach(() => { phone = true; stubMatchMedia(query => phone && query.includes("40rem")); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test("the height an on-screen keyboard covers is kept, and zoom and browser bars are not mistaken for one", () => {
  const view = Object.assign(new EventTarget(), { height: window.innerHeight, offsetTop: 0, scale: 1 });
  const root = document.createElement("div");
  followKeyboard(view as VisualViewport, root);
  const at = (change: object) => { Object.assign(view, { offsetTop: 0, scale: 1 }, change); view.dispatchEvent(new Event("resize")); return root.style.getPropertyValue("--keyboard"); };
  expect(at({ height: window.innerHeight - 336 })).toBe("336px");
  // Safari moves the visible part down to the field.
  expect(at({ height: window.innerHeight - 336, offsetTop: 120 })).toBe("216px");
  expect(at({ height: window.innerHeight - 60 })).toBe("0px");
  expect(at({ height: window.innerHeight / 2, scale: 2 })).toBe("0px");
  expect(at({ height: window.innerHeight })).toBe("0px");
});

/** A finger from `from` to `to`, in steps, over `ms`. */
function drag(target: Element, from: number, to: number, ms = 1000, x = 0) {
  const at = (clientY: number, clientX = 0) => ({ touches: [{ clientX, clientY }], changedTouches: [{ clientX, clientY }] });
  const now = vi.spyOn(Event.prototype, "timeStamp", "get").mockReturnValue(1);
  fireEvent.touchStart(target, at(from));
  fireEvent.touchMove(target, at((from + to) / 2, x / 2));
  fireEvent.touchMove(target, at(to, x));
  now.mockReturnValue(1 + ms);
  fireEvent.touchEnd(target, { touches: [], changedTouches: at(to, x).changedTouches });
  now.mockRestore();
}

test("pulling a sheet down by its top closes it, and a short pull or one in its content does not", () => {
  const close = vi.fn();
  render(<Dialog open onOpenChange={close}><DialogContent>
    <DialogHeader><DialogTitle>Add bill</DialogTitle></DialogHeader><p>Fields</p>
  </DialogContent></Dialog>);
  vi.spyOn(screen.getByRole("dialog"), "getBoundingClientRect").mockReturnValue({ top: 0 } as DOMRect);
  const title = screen.getByText("Add bill");
  drag(title, 100, 160);
  drag(screen.getByText("Fields"), 200, 500);
  phone = false;
  drag(title, 100, 400);
  expect(close).not.toHaveBeenCalled();
  phone = true;
  drag(title, 100, 240);
  expect(close).toHaveBeenCalledTimes(1);
  drag(title, 100, 150, 60);
  expect(close).toHaveBeenCalledTimes(2);
});

test("a sheet that opens with unsaved values is not pulled closed", () => {
  const close = vi.fn();
  render(<Dialog open onOpenChange={close}><DialogContent data-changed=""><DialogTitle>Edit</DialogTitle></DialogContent></Dialog>);
  vi.spyOn(screen.getByRole("dialog"), "getBoundingClientRect").mockReturnValue({ top: 90 } as DOMRect);
  drag(screen.getByText("Edit"), 100, 400);
  expect(close).not.toHaveBeenCalled();
});

test.each([
  ["nothing", () => undefined, 1],
  ["an amount", () => fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "120" } }), 0],
  ["the direction", () => fireEvent.click(screen.getByRole("button", { name: "In" })), 0],
  ["another account", async () => {
    fireEvent.click(screen.getByRole("combobox", { name: "Account" }));
    fireEvent.click(await screen.findByRole("option", { name: "Amex" }));
  }, 0],
  ["another day", async () => {
    fireEvent.click(screen.getByRole("button", { name: "Open calendar" }));
    fireEvent.click(within(await screen.findByRole("grid")).getByRole("button", { name: /December 3rd/ }));
  }, 0],
  ["nothing, but after opening a list", () => fireEvent.click(screen.getByRole("combobox", { name: "Account" })), 1],
] as [string, () => unknown, 0 | 1][])("pulling Log expense down after changing %s closes it only if nothing would be lost", async (_, change, closed) => {
  mockServer({
    "GET /api/v1/auth/status": { ...authStatus, aiEnabled: false }, "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/payees": { payees: [] }, "GET /api/v1/payees/suggestions": { suggestions: [] },
  });
  const close = vi.fn();
  renderPage("/", <QuickAddDialog open onOpenChange={close} />);
  const sheet = screen.getByRole("dialog");
  await within(sheet).findByText("HDFC Savings");
  vi.spyOn(sheet, "getBoundingClientRect").mockReturnValue({ top: 0 } as DOMRect);
  await change();
  drag(within(sheet).getByRole("heading"), 100, 400);
  drag(within(sheet).getByRole("heading"), 100, 150, 60);
  expect(close).toHaveBeenCalledTimes(closed && 2);
  if (closed) return;
  fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
  expect(close).toHaveBeenCalledTimes(1);
});

test("pulling the top of the page down refreshes once, and scrolling does not", async () => {
  const done = deferred<void>();
  const refresh = vi.fn(() => done.promise);
  function Page() {
    const ref = useRef<HTMLDivElement>(null);
    const { busy } = usePullToRefresh(ref, refresh);
    return <div ref={ref} data-testid="page">{busy ? "Refreshing" : "Ready"}</div>;
  }
  render(<Page />);
  const page = screen.getByTestId("page");
  drag(page, 100, 180);
  drag(page, 100, 400, 1000, 900);
  page.scrollTop = 50;
  drag(page, 100, 400);
  page.scrollTop = 0;
  expect(refresh).not.toHaveBeenCalled();
  drag(page, 100, 400);
  expect(refresh).toHaveBeenCalledTimes(1);
  screen.getByText("Refreshing");
  await act(async () => { done.resolve(); });
  screen.getByText("Ready");
});

test("the bottom bar logs an expense", () => {
  const log = vi.fn();
  renderPage("/overview", <MobileBottomBar onLogExpense={log} />);
  fireEvent.click(screen.getByRole("button", { name: "Log expense" }));
  expect(log).toHaveBeenCalled();
});
