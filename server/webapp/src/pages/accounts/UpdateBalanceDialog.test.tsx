/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ApiError } from "@/lib/api";
import { resetActiveCurrencyMetadata, setActiveCurrencyMetadata } from "@/lib/money";
import type { Account } from "@/lib/types";
import { UpdateBalanceDialog } from "./UpdateBalanceDialog";

const sent = vi.hoisted(() => ({ calls: [] as unknown[], failure: null as Error | null }));
vi.mock("@/api/accounts", () => ({
  useUpdateTrackingBalance: () => ({
    isPending: false,
    mutate: (vars: unknown, options?: { onSuccess?: (result: { diffCents: number }) => void; onError?: (err: Error) => void }) => {
      sent.calls.push(vars);
      if (sent.failure) options?.onError?.(sent.failure);
      else options?.onSuccess?.({ diffCents: 1 });
    },
  }),
}));

const base: Account = {
  id: "gold", name: "Gold", kind: "asset", openingBalanceCents: 0, reconciledBalanceCents: null, reconciledAt: null,
  balanceCents: 0, clearedBalanceCents: 0, unclearedBalanceCents: 0, currencyCode: "INR", balancePlanCents: 0,
  onBudget: false, archived: false, sortOrder: 0, ownerUserId: null, statementDay: null, paymentDueDay: null, frozenSince: null,
};

beforeEach(() => {
  sent.calls = [];
  sent.failure = null;
  setActiveCurrencyMetadata("INR", 2);
});
afterEach(() => { cleanup(); resetActiveCurrencyMetadata(); });

const field = () => screen.getByLabelText(/today/);
const submit = () => fireEvent.submit(field().closest("form")!);

test("a grouped value is read as one amount", () => {
  render(<UpdateBalanceDialog account={base} onClose={vi.fn()} />);
  fireEvent.change(field(), { target: { value: "2,50,000" } });
  submit();
  expect(sent.calls).toEqual([{ accountId: "gold", balanceCents: 25_000_000 }]);
});

test("a liability is typed as owed and a minus sign is named", () => {
  render(<UpdateBalanceDialog account={{ ...base, id: "lent", kind: "liability" }} onClose={vi.fn()} />);
  fireEvent.change(field(), { target: { value: "-500" } });
  submit();
  expect(sent.calls).toEqual([]);
  expect(screen.getByText("Enter the amount owed without a minus sign.")).toBeTruthy();
  fireEvent.change(field(), { target: { value: "40,000" } });
  submit();
  expect(sent.calls).toEqual([{ accountId: "lent", balanceCents: -4_000_000 }]);
});

test("too many decimals and a bad value each say what is wrong", () => {
  render(<UpdateBalanceDialog account={base} onClose={vi.fn()} />);
  fireEvent.change(field(), { target: { value: "1.234" } });
  submit();
  expect(screen.getByText("Use 2 decimal places or fewer.")).toBeTruthy();
  fireEvent.change(field(), { target: { value: "lots" } });
  expect(screen.getByText("Enter a number, such as 250 or 1,250.50.")).toBeTruthy();
  expect(sent.calls).toEqual([]);
});

test("a server validation issue shows on the field in plain words", () => {
  sent.failure = new ApiError("Invalid request: balanceCents: Too big: expected number to be <=1", 400, {
    code: "validation_failed",
    issues: [{ path: "balanceCents", message: "Too big: expected number to be <=1" }],
  });
  render(<UpdateBalanceDialog account={base} onClose={vi.fn()} />);
  fireEvent.change(field(), { target: { value: "10" } });
  submit();
  expect(screen.getByText("This number is too large.")).toBeTruthy();
  expect(field().getAttribute("aria-invalid")).toBe("true");
});
