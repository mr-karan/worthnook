/** @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api, ApiError } from "@/lib/api";
import { setActiveCurrencyMetadata, setCurrencyRegistry } from "@/lib/money";
import { RECONCILED_LOCK_COPY, TransactionDetailDialog, type UnsavedRowEdits } from "@/pages/transactions/TransactionDetailDialog";
import type { Account, Category, Transaction, TransactionTag } from "@/lib/types";
import { expectNoSeriousAxeViolations } from "./accessibility";
import { ANNOTATION_FIELDS, OPEN_ROW_FIELDS, TRANSFER_LEG_FIELDS } from "./editableFields";

const calls = vi.hoisted(() => ({
  patches: [] as { id: string; patch: Record<string, unknown> }[],
  tagSets: [] as { id: string; tagIds: string[] }[],
  updateFailure: null as Error | null,
  tagFailure: null as Error | null,
}));

vi.mock("@/api/transactions", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/api/transactions")>(),
  useUpdateTransaction: () => ({
    isPending: false,
    mutate: (
      vars: { id: string; patch: Record<string, unknown> },
      opts?: {
        onSuccess?: (result: { transaction: Transaction }, vars: { id: string }) => void;
        onError?: (error: Error, vars: { id: string }) => void;
      },
    ) => {
      calls.patches.push(vars);
      if (calls.updateFailure) opts?.onError?.(calls.updateFailure, vars);
      else opts?.onSuccess?.({ transaction: { ...reconciledHotel, ...vars.patch } as Transaction }, vars);
    },
  }),
  useSetTransactionTags: () => ({
    isPending: false,
    mutate: (
      vars: { id: string; tagIds: string[] },
      opts?: {
        onSuccess?: (result: { transaction: Transaction }, vars: { id: string }) => void;
        onError?: (error: Error, vars: { id: string }) => void;
      },
    ) => {
      calls.tagSets.push(vars);
      if (calls.tagFailure) opts?.onError?.(calls.tagFailure, vars);
      else {
        const attached = allTags.filter((tag) => vars.tagIds.includes(tag.id));
        opts?.onSuccess?.({ transaction: { ...reconciledHotel, tags: attached } as Transaction }, vars);
      }
    },
  }),
  useDeleteTransaction: () => ({ isPending: false, mutate: vi.fn() }),
}));
vi.mock("@/api/tags", () => ({
  useCreateTag: () => ({ isPending: false, mutate: vi.fn() }),
}));
// Stub the correct-and-relearn mutation so lock tests need no server.
vi.mock("@/api/rules", () => ({
  useRecategorise: () => ({ isPending: false, mutate: vi.fn() }),
}));
vi.mock("@/undo/UndoProvider", () => ({ useUndo: () => ({ trackTxnEdit: vi.fn() }) }));
vi.mock("@/api/users", () => ({
  useUsers: () => ({ data: [{ id: "p1", name: "Person 1", username: "person1" }] }),
}));

const allTags: TransactionTag[] = [
  { id: "langkawi", name: "Langkawi Trip", color: null },
  { id: "reimburse", name: "To be expensed", color: null },
];
const accounts: Account[] = [
  { id: "card", name: "Travel Card", kind: "credit_card", currencyCode: "INR", openingBalanceCents: 0, balanceCents: -100_000, onBudget: true, archived: false, sortOrder: 1 } as Account,
  { id: "savings", name: "Savings", kind: "savings", currencyCode: "INR", openingBalanceCents: 0, balanceCents: 0, onBudget: true, archived: false, sortOrder: 2 } as Account,
];
const categories: Category[] = [
  { id: "travel", name: "Travel", groupId: "wants" } as Category,
  { id: "food", name: "Food", groupId: "needs" } as Category,
];

const reconciledHotel: Transaction = {
  id: "statement-hotel",
  date: "2026-07-14",
  occurredAt: null,
  payeeName: "Goibibo",
  amountCents: -4_215_00,
  notes: null,
  accountId: "card",
  categoryId: "travel",
  cleared: true,
  reconciled: true,
  tags: [],
  editableFields: ANNOTATION_FIELDS,
};

const openRow: Transaction = {
  ...reconciledHotel,
  id: "sms-duplicate",
  reconciled: false,
  cleared: false,
  editableFields: OPEN_ROW_FIELDS,
};

// jsdom lacks the top layer, so showModal/close can be missing; shimmed here rather than changing the primitive.
beforeAll(() => {
  if (typeof HTMLDialogElement.prototype.showModal !== "function") {
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    };
  }
});

beforeEach(() => {
  calls.patches = [];
  calls.tagSets = [];
  calls.updateFailure = null;
  calls.tagFailure = null;
  // parseMajorUnits refuses until currency metadata is installed, as the shell does.
  setActiveCurrencyMetadata("INR", 2);
  setCurrencyRegistry([{ code: "INR", minorDigits: 2 }, { code: "JPY", minorDigits: 0 }]);
  vi.spyOn(api, "get").mockResolvedValue({ captures: [], nextCursor: null });
  // The tag picker's command list measures itself; jsdom has no ResizeObserver.
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); cleanup(); });

function renderDialog(transaction: Transaction, unsaved?: UnsavedRowEdits, accountList: Account[] = accounts) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TransactionDetailDialog
        transaction={transaction}
        unsaved={unsaved}
        accounts={accountList}
        categories={categories}
        tags={allTags}
        open
        onOpenChange={vi.fn()}
        onDeleted={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

/** The dialog is portaled out of the container, so queries start at the document body. */
const dialogRoot = (view: ReturnType<typeof renderDialog>): HTMLElement => view.baseElement;

