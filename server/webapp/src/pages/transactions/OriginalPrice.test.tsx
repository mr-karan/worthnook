/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api } from "@/lib/api";
import { setCurrencyRegistry } from "@/lib/money";
import type { Transaction } from "@/lib/types";
import { OriginalPrice } from "./OriginalPrice";

beforeEach(() => setCurrencyRegistry([{ code: "INR", minorDigits: 2 }, { code: "JPY", minorDigits: 0 }]));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const row = (extra: Partial<Transaction> = {}): Transaction => ({
  id: "t1", accountId: "card", categoryId: null, payeeName: "Ichiran", amountCents: -1_982_00, date: "2026-06-10",
  notes: null, cleared: true, origin: "manual", ...extra,
}) as Transaction;

function show(transaction: Transaction, onSaved?: (next: Transaction) => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><OriginalPrice transaction={transaction} onSaved={onSaved} /></QueryClientProvider>);
}

test("shows the price the merchant showed, at the currency's own scale, beside an Edit control", () => {
  show(row({ originalAmountCents: 3500, originalCurrency: "JPY" }));
  expect(screen.getByText("¥3,500 JPY")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
});

test("saves the price as an annotation, parsed with the scale the server gives for the code", async () => {
  vi.spyOn(api, "get").mockResolvedValue({ code: "JPY", minorDigits: 0 });
  const patch = vi.spyOn(api, "patch").mockResolvedValue({ transaction: row({ originalAmountCents: 3500, originalCurrency: "JPY" }) });
  const onSaved = vi.fn();
  show(row(), onSaved);
  fireEvent.click(screen.getByRole("button", { name: "Add price" }));
  fireEvent.change(screen.getByLabelText("Currency code"), { target: { value: "jpy" } });
  fireEvent.change(screen.getByLabelText("Amount shown abroad"), { target: { value: "3500" } });
  fireEvent.click(screen.getByRole("button", { name: "Save price" }));
  await waitFor(() => expect(patch).toHaveBeenCalledWith("/api/v1/transactions/t1", { originalAmountCents: 3500, originalCurrency: "JPY" }));
  expect(api.get).toHaveBeenCalledWith("/api/v1/currencies/JPY");
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ originalAmountCents: 3500, originalCurrency: "JPY" })));
});

test("refuses a fraction the currency does not have, without calling the server to save", async () => {
  vi.spyOn(api, "get").mockResolvedValue({ code: "JPY", minorDigits: 0 });
  const patch = vi.spyOn(api, "patch");
  show(row());
  fireEvent.click(screen.getByRole("button", { name: "Add price" }));
  fireEvent.change(screen.getByLabelText("Currency code"), { target: { value: "JPY" } });
  fireEvent.change(screen.getByLabelText("Amount shown abroad"), { target: { value: "35.5" } });
  fireEvent.click(screen.getByRole("button", { name: "Save price" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/at most 0 decimal places/);
  expect(patch).not.toHaveBeenCalled();
});

test("removing the price clears both fields", async () => {
  const patch = vi.spyOn(api, "patch").mockResolvedValue({ transaction: row() });
  show(row({ originalAmountCents: 3500, originalCurrency: "JPY" }));
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(patch).toHaveBeenCalledWith("/api/v1/transactions/t1", { originalAmountCents: null, originalCurrency: null }));
});
