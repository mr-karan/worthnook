/** @vitest-environment jsdom */
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { setActiveCurrencyMetadata } from "@/lib/money";
import { stubMatchMedia } from "@/test/harness";
// The field loads the calendar on demand. On a busy machine that took longer than findByRole waits, so load it first.
import "@/components/ui/calendar";
import { DateField } from "./DateField";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test("numeric date entry accepts only real dates and the calendar is in the tab order", async () => {
  stubMatchMedia();
  const change = vi.fn();
  render(<DateField value="" onValueChange={change} aria-label="Purchase date" />);
  const input = screen.getByLabelText("Purchase date");
  fireEvent.change(input, { target: { value: "20260229" } });
  expect(change).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "2026120" } });
  expect(screen.getByDisplayValue("2026-12-0")).toBe(input);
  fireEvent.change(input, { target: { value: "20261206" } });
  expect(screen.getByDisplayValue("2026-12-06")).toBe(input);
  expect(change).toHaveBeenCalledWith("2026-12-06", true);
  const trigger = screen.getByRole("button", { name: "Open calendar" });
  expect(trigger.tabIndex).toBe(0);
  fireEvent.click(trigger);
  expect(await screen.findByRole("grid")).toBeTruthy();
});

function Held({ start, settled }: { start: string; settled?: (value: string) => void }) {
  const [value, setValue] = useState(start);
  return <><DateField id="d" aria-label="Date" value={value} onValueChange={(next, done) => { setValue(next); if (done) settled?.(next); }} /><output>{value}</output></>;
}
const held = () => screen.getAllByRole("status").find((node) => node.tagName === "OUTPUT")!.textContent;

test("a typed date is shown in words as it will be saved, and unreadable text never leaves the last date behind", () => {
  stubMatchMedia();
  setActiveCurrencyMetadata("INR", 2);
  const settled = vi.fn();
  render(<Held start="2026-12-29" settled={settled} />);
  const input = screen.getByLabelText<HTMLInputElement>("Date");
  expect(input.value).toBe("29 Dec 2026");
  fireEvent.change(input, { target: { value: "5/1/27" } });
  expect(input.value).toBe("5/1/27");
  expect(screen.getByText("5 Jan 2027")).toBeTruthy();
  expect(held()).toBe("2027-01-05");
  expect(settled).not.toHaveBeenCalled();
  fireEvent.blur(input);
  expect(settled).toHaveBeenCalledWith("2027-01-05");
  fireEvent.change(input, { target: { value: "5/1/" } });
  expect(held()).toBe("");
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.blur(input);
  expect(screen.getByRole("alert").textContent).toMatch(/^Enter a date like \d+ \w+ \d{4}, or pick one from the calendar\.$/);
});

test("the arrow keys in the calendar move the day that Enter chooses", async () => {
  setActiveCurrencyMetadata("INR", 2);
  stubMatchMedia();
  render(<Held start="2026-12-29" />);
  const focused = (day: RegExp) => waitFor(() => expect(document.activeElement?.getAttribute("aria-label") ?? "").toMatch(day));
  const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
  fireEvent.click(screen.getByRole("button", { name: "Open calendar" }));
  await focused(/December 29th/);
  // Across a month, where the days are drawn again.
  press("PageUp");
  await focused(/November 29th/);
  press("PageDown");
  await focused(/December 29th/);
  press("ArrowUp");
  await focused(/December 22nd/);
  fireEvent.click(document.activeElement!);
  expect(held()).toBe("2026-12-22");
});
