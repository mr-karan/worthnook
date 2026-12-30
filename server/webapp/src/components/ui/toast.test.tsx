/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { stubMatchMedia } from "@/test/harness";
import { Toaster, toast } from "./toast";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** A screen 600 high. Messages rest at its bottom right, 60 high. */
function layOut(boxes: Record<string, [left: number, top: number, right: number, bottom: number]>) {
  const own = (element: Element) => element.getAttribute("data-slot") ?? element.id;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const [left, top, right, bottom] = boxes[own(this)] ?? [0, 0, 0, 0];
    return { left, top, right, bottom } as DOMRect;
  });
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockReturnValue(584);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return own(this) === "toast" ? 60 : 0; });
}

async function lift(focused: string) {
  await act(async () => { document.getElementById(focused)!.focus(); await new Promise((done) => setTimeout(done, 40)); });
  return document.querySelector<HTMLElement>('[data-slot="toast-viewport"]')!.style.translate;
}

test("a message moves up when the focused control is under it, and back down after", async () => {
  stubMatchMedia();
  layOut({ "toast-viewport": [600, 584, 984, 584], under: [700, 540, 800, 570], beside: [100, 540, 200, 570], page: [0, 0, 1000, 600] });
  render(<Toaster><input id="under" /><input id="beside" /><main id="page" tabIndex={-1} /></Toaster>);
  act(() => { toast.add({ title: "Assigned ₹100 to Rent" }); });
  await screen.findByText("Assigned ₹100 to Rent");
  // From 584 to 8 above the field.
  expect(await lift("under")).toBe("0 -52px");
  expect(await lift("beside")).toBe("");
  // Nothing can clear the whole page.
  expect(await lift("page")).toBe("");
});

test("a message stays above a dialog's buttons", async () => {
  stubMatchMedia();
  layOut({ "toast-viewport": [600, 584, 984, 584], "dialog-footer": [500, 500, 900, 590] });
  render(<Toaster><div role="dialog"><input id="field" /><div data-slot="dialog-footer" /></div></Toaster>);
  act(() => { toast.add({ title: "Copied" }); });
  await screen.findByText("Copied");
  expect(await lift("field")).toBe("0 -92px");
});
