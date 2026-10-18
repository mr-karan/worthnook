/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, expect, test } from "vitest";

import { WorkflowNav } from "./WorkflowNav";

afterEach(cleanup);

function CurrentLocation() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname}{location.search}</output>;
}

test("Overview and Insights links keep the selected period", () => {
  render(<MemoryRouter initialEntries={["/overview?asOf=2026-08-25&period=month&other=drop"]}>
    <WorkflowNav workflow="overview" />
    <CurrentLocation />
  </MemoryRouter>);

  const insights = screen.getByRole("link", { name: "Insights" });
  expect(insights.getAttribute("href")).toBe("/insights?asOf=2026-08-25&period=month");
  fireEvent.click(insights);
  expect(screen.getByTestId("location").textContent).toBe("/insights?asOf=2026-08-25&period=month");
  expect(screen.getByRole("link", { name: "Summary" }).getAttribute("href"))
    .toBe("/overview?asOf=2026-08-25&period=month");
});

test("default cycle links stay clean", () => {
  render(<MemoryRouter initialEntries={["/overview"]}>
    <WorkflowNav workflow="overview" />
  </MemoryRouter>);
  expect(screen.getByRole("link", { name: "Insights" }).getAttribute("href")).toBe("/insights");
});
