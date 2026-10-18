import { describe, expect, test } from "vitest";

import { recurrenceCadenceLabel } from "./recurrences";

describe("recurrence cadence label", () => {
  test("names the unit, and the count when the interval is more than one", () => {
    expect(recurrenceCadenceLabel({ cadence: "monthly", interval: 1 })).toBe("every month");
    expect(recurrenceCadenceLabel({ cadence: "monthly", interval: 2 })).toBe("every 2 months");
    expect(recurrenceCadenceLabel({ cadence: "weekly", interval: 1 })).toBe("every week");
    expect(recurrenceCadenceLabel({ cadence: "yearly", interval: 3 })).toBe("every 3 years");
  });
});
