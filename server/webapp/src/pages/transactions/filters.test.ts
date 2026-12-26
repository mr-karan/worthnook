import { expect, test } from "vitest";

import type { Transaction } from "@/lib/types";
import { groupByDate, rangeToDates, registerBlocks } from "./filters";

test("a year heading adds the server's day nets, and stays blank when one is missing", () => {
  const rows = ["2026-12-05", "2026-01-02", "2025-12-31"].map(date => ({ id: date, date }) as Transaction);
  const nets = [{ key: "2026-12-05", netCents: -300 }, { key: "2026-01-02", netCents: 1000 }];
  expect(registerBlocks(groupByDate(rows, nets), [], nets).filter(block => block.kind === "year")).toEqual([
    { kind: "year", key: "2026", netCents: 700 }, { kind: "year", key: "2025", netCents: null },
  ]);
});

test("last month is the household's previous month", () => {
  const month = { startDate: "2026-11-25", endDate: "2026-12-24" }, previous = { startDate: "2026-10-25", endDate: "2026-11-24" };
  expect(rangeToDates("last-month", "", "", undefined, month, previous)).toEqual(previous);
  expect(rangeToDates("month", "", "", undefined, month, previous)).toEqual(month);
});
