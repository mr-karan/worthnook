/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { QuickEntryDraft } from "@/api/ai";
import { authStatus, bootstrap, deferred, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { QuickAddDialog } from "./QuickAddDialog";

const draft: QuickEntryDraft = {
  amountCents: -340_00, isIncome: false, payeeName: "Swiggy", payeeSource: "payee_memory", accountHint: "hdfc", accountId: "a-hdfc",
  categoryHint: "Dining out", categoryId: "c-food", categorySource: "payee_memory", notes: null, date: "2026-12-05",
  confidence: 0.9, confidenceLevel: "high", amountGrounding: "grounded",
};

beforeEach(() => {
  stubMatchMedia();
  localStorage.clear();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function serve(status = authStatus, extra: Record<string, unknown> = {}) {
  return mockServer({
    "GET /api/v1/auth/status": status,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/payees": { payees: [{ name: "Swiggy", useCount: 4 }] },
    "GET /api/v1/payees/suggestions": { suggestions: [] },
    "POST /api/v1/transactions": { transaction: { id: "t-new" } },
    ...extra,
  });
}

test("a typed line becomes a draft that names where each value came from, and saves as a transaction", async () => {
  const calls = serve(authStatus, { "POST /api/v1/ai/parse": draft });
  renderPage("/", <QuickAddDialog open onOpenChange={() => undefined} />);

  const line = await screen.findByRole("textbox", { name: "Transaction line" });
  await screen.findByRole("button", { name: "Read the line" });
  fireEvent.change(line, { target: { value: "swiggy 340 yesterday hdfc" } });
  await waitFor(() => expect((screen.getByRole("button", { name: "Read the line" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.submit(line.closest("form")!);

  const sources = await screen.findByText((_, node) => node?.getAttribute("data-slot") === "qa-sources");
  expect(within(sources).getAllByText("Payee memory")).toHaveLength(2);
  expect(calls.find((call) => call.path === "/api/v1/ai/parse")?.body).toEqual({ text: "swiggy 340 yesterday hdfc" });

  fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
  await waitFor(() => expect(calls.find((call) => call.path === "/api/v1/transactions")?.body).toEqual({
    id: expect.any(String), occurredAt: null, accountId: "a-hdfc", amountCents: -340_00, date: "2026-12-05", categoryId: "c-food", payeeName: "Swiggy", notes: null, transferAccountId: null,
  }));
});

test("with AI off the dialog opens on the form and logs a manual expense", async () => {
  const calls = serve({ ...authStatus, aiEnabled: false });
  renderPage("/", <QuickAddDialog open onOpenChange={() => undefined} />);

  const amount = await screen.findByRole("textbox", { name: "Amount" });
  expect(screen.queryByRole("textbox", { name: "Transaction line" })).toBeNull();
  await within(screen.getByRole("dialog")).findByText("HDFC Savings");
  fireEvent.change(amount, { target: { value: "120" } });
  fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);

  await waitFor(() => expect(calls.find((call) => call.path === "/api/v1/transactions")?.body).toMatchObject({
    accountId: "a-hdfc", amountCents: -120_00, date: "2026-12-06", categoryId: null, payeeName: null,
  }));
});

test.each([
  [null, "2026-12-06", "Plan this money"],
  ["c-food", "2026-12-06", "View"],
  [null, "2026-12-07", "View"],
] as const)("payday is offered for received income only (category %s, date %s)", async (categoryId, date, action) => {
  serve({ ...authStatus, aiEnabled: false }, {
    "POST /api/v1/transactions": { transaction: { id: "deposit", accountId: "a-hdfc", amountCents: 12000, categoryId, date } },
  });
  renderPage("/", <QuickAddDialog open onOpenChange={() => undefined} />);
  const amount = await screen.findByRole("textbox", { name: "Amount" });
  await within(screen.getByRole("dialog")).findByText("HDFC Savings");
  fireEvent.click(screen.getByRole("button", { name: "In" }));
  fireEvent.change(amount, { target: { value: "120" } });
  fireEvent.submit(amount.closest("form")!);
  expect(await screen.findByText(action)).toBeTruthy();
});

test("a line the model cannot read falls back to the form with the reason", async () => {
  serve(authStatus, { "POST /api/v1/ai/parse": new Response(JSON.stringify({ error: "AI is not configured on this server", code: "unavailable" }), { status: 503, headers: { "content-type": "application/json" } }) });
  renderPage("/", <QuickAddDialog open onOpenChange={() => undefined} />);

  const line = await screen.findByRole("textbox", { name: "Transaction line" });
  await screen.findByRole("button", { name: "Read the line" });
  fireEvent.change(line, { target: { value: "coffee 90" } });
  await waitFor(() => expect((screen.getByRole("button", { name: "Read the line" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.submit(line.closest("form")!);

  expect(await screen.findByText("Could not read the line")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Amount" })).toBeTruthy();
});

test.each([false, true])("a retry only acknowledges a matching saved row (amount changed %s)", async (changed) => {
  let saved: object | undefined;
  const onOpenChange = vi.fn();
  const calls = serve({ ...authStatus, aiEnabled: false }, {
    "POST /api/v1/transactions": ({ body }: { body: object }) => {
      if (saved) return new Response(JSON.stringify({ code: "transaction_id_conflict" }), { status: 409 });
      saved = { tags: [], ...body };
      throw new TypeError("reply lost");
    },
  });
  renderPage("/", <QuickAddDialog open onOpenChange={onOpenChange} />);
  const amount = await screen.findByRole("textbox", { name: "Amount" });
  await within(screen.getByRole("dialog")).findByText("HDFC Savings");
  fireEvent.change(amount, { target: { value: "120" } });
  const form = amount.closest("form")!;
  fireEvent.submit(form);
  expect((await screen.findByRole("alert")).textContent).toContain("Trying again won’t log it twice.");
  const body = calls.find((c) => c.method === "POST")?.body as { id: string };
  expect(body.id).toMatch(/^[a-f0-9-]{36}$/);
  expect(onOpenChange).not.toHaveBeenCalled();
  const original = globalThis.fetch;
  vi.stubGlobal("fetch", (path: string, options: RequestInit) => path === `/api/v1/transactions/${body.id}`
    ? Promise.resolve(Response.json({ transaction: saved })) : original(path, options));
  if (changed) fireEvent.change(amount, { target: { value: "140" } });
  fireEvent.submit(form);
  fireEvent.submit(form);
  if (changed) {
    expect(await screen.findByText(/An earlier version was already saved/)).toBeTruthy();
    expect(onOpenChange).not.toHaveBeenCalled();
  } else {
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  }
  expect(calls.filter((c) => c.method === "POST").map((c) => c.body)).toEqual([body, changed ? { ...body, amountCents: -140_00 } : body]);
});

test("Quick Log closes after confirmation even while ledger refreshes are pending", async () => {
  const post = deferred<{ transaction: { id: string } }>();
  const refresh = deferred<typeof bootstrap>();
  const onOpenChange = vi.fn();
  let reads = 0;
  const calls = serve({ ...authStatus, aiEnabled: false }, {
    "GET /api/v1/bootstrap": () => ++reads === 1 ? bootstrap : refresh.promise,
    "POST /api/v1/transactions": () => post.promise,
  });
  renderPage("/", <QuickAddDialog open onOpenChange={onOpenChange} />);
  const amount = await screen.findByRole("textbox", { name: "Amount" });
  await within(screen.getByRole("dialog")).findByText("HDFC Savings");
  fireEvent.change(amount, { target: { value: "120" } });
  const form = amount.closest("form")!;
  fireEvent.submit(form);
  await waitFor(() => expect(form.getAttribute("aria-busy")).toBe("true"));
  expect(onOpenChange).not.toHaveBeenCalled();
  post.resolve({ transaction: { id: "t-new" } });
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  await waitFor(() => expect(form.getAttribute("aria-busy")).toBe("false"));
  expect(reads).toBe(2);
  expect(calls.filter(c => c.method === "POST")).toHaveLength(1);
  refresh.resolve(bootstrap);
});

test("a transfer leaves the From account and carries no category or payee", async () => {
  const calls = serve({ ...authStatus, aiEnabled: false });
  renderPage("/", <QuickAddDialog open onOpenChange={() => undefined} />);
  const amount = await screen.findByRole("textbox", { name: "Amount" });
  await within(screen.getByRole("dialog")).findByText("HDFC Savings");
  fireEvent.change(amount, { target: { value: "3000" } });
  fireEvent.click(screen.getByLabelText("Category"));
  fireEvent.click(await screen.findByRole("option", { name: /Dining out/ }));
  fireEvent.click(screen.getByRole("button", { name: "Transfer" }));
  fireEvent.click(screen.getByLabelText("To"));
  fireEvent.click(await screen.findByRole("option", { name: "Amex" }));
  fireEvent.submit(amount.closest("form")!);
  await waitFor(() => expect(calls.find((call) => call.method === "POST")?.body).toMatchObject({
    accountId: "a-hdfc", transferAccountId: "a-card", amountCents: -3_000_00, categoryId: null, payeeName: null,
  }));
});

test("a late answer from the model never replaces what was typed in the form", async () => {
  const parsed = deferred<QuickEntryDraft>();
  serve(authStatus, { "POST /api/v1/ai/parse": () => parsed.promise });
  renderPage("/", <QuickAddDialog open onOpenChange={() => undefined} />);
  const line = await screen.findByRole("textbox", { name: "Transaction line" });
  fireEvent.change(line, { target: { value: "swiggy 340" } });
  await waitFor(() => expect(screen.getByRole("button", { name: "Read the line" }).hasAttribute("disabled")).toBe(false));
  fireEvent.submit(line.closest("form")!);
  await screen.findByRole("button", { name: "Reading the line" });
  fireEvent.click(screen.getByRole("button", { name: "Use the form" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "99" } });
  parsed.resolve(draft);
  await new Promise((done) => setTimeout(done, 20));
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Amount" }).value).toBe("99");
});

const remembering = { ...authStatus, aiEnabled: false };
const rememberedBy = (names: Record<string, string>) => ({ path }: { path: string }) =>
  ({ categoryId: names[new URL(path, "https://worthnook.test").searchParams.get("payee")!] ?? null });
const category = () => screen.getByLabelText("Category").textContent;

async function openForm() {
  const amount = await screen.findByRole("textbox", { name: "Amount" });
  await within(screen.getByRole("dialog")).findByText("HDFC Savings");
  fireEvent.change(amount, { target: { value: "120" } });
  return { payee: screen.getByRole("combobox", { name: "Payee" }), form: amount.closest("form")! };
}

test("with AI off a payee brings its last category, for money out only", async () => {
  const calls = serve(remembering, { "GET /api/v1/payees/category": rememberedBy({ Swiggy: "c-food" }) });
  renderPage("/", <QuickAddDialog open onOpenChange={() => undefined} />);
  const { payee, form } = await openForm();

  fireEvent.change(payee, { target: { value: "Swiggy" } });
  await waitFor(() => expect(category()).toBe("Dining out"));
  expect(screen.getByText("Remembered").closest('[role="status"]')?.textContent).toBe("Category Dining out: Remembered");
  fireEvent.click(screen.getByRole("button", { name: "In" }));
  expect(category()).toBe("Uncategorised");
  fireEvent.click(screen.getByRole("button", { name: "Out" }));
  expect(category()).toBe("Dining out");
  // Another name never keeps the last one's category.
  fireEvent.change(payee, { target: { value: "Swiggy Instamart" } });
  expect(category()).toBe("Uncategorised");
  fireEvent.change(payee, { target: { value: "Swiggy" } });
  await waitFor(() => expect(category()).toBe("Dining out"));
  fireEvent.submit(form);
  await waitFor(() => expect(calls.find((call) => call.method === "POST")?.body).toMatchObject({ payeeName: "Swiggy", categoryId: "c-food" }));
});

test.each([["Rent", "c-rent"], ["Uncategorised", null]] as const)("a remembered category never replaces a choice of %s", async (choice, id) => {
  const calls = serve(remembering, { "GET /api/v1/payees/category": rememberedBy({ Swiggy: "c-food" }) });
  renderPage("/", <QuickAddDialog open onOpenChange={() => undefined} />);
  const { payee, form } = await openForm();
  fireEvent.change(payee, { target: { value: "Swiggy" } });
  await screen.findByText("Remembered");
  fireEvent.click(screen.getByLabelText("Category"));
  fireEvent.click(await screen.findByRole("option", { name: new RegExp(choice) }));
  expect(screen.queryByText("Remembered")).toBeNull();
  expect(category()).toBe(choice);
  fireEvent.submit(form);
  await waitFor(() => expect(calls.find((call) => call.method === "POST")?.body).toMatchObject({ categoryId: id }));
});

test("Log income offers recent income, not spending", async () => {
  const calls = serve(remembering, { "GET /api/v1/payees/suggestions": () => ({ suggestions: calls.at(-1)?.path.endsWith("direction=in")
    ? [{ kind: "recent", text: "Shop sale", payeeName: "Shop sale", accountId: null }] : [{ kind: "recent", text: "Swiggy", payeeName: "Swiggy", accountId: null }] }) });
  renderPage("/", <QuickAddDialog open onOpenChange={() => undefined} />);
  await openForm();
  await screen.findByRole("button", { name: "Swiggy" });
  fireEvent.click(screen.getByRole("button", { name: "In" }));
  fireEvent.click(await screen.findByRole("button", { name: "Shop sale" }));
  expect(screen.queryByRole("button", { name: "Swiggy" })).toBeNull();
  expect((screen.getByRole("combobox", { name: "Payee" }) as HTMLInputElement).value).toBe("Shop sale");
});

test("with AI off a recent transaction fills the payee, account and category", async () => {
  const calls = serve(remembering, {
    "GET /api/v1/payees/category": rememberedBy({ Swiggy: "c-food" }),
    "GET /api/v1/payees/suggestions": { suggestions: [{ kind: "frequent", text: "Swiggy Amex", payeeName: "Swiggy", accountId: "a-card" }] },
  });
  renderPage("/", <QuickAddDialog open onOpenChange={() => undefined} />);
  const { form } = await openForm();
  fireEvent.click(await screen.findByRole("button", { name: "Swiggy Amex" }));
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Amount" }));
  await screen.findByText("Remembered");
  fireEvent.submit(form);
  await waitFor(() => expect(calls.find((call) => call.method === "POST")?.body).toMatchObject({ payeeName: "Swiggy", accountId: "a-card", categoryId: "c-food" }));
});

test.each([
  [2_300_00, "2026-12-06", "Dining out: ₹2,300 left.", "View"],
  [-300_00, "2026-12-06", "Dining out is over by ₹300.", "Cover"],
  [2_300_00, "2026-11-30", null, "View"],
] as const)("after saving, the server says what the category has left (%s on %s)", async (availableCents, date, text, action) => {
  let saved = false;
  const after = { ...bootstrap, budget: { ...bootstrap.budget, groups: bootstrap.budget.groups.map((group) => ({ ...group,
    categories: group.categories.map((row) => row.categoryId === "c-food" ? { ...row, availableCents } : row) })) } };
  const calls = serve(remembering, {
    "POST /api/v1/changes/undo": {},
    "GET /api/v1/bootstrap": () => saved ? after : bootstrap,
    "POST /api/v1/transactions": () => { saved = true; return { transaction: { id: "t-new", accountId: "a-hdfc", amountCents: -120_00, payeeName: "Lidl", categoryId: "c-food", date }, changeId: 7 }; },
  });
  renderPage("/", <QuickAddDialog open onOpenChange={() => undefined} />);
  const { form } = await openForm();
  fireEvent.submit(form);
  expect(await screen.findByText(action)).toBeTruthy();
  expect(screen.getByText(date === "2026-12-06" ? "Saved: Lidl ₹120" : "Saved for 30 Nov 2026: Lidl ₹120")).toBeTruthy();
  if (text) expect(screen.getByText(text, { exact: false })).toBeTruthy();
  else expect(screen.queryByText(/Dining out: /)).toBeNull();
  // The way back is there whatever the message says, and a slip that overspends needs it most.
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(calls.find((call) => call.path === "/api/v1/changes/undo")?.body).toEqual({ id: 7 }));
  expect(await screen.findByText("Undid: Lidl ₹120")).toBeTruthy();
});

test("a note that reads like a card payment drops the remembered category, so the server can save a transfer", async () => {
  const calls = serve(remembering, { "GET /api/v1/payees/category": rememberedBy({ "HDFC Bank": "c-food" }) });
  renderPage("/", <QuickAddDialog open onOpenChange={() => undefined} />);
  const { payee, form } = await openForm();
  fireEvent.change(payee, { target: { value: "HDFC Bank" } });
  await screen.findByText("Remembered");
  const notes = screen.getByLabelText("Notes");
  fireEvent.change(notes, { target: { value: "locker rent" } });
  expect(category()).toBe("Dining out");
  fireEvent.change(notes, { target: { value: "credit card bill" } });
  expect(category()).toBe("Uncategorised");
  expect(screen.queryByText("Remembered")).toBeNull();
  // Nothing has to come back from the server first, so saving at once is safe.
  fireEvent.submit(form);
  await waitFor(() => expect(calls.find((call) => call.method === "POST")?.body).toMatchObject({ categoryId: null, notes: "credit card bill" }));
});

const withIncome = { ...bootstrap,
  categoryGroups: [...bootstrap.categoryGroups, { id: "g-in", name: "Income", isIncome: true, isInvesting: false, sortOrder: 1 }],
  categories: [...bootstrap.categories, { id: "c-pay", groupId: "g-in", name: "Salary", color: null, icon: null, hidden: false, sortOrder: 0 }] };

test("money in is income until it has a spending category, which makes it a refund, and an income category is remembered", async () => {
  const calls = serve(remembering, { "GET /api/v1/bootstrap": withIncome,
    "GET /api/v1/payees/category": ({ path }: { path: string }) => ({ categoryId: path.includes("direction=in") ? "c-pay" : "c-food" }) });
  renderPage("/", <QuickAddDialog open onOpenChange={() => undefined} />);
  const { payee, form } = await openForm();
  fireEvent.click(screen.getByRole("button", { name: "In" }));
  expect(screen.getByText("Income doesn’t need one. For a refund, choose the category you spent from.")).toBeTruthy();
  fireEvent.change(payee, { target: { value: "Employer" } });
  await waitFor(() => expect(category()).toBe("Salary"));
  expect(screen.getByRole("heading", { name: "Log income" })).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Category"));
  fireEvent.click(await screen.findByRole("option", { name: /Dining out/ }));
  expect(screen.getByRole("heading", { name: "Log refund" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Log refund" })).toBeTruthy();
  expect(screen.getByText("Adds ₹120.00 to HDFC Savings, as money back in Dining out. It is not income.")).toBeTruthy();
  fireEvent.submit(form);
  await waitFor(() => expect(calls.find((call) => call.method === "POST")?.body).toMatchObject({ amountCents: 120_00, categoryId: "c-food" }));
});

test("the last account used starts an expense, but money in and transfers start from a bank account", async () => {
  localStorage.setItem("worthnook_last_account", "a-card");
  serve(remembering);
  renderPage("/", <QuickAddDialog open onOpenChange={() => undefined} />);
  await screen.findByText("Amex");
  fireEvent.click(screen.getByRole("button", { name: "In" }));
  expect(screen.getByLabelText("Account").textContent).toContain("HDFC Savings");
  fireEvent.click(screen.getByRole("button", { name: "Transfer" }));
  expect(screen.getByLabelText("From").textContent).toContain("HDFC Savings");
  // Nothing was tried yet, so nothing is wrong.
  expect(screen.getByRole("textbox", { name: "Amount" }).getAttribute("aria-invalid")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Out" }));
  expect(screen.getByLabelText("Account").textContent).toContain("Amex");
});

test("a category deleted elsewhere is named as gone, and is not sent", async () => {
  let refused = false;
  const calls = serve(remembering, {
    "GET /api/v1/bootstrap": () => refused ? { ...bootstrap, categories: bootstrap.categories.filter(({ id }) => id !== "c-food") } : bootstrap,
    "POST /api/v1/transactions": () => {
      if (refused) return { transaction: { id: "t-new" }, changeId: null };
      refused = true;
      return new Response(JSON.stringify({ code: "projection_invalid", error: "transactions/t.categoryId references missing entity c-food" }), { status: 422 });
    },
  });
  renderPage("/", <QuickAddDialog open onOpenChange={() => undefined} />);
  const { form } = await openForm();
  fireEvent.click(screen.getByLabelText("Category"));
  fireEvent.click(await screen.findByRole("option", { name: /Dining out/ }));
  fireEvent.submit(form);
  expect(await screen.findByText("That category was deleted. Choose another.")).toBeTruthy();
  expect(await screen.findByText("The category you chose was deleted. Choose another, or save without one.")).toBeTruthy();
  expect(category()).toBe("Uncategorised");
  fireEvent.submit(form);
  await waitFor(() => expect(calls.filter((call) => call.method === "POST").map((call) => (call.body as { categoryId: string }).categoryId)).toEqual(["c-food", null]));
});

test("a wrong amount is explained under Amount, and a failed save beside the button", async () => {
  serve(remembering, { "POST /api/v1/transactions": () => { throw new TypeError("offline"); } });
  renderPage("/", <QuickAddDialog open onOpenChange={() => undefined} />);
  const { form } = await openForm();
  const amount = screen.getByRole("textbox", { name: "Amount" });
  fireEvent.change(amount, { target: { value: "12.3456" } });
  expect(document.getElementById(amount.getAttribute("aria-describedby")!)!.textContent).toBe("Use 2 decimal places or fewer.");
  fireEvent.change(amount, { target: { value: "12" } });
  expect(screen.getByText("Takes ₹12.00 from HDFC Savings.")).toBeTruthy();
  fireEvent.submit(form);
  expect((await screen.findByRole("alert")).closest("[data-slot=qa-body]")).toBeNull();
});

test("Escape asks before it drops a half-written expense, and closes an empty one", async () => {
  serve(remembering);
  const close = vi.fn();
  renderPage("/", <QuickAddDialog open onOpenChange={close} />);
  await within(screen.getByRole("dialog")).findByText("HDFC Savings");
  const amount = screen.getByRole<HTMLInputElement>("textbox", { name: "Amount" });
  fireEvent.keyDown(amount, { key: "Escape" });
  expect(close).toHaveBeenCalledTimes(1);
  fireEvent.change(amount, { target: { value: "240" } });
  fireEvent.keyDown(amount, { key: "Escape" });
  fireEvent.click(await screen.findByRole("button", { name: "Keep editing" }));
  expect(close).toHaveBeenCalledTimes(1);
  expect(amount.value).toBe("240");
});

test("unticking Cleared saves the entry as pending", async () => {
  const calls = serve({ ...authStatus, aiEnabled: false });
  renderPage("/", <QuickAddDialog open onOpenChange={() => undefined} />);
  const amount = await screen.findByRole("textbox", { name: "Amount" });
  await within(screen.getByRole("dialog")).findByText("HDFC Savings");
  fireEvent.change(amount, { target: { value: "120" } });
  const cleared = screen.getByRole("checkbox", { name: "Cleared" });
  expect(cleared.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(cleared);
  fireEvent.submit(amount.closest("form")!);
  await waitFor(() => expect(calls.find((call) => call.path === "/api/v1/transactions")?.body).toMatchObject({ amountCents: -120_00, cleared: false }));
});

test.each([[1_000_00, true], [0, false]])("a date before the account was added warns only when it started with money (%s)", async (openingBalanceCents, warns) => {
  serve({ ...authStatus, aiEnabled: false }, {
    "GET /api/v1/bootstrap": { ...bootstrap, accounts: [{ ...bootstrap.accounts[0], openingBalanceCents, createdAt: Date.parse("2026-12-10T06:00:00Z") }] },
  });
  renderPage("/", <QuickAddDialog open onOpenChange={() => undefined} />);
  await within(await screen.findByRole("dialog")).findByText("HDFC Savings");
  expect(screen.queryByText(/^This date is before you added HDFC Savings\./) !== null).toBe(warns);
});
