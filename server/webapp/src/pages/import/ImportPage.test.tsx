/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { Toaster } from "@/components/ui/toast";
import { useSession } from "@/hooks/useSession";
import { setActiveCurrencyMetadata } from "@/lib/money";
import { OverviewPage } from "@/pages/OverviewPage";
import { SettingsPage } from "@/pages/SettingsPage";
import { authStatus, bootstrap, type Call, deferred, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { UndoProvider, useUndo } from "@/undo/UndoProvider";
import { ImportPage } from "./ImportPage";
import type { ImportChoicesPayload, ImportPreviewReport } from "./types";

const ownerStatus = {
  ...authStatus,
  authenticated: true,
  owner: { username: "owner", name: "Owner" },
  user: { id: "u-owner", username: "owner", name: "Owner", role: "owner" as const },
};

const memberStatus = {
  ...ownerStatus,
  user: { id: "u-member", username: "member", name: "Member", role: "member" as const },
};

const demoStatus = {
  ...ownerStatus,
  demo: { username: "demo", password: "x" },
};

const loginOffStatus = {
  ...ownerStatus,
  authenticated: false,
};

function makeReport(overrides: Partial<ImportPreviewReport> = {}): ImportPreviewReport {
  return {
    accounts: [],
    refused: [],
    skipped: [],
    deleted: [],
    likelyDuplicates: { count: 0, totalCents: 0, rows: [] },
    count: 1,
    alreadyImported: 0,
    moneyInCents: 0,
    moneyOutCents: 310_00,
    transfers: 0,
    columns: [{ name: "Date", samples: ["2026-12-05"] }, { name: "Amount", samples: ["-310"] }],
    total: 1,
    samples: [{
      row: 2,
      account: "HDFC Savings",
      date: "2026-12-05",
      amountCents: -310_00,
      cleared: true,
      payeeName: "Cafe",
      notes: "Tea",
      category: null,
      transferAccount: null,
    }],
    sourceAccounts: ["HDFC Savings"],
    sourceCategories: [],
    mixedCategories: [],
    startingBalances: { found: 0, taken: [], kept: [] },
    categoryGroups: {},
    fingerprint: "a".repeat(64) + "." + "b".repeat(64),
    ...overrides,
  };
}

type CsvChoices = Extract<ImportChoicesPayload, { csv: unknown }>;
function parseSentChoices(init: RequestInit): CsvChoices {
  const form = init.body as FormData;
  return JSON.parse(String(form.get("choices"))) as CsvChoices;
}

function uploadFile(content: string, name = "statement.csv") {
  const input = screen.getByLabelText("File to import");
  const file = new File([content], name, { type: "text/csv" });
  Object.defineProperty(file, "arrayBuffer", {
    value: () => Promise.resolve(new TextEncoder().encode(content).buffer),
  });
  fireEvent.change(input, { target: { files: [file] } });
  return file;
}

/** The leave question needs a data router, as in the app. */
function renderImport() {
  setActiveCurrencyMetadata("INR", 2);
  const router = createMemoryRouter([
    { path: "/import", element: <ImportPage /> },
    { path: "/settings", element: <h1>Settings destination</h1> },
  ], { initialEntries: ["/import"] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><Toaster><UndoProvider><RouterProvider router={router} /></UndoProvider></Toaster></QueryClientProvider>);
}

/** Waits for the preview that turns the button on, as a person would. */
async function press(name: string) {
  const button = await screen.findByRole("button", { name });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
}

beforeEach(() => stubMatchMedia());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test("ambiguous dates ask before previewing, and Step 1 shows formatted dates as words", async () => {
  const sent: CsvChoices[] = [];
  mockServer({
    "GET /api/v1/auth/status": ownerStatus,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/accounts": { accounts: bootstrap.accounts },
    "POST /api/v1/auth/import/preview": (_call: Call, init: RequestInit) => {
      sent.push(parseSentChoices(init));
      return makeReport({
        samples: [{
          row: 2, account: "statement", date: "2026-12-01", amountCents: -500_00,
          cleared: true, payeeName: "Shop", notes: null, category: null, transferAccount: null,
        }],
        sourceAccounts: ["statement"],
      });
    },
  });

  renderImport();
  await screen.findByRole("heading", { name: "Choose a file" });
  uploadFile("Date,Payee,Amount\n01/12/26,Shop,-500.00\n05/06/26,Cafe,-120.00\n");

  expect(await screen.findByText("Choose how dates are written")).toBeTruthy();
  expect(screen.getByLabelText(/Day first: 1 Dec 2026/)).toBeTruthy();
  expect(screen.getByLabelText(/Month first: 12 Jan 2026/)).toBeTruthy();
  expect(sent).toHaveLength(0);
  expect((screen.getByRole("button", { name: "Continue to accounts" }) as HTMLButtonElement).disabled).toBe(true);

  fireEvent.click(screen.getByLabelText(/Day first: 1 Dec 2026/));
  expect(await screen.findByText("1 Dec 2026")).toBeTruthy();
  expect(sent.at(-1)?.csv.dateOrder).toBe("DMY");
  expect((screen.getByLabelText("Day first: 1 Dec 2026") as HTMLInputElement).checked).toBe(true);
  await waitFor(() => expect((screen.getByRole("button", { name: "Continue to accounts" }) as HTMLButtonElement).disabled).toBe(false));
});

test("matching account is suggested as Add to with no balance choice pre-selected, skips Step 3 when clean, and prevents double submit", async () => {
  const saveDeferred = deferred<{ changeId: number; count: number; backupAt: number }>();
  let importCalls = 0;
  mockServer({
    "GET /api/v1/auth/status": ownerStatus,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/accounts": { accounts: bootstrap.accounts },
    "POST /api/v1/auth/import/preview": (_call: Call, init: RequestInit) => {
      const lastChoices = parseSentChoices(init);
      const acc = lastChoices.accounts.find(a => a.name === "HDFC Savings");
      const balance = acc?.action === "add" ? acc.balance : undefined;
      return makeReport({
        accounts: acc?.action === "add" ? [{
          id: "a-hdfc", name: "HDFC Savings", kind: "savings",
          beforeCents: 40_000_00,
          afterCents: balance === "keep" ? 40_000_00 : 39_690_00,
          oldOpeningBalanceCents: 0,
          openingBalanceCents: balance === "keep" ? 310_00 : 0,
          clearedBalanceCents: balance === "keep" ? 40_000_00 : 39_690_00,
          addedCents: -310_00, startingCents: 0,
        }] : [],
        refused: acc?.action === "add" && !balance ? [{ row: 2, code: "balance_mode_needed", reason: "Choose whether to keep today's balance or add on top." }] : [],
        fingerprint: acc?.action === "add" && balance ? "a".repeat(64) + "." + "b".repeat(64) : null,
      });
    },
    "POST /api/v1/auth/import": () => {
      importCalls++;
      return saveDeferred.promise;
    },
  });

  renderImport();
  await screen.findByRole("heading", { name: "Choose a file" });
  uploadFile("Date,Account,Payee,Amount\n2026-12-05,HDFC Savings,Cafe,-310.00\n");

  const nextToAccounts = await screen.findByRole("button", { name: "Continue to accounts" });
  await waitFor(() => expect((nextToAccounts as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(nextToAccounts);

  await screen.findByRole("heading", { name: "Match accounts" });
  expect((screen.getByLabelText("Add to existing") as HTMLInputElement).checked).toBe(true);
  expect(screen.getByText("Same name")).toBeTruthy();

  const keepRadio = screen.getByLabelText(/Keep today’s balance/) as HTMLInputElement;
  const addRadio = screen.getByLabelText(/Add on top/) as HTMLInputElement;
  expect(keepRadio.checked).toBe(false);
  expect(addRadio.checked).toBe(false);
  expect((screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(true);

  fireEvent.click(keepRadio);
  await waitFor(() => expect((screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(false));
  await press("Continue");

  // Step 3 was skipped straight to Step 4 Preview.
  await screen.findByRole("heading", { name: "Preview" });
  expect(screen.getByText("A backup is made first.")).toBeTruthy();

  const importBtn = screen.getByRole("button", { name: "Import 1 entry" });
  fireEvent.click(importBtn);
  fireEvent.click(importBtn);

  expect(importCalls).toBe(1);
  expect(screen.getByText(/Making a backup first.*slow disk/)).toBeTruthy();

  saveDeferred.resolve({ changeId: 9, count: 1, backupAt: Date.UTC(2026, 11, 27, 10, 0) });
  await screen.findByRole("heading", { name: "Import complete" });
  expect(screen.getByRole("link", { name: "View entries" }).getAttribute("href")).toContain("/transactions");
  expect(screen.getByRole("button", { name: "Undo import" })).toBeTruthy();
});

test("categories match existing by case/spaces, ask when two share a name, and never suggest a card payment envelope", async () => {
  const richBootstrap = structuredClone(bootstrap);
  richBootstrap.categoryGroups.push(
    { id: "g-personal", name: "Personal", isIncome: false, isInvesting: false, sortOrder: 1 },
    { id: "g-cards", name: "Credit card payments", isIncome: false, isInvesting: false, sortOrder: 2 },
  );
  richBootstrap.categories.push(
    { id: "c-sub-1", groupId: "g-bills", name: "Subscriptions", color: null, icon: null, hidden: false, sortOrder: 2 },
    { id: "c-sub-2", groupId: "g-personal", name: "Subscriptions", color: null, icon: null, hidden: false, sortOrder: 0 },
    { id: "c-card-pay", groupId: "g-cards", name: "Amex", color: null, icon: null, hidden: false, sortOrder: 0 },
  );

  const sentChoices: CsvChoices[] = [];
  mockServer({
    "GET /api/v1/auth/status": ownerStatus,
    "GET /api/v1/bootstrap": richBootstrap,
    "GET /api/v1/accounts": { accounts: richBootstrap.accounts },
    "POST /api/v1/auth/import/preview": (_call: Call, init: RequestInit) => {
      const choices = parseSentChoices(init);
      sentChoices.push(choices);
      const salaryChoice = choices.categories.find(c => c.name === "Salary");
      const refused = salaryChoice?.income === undefined && !salaryChoice?.categoryId
        ? [{
            row: 5, code: "inflow_category_kind" as const, reason: "Choose whether Salary is income or refunds.",
            entry: { row: 5, account: "Checking", date: "2026-12-05", amountCents: 50_000_00, cleared: true, payeeName: "Employer", notes: null, category: "Salary", transferAccount: null },
          }]
        : [];
      return makeReport({
        sourceAccounts: ["Checking"],
        sourceCategories: [" dining out ", "Subscriptions", "Amex", "Salary"],
        refused,
        fingerprint: refused.length === 0 ? "a".repeat(64) + "." + "b".repeat(64) : null,
      });
    },
  });

  renderImport();
  await screen.findByRole("heading", { name: "Choose a file" });
  uploadFile("Date,Account,Payee,Category,Amount\n2026-12-05,Checking,Cafe, dining out ,-310\n2026-12-05,Checking,App,Subscriptions,-200\n2026-12-05,Checking,Fee,Amex,-100\n2026-12-05,Checking,Employer,Salary,50000\n");

  await waitFor(() => expect((screen.getByRole("button", { name: "Continue to accounts" }) as HTMLButtonElement).disabled).toBe(false));
  await press("Continue to accounts");
  await screen.findByRole("heading", { name: "Match accounts" });
  await press("Continue");

  await screen.findByRole("heading", { name: "Decisions" });

  // Case/space-insensitive match pre-selected existing "Dining out" (c-food).
  const diningSelect = screen.getByLabelText("dining out") as HTMLSelectElement;
  expect(diningSelect.value).toBe("cat:c-food");

  // Duplicate existing name "Subscriptions" is NOT pre-selected and asks the user.
  const subSelect = screen.getByLabelText("Subscriptions") as HTMLSelectElement;
  expect(subSelect.value).toBe("");
  expect(screen.getByText(/2 categories are named “Subscriptions”/)).toBeTruthy();

  // Card payment category "Amex" is NEVER suggested or listed in options.
  const amexSelect = screen.getByLabelText("Amex") as HTMLSelectElement;
  expect(amexSelect.value).toBe("new_expense");
  expect(within(amexSelect).queryByRole("option", { name: /Amex/ })).toBeNull();

  // Inflow-only category "Salary" asks Income vs Refunds.
  const salarySelect = screen.getByLabelText("Salary") as HTMLSelectElement;
  expect(salarySelect.value).toBe("");
  expect((screen.getByRole("button", { name: "Continue to preview" }) as HTMLButtonElement).disabled).toBe(true);

  // Resolve both required choices.
  fireEvent.change(subSelect, { target: { value: "cat:c-sub-1" } });
  fireEvent.change(salarySelect, { target: { value: "new_income" } });

  await waitFor(() => expect((screen.getByRole("button", { name: "Continue to preview" }) as HTMLButtonElement).disabled).toBe(false));
  expect(sentChoices.at(-1)?.categories).toContainEqual({ name: " dining out ", categoryId: "c-food" });
  expect(sentChoices.at(-1)?.categories).toContainEqual({ name: "Subscriptions", categoryId: "c-sub-1" });
  expect(sentChoices.at(-1)?.categories).toContainEqual({ name: "Salary", income: true });
});

test("a category with money in and out comes first with the likelier answer, and stays open when there is none", async () => {
  const sent: CsvChoices[] = [];
  const mixed = [
    { name: "Groceries", inCount: 1, inCents: 9_00, outCount: 60, outCents: 5_000_00, income: false },
    { name: "Ready to Assign", inCount: 12, inCents: 60_000_00, outCount: 1, outCents: 12_34, income: true },
    { name: "Work trips", inCount: 1, inCents: 900_00, outCount: 3, outCents: 500_00, income: null },
  ];
  const plain = Array.from({ length: 12 }, (_, i) => `Plain ${i}`);
  mockServer({
    "GET /api/v1/auth/status": ownerStatus,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/accounts": { accounts: bootstrap.accounts },
    "POST /api/v1/auth/import/preview": (_call: Call, init: RequestInit) => {
      const choices = parseSentChoices(init);
      sent.push(choices);
      const open = mixed.filter(m => choices.categories.find(c => c.name === m.name)?.income === undefined);
      return makeReport({
        sourceAccounts: ["Checking"], sourceCategories: [...plain, ...mixed.map(m => m.name)], mixedCategories: mixed,
        refused: open.map((m, i) => ({ row: i + 2, code: "inflow_category_kind" as const, reason: "",
          entry: { row: i + 2, account: "Checking", date: "2026-12-05", amountCents: 9_00, cleared: true, payeeName: null, notes: null, category: m.name, transferAccount: null } })),
        fingerprint: open.length ? null : "a".repeat(64) + "." + "b".repeat(64),
      });
    },
  });

  renderImport();
  await screen.findByRole("heading", { name: "Choose a file" });
  uploadFile("Date,Account,Category,Amount\n2026-12-05,Checking,Groceries,9\n");
  await press("Continue to accounts");
  await screen.findByRole("heading", { name: "Match accounts" });
  await press("Continue");
  await screen.findByRole("heading", { name: "Decisions" });

  expect(screen.getByText(/3 categories have money both in and out/)).toBeTruthy();
  const selects = screen.getAllByRole("combobox") as HTMLSelectElement[];
  expect(selects.slice(0, 4).map(s => s.value)).toEqual(["", "new_income", "new_refund", "new_expense"]);
  expect(screen.getByText("₹60,000.00 in (12) · ₹12.34 out (1)")).toBeTruthy();
  expect(selects[2]!.selectedOptions[0]!.textContent).toBe("Make new expense category");
  expect((screen.getByRole("button", { name: "Continue to preview" }) as HTMLButtonElement).disabled).toBe(true);

  fireEvent.change(screen.getByLabelText("Work trips"), { target: { value: "new_refund" } });
  await waitFor(() => expect((screen.getByRole("button", { name: "Continue to preview" }) as HTMLButtonElement).disabled).toBe(false));
  expect(sent.at(-1)?.categories).toEqual([
    { name: "Groceries", income: false }, { name: "Ready to Assign", income: true }, { name: "Work trips", income: false },
  ]);
});

test("a category with a group goes to the same group in the ledger, or to the only category of that name", async () => {
  const ledger = structuredClone(bootstrap);
  ledger.categoryGroups.push(...["Food", "Travel"].map((name, i) => ({ id: "g-" + name, name, isIncome: false, isInvesting: false, sortOrder: i + 1 })));
  const category = (id: string, groupId: string, name: string) => ({ id, groupId, name, color: null, icon: null, hidden: false, sortOrder: 0 });
  ledger.categories.push(category("c-food-other", "g-Food", "Other"), category("c-hotel", "g-Travel", "Hotel"));
  const grouped = { "food: Other": { group: "food", name: "Other" }, "Personal: Other": { group: "Personal", name: "Other" }, "Trips: Hotel": { group: "Trips", name: "Hotel" } };
  mockServer({
    "GET /api/v1/auth/status": ownerStatus,
    "GET /api/v1/bootstrap": ledger,
    "GET /api/v1/accounts": { accounts: ledger.accounts },
    "POST /api/v1/auth/import/preview": () => makeReport({ sourceAccounts: ["Checking"], sourceCategories: Object.keys(grouped), categoryGroups: grouped }),
  });

  renderImport();
  await screen.findByRole("heading", { name: "Choose a file" });
  uploadFile("Date,Account,Category Group,Category,Amount\n2026-12-05,Checking,food,Other,-9\n");
  await press("Continue to accounts");
  await screen.findByRole("heading", { name: "Match accounts" });
  await press("Continue");
  await screen.findByRole("heading", { name: "Decisions" });
  expect(Object.keys(grouped).map(name => (screen.getByLabelText(name) as HTMLSelectElement).value))
    .toEqual(["cat:c-food-other", "new_expense", "cat:c-hotel"]);
});

test.each([["Transfer : Savings", true], ["Cafe", false]])("a file with payee %s says that YNAB was not tested: %s", async (payee, shown) => {
  mockServer({
    "GET /api/v1/auth/status": ownerStatus,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/accounts": { accounts: bootstrap.accounts },
    "POST /api/v1/auth/import/preview": () => makeReport({ sourceAccounts: ["Checking"] }),
  });
  renderImport();
  await screen.findByRole("heading", { name: "Choose a file" });
  // Nobody else needs to know.
  expect(screen.queryByText(/not tested with a real YNAB export/)).toBeNull();
  uploadFile(`Date,Account,Payee,Amount\n2026-12-05,Checking,${payee},-9\n`);
  await press("Continue to accounts");
  await screen.findByRole("heading", { name: "Match accounts" });
  await press("Continue");
  await screen.findByRole("heading", { name: "Preview" });
  expect(screen.queryByText(/not tested with a real YNAB export/) !== null).toBe(shown);
});

test("Step 3 handles inflows without category (grouped + per-row), possible transfers, bad rows, duplicates, and deleted rows", async () => {
  const richBootstrap = structuredClone(bootstrap);
  richBootstrap.categoryGroups.push({ id: "g-inc", name: "Income", isIncome: true, isInvesting: false, sortOrder: 1 });
  richBootstrap.categories.push({ id: "c-sal", groupId: "g-inc", name: "Salary", color: null, icon: null, hidden: false, sortOrder: 0 });

  const sentChoices: CsvChoices[] = [];
  mockServer({
    "GET /api/v1/auth/status": ownerStatus,
    "GET /api/v1/bootstrap": richBootstrap,
    "GET /api/v1/accounts": { accounts: richBootstrap.accounts },
    "POST /api/v1/auth/import/preview": (_call: Call, init: RequestInit) => {
      const choices = parseSentChoices(init);
      sentChoices.push(choices);
      const decidedInflows = new Set(choices.inflows.map(i => i.row));
      const paired = choices.pairs.some(([a, b]) => (a === 4 && b === 5) || (a === 5 && b === 4));
      const leftOutBad = choices.leaveOut.includes(6);
      const keptDup = choices.keepDuplicates.includes(7);
      const restoredDel = choices.restoreDeleted.includes(8);

      const refused = [
        ...(!decidedInflows.has(2) ? [{
          row: 2, code: "inflow_needs_category" as const, reason: "Choose income or refund and its category.",
          entry: { row: 2, account: "Checking", date: "2026-12-01", amountCents: 50_000_00, cleared: true, payeeName: "Employer", notes: "Dec", category: null, transferAccount: null },
        }] : []),
        ...(!decidedInflows.has(3) ? [{
          row: 3, code: "inflow_needs_category" as const, reason: "Choose income or refund and its category.",
          entry: { row: 3, account: "Checking", date: "2026-12-15", amountCents: 5_000_00, cleared: true, payeeName: "Employer", notes: "Bonus", category: null, transferAccount: null },
        }] : []),
        ...(!paired ? [
          {
            row: 4, code: "possible_transfer" as const, reason: "Choose the matching transfer row or mark this as a separate entry.",
            entry: { row: 4, account: "Checking", date: "2026-12-02", amountCents: -1_000_00, cleared: true, payeeName: "Transfer", notes: null, category: null, transferAccount: null },
          },
          {
            row: 5, code: "possible_transfer" as const, reason: "Choose the matching transfer row or mark this as a separate entry.",
            entry: { row: 5, account: "Wallet", date: "2026-12-02", amountCents: 1_000_00, cleared: true, payeeName: "Transfer", notes: null, category: null, transferAccount: null },
          },
        ] : []),
        ...(!leftOutBad ? [{ row: 6, code: "bad_row" as const, reason: "Use a real date in YMD order." }] : []),
      ];

      const dupRow = {
        id: "dup-1", accountId: "a-new", matchId: "existing-1",
        row: 7, account: "Checking", date: "2026-12-03", amountCents: -310_00, cleared: true, payeeName: "Cafe", notes: null, category: null, transferAccount: null,
      };
      const delRow = {
        id: "del-1", accountId: "a-new",
        row: 8, account: "Checking", date: "2026-12-04", amountCents: -250_00, cleared: true, payeeName: "Bookshop", notes: null, category: null, transferAccount: null,
      };

      return makeReport({
        sourceAccounts: ["Checking", "Wallet"],
        count: 4 + (keptDup ? 1 : 0) + (restoredDel ? 1 : 0),
        transfers: paired ? 1 : 0,
        refused,
        likelyDuplicates: keptDup ? { count: 0, totalCents: 0, rows: [] } : { count: 1, totalCents: 310_00, rows: [dupRow] },
        deleted: restoredDel ? [] : [delRow],
        skipped: [
          ...(leftOutBad ? [{ row: 6, reason: "Left out by you." }] : []),
          ...(!keptDup ? [{ row: 7, reason: "Likely duplicate." }] : []),
          ...(!restoredDel ? [{ row: 8, reason: "Deleted since the last import." }] : []),
        ],
        fingerprint: refused.length === 0 ? "a".repeat(64) + "." + "b".repeat(64) : null,
      });
    },
  });

  renderImport();
  await screen.findByRole("heading", { name: "Choose a file" });
  uploadFile("Date,Account,Payee,Amount\n2026-12-01,Checking,Employer,50000\n2026-12-15,Checking,Employer,5000\n");

  await waitFor(() => expect((screen.getByRole("button", { name: "Continue to accounts" }) as HTMLButtonElement).disabled).toBe(false));
  await press("Continue to accounts");
  await screen.findByRole("heading", { name: "Match accounts" });
  await press("Continue");

  await screen.findByRole("heading", { name: "Decisions" });

  // 1. Inflows without category: grouped by payee "Employer" (2 entries) -> apply to group, then override one row.
  const employerSection = screen.getByRole("region", { name: "Employer" });
  fireEvent.change(within(employerSection).getByLabelText("Income or refund"), { target: { value: "income" } });
  // Never a category the person did not choose.
  expect((within(employerSection).getByLabelText("Category") as HTMLSelectElement).value).toBe("");
  fireEvent.change(within(employerSection).getByLabelText("Category"), { target: { value: "cat:c-sal" } });
  fireEvent.click(within(employerSection).getByRole("button", { name: /Change individual rows/ }));
  fireEvent.change(within(employerSection).getAllByLabelText("Income or refund")[2]!, { target: { value: "refund" } });
  fireEvent.change(within(employerSection).getAllByLabelText("Category")[2]!, { target: { value: "__new__" } });
  fireEvent.change(within(employerSection).getByLabelText("New category name"), { target: { value: " rent " } });

  // 2. Possible transfer: pair it.
  fireEvent.click(screen.getByLabelText("Pair as transfer"));

  // 3. Bad row: leaving out is never automatic, person must check it.
  const leaveOutCheck = screen.getByRole("checkbox", { name: "Leave out row 6" });
  expect(leaveOutCheck.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(leaveOutCheck);

  // 4. Keep likely duplicate and bring back deleted entry.
  fireEvent.click(screen.getByRole("checkbox", { name: /3 Dec 2026 · Cafe/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: /4 Dec 2026 · Bookshop/ }));

  await waitFor(() => expect((screen.getByRole("button", { name: "Continue to preview" }) as HTMLButtonElement).disabled).toBe(false));
  const latest = sentChoices.at(-1)!;
  expect(latest.inflows).toEqual([
    { row: 2, categoryId: "c-sal", kind: "income" },
    { row: 3, categoryId: "c-rent", kind: "refund" },
  ]);
  expect(latest.pairs).toEqual([[4, 5]]);
  expect(latest.leaveOut).toEqual([6]);
  expect(latest.keepDuplicates).toEqual([7]);
  expect(latest.restoreDeleted).toEqual([8]);
});

test("changed ledger renews preview and lost connection during import asks to check again", async () => {
  let importAttempt = 0;
  let dropped = false;
  mockServer({
    "GET /api/v1/auth/status": ownerStatus,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/accounts": { accounts: bootstrap.accounts },
    "POST /api/v1/auth/import/preview": () => {
      if (dropped) {
        return makeReport({
          sourceAccounts: ["Checking"],
          count: 0,
          alreadyImported: 1,
          skipped: [{ row: 2, reason: "Already imported." }],
        });
      }
      return makeReport({ sourceAccounts: ["Checking"], count: 1 });
    },
    "POST /api/v1/auth/import": () => {
      importAttempt++;
      if (importAttempt === 1) {
        return Response.json({ error: "The file, choices or ledger changed. Preview again.", code: "preview_changed" }, { status: 409 });
      }
      dropped = true;
      throw new TypeError("Failed to fetch");
    },
  });

  renderImport();
  await screen.findByRole("heading", { name: "Choose a file" });
  uploadFile("Date,Account,Payee,Amount\n2026-12-05,Checking,Cafe,-310\n");

  await waitFor(() => expect((screen.getByRole("button", { name: "Continue to accounts" }) as HTMLButtonElement).disabled).toBe(false));
  await press("Continue to accounts");
  await press("Continue");
  await screen.findByRole("heading", { name: "Preview" });

  // First attempt: 409 preview_changed -> renews preview and announces it.
  await press("Import 1 entry");
  expect(await screen.findByText(/The ledger changed since this preview/)).toBeTruthy();

  // Second attempt: network failure -> says connection dropped, offers Check again.
  await press("Import 1 entry");
  expect(await screen.findByText("The connection dropped during the import.")).toBeTruthy();
  expect(screen.getByText(/It isn't clear whether the entries were saved/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  expect(await screen.findByText("Your import was saved. Everything in this file is in the ledger.")).toBeTruthy();
});

test("undo refused shows counts in words and links to entries, bills and accounts on import result and general undo", async () => {
  const undoErrorBody = {
    error: "Undo would leave 2 entries and 1 bill with missing data.",
    code: "projection_invalid",
    counts: { transactions: 2, recurrences: 1, accounts: 1 },
    blockers: [
      { table: "transactions", id: "txn-1" },
      { table: "transactions", id: "txn-2" },
      { table: "recurrences", id: "bill-1" },
      { table: "accounts", id: "a-hdfc" },
    ],
  };

  mockServer({
    "GET /api/v1/auth/status": ownerStatus,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/accounts": { accounts: bootstrap.accounts },
    "POST /api/v1/auth/import/preview": () => makeReport({ sourceAccounts: ["Checking"], count: 1 }),
    "POST /api/v1/auth/import": () => ({ changeId: 42, count: 1, backupAt: Date.UTC(2026, 11, 27, 10, 0) }),
    "POST /api/v1/changes/undo": () => Response.json(undoErrorBody, { status: 422 }),
  });

  renderImport();
  await screen.findByRole("heading", { name: "Choose a file" });
  uploadFile("Date,Account,Payee,Amount\n2026-12-05,Checking,Cafe,-310\n");

  await waitFor(() => expect((screen.getByRole("button", { name: "Continue to accounts" }) as HTMLButtonElement).disabled).toBe(false));
  await press("Continue to accounts");
  await press("Continue");
  await press("Import 1 entry");
  fireEvent.click(await screen.findByRole("button", { name: "Undo import" }));

  expect(await screen.findByText(/2 entries, 1 bill, and 1 account added since/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Entry 1" }).getAttribute("href")).toBe("/transactions?transaction=txn-1&range=all");
  expect(screen.getByRole("link", { name: "Entry 2" }).getAttribute("href")).toBe("/transactions?transaction=txn-2&range=all");
  expect(screen.getByRole("link", { name: "Bill" }).getAttribute("href")).toBe("/bills");
  expect(screen.getByRole("link", { name: "HDFC Savings" }).getAttribute("href")).toBe("/accounts");
  cleanup();

  // Also verify general undo in UndoProvider shows the same words and links.
  function TriggerUndo() {
    const { session } = useSession();
    const { trackChange } = useUndo();
    if (session.kind !== "signedIn") return null;
    return <button type="button" onClick={() => trackChange({ changeId: 42, label: "Tagged 2 entries" })}>Track</button>;
  }
  renderPage("/", <TriggerUndo />);
  fireEvent.click(await screen.findByRole("button", { name: "Track" }));
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  expect(await screen.findByText(/2 entries, 1 bill, and 1 account added since/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Entry 1" }).getAttribute("href")).toBe("/transactions?transaction=txn-1&range=all");
  expect(screen.getByRole("link", { name: "Bill" }).getAttribute("href")).toBe("/bills");
});

test("member, demo, and login-off access rules on Settings, empty Overview, and ImportPage", async () => {
  for (const status of [memberStatus, demoStatus]) {
    mockServer({
      "GET /api/v1/auth/status": status,
      "GET /api/v1/bootstrap": { ...bootstrap, accounts: [] },
      "GET /api/v1/overview": {},
    });
    renderPage("/settings", <SettingsPage />);
    await screen.findByRole("heading", { name: "General" });
    expect(screen.queryByRole("heading", { name: "Import" })).toBeNull();
    cleanup();

    renderPage("/overview", <OverviewPage />);
    await screen.findByRole("button", { name: "Add account" });
    expect(screen.queryByRole("link", { name: "Import" })).toBeNull();
    cleanup();

    renderImport();
    expect(await screen.findByText(status === demoStatus ? "Import is off in the demo." : "Only the household owner can import.")).toBeTruthy();
    cleanup();
  }

  // Owner with login turned off sees a sign-in prompt on both Settings and /import.
  mockServer({ "GET /api/v1/auth/status": loginOffStatus });
  renderPage("/settings", <SettingsPage />);
  await screen.findByRole("heading", { name: "Import" });
  expect(screen.getByText("Log in as the owner to import.")).toBeTruthy();
  cleanup();

  renderImport();
  expect(await screen.findByText("Log in as the household owner to import.")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Log in" }).getAttribute("href")).toBe("/login");
});

test("leaving the page after choosing a file asks for confirmation", async () => {
  mockServer({
    "GET /api/v1/auth/status": ownerStatus,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/accounts": { accounts: bootstrap.accounts },
    "POST /api/v1/auth/import/preview": () => makeReport({ sourceAccounts: ["Checking"] }),
  });

  renderImport();

  await screen.findByRole("heading", { name: "Choose a file" });
  uploadFile("Date,Account,Payee,Amount\n2026-12-05,Checking,Cafe,-310\n");
  await screen.findByText("5 Dec 2026");

  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  expect(await screen.findByText("Leave import?")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Stay" }));
  expect(screen.queryByText("Leave import?")).toBeNull();

  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  fireEvent.click(await screen.findByRole("button", { name: "Leave" }));
  expect(await screen.findByRole("heading", { name: "Settings destination" })).toBeTruthy();
});

test("server error codes (backup failed, too many columns, too many lines) show clear next steps, and long lists cap at 5 with Show all", async () => {
  let mode: "columns" | "lines" | "backup" = "columns";
  const manyBad = Array.from({ length: 12 }, (_, i) => ({
    row: i + 2,
    code: "bad_row" as const,
    reason: "Use a real date in YMD order.",
  }));
  mockServer({
    "GET /api/v1/auth/status": ownerStatus,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/accounts": { accounts: bootstrap.accounts },
    "POST /api/v1/auth/import/preview": () => {
      if (mode === "columns") return Response.json({ error: "Use at most 200 columns.", code: "too_many_columns" }, { status: 422 });
      if (mode === "lines") return Response.json({ error: "The file has too many lines.", code: "too_many_entries" }, { status: 413 });
      return makeReport({ sourceAccounts: ["Checking"], refused: manyBad, count: 1 });
    },
    "POST /api/v1/auth/import": () => Response.json({ error: "Nothing imported. The backup failed. Disk full.", code: "backup_failed" }, { status: 503 }),
  });

  renderImport();
  await screen.findByRole("heading", { name: "Choose a file" });
  uploadFile("Date,Account,Amount\n2026-12-05,Checking,-10\n");
  expect(await screen.findByText("This file has more than 200 columns.")).toBeTruthy();

  mode = "lines";
  uploadFile("Date,Account,Amount\n2026-12-05,Checking,-10\n");
  expect(await screen.findByText("This file has too many lines.")).toBeTruthy();

  mode = "backup";
  uploadFile("Date,Account,Amount\n2026-12-05,Checking,-10\n");
  await waitFor(() => expect((screen.getByRole("button", { name: "Continue to accounts" }) as HTMLButtonElement).disabled).toBe(false));
  await press("Continue to accounts");
  await press("Continue");
  await screen.findByRole("heading", { name: "Decisions" });

  // Only the first 5 bad row chips render until "Show all 12" is clicked.
  expect(screen.getByText("Row 6")).toBeTruthy();
  expect(screen.queryByText("Row 7")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show all 12" }));
  expect(screen.getByText("Row 13")).toBeTruthy();
});

test("backup_failed during import says nothing was saved and why", async () => {
  mockServer({
    "GET /api/v1/auth/status": ownerStatus,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/accounts": { accounts: bootstrap.accounts },
    "POST /api/v1/auth/import/preview": () => makeReport({ sourceAccounts: ["Checking"], count: 1 }),
    "POST /api/v1/auth/import": () => Response.json({ error: "Nothing imported. The backup failed. Disk full.", code: "backup_failed" }, { status: 503 }),
  });

  renderImport();
  await screen.findByRole("heading", { name: "Choose a file" });
  uploadFile("Date,Account,Amount\n2026-12-05,Checking,-10\n");
  await waitFor(() => expect((screen.getByRole("button", { name: "Continue to accounts" }) as HTMLButtonElement).disabled).toBe(false));
  await press("Continue to accounts");
  await press("Continue");
  await press("Import 1 entry");
  expect(await screen.findByText("Nothing was saved because the backup failed.")).toBeTruthy();
  expect(screen.getByText(/Disk full/)).toBeTruthy();
});

test("AppsPanel single-change undo refusal also shows counts and links", async () => {
  mockServer({
    "GET /api/v1/auth/status": ownerStatus,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/tokens/apps": {
      apps: [{ id: "app-1", name: "Helper", access: { transactions: "change" }, paused: false, expiresAt: null, lastUsedAt: null, changesLeft: 1 }],
    },
    "GET /api/v1/tokens/apps/app-1/changes": {
      changes: [{ id: 10, at: Date.UTC(2026, 6, 1), operation: "create_transaction", undone: false, rows: [{ name: "Cafe", before: null, after: { amountCents: -500 } }] }],
    },
    "POST /api/v1/changes/undo": () => Response.json({
      error: "Someone changed or deleted 1 entry since then.",
      code: "change_superseded",
      counts: { transactions: 1 },
      blockers: [{ table: "transactions", id: "txn-9", date: "2026-12-05", payeeName: "Cafe", amountCents: -500 },
        { table: "transactions", id: "txn-8", date: "2026-12-04", payeeName: "Bakery", amountCents: -300, deleted: true }],
    }, { status: 409 }),
  });

  renderPage("/settings", <SettingsPage />, "/settings#apps");
  fireEvent.click(await screen.findByRole("button", { name: /^What it changed, / }));
  fireEvent.click(await screen.findByRole("button", { name: /Undo Create transaction/ }));
  expect(await screen.findByText(/Someone changed or deleted 1 entry since then/)).toBeTruthy();
  expect(screen.getByRole("link", { name: /2026 · Cafe · -₹5\.00$/ }).getAttribute("href")).toBe("/transactions?transaction=txn-9&range=all");
  expect(screen.getByText(/2026 · Bakery · -₹3\.00 \(deleted\)$/).closest("a")).toBeNull();
});

test("Settings lists past imports, shows what is in the way of undoing one, and drops it once undone", async () => {
  let blocked = true, undone = false;
  const sent: unknown[] = [];
  mockServer({
    "GET /api/v1/auth/status": ownerStatus,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/auth/import": () => ({ imports: [
      ...(undone ? [] : [{ id: 42, at: Date.UTC(2026, 11, 27, 10), operation: "import_actual", count: 7, fileName: "home budget.zip" }]), { id: 40, at: Date.UTC(2026, 10, 2, 10), operation: "import_csv", count: 1, fileName: null },
    ] }),
    "POST /api/v1/changes/undo": (_call: Call, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      if (blocked) return Response.json({ error: "Ravi changed 2 entries since then. Undo those changes first.", code: "change_superseded", counts: { transactions: 2 }, blockers: [
        { table: "transactions", id: "t-1", date: "2026-12-05", payeeName: "Rent", amountCents: -28_000_00 },
        { table: "transactions", id: "t-2", date: "2026-12-06", payeeName: null, amountCents: -60_00 },
      ] }, { status: 409 });
      undone = true;
      return { id: 43 };
    },
  });
  renderPage("/settings", <SettingsPage />);
  const list = within(await screen.findByRole("region", { name: "Past imports" }));
  expect(list.getByText("home budget.zip")).toBeTruthy();
  expect(list.getByText(/7 entries from Actual/)).toBeTruthy();
  expect(list.getByText("1 entry from a CSV")).toBeTruthy();
  const buttons = () => list.getAllByRole("button", { name: /^Undo the import of/ });

  fireEvent.click(buttons()[0]!);
  expect(await list.findByText("Ravi changed 2 entries since then. Undo those changes first.")).toBeTruthy();
  expect(list.getByRole("link", { name: /2026 · Rent · -₹28,000\.00$/ }).getAttribute("href")).toBe("/transactions?transaction=t-1&range=all");
  expect(list.getByRole("link", { name: /2026 · No payee · -₹60\.00$/ })).toBeTruthy();
  expect(list.queryByText(/newer import/)).toBeNull();
  fireEvent.click(buttons()[1]!);
  expect(await list.findByText("If a newer import added to the same account, undo that one first.")).toBeTruthy();

  blocked = false;
  fireEvent.click(buttons()[0]!);
  await waitFor(() => expect(buttons()).toHaveLength(1));
  expect(list.queryByText(/Ravi changed/)).toBeNull();
  expect(sent).toEqual([{ id: 42 }, { id: 40 }, { id: 42 }]);
});

test("an account imported before and archived since can be brought back in place", async () => {
  let archived = true;
  const sent: CsvChoices[] = [];
  const old = () => ({ ...bootstrap.accounts[0]!, id: "a-old", name: "Old bank", archived });
  mockServer({
    "GET /api/v1/auth/status": ownerStatus,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/accounts": () => ({ accounts: [...bootstrap.accounts, old()] }),
    "PATCH /api/v1/accounts/a-old": (_call: Call, init: RequestInit) => {
      archived = (JSON.parse(String(init.body)) as { archived: boolean }).archived;
      return { account: old() };
    },
    "POST /api/v1/auth/import/preview": (_call: Call, init: RequestInit) => {
      const choices = parseSentChoices(init);
      sent.push(choices);
      const isNew = choices.accounts[0]?.action === "new";
      return makeReport({ sourceAccounts: ["Joint"],
        accounts: isNew ? [{ ...makeReport().accounts[0]!, id: "a-old", name: "Joint" }] : [],
        refused: isNew ? [{ row: 2, code: "account_exists", reason: "x" }] : [] });
    },
  });
  renderImport();
  await screen.findByRole("heading", { name: "Choose a file" });
  uploadFile("Date,Account,Payee,Amount\n2026-12-13,Joint,Cafe,-310\n");
  await press("Continue to accounts");
  expect(await screen.findByText("Old bank was made by an earlier import of this account, and is archived now.")).toBeTruthy();
  await press("Bring back and add to Old bank");
  await waitFor(() => expect((screen.getByLabelText("Existing account") as HTMLSelectElement).value).toBe("a-old"));
  expect(archived).toBe(false);
  await waitFor(() => expect(sent.at(-1)?.accounts).toMatchObject([{ action: "add", accountId: "a-old" }]));
});

test("typing sends the file once, another column is read afresh, and another account asks about its rows again", async () => {
  const sent: CsvChoices[] = [];
  mockServer({
    "GET /api/v1/auth/status": ownerStatus,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/accounts": { accounts: bootstrap.accounts },
    "POST /api/v1/auth/import/preview": (_call: Call, init: RequestInit) => {
      const choices = parseSentChoices(init);
      sent.push(choices);
      const duplicate = choices.accounts[0]?.action === "new" && {
        id: "d", accountId: "x", matchId: "m", row: 2, account: "Wallet", date: "2026-12-13", amountCents: 310_00, cleared: true,
        payeeName: "Cafe", notes: null, category: null, transferAccount: null,
      };
      return makeReport({ sourceAccounts: ["Wallet"], moneyInCents: 310_00, moneyOutCents: 0,
        likelyDuplicates: { count: duplicate ? 1 : 0, totalCents: 0, rows: duplicate ? [duplicate] : [] } });
    },
  });
  renderImport();
  await screen.findByRole("heading", { name: "Choose a file" });
  uploadFile("Date,Seen,Payee,Amount\n2026-12-13,12/13/2026,Cafe,310\n", "Wallet.csv");
  expect(await screen.findByText("Every amount in this file is money in")).toBeTruthy();

  fireEvent.change(screen.getByLabelText("Date column"), { target: { value: "1" } });
  expect((screen.getByLabelText("Date order") as HTMLSelectElement).value).toBe("MDY");

  await press("Continue to accounts");
  await waitFor(() => expect(screen.getByText("3. Decisions")).toBeTruthy());
  const before = sent.length;
  for (const value of ["1", "12", "120"]) fireEvent.change(screen.getByLabelText(/Balance before first entry/), { target: { value } });
  expect((screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(true);
  await waitFor(() => expect(sent.at(-1)?.accounts).toMatchObject([{ openingBalanceCents: 120_00 }]));
  expect(sent).toHaveLength(before + 1);

  fireEvent.click(screen.getByLabelText("Add to existing"));
  await waitFor(() => expect(screen.queryByText("3. Decisions")).toBeNull(), { timeout: 3000 });
});

test("an Actual export needs no columns, asks what each account is, and explains where the plan differs", async () => {
  const sent: any[] = [];
  let saved: any;
  const file = { sourceAccounts: ["Bank", "Visa card", "Old savings"], sourceCategories: ["Food", "Salary"], incomeCategories: ["Salary"],
    fileAccounts: [
      { name: "Bank", closed: false, openingBalanceCents: 0, count: 3, balanceCents: 900_00 },
      { name: "Visa card", closed: false, openingBalanceCents: 0, count: 1, balanceCents: -100_00 },
      { name: "Old savings", closed: true, openingBalanceCents: 0, count: 2, balanceCents: 0 },
    ], offBudget: [{ name: "House", count: 1 }, { name: "Pension", count: 2 }], schedules: 1, rules: 4, columns: undefined };
  mockServer({
    "GET /api/v1/auth/status": ownerStatus,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/accounts": { accounts: [] },
    "POST /api/v1/auth/import/actual/preview": (_call: Call, init: RequestInit) => {
      const choices = JSON.parse(String((init.body as FormData).get("choices")));
      sent.push(choices);
      const ready = choices.accounts.length === 3;
      return makeReport({ ...file, count: 6, total: 6, withoutPlan: null,
        refused: ready ? [] : [{ row: 1, code: "account_needed", reason: "Choose an account." }], fingerprint: ready ? "f" : null,
        accounts: ready ? file.fileAccounts.map(a => ({ id: a.name, name: a.name, kind: "checking" as const, beforeCents: 0, afterCents: a.balanceCents,
          oldOpeningBalanceCents: 0, openingBalanceCents: 0, clearedBalanceCents: a.balanceCents, addedCents: a.balanceCents, startingCents: 0 })) : [],
        addedMonth: ready ? "2026-09" : null, comparison: ready ? { month: "2026-12", readyCents: 505_00, actualReadyCents: 480_00, cardDebtCents: 100_00, categoriesCents: -80_00,
          withoutCategoryCents: 0, heldCents: 0, laterMonthsCents: 0, leftOutCents: 0, unexplainedCents: 5_00, categories: [{ name: "Food", actualCents: 10_00, cents: 90_00 }] } : null });
    },
    "POST /api/v1/auth/import/actual": (_call: Call, init: RequestInit) => {
      saved = JSON.parse(String((init.body as FormData).get("choices")));
      return { changeId: 5, count: 6, backupAt: Date.UTC(2026, 11, 27) };
    },
  });
  renderImport();
  await screen.findByRole("heading", { name: "Choose a file" });
  uploadFile("PK\u0003\u0004", "budget.zip");

  const stays = within(await screen.findByRole("region", { name: "What stays in Actual" }));
  expect(stays.getByText(/^The off-budget accounts House and Pension\./)).toBeTruthy();
  expect(stays.getByText("1 schedule and 4 rules.")).toBeTruthy();
  expect(screen.queryByText("Columns")).toBeNull();
  expect(screen.queryByText("How the file is written")).toBeNull();
  expect(sent[0]).toEqual({ currency: "INR", accounts: [], categories: [], inflows: [], keepDuplicates: [], restoreDeleted: [], pairs: [], ordinary: [], leaveOut: [] });

  await press("Continue to accounts");
  const card = within(screen.getByRole("region", { name: "Visa card" }));
  expect((card.getByLabelText("Account type") as HTMLSelectElement).value).toBe("credit_card");
  expect(card.queryByLabelText(/Balance before first entry/)).toBeNull();
  expect(card.getByText("-₹100.00")).toBeTruthy();
  expect(screen.getByText("Closed in Actual")).toBeTruthy();
  await press("Continue");
  await press("Continue to preview");

  const plan = within(await screen.findByRole("region", { name: "Your plan in December 2026" }));
  expect(plan.getAllByRole("definition").map(d => d.textContent)).toEqual(["₹480.00", "₹505.00", "+₹100.00", "-₹80.00", "+₹5.00", "+₹25.00"]);
  // Whatever the causes don't cover is said, never hidden.
  expect(plan.getByText("Difference not explained.")).toBeTruthy();
  expect(plan.getByText(/adds an assigned amount of ₹0\.00 in September 2026/)).toBeTruthy();
  expect(plan.getByText("₹10.00 in Actual, ₹90.00 here")).toBeTruthy();
  await press("Import 6 entries");
  await screen.findByRole("heading", { name: "Import complete" });
  expect(saved.accounts).toEqual([{ name: "Bank", action: "new", kind: "checking" }, { name: "Visa card", action: "new", kind: "credit_card" },
    { name: "Old savings", action: "new", kind: "savings" }]);
  expect(saved.categories).toEqual([{ name: "Salary", income: true }]);
});

test("a zip that is not from Actual says what to do", async () => {
  mockServer({
    "GET /api/v1/auth/status": ownerStatus,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/accounts": { accounts: [] },
    "POST /api/v1/auth/import/actual/preview": () => Response.json({ error: "This is not an export from Actual.", code: "not_actual" }, { status: 422 }),
  });
  renderImport();
  await screen.findByRole("heading", { name: "Choose a file" });
  uploadFile("PK\u0003\u0004", "sheet.xlsx");
  expect(await screen.findByText("This is not an export from Actual.")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Continue to accounts" }) as HTMLButtonElement).disabled).toBe(true);
});

test("a preview that answers late, for an account chosen before, leaves nothing behind", async () => {
  const late = deferred<ImportPreviewReport>();
  const duplicate = { id: "d", accountId: "x", matchId: "m", row: 2, account: "Wallet", date: "2026-12-13", amountCents: -310_00, cleared: true,
    payeeName: "Cafe", notes: null, category: null, transferAccount: null };
  const forNew = makeReport({ sourceAccounts: ["Wallet"], likelyDuplicates: { count: 1, totalCents: 310_00, rows: [duplicate] } });
  let asked = 0;
  mockServer({
    "GET /api/v1/auth/status": ownerStatus,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/accounts": { accounts: bootstrap.accounts },
    "POST /api/v1/auth/import/preview": (_call: Call, init: RequestInit) => {
      const [account] = parseSentChoices(init).accounts;
      if (account?.action === "add") return makeReport({ sourceAccounts: ["Wallet"] });
      if (account?.action === "new" && account.openingBalanceCents) { asked++; return late.promise; }
      return forNew;
    },
  });
  renderImport();
  await screen.findByRole("heading", { name: "Choose a file" });
  uploadFile("Date,Payee,Amount\n2026-12-13,Cafe,-310\n", "Wallet.csv");
  await press("Continue to accounts");
  await screen.findByText("3. Decisions");

  fireEvent.change(screen.getByLabelText(/Balance before first entry/), { target: { value: "1" } });
  await waitFor(() => expect(asked).toBe(1));
  fireEvent.click(screen.getByLabelText("Add to existing"));
  await act(async () => late.resolve(forNew));
  await waitFor(() => expect(screen.queryByText("3. Decisions")).toBeNull(), { timeout: 3000 });
});

test("a CSV's accounts get their type from their names, one below zero asks about a card, and an unanswered balance is named", async () => {
  const names = ["Sapphire Visa", "Visa Debit", "Credit Union", "Rainy day savings", "Cash", "Blue", "HDFC Savings"];
  mockServer({
    "GET /api/v1/auth/status": ownerStatus,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/accounts": { accounts: bootstrap.accounts },
    "POST /api/v1/auth/import/preview": () => makeReport({ sourceAccounts: names, accounts: ["Sapphire Visa", "Blue"].map(name => ({
      id: name, name, kind: "checking" as const, beforeCents: 0, afterCents: -50_00, oldOpeningBalanceCents: 0, openingBalanceCents: 0,
      clearedBalanceCents: -50_00, addedCents: -50_00, startingCents: 0,
    })) }),
  });
  renderImport();
  await screen.findByRole("heading", { name: "Choose a file" });
  uploadFile("Date,Account,Amount\n2026-12-05,Blue,-50\n");
  await press("Continue to accounts");
  await screen.findByRole("heading", { name: "Match accounts" });
  const card = (name: string) => within(screen.getByRole("region", { name }));
  expect(names.slice(0, 6).map(name => (card(name).getByLabelText("Account type") as HTMLSelectElement).value))
    .toEqual(["credit_card", "checking", "checking", "savings", "cash", "checking"]);
  expect(card("Sapphire Visa").queryByText(/ends below zero/)).toBeNull();
  expect(card("Blue").getByText(/ends below zero/)).toBeTruthy();

  const why = "To continue, choose what happens to today’s balance for HDFC Savings.";
  expect(screen.getByText(why)).toBeTruthy();
  fireEvent.click(card("HDFC Savings").getByRole("radio", { name: /Add on top/ }));
  expect(screen.queryByText(why)).toBeNull();
  await press("Continue");
});

test("money in without a category can use the file's own categories, chosen or typed, while they are of the right kind", async () => {
  const sent: CsvChoices[] = [];
  const grouped = { "Food: Dining Out": { group: "Food", name: "Dining Out" }, "Work: Pay": { group: "Work", name: "Pay" } };
  const entry = (row: number, payeeName: string) => ({ row, account: "Checking", date: "2026-12-01", amountCents: 20_00, cleared: true, payeeName, notes: null, category: null, transferAccount: null });
  const inflows = [entry(3, "Bistro"), entry(4, "Cafe")];
  mockServer({
    "GET /api/v1/auth/status": ownerStatus,
    "GET /api/v1/bootstrap": { ...bootstrap, categories: [], categoryGroups: [] },
    "GET /api/v1/accounts": { accounts: [] },
    "POST /api/v1/auth/import/preview": (_call: Call, init: RequestInit) => {
      const choices = parseSentChoices(init);
      sent.push(choices);
      const refused = inflows.filter(e => !choices.inflows.some(i => i.row === e.row))
        .map(e => ({ row: e.row, code: "inflow_needs_category" as const, reason: "Choose income or refund and its category.", entry: e }));
      return makeReport({ sourceAccounts: ["Checking"], sourceCategories: Object.keys(grouped), categoryGroups: grouped, incomeCategories: ["Work: Pay"],
        refused, ...(refused.length ? { fingerprint: null } : {}) });
    },
  });
  renderImport();
  await screen.findByRole("heading", { name: "Choose a file" });
  uploadFile("Date,Account,Category Group,Category,Amount\n2026-12-05,Checking,Food,Dining Out,-9\n");
  await press("Continue to accounts");
  await press("Continue");
  await screen.findByRole("heading", { name: "Decisions" });
  const payee = (name: string) => within(screen.getByRole("region", { name }));
  const choose = (name: string, label: string, value: string) => fireEvent.change(payee(name).getByLabelText(label), { target: { value } });
  choose("Bistro", "Income or refund", "refund");
  expect(within(payee("Bistro").getByRole("group", { name: "From this file" })).getAllByRole("option").map(o => o.textContent)).toEqual(["Food: Dining Out"]);
  choose("Bistro", "Category", "file:Food: Dining Out");
  choose("Cafe", "Income or refund", "refund");
  choose("Cafe", "Category", "__new__");
  choose("Cafe", "New category name", " dining out ");
  await waitFor(() => expect(sent.at(-1)?.inflows).toEqual([3, 4].map(row => ({ row, kind: "refund", category: "Food: Dining Out" }))));

  // Once it is income, a refund can't go there.
  fireEvent.change(screen.getByLabelText("Work: Pay"), { target: { value: "new_refund" } });
  choose("Bistro", "Category", "file:Work: Pay");
  await waitFor(() => expect(sent.at(-1)?.inflows).toContainEqual({ row: 3, kind: "refund", category: "Work: Pay" }));
  fireEvent.change(screen.getByLabelText("Work: Pay"), { target: { value: "new_income" } });
  await waitFor(() => expect(sent.at(-1)?.inflows.map(i => i.row)).toEqual([4]));
  expect((payee("Bistro").getByLabelText("Category") as HTMLSelectElement).value).toBe("");
});

test("starting balance rows set starting balances unless the person turns that off", async () => {
  const sent: CsvChoices[] = [];
  const row = { row: 2, account: "Visa", date: "2026-12-01", amountCents: -800_00 };
  mockServer({
    "GET /api/v1/auth/status": ownerStatus,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/accounts": { accounts: [] },
    "POST /api/v1/auth/import/preview": (_call: Call, init: RequestInit) => {
      const choices = parseSentChoices(init);
      sent.push(choices);
      const on = choices.startingBalances;
      return makeReport({ sourceAccounts: ["Visa"], count: on ? 0 : 1, startingBalances: { found: 1, taken: on ? [row] : [], kept: [] },
        accounts: [{ id: "visa", name: "Visa", kind: "credit_card", beforeCents: 0, afterCents: -800_00, oldOpeningBalanceCents: 0,
          openingBalanceCents: on ? -800_00 : 0, clearedBalanceCents: -800_00, addedCents: -800_00, startingCents: on ? -800_00 : 0 }] });
    },
  });
  renderImport();
  await screen.findByRole("heading", { name: "Choose a file" });
  uploadFile("Date,Account,Payee,Amount\n2026-12-01,Visa,Starting Balance,-800\n");
  await press("Continue to accounts");
  const choice = await screen.findByRole("checkbox", { name: /Use “Starting Balance” rows/ });
  expect(choice.getAttribute("aria-checked")).toBe("true");
  expect(await screen.findByText(/Starting balance in the file/)).toBeTruthy();
  expect(screen.queryByLabelText(/Balance before first entry/)).toBeNull();
  fireEvent.click(choice);
  expect(await screen.findByLabelText(/Balance before first entry/)).toBeTruthy();
  await waitFor(() => expect(sent.at(-1)!.startingBalances).toBe(false));
  fireEvent.click(choice);
  await waitFor(() => expect(sent.at(-1)!.startingBalances).toBe(true));
  await press("Continue");
  expect(await screen.findByText("Starting balance -₹800.00")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Import starting balances" }) as HTMLButtonElement).disabled).toBe(false);
});