const form = (view: ReturnType<typeof renderDialog>) => dialogRoot(view).querySelector("form")!;

function openDetails(view: ReturnType<typeof renderDialog>): HTMLElement {
  const details = dialogRoot(view).querySelector<HTMLElement>("[data-slot=txn-facts]")!;
  fireEvent.click(within(details).getByRole("button", { name: "Source and history" }));
  return details;
}

describe("reconciled transaction: annotation stays writable", () => {
  test("notes and tags are live so the canonical row can be annotated", () => {
    const view = renderDialog(reconciledHotel);

    const notes = view.getByLabelText("Notes") as HTMLTextAreaElement;
    expect(notes.disabled).toBe(false);

    // A blanket "tags are read-only" dead end pushed the trip tag onto the uncleared SMS duplicate.
    const addTag = view.getByRole("button", { name: "Add tag" }) as HTMLButtonElement;
    expect(addTag.disabled).toBe(false);
    fireEvent.click(addTag);
    fireEvent.click(view.getByRole("option", { name: "Langkawi Trip" }));
    expect(calls.tagSets).toEqual([{ id: "statement-hotel", tagIds: ["langkawi"] }]);
    expect(dialogRoot(view).textContent).not.toContain("read-only");
  });

  test("a note saves as an annotation-only patch, naming no financial field", () => {
    const view = renderDialog(reconciledHotel);
    fireEvent.change(view.getByLabelText("Notes"), { target: { value: "  Hotel, PNR 8842  " } });
    fireEvent.submit(dialogRoot(view).querySelector("form")!);

    expect(calls.patches).toEqual([{ id: "statement-hotel", patch: { notes: "Hotel, PNR 8842" } }]);
    expect(view.getByRole("status").textContent).toContain("Changes saved.");
  });
});

