/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { Account } from "@/lib/types";
import { AccountSettingsDialog } from "./AccountSettingsDialog";

const sent = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("@/api/accounts", () => ({
  useUpdateAccountSettings: () => ({
    isPending: false,
    mutate: (vars: unknown, options?: { onSuccess?: () => void }) => {
      sent.calls.push(vars);
      options?.onSuccess?.();
    },
  }),
}));
vi.mock("@/api/month", () => ({ useHouseholdMonth: () => ({ data: { today: "2026-10-20" } }) }));
vi.mock("@/api/users", () => ({ useUsers: () => ({ data: [] }) }));

const card: Account = {
  id: "plat", name: "Amex Platinum", kind: "credit_card", openingBalanceCents: 0, reconciledBalanceCents: null, reconciledAt: null,
  balanceCents: 0, clearedBalanceCents: 0, unclearedBalanceCents: 0, currencyCode: "INR", balancePlanCents: 0,
  onBudget: true, archived: false, sortOrder: 0, ownerUserId: null, statementDay: 26, paymentDueDay: 15, frozenSince: null,
};

beforeEach(() => { sent.calls = []; });
afterEach(cleanup);

const save = () => fireEvent.click(screen.getByRole("button", { name: "Save" }));

test("freezing a card sends the household's today", () => {
  render(<AccountSettingsDialog account={card} onOpenChange={vi.fn()} />);
  fireEvent.click(screen.getByRole("checkbox", { name: "Frozen" }));
  save();
  expect(sent.calls).toEqual([expect.objectContaining({ accountId: "plat", frozenSince: "2026-10-20" })]);
});

test("a card frozen earlier keeps its date, and unfreezing clears it", () => {
  const { rerender } = render(<AccountSettingsDialog account={{ ...card, frozenSince: "2026-10-01" }} onOpenChange={vi.fn()} />);
  save();
  rerender(<AccountSettingsDialog account={{ ...card, frozenSince: "2026-10-02" }} onOpenChange={vi.fn()} />);
  fireEvent.click(screen.getByRole("checkbox", { name: "Frozen" }));
  save();
  expect(sent.calls).toEqual([
    expect.objectContaining({ frozenSince: "2026-10-01" }),
    expect.objectContaining({ frozenSince: null }),
  ]);
});

test("a bank account has no freeze control and sends none", () => {
  render(<AccountSettingsDialog account={{ ...card, kind: "checking", statementDay: null, paymentDueDay: null }} onOpenChange={vi.fn()} />);
  expect(screen.queryByRole("checkbox", { name: "Frozen" })).toBeNull();
  save();
  expect(sent.calls[0]).not.toHaveProperty("frozenSince");
});
