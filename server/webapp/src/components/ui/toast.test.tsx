/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createToastManager, Toaster, TOAST_TIMEOUT_MS } from "./toast";

function stubPointer(coarse: boolean) {
  vi.stubGlobal("matchMedia", (query: string): MediaQueryList => ({
    matches: coarse && query === "(pointer: coarse)", media: query, onchange: null,
    addListener: () => undefined, removeListener: () => undefined,
    addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => true,
  }));
}

function showToast() {
  const manager = createToastManager();
  render(<Toaster toastManager={manager}><span /></Toaster>);
  act(() => { manager.add({ title: "HDFC Savings added" }); });
  expect(screen.getByText("HDFC Savings added")).toBeTruthy();
  return screen.getByRole("region", { name: "Notifications" });
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

// On a phone the hover stays where the finger lifted, so the toast stayed 86 s.
test("a hover on a touch screen does not hold the toast", async () => {
  stubPointer(true);
  const viewport = showToast();
  fireEvent.mouseMove(viewport);
  await act(async () => { await vi.advanceTimersByTimeAsync(TOAST_TIMEOUT_MS + 1000); });
  expect(screen.queryByText("HDFC Savings added")).toBeNull();
});

test("a touch press marks later hover as touch, even without a coarse pointer", async () => {
  stubPointer(false);
  const viewport = showToast();
  fireEvent.pointerDown(document.body, { pointerType: "touch" });
  fireEvent.mouseMove(viewport);
  await act(async () => { await vi.advanceTimersByTimeAsync(TOAST_TIMEOUT_MS + 1000); });
  expect(screen.queryByText("HDFC Savings added")).toBeNull();
});

test("a mouse hover still holds the toast so it can be read", async () => {
  stubPointer(false);
  const viewport = showToast();
  fireEvent.mouseMove(viewport);
  await act(async () => { await vi.advanceTimersByTimeAsync(TOAST_TIMEOUT_MS + 1000); });
  expect(screen.getByText("HDFC Savings added")).toBeTruthy();
});
