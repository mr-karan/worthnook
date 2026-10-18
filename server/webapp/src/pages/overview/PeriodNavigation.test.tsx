/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { afterEach, expect, test } from "vitest";

import type { OverviewResponse } from "@/api/overview";
import { overviewPath } from "@/api/overview";
import { PeriodNavigation } from "./PeriodNavigation";

afterEach(cleanup);
const period: OverviewResponse["period"] = {
  kind: "month", month: "2026-07", startDate: "2026-07-26", endDate: "2026-08-25", cycleEnd: "2026-08-25", salaryDay: 26,
  today: "2026-09-05", isCurrent: false, previousAsOf: "2026-07-25", nextAsOf: "2026-09-05",
  comparison: { days: 30, shortened: true,
    current: { startDate: "2026-07-26", endDate: "2026-08-24" },
    previous: { startDate: "2026-06-26", endDate: "2026-07-25" } },
};
function Harness({ data = period }: { data?: OverviewResponse["period"] }) {
  const location = useLocation();
  const navigate = useNavigate();
  return <><PeriodNavigation period={data} />
    <output data-testid="location">{location.pathname}{location.search}{location.hash}</output>
    <button onClick={() => navigate(-1)}>Back</button></>;
}

test("month navigation preserves other parameters and Back restores the anchor", () => {
  render(<MemoryRouter initialEntries={["/overview?asOf=2026-08-25&context=keep#money"]}><Harness /></MemoryRouter>);
  expect(screen.getByRole("link", { name: "Previous month" }).getAttribute("href"))
    .toBe("/overview?asOf=2026-07-25&context=keep#money");
  expect(screen.getByRole("link", { name: "Next month" }).getAttribute("href"))
    .toBe("/overview?asOf=2026-09-05&context=keep#money");
  fireEvent.click(screen.getByRole("link", { name: "This month" }));
  expect(screen.getByTestId("location").textContent).toContain("context=keep");
  expect(screen.getByTestId("location").textContent).not.toContain("asOf");
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByTestId("location").textContent).toContain("asOf=2026-08-25");
});

test("current-period navigation cannot enter the future", () => {
  render(<MemoryRouter><Harness data={{ ...period, isCurrent: true, nextAsOf: null }} /></MemoryRouter>);
  expect((screen.getByRole("button", { name: "Next month" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByRole("link", { name: "This month" }).getAttribute("aria-current")).toBe("date");
});

test("API paths send asOf and leave the single period value to the server default", () => {
  expect(overviewPath()).toBe("/api/v1/overview");
  expect(overviewPath("2026-08-25")).toBe("/api/v1/overview?asOf=2026-08-25");
});

 test("legacy mode URLs are normalized without losing asOf or evidence context", () => {
   render(<MemoryRouter initialEntries={["/overview?period=month&asOf=2026-08-25&context=keep"]}><Harness /></MemoryRouter>);
   expect(screen.getByTestId("location").textContent).toBe("/overview?asOf=2026-08-25&context=keep");
   expect(screen.queryByRole("combobox")).toBeNull();
 });
