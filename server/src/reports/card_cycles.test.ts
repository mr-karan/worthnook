import { describe, expect, test } from "vitest";

import { addDays, addMonths } from "../time.ts";
import { billingDateIn, cycleContaining, cycleOpenedIn, dueDateAfter } from "./card_cycles.ts";

describe("billing dates", () => {
  test("a day past the month's length means its last day", () => {
    expect(billingDateIn("2026-03", 15)).toBe("2026-03-15");
    expect(billingDateIn("2026-04", 31)).toBe("2026-04-30");
    expect(billingDateIn("2026-02", 31)).toBe("2026-02-28");
    expect(billingDateIn("2026-02", 29)).toBe("2026-02-28");
    expect(billingDateIn("2028-02", 31)).toBe("2028-02-29");
    expect(billingDateIn("2026-01", 1)).toBe("2026-01-01");
  });
});

describe("statement cycles", () => {
  test("the statement date opens a cycle that ends the day before the next one", () => {
    expect(cycleContaining("2026-03-14", 15)).toEqual({ startDate: "2026-02-15", endDate: "2026-03-14" });
    expect(cycleContaining("2026-03-15", 15)).toEqual({ startDate: "2026-03-15", endDate: "2026-04-14" });
    expect(cycleContaining("2027-01-05", 10)).toEqual({ startDate: "2026-12-10", endDate: "2027-01-09" });
  });

  test("statement day 31 follows each month's last day through February", () => {
    expect(cycleContaining("2026-02-27", 31)).toEqual({ startDate: "2026-01-31", endDate: "2026-02-27" });
    expect(cycleContaining("2026-02-28", 31)).toEqual({ startDate: "2026-02-28", endDate: "2026-03-30" });
    expect(cycleContaining("2026-03-31", 31)).toEqual({ startDate: "2026-03-31", endDate: "2026-04-29" });
    expect(cycleContaining("2026-04-30", 31)).toEqual({ startDate: "2026-04-30", endDate: "2026-05-30" });
    expect(cycleContaining("2026-12-31", 31)).toEqual({ startDate: "2026-12-31", endDate: "2027-01-30" });
    expect(cycleContaining("2028-02-29", 31)).toEqual({ startDate: "2028-02-29", endDate: "2028-03-30" });
  });

  test("statement day 29 and 30 shrink to February's end and recover in March", () => {
    expect(cycleOpenedIn("2026-01", 30)).toEqual({ startDate: "2026-01-30", endDate: "2026-02-27" });
    expect(cycleOpenedIn("2026-02", 30)).toEqual({ startDate: "2026-02-28", endDate: "2026-03-29" });
    expect(cycleOpenedIn("2026-02", 29)).toEqual({ startDate: "2026-02-28", endDate: "2026-03-28" });
  });

  test("consecutive cycles tile the calendar with no gap or overlap", () => {
    for (const day of [1, 15, 28, 29, 30, 31]) {
      let previous = cycleOpenedIn("2025-11", day);
      for (let offset = 1; offset <= 28; offset++) {
        const next = cycleOpenedIn(addMonths("2025-11", offset), day);
        expect(next.startDate, `day ${day}`).toBe(addDays(previous.endDate, 1));
        expect(cycleContaining(next.startDate, day)).toEqual(next);
        expect(cycleContaining(next.endDate, day)).toEqual(next);
        previous = next;
      }
    }
  });
});

describe("payment due dates", () => {
  test("a due day after the statement day falls in the same month", () => {
    expect(dueDateAfter("2026-03-05", 25)).toBe("2026-03-25");
  });

  test("a due day on or before the statement day falls in the next month", () => {
    expect(dueDateAfter("2026-03-15", 5)).toBe("2026-04-05");
    expect(dueDateAfter("2026-03-15", 15)).toBe("2026-04-15");
    expect(dueDateAfter("2026-12-20", 8)).toBe("2027-01-08");
  });

  test("a due day past the month's length means its last day", () => {
    expect(dueDateAfter("2026-01-31", 30)).toBe("2026-02-28");
    expect(dueDateAfter("2026-02-10", 31)).toBe("2026-02-28");
  });
});
