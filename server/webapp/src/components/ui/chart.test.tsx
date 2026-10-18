/** @vitest-environment jsdom */
import { cleanup, render, waitFor } from "@testing-library/react";
import { Bar, BarChart, XAxis, YAxis } from "recharts";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";

import { ChartContainer } from "./chart";

beforeAll(() => {
  class StillObserver { observe() {} unobserve() {} disconnect() {} }
  vi.stubGlobal("ResizeObserver", StillObserver);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 320, 200));
});
afterEach(cleanup);
afterAll(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

test("real cartesian axes expose tick values for the shared colour binding", async () => {
  const view = render(<ChartContainer config={{ amount: { color: "var(--money-out)" } }}>
    <BarChart width={320} height={200} data={[{ period: "Jan", amount: 10 }, { period: "Feb", amount: 20 }]}>
      <XAxis dataKey="period" />
      <YAxis />
      <Bar dataKey="amount" isAnimationActive={false} />
    </BarChart>
  </ChartContainer>);
  await waitFor(() => {
    const ticks = view.container.querySelectorAll(".recharts-cartesian-axis-tick-value");
    expect(ticks.length).toBeGreaterThan(0);
    expect([...ticks].some((tick) => tick.textContent === "Feb")).toBe(true);
  });
});
