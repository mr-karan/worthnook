/** @vitest-environment jsdom */

import { useState } from "react";
import { MemoryRouter } from "react-router";
import { act, waitFor, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { QuickAddDialog, quickAddGuidance } from "./QuickAddDialog";
import { ApiError } from "@/lib/api";
import { setActiveCurrencyMetadata, setCurrencyRegistry } from "@/lib/money";
import { expectNoSeriousAxeViolations } from "@/test/accessibility";
import { selectOption } from "@/test/select";

const created = vi.hoisted(() => ({
  failure: null as Error | null,
  calls: [] as Record<string, unknown>[],
  tagSets: [] as unknown[],
  relearns: [] as unknown[],
}));
const ai = vi.hoisted(() => ({
  enabled: false,
  calls: [] as unknown[],
  failure: null as Error | null,
  draft: {} as Record<string, unknown>,
}));
const household = vi.hoisted(() => ({ today: "2026-10-02" }));
vi.mock("@/api/ai", () => ({
  useParseQuickEntry: () => ({
    isPending: false, isError: false,
    mutate: (input: unknown, options: { onSuccess: (draft: unknown) => void; onError: (error: Error) => void }) => {
      ai.calls.push(input);
      if (ai.failure) {
        options.onError(ai.failure);
        return;
      }
      options.onSuccess({
        amountCents: 42000, isIncome: false, payeeName: "Coffee", accountId: "icici",
        categoryId: "food", notes: null, date: "2026-06-11", confidenceLevel: "low", ...ai.draft,
      });
    },
  }),
}));

vi.mock("@/hooks/useSession", () => ({
  useSignedIn: () => true,
}));
vi.mock("@/api/users", () => ({
  useUsers: () => ({ data: [{ id: "p1", name: "Person 1", username: "person1" }, { id: "p2", name: "Person 2", username: "person2" }], aiEnabled: ai.enabled }),
}));
const ledger = vi.hoisted(() => ({
  accounts: [] as Array<{ id: string; name: string; archived: boolean; currencyCode: string; sortOrder: number }>,
  categories: [] as Array<{ id: string; name: string }>,
}));
const DEFAULT_ACCOUNTS = [
  { id: "hdfc", name: "HDFC Savings", archived: false, currencyCode: "INR", sortOrder: 0 },
  { id: "icici", name: "ICICI Current", archived: false, currencyCode: "INR", sortOrder: 1 },
];
vi.mock("@/api/accounts", () => ({
  useAccounts: () => ({ data: ledger.accounts }),
  useCreateAccount: () => ({
    isPending: false,
    mutate: (vars: { name: string }, options?: { onSuccess?: (result: { account: { id: string; name: string } }) => void }) => {
      options?.onSuccess?.({ account: { id: "new-account", name: vars.name } });
    },
  }),
}));
vi.mock("@/api/householdToday", () => ({ useHouseholdToday: () => household }));
vi.mock("@/api/budget", () => ({ useBudgetPlan: () => ({ data: undefined }) }));
vi.mock("@/api/categories", () => ({ useCategoryGroups: () => ({ data: [] }), useCategories: () => ({ data: ledger.categories }) }));
vi.mock("@/api/payees", () => ({
  usePayees: () => ({ data: [{ name: "Swiggy", useCount: 3 }] }),
  usePayeeSuggestions: () => ({ data: [
    { kind: "frequent", text: "Swiggy HDFC Savings", payeeName: "Swiggy", accountId: "hdfc" },
    { kind: "recent", text: "Bookshop", payeeName: "Bookshop", accountId: null },
  ] }),
}));
vi.mock("@/api/tags", () => ({
  useTags: () => ({ data: [{ id: "trip", name: "Goa Trip", color: null }] }),
  useCreateTag: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));
vi.mock("@/api/rules", () => ({
  useRecategorise: () => ({ isPending: false, mutate: (vars: unknown) => created.relearns.push(vars) }),
}));
vi.mock("@/api/transactions", () => ({
  useCategorySuggestion: () => ({ data: undefined }),
  useCreateTransaction: () => ({
    isPending: false,
    mutate: (vars: Record<string, unknown>, options?: { onSuccess?: (result: { transaction: { id: string } }) => void; onError?: (err: Error) => void }) => {
      created.calls.push(vars);
      if (created.failure) options?.onError?.(created.failure);
      else options?.onSuccess?.({ transaction: { id: "new-row" } });
    },
  }),
  useSetTransactionTags: () => ({ isPending: false, mutate: (vars: unknown) => created.tagSets.push(vars) }),
}));

// jsdom lacks the top layer, so showModal/close can be missing; the Dialog primitive drives both from `open`.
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
  // Log remembers the last account; each test starts without one.
  window.localStorage.clear();
  ledger.accounts = DEFAULT_ACCOUNTS;
  ledger.categories = [{ id: "food", name: "Food" }];
  created.failure = null;
  household.today = "2026-10-02";
  created.calls = [];
  created.tagSets = [];
  created.relearns = [];
  ai.enabled = false;
  ai.calls = [];
  ai.failure = null;
  ai.draft = {};
  // parseMajorUnits refuses until currency metadata is installed, as the shell does.
  setActiveCurrencyMetadata("INR", 2);
  // The tag picker's command list measures itself; jsdom has no ResizeObserver.
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

const open = () => render(<MemoryRouter><QuickAddDialog open onOpenChange={vi.fn()} /></MemoryRouter>);
const amountField = () => screen.getByLabelText("Amount") as HTMLInputElement;
const guidance = () => document.getElementById("qa-guidance")!;
const submit = () => screen.getByRole("button", { name: "Log expense" }) as HTMLButtonElement;
const submitForm = () => fireEvent.submit(document.querySelector("form")!);

const lineField = () => screen.getByRole("textbox", { name: "Transaction line" }) as HTMLTextAreaElement;
function typeLine(text: string) {
  fireEvent.change(lineField(), { target: { value: text } });
  fireEvent.keyDown(lineField(), { key: "Enter" });
}

describe("with AI on, Log expense is one line the server reads", () => {
  test("opens on the line with server suggestions and the statement link", async () => {
    ai.enabled = true;
    open();
    await waitFor(() => expect(document.activeElement).toBe(lineField()));
    expect(screen.getByRole("dialog", { name: "Log expense" })).toBeTruthy();
    expect(screen.queryByLabelText("Amount")).toBeNull();
    expect(screen.getByRole("link", { name: "Upload a statement" }).getAttribute("href")).toBe("/import");

    fireEvent.click(screen.getByRole("button", { name: "Swiggy HDFC Savings" }));
    expect(lineField().value).toBe("Swiggy HDFC Savings ");
    expect(document.activeElement).toBe(lineField());
    expect(ai.calls).toHaveLength(0);
  });

  test("Enter reads the line into a draft card and Save books it as the session user's entry", async () => {
    ai.enabled = true;
    open();
    typeLine("coffee 420 icici");

    expect(ai.calls).toHaveLength(1);
    expect(ai.calls[0]).toMatchObject({ text: "coffee 420 icici", today: "2026-10-02", minorDigits: 2, payees: [{ name: "Swiggy" }] });
    expect(ai.calls[0]).not.toHaveProperty("payees.0.id");
    expect(created.calls).toHaveLength(0);
    expect(screen.getByText("Low confidence")).toBeTruthy();
    expect(amountField().value).toBe("420.00");
    expect((screen.getByLabelText("Payee") as HTMLInputElement).value).toBe("Coffee");
    expect(screen.getByLabelText("Category").textContent).toContain("Food");
    expect(screen.getByLabelText("Account").textContent).toContain("ICICI Current");
    expect(screen.getByLabelText("Date").getAttribute("value")).toBe("2026-06-11");
    expect(document.getElementById("qa-currency")?.textContent).toBe("INR");
    expect(guidance().textContent).toBe("Records -₹420.00 leaving ICICI Current.");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Log expense" })));

    fireEvent.change(amountField(), { target: { value: "400" } });
    fireEvent.click(screen.getByRole("button", { name: "Log expense" }));
    expect(created.calls).toHaveLength(1);
    // The hint stays advisory, so server rules can still decide the category.
    expect(created.calls[0]).toMatchObject({ accountId: "icici", amountCents: -40_000, payeeName: "Coffee", date: "2026-06-11", categoryHintId: "food" });
    expect(created.calls[0]).not.toHaveProperty("categoryId");
  });

  test("a second submit while the dialog closes after a save books nothing", async () => {
    ai.enabled = true;
    open();
    typeLine("coffee 420 icici");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Log expense" })));

    fireEvent.click(screen.getByRole("button", { name: "Log expense" }));
    fireEvent.click(screen.getByRole("button", { name: "Log expense" }));
    expect(created.calls).toHaveLength(1);
  });

  test("a confident draft shows no confidence warning", () => {
    ai.enabled = true;
    ai.draft = { confidenceLevel: "high" };
    open();
    typeLine("coffee 420 icici");
    expect(screen.queryByText("Low confidence")).toBeNull();
  });

  test("Edit line returns to the line with the text kept, and More fields opens the full form with the draft", () => {
    ai.enabled = true;
    open();
    typeLine("coffee 420 icici");
    fireEvent.click(screen.getByRole("button", { name: "Edit line" }));
    expect(lineField().value).toBe("coffee 420 icici");

    typeLine("coffee 420 icici");
    fireEvent.click(screen.getByRole("button", { name: "More fields" }));
    expect(amountField().value).toBe("420.00");
    expect(screen.getByLabelText("Notes")).toBeTruthy();
    submitForm();
    expect(created.calls[0]).toMatchObject({ accountId: "icici", amountCents: -42_000 });
  });

  test("a line the model cannot read falls back to the form with the line in view", async () => {
    ai.enabled = true;
    ai.failure = new ApiError("Internal server error.", 500);
    open();
    typeLine("swiggy 340 yesterday");

    expect(screen.getByText("Could not read the line")).toBeTruthy();
    expect(screen.getByText("The model is not available. Fill in the fields.")).toBeTruthy();
    expect(screen.getByText("Your line: “swiggy 340 yesterday”")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(amountField()));
    fireEvent.change(amountField(), { target: { value: "340" } });
    submitForm();
    expect(created.calls[0]).toMatchObject({ amountCents: -34_000, accountId: "hdfc" });
    expect(screen.getByRole("button", { name: "Type a line instead" })).toBeTruthy();
  });

  test("a refusal keeps the server's reason above the form", () => {
    ai.enabled = true;
    ai.failure = new ApiError("The note names USD, which this household cannot book.", 422);
    open();
    typeLine("$45 lunch");
    expect(screen.getByText("The note names USD, which this household cannot book. Fill in the fields.")).toBeTruthy();
  });

  test("an account the line names but no one account matches is called out", () => {
    ai.enabled = true;
    ai.draft = { accountHint: "hdfc card", accountId: null };
    open();
    typeLine("coffee 420 hdfc card");
    expect(screen.getByText("No one account matches “hdfc card”. Choose the account.")).toBeTruthy();
    expect(screen.getByLabelText("Account").textContent).toContain("HDFC Savings");
  });

  test("a line over the parser limit is named, never cut", () => {
    ai.enabled = true;
    open();
    typeLine("x".repeat(2001));
    expect(lineField().value).toHaveLength(2001);
    expect(screen.getByRole("alert").textContent).toBe("Use 2000 characters or fewer. This line has 2001.");
    expect(ai.calls).toHaveLength(0);
  });

  test("the line and the draft have no serious or critical axe violations", async () => {
    ai.enabled = true;
    const view = open();
    await expectNoSeriousAxeViolations(view.baseElement);
    typeLine("coffee 420 icici");
    await expectNoSeriousAxeViolations(view.baseElement);
  });
});

test("with AI off, Log expense is the structured form and never calls the parser", () => {
  open();
  expect(screen.queryByRole("textbox", { name: "Transaction line" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Type a line instead" })).toBeNull();
  expect(screen.getByRole("link", { name: "Upload a statement" })).toBeTruthy();
  fireEvent.change(amountField(), { target: { value: "250" } });
  submitForm();
  expect(created.calls[0]).toMatchObject({ amountCents: -25_000, accountId: "hdfc" });
  expect(ai.calls).toHaveLength(0);
});

test("the logged-in person logs the entry, with no person to choose", () => {
  open();
  fireEvent.change(amountField(), { target: { value: "10" } });
  expect(submit().disabled).toBe(false);
  expect(screen.queryByText("Choose who is logging this.")).toBeNull();
});

test("opens with Amount focused for keyboard entry", async () => {
  open();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Amount")));
});

// The amount is typed unsigned and the direction sets its sign, so the dialog must say which figure the ledger will hold.
describe("the entry states the amount it will record, signed", () => {
  test("an expense is stated leaving the account and saved negative", () => {
    open();
    fireEvent.change(amountField(), { target: { value: "1200" } });

    // The one signed-money formatter, so it reads like the register row.
    expect(guidance().textContent).toBe("Records -₹1,200.00 leaving HDFC Savings.");
    expect(guidance().dataset.tone).toBe("hint");

    submitForm();
    expect(created.calls).toHaveLength(1);
    expect(created.calls[0]).toMatchObject({ accountId: "hdfc", amountCents: -120_000 });
  });

  test("income is stated arriving and saved positive", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: "In" }));
    expect(screen.getByRole("dialog", { name: "Log income" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Log income" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /expense/i })).toBeNull();
    fireEvent.change(amountField(), { target: { value: "5000" } });

    // The sign is never the only signal: "arriving in" carries the direction.
    expect(guidance().textContent).toBe("Records ₹5,000.00 arriving in HDFC Savings.");
    submitForm();
    expect(created.calls[0]).toMatchObject({ amountCents: 500_000 });
  });

  test("a transfer names both accounts and saves no payee or category", async () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: "Transfer" }));
    expect(screen.getByRole("dialog", { name: "Log transfer" }).textContent).toContain("Creates both legs of the transfer.");
    expect(screen.getByRole("button", { name: "Log transfer" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /expense/i })).toBeNull();
    expect(screen.queryByLabelText("Payee")).toBeNull();
    expect(screen.queryByLabelText("Category")).toBeNull();
    fireEvent.change(amountField(), { target: { value: "900" } });

    expect(guidance().textContent).toBe("Choose the destination account.");
    submitForm();
    expect(created.calls).toHaveLength(0);
    expect(guidance().dataset.tone).toBe("error");
    expect(document.activeElement).toBe(screen.getByLabelText("To"));

    await selectOption(screen.getByLabelText("To"), "ICICI Current");
    expect(guidance().textContent).toBe("Moves ₹900.00 from HDFC Savings to ICICI Current. Transfers are not spending or income.");
    submitForm();
    expect(created.calls[0]).toMatchObject({
      accountId: "hdfc", transferAccountId: "icici", amountCents: -90_000, categoryId: null, payeeName: null,
    });
  });
});

