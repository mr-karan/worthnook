/** @vitest-environment jsdom */
import { useRef } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { MobileBottomBar } from "@/components/shell/MobileNav";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { deferred, renderPage, stubMatchMedia } from "@/test/harness";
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
