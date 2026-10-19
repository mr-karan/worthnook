/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";

import { DateField } from "./DateField";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Harness({ initial, min, max }: { initial: string; min?: string; max?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <DateField aria-label="Date" value={value} onValueChange={setValue} min={min} max={max} />
      <output data-testid="value">{value}</output>
    </>
  );
}

test("picking a day in the calendar writes it as YYYY-MM-DD", async () => {
  render(<Harness initial="2026-09-10" />);
  fireEvent.click(screen.getByRole("button", { name: "Open calendar" }));
  const day = await screen.findByRole("button", { name: /September 21/ });
  fireEvent.click(day);
  expect(screen.getByTestId("value").textContent).toBe("2026-09-21");
});

test("days outside min and max cannot be picked", async () => {
  render(<Harness initial="2026-09-10" min="2026-09-05" max="2026-09-15" />);
  fireEvent.click(screen.getByRole("button", { name: "Open calendar" }));
  const early = await screen.findByRole("button", { name: /September 4/ });
  expect(early.hasAttribute("disabled")).toBe(true);
  fireEvent.click(early);
  expect(screen.getByTestId("value").textContent).toBe("2026-09-10");
});

test("Today shows a readable date and commits the ISO value", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 9, 5, 12));
  render(<Harness initial="2026-09-10" />);
  fireEvent.click(screen.getByRole("button", { name: "Open calendar" }));
  fireEvent.click(screen.getByRole("button", { name: "Today · 5 Oct" }));
  expect(screen.getByTestId("value").textContent).toBe("2026-10-05");
  expect(screen.getByLabelText("Date").getAttribute("value")).toBe("2026-10-05");
});

test("a typed date stays the source of truth", () => {
  render(<Harness initial="" />);
  fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-01-31" } });
  expect(screen.getByTestId("value").textContent).toBe("2026-01-31");
});

test.each([
  ["2026-02-30", "This date does not exist."],
  ["2026-13-01", "This date does not exist."],
  ["30-02-2026", "Use YYYY-MM-DD."],
  ["2026-2-3", "Use YYYY-MM-DD."],
  ["2026-02-280", "Use YYYY-MM-DD."],
])("%s is refused with a reason a person can act on", (typed, message) => {
  render(<Harness initial="" />);
  const field = screen.getByLabelText("Date");
  fireEvent.change(field, { target: { value: typed } });
  fireEvent.blur(field);
  expect(screen.getByText(message)).toBeTruthy();
  expect(screen.getByTestId("value").textContent).toBe("");
});
