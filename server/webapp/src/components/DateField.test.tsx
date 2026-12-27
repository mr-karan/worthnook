/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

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
  expect(change).toHaveBeenCalledWith("2026-12-06");
  const trigger = screen.getByRole("button", { name: "Open calendar" });
  expect(trigger.tabIndex).toBe(0);
  fireEvent.click(trigger);
  expect(await screen.findByRole("grid")).toBeTruthy();
});