describe("validation waits for the person", () => {
  test("the form opens with no error", () => {
    open();
    expect(guidance().textContent).toBe("");
    expect(amountField().getAttribute("aria-invalid")).toBeNull();
    expect(submit().getAttribute("aria-describedby")).toBe("qa-guidance");
  });

  test("opening focus leaves Amount untouched", async () => {
    vi.useFakeTimers();
    try {
      open();
      // Opening focus does not count as leaving the field.
      amountField().focus();
      await act(async () => { vi.advanceTimersByTime(100); });
      expect(document.activeElement).toBe(screen.getByLabelText("Amount"));
      expect(guidance().textContent).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  test("leaving the amount empty names it", async () => {
    vi.useFakeTimers();
    try {
      open();
      await act(async () => { vi.advanceTimersByTime(100); });
    } finally {
      vi.useRealTimers();
    }
    fireEvent.blur(amountField());
    expect(guidance().textContent).toBe("Enter an amount.");
    expect(amountField().getAttribute("aria-invalid")).toBe("true");
  });

  test("saving an empty form names the amount as an error and books nothing", () => {
    open();
    submitForm();
    expect(guidance().textContent).toBe("Enter an amount.");
    expect(guidance().dataset.tone).toBe("error");
    expect(document.activeElement).toBe(amountField());
    expect(created.calls).toHaveLength(0);
  });

  test("a value that is present and wrong reads as an error, not as a hint", () => {
    open();
    fireEvent.change(amountField(), { target: { value: "twelve" } });

    expect(guidance().textContent).toBe("Enter a number, such as 250 or 1,250.50.");
    expect(guidance().dataset.tone).toBe("error");
    submitForm();
    expect(created.calls).toHaveLength(0);
  });
});

describe("the shared form carries notes, tags and the payee memory", () => {
  test("the note is a plain field and saves trimmed", () => {
    open();
    fireEvent.change(screen.getByLabelText("Notes"), { target: { value: "  Team lunch  " } });
    fireEvent.change(amountField(), { target: { value: "250" } });
    submitForm();

    expect(created.calls[0]).toMatchObject({ notes: "Team lunch", amountCents: -25_000 });
  });

  test("a chosen tag is set on the new row once it exists", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
    fireEvent.click(screen.getByRole("option", { name: "Goa Trip" }));
    expect(screen.getByRole("button", { name: "Remove tag Goa Trip" })).toBeTruthy();
    fireEvent.change(amountField(), { target: { value: "250" } });
    submitForm();

    expect(created.calls).toHaveLength(1);
    expect(created.tagSets).toEqual([{ id: "new-row", tagIds: ["trip"] }]);
  });

  test("Always use the category for the payee relearns it after the save", async () => {
    open();
    fireEvent.change(screen.getByLabelText("Payee"), { target: { value: "Swiggy" } });
    expect(screen.queryByRole("button", { name: /Always use/ })).toBeNull();
    fireEvent.click(screen.getByLabelText("Category"));
    fireEvent.click(await screen.findByRole("option", { name: "Food" }));
    const remember = screen.getByRole("button", { name: "Always use Food for Swiggy" });
    expect(remember.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(remember);
    expect(remember.getAttribute("aria-pressed")).toBe("true");
    fireEvent.change(amountField(), { target: { value: "250" } });
    submitForm();

    expect(created.calls[0]).toMatchObject({ payeeName: "Swiggy", categoryId: "food" });
    expect(created.relearns).toEqual([{ id: "new-row", categoryId: "food", relearn: true }]);
  });

  test("an entry without Remember relearns nothing", async () => {
    open();
    fireEvent.change(screen.getByLabelText("Payee"), { target: { value: "Swiggy" } });
    fireEvent.click(screen.getByLabelText("Category"));
    fireEvent.click(await screen.findByRole("option", { name: "Food" }));
    fireEvent.change(amountField(), { target: { value: "250" } });
    submitForm();
    expect(created.relearns).toEqual([]);
  });

  test("has no serious or critical axe violations", async () => {
    const view = open();
    await expectNoSeriousAxeViolations(view.baseElement);
  });
});

// The guidance is pure, so every state's wording is pinned here without driving the form.
describe("quickAddGuidance", () => {
  const base = {
    direction: "out" as const,
    amount: { ok: true as const, minor: 1_000 },
    digits: 2,
    currencyCode: "INR",
    accountName: "HDFC Savings",
    transferAccountName: null,
    sameAccount: false,
  };

  test("names the account before it can state a figure", () => {
    expect(quickAddGuidance({ ...base, accountName: null })).toEqual({
      text: "Choose an account.",
      tone: "hint",
    });
  });

  test("a transfer pointed at its own source is an error with a way out", () => {
    expect(
      quickAddGuidance({ ...base, direction: "transfer", transferAccountName: "HDFC Savings", sameAccount: true }),
    ).toEqual({ text: "Choose a different destination account.", tone: "error" });
  });

  test("a valid transfer names both legs and the amount unsigned", () => {
    expect(
      quickAddGuidance({ ...base, direction: "transfer", transferAccountName: "ICICI Current" }).text,
    ).toBe("Moves ₹10.00 from HDFC Savings to ICICI Current. Transfers are not spending or income.");
  });
});


test("today uses the household date and carries the occurrence instant", () => {
  open();
  expect(screen.getByLabelText("Date").getAttribute("value")).toBe("2026-10-02");
  fireEvent.change(amountField(), { target: { value: "123" } });
  const before = Date.now();
  fireEvent.click(submit());
  expect(created.calls[0]).toMatchObject({ date: "2026-10-02" });
  expect(created.calls[0]?.occurredAt).toBeGreaterThanOrEqual(before);
  expect(created.calls[0]?.occurredAt).toBeLessThanOrEqual(Date.now());
});

test("a chosen past date stays date-only", () => {
  open();
  fireEvent.change(screen.getByLabelText("Date"), { target: { value: "" } });
  fireEvent.change(amountField(), { target: { value: "123" } });
  expect(screen.getByLabelText("Date").getAttribute("value")).toBe("");
  fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-09-30" } });
  fireEvent.change(amountField(), { target: { value: "123" } });
  fireEvent.click(submit());
  expect(created.calls[0]).toMatchObject({ date: "2026-09-30" });
  expect(created.calls[0]).not.toHaveProperty("occurredAt");
});

test("Payee exposes editable suggestions and allows free-text Enter", () => {
  open();
  const payee = screen.getByRole("combobox", { name: "Payee" });
  fireEvent.change(payee, { target: { value: "New merchant" } });
  expect(fireEvent.keyDown(payee, { key: "Enter" })).toBe(true);
  expect(payee.getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByRole("button", { name: "Open calendar" }).tabIndex).toBe(-1);
});

test.each(["", "2026-09-30"])("household refresh preserves a touched date: %s", (date) => {
  const view = open();
  fireEvent.change(screen.getByLabelText("Date"), { target: { value: date } });
  household.today = "2026-10-03";
  view.rerender(<MemoryRouter><QuickAddDialog open onOpenChange={vi.fn()} /></MemoryRouter>);
  expect(screen.getByLabelText("Date").getAttribute("value")).toBe(date);
});

test("household refresh advances an untouched default date", () => {
  const view = open();
  household.today = "2026-10-03";
  view.rerender(<MemoryRouter><QuickAddDialog open onOpenChange={vi.fn()} /></MemoryRouter>);
  expect(screen.getByLabelText("Date").getAttribute("value")).toBe("2026-10-03");
});

describe("amount errors say what is wrong", () => {
  test("digit grouping commas are one amount", () => {
    open();
    fireEvent.change(amountField(), { target: { value: "1,00,000" } });
    expect(guidance().textContent).toBe("Records -₹1,00,000.00 leaving HDFC Savings.");
    submitForm();
    expect(created.calls[0]).toMatchObject({ amountCents: -10_000_000 });
  });

  test.each([
    ["-500", "Use Out or In instead of a minus sign."],
    ["12.345", "Use 2 decimal places or fewer."],
    ["99999999999999999", "This amount is too large."],
    ["12,34", "Enter a number, such as 250 or 1,250.50."],
  ])("%s: %s", (typed, message) => {
    open();
    fireEvent.change(amountField(), { target: { value: typed } });
    expect(guidance().textContent).toBe(message);
    expect(guidance().dataset.tone).toBe("error");
    submitForm();
    expect(created.calls).toHaveLength(0);
  });

  test("the scale is the account currency's, as the server froze it", () => {
    setActiveCurrencyMetadata("INR", 2);
    setCurrencyRegistry([{ code: "INR", minorDigits: 2 }, { code: "JPY", minorDigits: 0 }]);
    ledger.accounts = [{ id: "yen", name: "Japan card", archived: false, currencyCode: "JPY", sortOrder: 0 }];
    open();
    fireEvent.change(amountField(), { target: { value: "3500.5" } });
    expect(guidance().textContent).toBe("This currency has no decimals. Enter a whole number.");
    fireEvent.change(amountField(), { target: { value: "3,500" } });
    submitForm();
    expect(created.calls[0]).toMatchObject({ accountId: "yen", amountCents: -3500 });
  });

  test("a payee over the server limit is named before the save, never cut", () => {
    open();
    fireEvent.change(amountField(), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("Payee"), { target: { value: "p".repeat(201) } });
    expect(guidance().textContent).toBe("Payee: use 200 characters or fewer. It has 201.");
    submitForm();
    expect(created.calls).toHaveLength(0);
  });
});

test("a server validation issue is named by field in plain words", () => {
  created.failure = new ApiError("Invalid request: payeeName: Too big: expected string to have <=200 characters", 400, {
    code: "validation_failed",
    issues: [{ path: "payeeName", message: "Too big: expected string to have <=200 characters" }],
  });
  open();
  fireEvent.change(amountField(), { target: { value: "10" } });
  submitForm();
  expect(screen.getByRole("alert").textContent).toBe("Payee: Use 200 characters or fewer.");
  expect(document.body.textContent).not.toContain("Invalid request");
});

describe("with no active account", () => {
  test("the one action is to add an account, not a dead form", () => {
    ledger.accounts = [];
    const onOpenChange = vi.fn();
    render(<MemoryRouter><QuickAddDialog open onOpenChange={onOpenChange} /></MemoryRouter>);
    expect(screen.queryByLabelText("Amount")).toBeNull();
    expect(screen.getByText("Add an account first. Then log the transaction in it.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add account" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.getByRole("dialog", { name: "Add account" })).toBeTruthy();
  });
});

test("a date the server refuses is named under the Date field in plain words", () => {
  created.failure = new ApiError("Invalid request: date: must be on or before 2027-10-21", 400, {
    code: "validation_failed",
    issues: [{ path: "date", message: "must be on or before 2027-10-21" }],
  });
  open();
  fireEvent.change(amountField(), { target: { value: "10" } });
  submitForm();
  const error = document.getElementById("qa-date-error");
  expect(error?.textContent).toBe("Use a date on or before 21 Oct 2027.");
  expect(error?.closest("[data-slot=field]")?.querySelector("#qa-date")).toBeTruthy();
  expect(document.body.textContent).not.toContain("This value is not valid.");
  expect(document.body.textContent).not.toContain("Date: ");
});

test("Log opens on the account used last", () => {
  window.localStorage.setItem("worthnook_last_account", "icici");
  open();
  expect(screen.getByLabelText("Account").textContent).toContain("ICICI Current");
});

test("after Add account from inside Log, Log opens again on the new account", async () => {
  ledger.accounts = [];
  function Harness() {
    const [isOpen, setIsOpen] = useState(true);
    return <QuickAddDialog open={isOpen} onOpenChange={setIsOpen} />;
  }
  const view = render(<MemoryRouter><Harness /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "Add account" }));
  fireEvent.change(screen.getByLabelText("Account name"), { target: { value: "Kotak" } });
  ledger.accounts = [...DEFAULT_ACCOUNTS, { id: "new-account", name: "Kotak", archived: false, currencyCode: "INR", sortOrder: 2 }];
  fireEvent.submit(screen.getByRole("dialog", { name: "Add account" }).querySelector("form")!);
  view.rerender(<MemoryRouter><Harness /></MemoryRouter>);
  await waitFor(() => expect(screen.getByRole("dialog", { name: "Log expense" })).toBeTruthy());
  expect(screen.getByLabelText("Account").textContent).toContain("Kotak");
});

test("the save and cancel buttons sit outside the scrolling body", () => {
  open();
  const footer = document.querySelector("[data-slot=qa-footer]");
  const body = document.querySelector("[data-slot=qa-body]");
  expect(body?.className).toContain("overflow-y-auto");
  expect(footer?.contains(submit())).toBe(true);
  expect(body?.contains(footer ?? null)).toBe(false);
});

test("with no categories, the picker names Plan, and following the link closes Log", async () => {
  ledger.categories = [];
  const onOpenChange = vi.fn();
  render(<MemoryRouter><QuickAddDialog open onOpenChange={onOpenChange} /></MemoryRouter>);
  fireEvent.click(screen.getByLabelText("Category"));
  fireEvent.click(await screen.findByRole("link", { name: "Set them up in Plan." }));
  expect(onOpenChange).toHaveBeenCalledWith(false);
});
