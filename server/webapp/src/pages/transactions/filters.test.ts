import { describe, expect, test } from "vitest";

import type { Transaction } from "@/lib/types";

import {
  ALL_TIME_RANGE,
  RANGE_OPTIONS,
  activeRangeScope,
  isRangeKey,
  groupByDate,
  formatRegisterDate,
  monthHeaderLabel,
  registerBlocks,
  parseRegisterUrlFilters,
  rangeToDates,
} from "./filters";

function row(id: string, date: string, amountCents: number): Transaction {
  return { ...transaction(amountCents), id, date };
}

function transaction(amountCents: number): Transaction {
  return {
    amountCents,
    categoryId: null,
    payeeName: "Test payee",
    notes: null,
  } as Transaction;
}


describe("register filters and grouping", () => {
  test("restores a shared register view and ignores malformed enum filters and the retired group", () => {
    const filters = parseRegisterUrlFilters(new URLSearchParams(
      "accounts=checking,,card,checking&category=food&category=food&payee=Corner%20Shop&tag=expense&tag=expense&tag=claimed&status=cleared&status=bad&type=transfer&type=nope&group=month&q=lunch",
    ));
    expect(filters).toMatchObject({
      accountIds: ["checking", "card"],
      categoryIds: ["food"],
      payeeNames: ["Corner Shop"],
      tagIds: ["expense", "claimed"],
      statuses: ["cleared"],
      types: ["transfer"],
      searchInput: "lunch",
    });
    expect(filters).not.toHaveProperty("grouping");
    expect(parseRegisterUrlFilters(new URLSearchParams("group=invalid&status=oops&type=nope"))).toMatchObject({
      statuses: [], types: [],
    });
    expect(parseRegisterUrlFilters(new URLSearchParams("accountId=checking")).accountIds).toEqual([]);
  });


  test("groups rows by day, newest first, with the server's net for each day", () => {
    const rows = [
      row("old", "2026-08-20", -200),
      row("new", "2026-08-22", -100),
      row("new-2", "2026-08-22", -50),
    ];
    const groups = groupByDate(rows, [{ key: "2026-08-22", netCents: -150 }]);
    expect(groups.map((group) => [group.date, group.rows.map((r) => r.txn.id), group.netCents])).toEqual([
      ["2026-08-22", ["new", "new-2"], -150],
      ["2026-08-20", ["old"], null],
    ]);
    expect(formatRegisterDate("2026-08-22")).not.toBe("2026-08-22");
    expect(monthHeaderLabel("2026-09")).toMatch(/September/);
  });
});

describe("configured register month rows", () => {
  test("puts boundary days under server month keys and never totals loaded rows", () => {
    const groups = groupByDate([row("a", "2026-09-26", -100), row("b", "2026-09-25", 999999), row("c", "2026-08-26", -10)]);
    const monthNets = [
      { key: "2026-09", startDate: "2026-09-26", endDate: "2026-10-25", netCents: -4000 },
      { key: "2026-08", startDate: "2026-08-26", endDate: "2026-09-25", netCents: -4500 },
    ];
    expect(registerBlocks(groups, monthNets).map((block) => block.kind === "day" ? block.group.date : [block.key, block.netCents])).toEqual([
      ["2026-09", -4000], "2026-09-26", ["2026-08", -4500], "2026-09-25", "2026-08-26",
    ]);
    expect(registerBlocks(groups).every((block) => block.kind === "day")).toBe(true);
  });

  // At day 26, January 1 to 25 sit in the month keyed by December; they must
  // stay in this calendar year.
  test("year rows keep the calendar year of the date when a month crosses January 1", () => {
    const groups = groupByDate([row("a", "2026-01-26", -200), row("b", "2026-01-05", -100), row("c", "2025-12-30", -50)]);
    const monthNets = [
      { key: "2026-01", startDate: "2026-01-26", endDate: "2026-02-25", netCents: -200 },
      { key: "2025-12", startDate: "2025-12-26", endDate: "2026-01-25", netCents: -150 },
    ];
    const dayNets = [
      { key: "2026-01-26", netCents: -200 },
      { key: "2026-01-05", netCents: -100 },
      // A 2025 day whose rows are still on a later page.
      { key: "2025-12-28", netCents: -7 },
      { key: "2025-12-30", netCents: -50 },
    ];
    const shape = (blocks: ReturnType<typeof registerBlocks>) =>
      blocks.map((block) => block.kind === "day" ? block.group.date : `${block.kind}:${block.key}:${block.netCents}`);
    expect(shape(registerBlocks(groups, monthNets, dayNets))).toEqual([
      "year:2026:-300", "month:2026-01:-200", "2026-01-26", "month:2025-12:-150", "2026-01-05",
      "year:2025:-57", "2025-12-30",
    ]);
    // No day nets: a year row is a label only, never a sum of loaded rows.
    expect(shape(registerBlocks(groups, monthNets))[0]).toBe("year:2026:null");
    // Day nets that miss a listed day are not the whole year.
    expect(shape(registerBlocks(groups, monthNets, dayNets.slice(0, 1)))[0]).toBe("year:2026:null");
  });

  test("one calendar year inside one configured month lists only day groups", () => {
    const groups = groupByDate([row("a", "2026-01-05", -100), row("b", "2026-01-01", -100)]);
    const monthNets = [{ key: "2025-12", startDate: "2025-12-26", endDate: "2026-01-25", netCents: -200 }];
    expect(registerBlocks(groups, monthNets, [{ key: "2026-01-05", netCents: -100 }, { key: "2026-01-01", netCents: -100 }])
      .every((block) => block.kind === "day")).toBe(true);
  });
});


test("presets use configured server ranges and retain exact custom dates", () => {
  const now = new Date(2026, 8, 5);
  const current = { startDate: "2026-08-26", endDate: "2026-09-05" };
  const previous = { startDate: "2026-07-26", endDate: "2026-08-25" };
  expect(RANGE_OPTIONS.map((option) => option.key)).toEqual(["month", "last-month", "3m", "year", "all", "custom"]);
  expect(isRangeKey("cycle")).toBe(false);
  expect(rangeToDates("month", "", "", now, current)).toEqual(current);
  expect(rangeToDates("last-month", "", "", now, current, previous)).toEqual(previous);
  expect(rangeToDates("3m", "", "", now, current, previous, "2026-06-26")).toEqual({ startDate: "2026-06-26", endDate: "2026-09-05" });
  expect(rangeToDates("custom", "2026-09-01", "2026-09-30", now, current)).toEqual({ startDate: "2026-09-01", endDate: "2026-09-30" });
  expect(rangeToDates("year", "", "", now, current, previous)).toEqual({ startDate: "2026-01-01", endDate: "2026-09-05" });
  expect(rangeToDates("all", "", "")).toEqual(ALL_TIME_RANGE);
  expect(activeRangeScope("month", current).label).toBe("This month");
});
