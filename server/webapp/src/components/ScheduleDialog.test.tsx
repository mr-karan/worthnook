/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { Recurrence } from "@/api/recurrences";
import { api } from "@/lib/api";
import { resetActiveCurrencyMetadata, setCurrencyRegistry } from "@/lib/money";
import type { Account } from "@/lib/types";
import { selectOption } from "@/test/select";
import { ScheduleDialog } from "./ScheduleDialog";

const bank: Account = {
  id: "bank", name: "Synthetic Bank", kind: "checking", openingBalanceCents: 0, reconciledBalanceCents: null,
  reconciledAt: null, balanceCents: 0, clearedBalanceCents: 0, unclearedBalanceCents: 0, currencyCode: "INR",
  balancePlanCents: 0, onBudget: true, archived: false, sortOrder: 0, ownerUserId: null, statementDay: null, paymentDueDay: null, frozenSince: null,
};
const yen: Account = { ...bank, id: "yen", name: "Synthetic Yen", currencyCode: "JPY", sortOrder: 1 };
const rent: Recurrence = {
  id: "rent-schedule", accountId: "bank", categoryId: "rent", payeeName: "Synthetic Landlord",
  amountCents: -900_00, notes: null, cadence: "monthly", interval: 1,
  nextDate: "2026-11-01", anchorDay: 1, createdAt: 1, updatedAt: 1,
};

beforeEach(() => {
  setCurrencyRegistry([{ code: "INR", minorDigits: 2 }, { code: "JPY", minorDigits: 0 }]);
  vi.spyOn(api, "get").mockImplementation((path: string) => Promise.resolve(
    path === "/api/v1/accounts" ? { accounts: [bank, yen] }
      : path === "/api/v1/categories" ? { categories: [{ id: "rent", name: "Rent", groupId: null, sortOrder: 0 }] }
        : path === "/api/v1/category-groups" ? { groups: [] }
          : path === "/api/v1/payees" ? { payees: [] }
            : Promise.reject(new Error(`unexpected GET ${path}`)),
  ) as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetActiveCurrencyMetadata();
});

function mount(props: Partial<Parameters<typeof ScheduleDialog>[0]> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <ScheduleDialog schedule={null} onClose={onClose} {...props} />
    </QueryClientProvider>,
  );
  return { onClose, invalidate };
}

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

test("create sends the cadence and date the person chose, signed by direction", async () => {
  const post = vi.spyOn(api, "post").mockResolvedValue({ recurrence: rent });
  const { onClose, invalidate } = mount({ draft: { payeeName: "Synthetic Landlord", categoryId: "rent" } });
  await screen.findByText("Synthetic Bank");
  type("Amount", "900");
  type("Next date", "2026-11-01");
  await selectOption(screen.getByLabelText("Repeats"), "Every 3 months");
  fireEvent.click(screen.getByRole("button", { name: "Add schedule" }));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(post).toHaveBeenCalledWith("/api/v1/recurrences", {
    accountId: "bank", amountCents: -900_00, payeeName: "Synthetic Landlord", categoryId: "rent", notes: null,
    cadence: "monthly", interval: 3, nextDate: "2026-11-01",
  });
  const refreshed = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
  expect(refreshed).toEqual(expect.arrayContaining([["recurrences"], ["summary"], ["budget"]]));
});

test("create refuses an amount with more digits than the account's currency holds", async () => {
  const post = vi.spyOn(api, "post");
  mount({ draft: { accountId: "yen" } });
  await screen.findByText("Synthetic Yen");
  type("Amount", "3500.50");
  type("Next date", "2026-11-01");
  fireEvent.click(screen.getByRole("button", { name: "Add schedule" }));
  expect((await screen.findByText("Enter a number, such as 250 or 249.50.")).id).toBe("sched-problem");
  expect(post).not.toHaveBeenCalled();
  type("Amount", "3500");
  vi.mocked(post).mockResolvedValue({ recurrence: rent });
  fireEvent.click(screen.getByRole("button", { name: "Add schedule" }));
  await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/recurrences", expect.objectContaining({ accountId: "yen", amountCents: -3500 })));
});

test("edit patches the stored schedule and clears the anchor day only when the date moves", async () => {
  const patch = vi.spyOn(api, "patch").mockResolvedValue({ recurrence: rent });
  const { onClose } = mount({ schedule: rent });
  expect(screen.getByRole("heading", { name: "Edit schedule" })).toBeTruthy();
  await waitFor(() => expect((screen.getByLabelText("Amount") as HTMLInputElement).value).toBe("900.00"));
  type("Amount", "950");
  fireEvent.click(screen.getByRole("button", { name: "In" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(patch.mock.lastCall?.[1]).toMatchObject({ amountCents: 950_00, nextDate: "2026-11-01", cadence: "monthly", interval: 1 });
  expect(patch.mock.lastCall?.[1]).not.toHaveProperty("anchorDay");

  cleanup();
  mount({ schedule: rent });
  await waitFor(() => expect((screen.getByLabelText("Amount") as HTMLInputElement).value).toBe("900.00"));
  type("Next date", "2026-11-15");
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
  expect(patch.mock.lastCall?.[1]).toMatchObject({ nextDate: "2026-11-15", anchorDay: null });
});

test("delete asks first, then removes the schedule and closes the editor", async () => {
  const del = vi.spyOn(api, "del").mockResolvedValue({ deleted: true, id: rent.id });
  const { onClose } = mount({ schedule: rent });
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  const confirm = await screen.findByRole("alertdialog");
  expect(confirm.textContent).toContain("Deletes the schedule for Synthetic Landlord. Transactions you recorded stay.");
  expect(del).not.toHaveBeenCalled();
  fireEvent.click(screen.getAllByRole("button", { name: "Delete" }).at(-1) as HTMLElement);
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(del).toHaveBeenCalledWith("/api/v1/recurrences/rent-schedule");
});

test("a refused save stays open and shows the server's reason", async () => {
  vi.spyOn(api, "patch").mockRejectedValue(new Error("Account not found or archived"));
  const { onClose } = mount({ schedule: rent });
  await screen.findByText("Synthetic Bank");
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Account not found or archived");
  expect(onClose).not.toHaveBeenCalled();
});
