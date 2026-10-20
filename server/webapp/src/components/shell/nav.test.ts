import { describe, expect, test } from "vitest";

import type { Account } from "@/lib/types";
import {
  ALL_NAV,
  ASSET_NAV,
  OVERVIEW_NAV,
  PLAN_NAV,
  PRIMARY_NAV,
  accountRegisterUrl,
  groupAccountsForNav,
  selectedAccountId,
} from "./nav";

function account(patch: Partial<Account> & Pick<Account, "id" | "name" | "kind">): Account {
  return {
    openingBalanceCents: 0,
    reconciledBalanceCents: null,
    reconciledAt: null,
    balanceCents: 0,
    clearedBalanceCents: patch.balanceCents ?? 0,
    unclearedBalanceCents: 0,
    currencyCode: "INR",
    balancePlanCents: patch.balanceCents ?? 0,
    onBudget: true,
    archived: false,
    sortOrder: 0,
    ownerUserId: null,
    statementDay: null,
    paymentDueDay: null,
    frozenSince: null,
    ...patch,
  };
}

describe("cohesive navigation hierarchy", () => {
  test("keeps three money jobs primary and capabilities contextual", () => {
    expect(PRIMARY_NAV.map((item) => [item.to, item.label])).toEqual([
      ["/overview", "Overview"],
      ["/transactions", "Activity"],
      ["/budget", "Plan"],
    ]);
    expect(OVERVIEW_NAV.map((item) => [item.to, item.label])).toEqual([
      ["/overview", "Summary"],
      ["/insights", "Insights"],
      ["/bills", "Bills and payees"],
    ]);
    expect(PLAN_NAV.map((item) => [item.to, item.label])).toEqual([
      ["/budget", "Plan"],
      ["/goals", "Goals"],
    ]);
    expect(ASSET_NAV.map((item) => [item.to, item.label])).toEqual([
      ["/accounts", "Accounts"],
      ["/rules", "Rules"],
    ]);
    expect(ALL_NAV.map((item) => item.to)).toEqual([
      "/overview", "/transactions", "/budget", "/insights", "/bills", "/goals", "/accounts", "/rules", "/settings",
    ]);
  });

  test("groups visible accounts by financial job with sorted balances", () => {
    const groups = groupAccountsForNav([
      account({ id: "card", name: "Card", kind: "credit_card", balanceCents: -8_000, sortOrder: 2 }),
      account({ id: "savings", name: "Savings", kind: "savings", balanceCents: 30_000, sortOrder: 3 }),
      account({ id: "checking", name: "Checking", kind: "checking", balanceCents: 12_000, sortOrder: 1 }),
      account({ id: "loan", name: "Home loan", kind: "loan", balanceCents: -90_000 }),
      account({ id: "reserve", name: "Reserve", kind: "savings", onBudget: false, balanceCents: 44_000, sortOrder: 2 }),
      account({ id: "old", name: "Old card", kind: "credit_card", archived: true }),
      account({ id: "owed", name: "Owed to Asha", kind: "liability", onBudget: false, balanceCents: -5_000, sortOrder: 2 }),
      account({ id: "gold", name: "Gold", kind: "asset", onBudget: false, balanceCents: 70_000, sortOrder: 1 }),
    ]);

    expect(groups.map((group) => group.key)).toEqual(["cash", "credit", "loans", "tracking"]);
    expect(groups[0].accounts.map((item) => item.id)).toEqual(["checking", "reserve", "savings"]);
    expect(groups[0].totalCents).toBe(86_000);
    expect(groups[1].totalCents).toBe(-8_000);
    expect(groups[2].totalCents).toBe(-90_000);
    expect(groups[3]).toMatchObject({ label: "Tracking", totalCents: 65_000 });
    expect(groups[3].accounts.map((item) => item.id)).toEqual(["gold", "owed"]);
    expect(groups.flatMap((group) => group.accounts).some((item) => item.id === "old")).toBe(false);
  });

  test("selects only a single account encoded on the transaction register route", () => {
    expect(selectedAccountId("/transactions", "?accounts=card%20one&range=year")).toBe("card one");
    expect(selectedAccountId("/transactions", "?accounts=card&accounts=card")).toBe("card");
    expect(selectedAccountId("/transactions", "?accounts=card,cash")).toBeNull();
    expect(selectedAccountId("/transactions", "?range=year")).toBeNull();
    expect(selectedAccountId("/budget", "?accounts=card")).toBeNull();
    expect(accountRegisterUrl("card one")).toBe("/transactions?accounts=card%20one&range=year");
  });
});

describe("account group totals", () => {
  test("add the plan value of each balance, never balances in different currencies", () => {
    const groups = groupAccountsForNav([
      account({ id: "bank", name: "Bank", kind: "savings", balanceCents: 10_000_00 }),
      account({ id: "yen", name: "Yen wallet", kind: "cash", balanceCents: 100_000, currencyCode: "JPY", balancePlanCents: 566_20 }),
    ]);
    expect(groups.map((group) => group.totalCents)).toEqual([10_566_20]);
  });
});
