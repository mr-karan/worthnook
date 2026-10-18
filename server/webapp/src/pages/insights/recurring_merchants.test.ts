import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { shortDate } from "@/lib/dates";
import { resetActiveCurrencyMetadata, setActiveCurrencyMetadata } from "@/lib/money";
import { parseRegisterUrlFilters } from "../transactions/filters";
import { payeeSpendingUrl } from "./merchants";
import { dateAfter, dayOffset, recurringFlagText } from "./recurring";

beforeEach(() => setActiveCurrencyMetadata("INR", 2));
afterEach(resetActiveCurrencyMetadata);

describe("recurring helpers", () => {
  test("day offsets and dates round-trip across a month end", () => {
    expect(dayOffset("2026-09-28", "2026-10-04")).toBe(6);
    expect(dateAfter("2026-09-28", 6)).toBe("2026-10-04");
    expect(shortDate("2026-10-04")).toBe("4 Oct");
  });

  test("flags read as advisory sentences", () => {
    expect(recurringFlagText({
      kind: "price_change", recurrenceId: "r1", payeeName: "Netflix",
      expectedCents: 649_00, latestCents: 799_00, latestDate: "2026-09-05",
    // ICU builds differ on "Sep" and "Sept", so the date uses the app's formatter.
    })).toBe(`Netflix went from ₹649.00 to ₹799.00 on ${shortDate("2026-09-05")}.`);
    expect(recurringFlagText({
      kind: "stale", recurrenceId: "r2", payeeName: "Magazine", expectedSince: "2026-07-28", lastSeenDate: "2026-06-15",
    })).toBe("No charge from Magazine since 15 Jun. Cancelled?");
    expect(recurringFlagText({
      kind: "stale", recurrenceId: "r3", payeeName: null, expectedSince: "2026-07-28", lastSeenDate: null,
    })).toBe("No charge from an unnamed schedule on record. Cancelled?");
  });
});

describe("payeeSpendingUrl", () => {
  const range = { startDate: "2026-06-01", endDate: "2026-06-30" };

  test("the register reads back the exact payee name", () => {
    const url = payeeSpendingUrl(range, "Tom & Jerry's");
    const params = new URLSearchParams(url.split("?")[1]);
    expect(parseRegisterUrlFilters(params).payeeNames).toEqual(["Tom & Jerry's"]);
    expect(params.get("metric")).toBe("spending");
    expect(params.get("start")).toBe("2026-06-01");
  });

  test("a row without a payee opens the window's spending", () => {
    expect(new URLSearchParams(payeeSpendingUrl(range, null).split("?")[1]).has("payee")).toBe(false);
  });
});