describe("reconciled transaction: financial facts read as locked", () => {
  test("frozen facts are text, and only the annotation controls remain", () => {
    const view = renderDialog(reconciledHotel);
    const root = dialogRoot(view);

    for (const id of ["transaction-date", "transaction-payee", "transaction-account", "transaction-category", "transaction-amount"]) {
      expect(root.querySelector(`#${id}`), id).toBeNull();
    }
    expect(view.queryByRole("button", { name: "Out" })).toBeNull();
    const locked = root.querySelector<HTMLElement>("[data-slot=txn-locked]")!;
    for (const fact of ["-₹4,215.00", "2026-07-14", "Goibibo", "Travel", "Travel Card"]) {
      expect(locked.textContent).toContain(fact);
    }
    // Deleting a reconciled row is still refused server-side.
    expect((view.getByRole("button", { name: "Delete" }) as HTMLButtonElement).disabled).toBe(true);
    expect((view.getByLabelText("Notes") as HTMLTextAreaElement).disabled).toBe(false);
    expect((view.getByRole("button", { name: "Add tag" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("says why exactly once", () => {
    const view = renderDialog(reconciledHotel);
    const text = dialogRoot(view).textContent ?? "";
    expect(text.split(RECONCILED_LOCK_COPY).length - 1).toBe(1);
    expect(dialogRoot(view).querySelectorAll("[data-slot=dialog-note]").length).toBe(1);
  });

  test("a reconciled transfer leg warns that the other side can lock notes", () => {
    const view = renderDialog({ ...reconciledHotel, transferGroupId: "g1", transferAccountId: "card", categoryId: null });
    expect(dialogRoot(view).querySelector("[data-slot=dialog-note]")!.textContent).toContain("If the other side is reconciled");
  });

  test("has no serious or critical axe violations", async () => {
    const view = renderDialog(reconciledHotel);
    await expectNoSeriousAxeViolations(view.baseElement);
  });
});

describe("refusals stay honest", () => {
  test("a 409 shows the server's own named-field message, not a generic failure", () => {
    calls.updateFailure = new ApiError(
      "Transaction is reconciled (locked): amountCents, date cannot be changed. Pass force=true to override. Annotation fields (notes, bookingReference, documentReference, rewardPointsUsed, tags) stay editable.",
      409,
    );
    const view = renderDialog(reconciledHotel);
    fireEvent.change(view.getByLabelText("Notes"), { target: { value: "Hotel" } });
    fireEvent.submit(form(view));

    const alert = view.getByRole("alert");
    expect(alert.textContent).toContain("amountCents, date cannot be changed");
    expect(alert.textContent).not.toContain("Could not save. Try again.");
  });

  test("a refused tag change states the reason and restores the previous set", () => {
    calls.tagFailure = new ApiError("Tag not found", 400);
    const view = renderDialog(reconciledHotel);
    fireEvent.click(view.getByRole("button", { name: "Add tag" }));
    fireEvent.click(view.getByRole("option", { name: "Langkawi Trip" }));

    expect(view.getByRole("alert").textContent).toContain("Tag not found");
    expect(view.queryByRole("button", { name: "Remove tag Langkawi Trip" })).toBeNull();
  });

  test("an unparseable amount enables Save, then blocks the write and says why", () => {
    const view = renderDialog(openRow);
    fireEvent.change(dialogRoot(view).querySelector("#transaction-amount")!, { target: { value: "" } });
    expect((view.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.submit(form(view));
    expect(view.getByRole("alert").textContent).toContain("Enter an amount other than zero.");
    expect(calls.patches).toEqual([]);
  });
});

describe("the header states what the row is", () => {
  test("an expense names its payee and shows the signed amount and status", () => {
    const view = renderDialog(openRow);
    const header = dialogRoot(view).querySelector<HTMLElement>("[data-slot=dialog-header]")!;
    expect(view.getByRole("dialog", { name: "Goibibo" })).toBeTruthy();
    expect(header.textContent).toContain("\u2212₹4,215.00");
    expect(header.textContent).toContain("Travel Card");
    expect(header.textContent).toContain("Uncleared");
    expect(header.querySelector("[data-flow=out]")).not.toBeNull();
  });

  test("a cleared row can be marked uncleared again, and a reconciled row cannot", () => {
    const view = renderDialog({ ...openRow, cleared: true });
    fireEvent.click(view.getByRole("button", { name: "Mark uncleared" }));
    expect(calls.patches).toEqual([{ id: "sms-duplicate", patch: { cleared: false } }]);
    cleanup();
    const locked = renderDialog(reconciledHotel);
    expect(locked.queryByRole("button", { name: /^Mark (un)?cleared$/ })).toBeNull();
  });

  test("income reads positive, with a plus", () => {
    const view = renderDialog({ ...openRow, amountCents: 5_000_00 });
    const amount = dialogRoot(view).querySelector<HTMLElement>("[data-slot=dialog-header] [data-flow=in]")!;
    expect(amount.textContent).toBe("+₹5,000.00");
  });

  test("the summary line carries no separator text, so a wrap cannot strand one", () => {
    const view = renderDialog(openRow);
    const summary = dialogRoot(view).querySelector<HTMLElement>("#txn-dialog-summary")!;
    expect(summary.textContent).not.toContain("·");
    // The date text follows the runtime locale, so only its presence is pinned.
    const parts = [...summary.querySelectorAll(":scope > span > span")].map((part) => part.textContent);
    expect(parts).toHaveLength(3);
    expect(parts.slice(1)).toEqual(["Travel Card", "Uncleared"]);
  });

  test("a reconciled row says Reconciled in the header", () => {
    const view = renderDialog(reconciledHotel);
    expect(dialogRoot(view).querySelector("[data-slot=dialog-header]")!.textContent).toContain("Reconciled");
  });
});

describe("a transfer leg", () => {
  const leg: Transaction = {
    ...openRow,
    id: "leg-out",
    payeeName: null,
    categoryId: null,
    transferGroupId: "group-1",
    transferAccountId: "savings",
    editableFields: TRANSFER_LEG_FIELDS,
  };
  const withSavings: Account[] = [...accounts, { ...accounts[0], id: "savings", name: "Savings", sortOrder: 2 } as Account];

  function renderLeg(transaction: Transaction) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <TransactionDetailDialog transaction={transaction} accounts={withSavings} categories={categories} tags={allTags} open onOpenChange={vi.fn()} onDeleted={vi.fn()} />
      </QueryClientProvider>,
    );
  }

  test("is named by its direction and shows From and To instead of payee and category", () => {
    const view = renderLeg(leg);
    const root = view.baseElement;
    expect(view.getByRole("dialog", { name: "Transfer to Savings" })).toBeTruthy();
    expect(root.querySelector("#transaction-payee")).toBeNull();
    expect(root.querySelector("#transaction-category")).toBeNull();
    expect(root.querySelector("#transaction-account")).toBeNull();
    const text = root.textContent ?? "";
    expect(text).toMatch(/FromTravel Card/);
    expect(text).toMatch(/ToSavings/);
    expect(text).toContain("Changes apply to both sides.");
    expect(root.querySelector("[data-slot=dialog-header] [data-flow=transfer] svg")).not.toBeNull();
  });

  test("an incoming leg reads Transfer from", () => {
    const view = renderLeg({ ...leg, amountCents: 4_215_00 });
    expect(view.getByRole("dialog", { name: "Transfer from Savings" })).toBeTruthy();
    expect(view.baseElement.textContent).toMatch(/FromSavings/);
  });

  test("an amount edit patches the amount only, never a payee", () => {
    const view = renderLeg(leg);
    fireEvent.change(view.baseElement.querySelector("#transaction-amount")!, { target: { value: "100" } });
    fireEvent.submit(view.baseElement.querySelector("form")!);
    expect(calls.patches).toEqual([{ id: "leg-out", patch: { amountCents: -10_000 } }]);
  });
});

describe("provenance sits in one collapsed section", () => {
  test("the section starts closed and holds the source identity", () => {
    const view = renderDialog({
      ...reconciledHotel,
      origin: "statement",
      originRef: "FITID-99",
      bookingReference: "PNR8842",
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    });
    expect(view.queryByText("FITID-99")).toBeNull();
    const details = openDetails(view);

    expect(details.textContent).toContain("From an uploaded bank or card statement.");
    expect(details.textContent).toContain("FITID-99");
    expect(details.textContent).toContain("PNR8842");
    expect(details.textContent).not.toContain("Reviewed");
    expect(details.textContent).toContain("Created");
    expect(details.textContent).toContain("Totals");
  });

  test("renders the stored SMS evidence as plain text", async () => {
    const body = "Rs 480 debited at Shop <img src=x onerror=alert(1)>";
    vi.mocked(api.get).mockImplementation(async (path: string) =>
      path.startsWith("/api/v1/captures")
        ? { captures: [{ sender: "HDFCBK", body, receivedAt: 1_700_000_000_000 }], nextCursor: null }
        : { payees: [] });
    const view = renderDialog({ ...openRow, id: "sms-evidence", origin: "sms" });
    openDetails(view);
    const evidence = await view.findByRole("region", { name: "Bank message evidence" });
    expect(evidence.textContent).toContain(body);
    expect(evidence.textContent).toContain("HDFCBK");
    expect(evidence.querySelector("img")).toBeNull();
  });
});

describe("an unreconciled row keeps its full edit surface", () => {
  test("uses the shared form in the same order as Log expense", () => {
    const view = renderDialog(openRow);
    const form = dialogRoot(view).querySelector<HTMLElement>("[data-slot=transaction-fields]")!;
    const labels = [...form.querySelectorAll("[data-slot=field-label]")].map((label) => label.textContent);
    expect(labels).toEqual(["Amount", "Payee", "Category", "Account", "Date", "Notes", "Tags"]);
    expect(view.queryByRole("button", { name: "Transfer" })).toBeNull();
  });

  test("financial fields are editable and travel in the patch", () => {
    const view = renderDialog(openRow);

    expect((view.getByLabelText("Date") as HTMLInputElement).disabled).toBe(false);
    fireEvent.change(dialogRoot(view).querySelector("#transaction-amount")!, { target: { value: "1200.50" } });
    fireEvent.change(view.getByLabelText("Payee"), { target: { value: "Goibibo Hotels" } });
    fireEvent.submit(form(view));

    expect(calls.patches).toEqual([{
      id: "sms-duplicate",
      patch: { payeeName: "Goibibo Hotels", amountCents: -120_050 },
    }]);
  });

  test("the direction segment sets the sign the patch carries", () => {
    const view = renderDialog(openRow);
    fireEvent.change(dialogRoot(view).querySelector("#transaction-amount")!, { target: { value: "1200.50" } });
    fireEvent.click(view.getByRole("button", { name: "In" }));
    fireEvent.submit(form(view));
    expect(calls.patches).toEqual([{ id: "sms-duplicate", patch: { amountCents: 120_050 } }]);
  });

  test("the form has no signed-amount echo", () => {
    const view = renderDialog(openRow);
    expect(dialogRoot(view).textContent).not.toContain("Saves as");
  });

  test("Save stays disabled until something changes, and again when the edit is undone", () => {
    const view = renderDialog(openRow);
    const saveButton = () => view.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(saveButton().disabled).toBe(true);
    fireEvent.change(view.getByLabelText("Notes"), { target: { value: "Hotel" } });
    expect(saveButton().disabled).toBe(false);
    fireEvent.change(view.getByLabelText("Notes"), { target: { value: "" } });
    expect(saveButton().disabled).toBe(true);
  });

  test("has no serious or critical axe violations", async () => {
    const view = renderDialog(openRow);
    await expectNoSeriousAxeViolations(view.baseElement);
  });
});

describe("a row that reads like a card payment", () => {
  const payment: Transaction = { ...openRow, id: "cred-payment", accountId: "savings", payeeName: "CRED", categoryId: null, amountCents: -50_000_00 };
  const hint = (suggested: string | null, counterparts: string[] = []) => ({
    signal: { side: "bank_debit" as const, confidence: "weak" as const, issuerHint: "CRED", matchedOn: "cred" },
    suggestedCounterpartAccountId: suggested,
    counterpartTransactionIds: counterparts,
  });
  const cardLeg = (id: string, date: string): Transaction => ({ ...openRow, id, accountId: "card", payeeName: `Payment ${id}`, date, amountCents: 50_000_00 });

  function serve(cardPayment: ReturnType<typeof hint> | null) {
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/api/v1/transactions/cred-payment") return { transaction: payment, revision: "r1", cardPayment };
      const leg = /^\/api\/v1\/transactions\/(leg-\w+)$/.exec(path)?.[1];
      if (leg) return { transaction: cardLeg(leg, leg === "leg-a" ? "2026-07-14" : "2026-07-15"), revision: "r1", cardPayment: null };
      return { captures: [], nextCursor: null };
    });
  }

  test("offers the action and converts with the suggested account", async () => {
    serve(hint("card"));
    const post = vi.spyOn(api, "post").mockResolvedValue({
      transaction: { ...payment, transferGroupId: "g1", transferAccountId: "card" }, mirror: cardLeg("leg-new", "2026-07-14"), linkedExisting: false,
    });
    const view = renderDialog(payment);
    const action = await view.findByRole("button", { name: "This is a card payment" });
    expect(view.getByText("With Travel Card")).toBeTruthy();
    fireEvent.click(action);
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/transactions/cred-payment/convert-to-transfer", { counterpartAccountId: "card" }));
    expect(post).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(view.queryByRole("button", { name: "This is a card payment" })).toBeNull());
  });

  test("asks which entry is the other side when several fit, then sends that one", async () => {
    serve(hint("card", ["leg-a", "leg-b"]));
    const post = vi.spyOn(api, "post")
      .mockRejectedValueOnce(new ApiError("Several rows could be the other leg", 409, { code: "conflict", candidates: ["leg-a", "leg-b"] }))
      .mockResolvedValueOnce({ transaction: { ...payment, transferGroupId: "g1", transferAccountId: "card" }, mirror: cardLeg("leg-b", "2026-07-15"), linkedExisting: true });
    const view = renderDialog(payment);
    fireEvent.click(await view.findByRole("button", { name: "This is a card payment" }));
    expect(await view.findByText(/More than one transaction on Travel Card can be the other side/)).toBeTruthy();
    const second = await view.findByRole("button", { name: /Payment leg-b/ });
    expect(view.getByRole("button", { name: /Payment leg-a/ })).toBeTruthy();
    fireEvent.click(second);
    await waitFor(() => expect(post).toHaveBeenLastCalledWith("/api/v1/transactions/cred-payment/convert-to-transfer",
      { counterpartAccountId: "card", counterpartTransactionId: "leg-b" }));
    expect(post).toHaveBeenCalledTimes(2);
  });

  test("without a suggested account the person picks the other account", async () => {
    serve(hint(null));
    const post = vi.spyOn(api, "post").mockResolvedValue({
      transaction: { ...payment, transferGroupId: "g1", transferAccountId: "card" }, mirror: cardLeg("leg-new", "2026-07-14"), linkedExisting: false,
    });
    const view = renderDialog(payment);
    const select = await view.findByLabelText("Other account") as HTMLSelectElement;
    expect([...select.options].map((option) => option.textContent)).toEqual(["Travel Card"]);
    fireEvent.click(view.getByRole("button", { name: "This is a card payment" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/transactions/cred-payment/convert-to-transfer", { counterpartAccountId: "card" }));
  });

  test("a row with no card payment wording offers no action", async () => {
    serve(null);
    const view = renderDialog(payment);
    await waitFor(() => expect(vi.mocked(api.get)).toHaveBeenCalledWith("/api/v1/transactions/cred-payment"));
    expect(view.queryByRole("button", { name: "This is a card payment" })).toBeNull();
  });
});

test("Details opens on the values typed in the row editor, and saves them", () => {
  const view = renderDialog(openRow, { payeeName: "Corner Cafe" });
  expect((view.getByLabelText("Payee") as HTMLInputElement).value).toBe("Corner Cafe");
  expect((view.getByLabelText("Notes") as HTMLTextAreaElement).value).toBe("");
  fireEvent.submit(form(view));
  expect(calls.patches).toEqual([{ id: "sms-duplicate", patch: { payeeName: "Corner Cafe" }, revision: undefined }]);
});

const yenWallet = { id: "yen", name: "Tokyo Wallet", kind: "wallet", currencyCode: "JPY", openingBalanceCents: 0, balanceCents: 0, onBudget: true, archived: false, sortOrder: 3 } as Account;

test("a yen row reads and saves its amount at the yen scale, typed inline or in Details", () => {
  const yenRow = { ...openRow, accountId: "yen", amountCents: -1_200 };
  const view = renderDialog(yenRow, { amount: "1500" }, [...accounts, yenWallet]);
  expect((view.getByLabelText("Amount") as HTMLInputElement).value).toBe("1500");
  fireEvent.submit(form(view));
  expect(calls.patches).toEqual([{ id: "sms-duplicate", patch: { amountCents: -1_500 }, revision: undefined }]);
});

test("a yen row opens on its whole-yen amount", () => {
  const view = renderDialog({ ...openRow, accountId: "yen", amountCents: -1_200 }, undefined, [...accounts, yenWallet]);
  expect((view.getByLabelText("Amount") as HTMLInputElement).value).toBe("1200");
});
