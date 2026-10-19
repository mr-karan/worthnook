/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { ReadRowStatus, ReadStatementRow, StatementUpload } from "@/api/statements";
import { ApiError } from "@/lib/api";
import { setCurrencyRegistry } from "@/lib/money";
import { expectNoSeriousAxeViolations } from "@/test/accessibility";
import { ImportPage } from "./ImportPage";

const boundary = vi.hoisted(() => ({
  get: vi.fn<(path: string) => Promise<unknown>>(),
  post: vi.fn<(path: string, body: unknown) => Promise<unknown>>(),
  upload: vi.fn<(path: string, form: FormData) => Promise<unknown>>(),
}));
vi.mock("@/lib/api", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/api")>();
  return { ...original, api: { ...original.api, get: boundary.get, post: boundary.post, upload: boundary.upload } };
});

const account = {
  id: "hdfc", name: "HDFC Savings", kind: "checking", openingBalanceCents: 0, reconciledBalanceCents: null,
  reconciledAt: null, balanceCents: 0, currencyCode: "INR", balancePlanCents: 0, onBudget: true, archived: false,
  sortOrder: 1, ownerUserId: null, statementDay: null, paymentDueDay: null,
};
const gold = { ...account, id: "gold", name: "Gold", kind: "asset" };

const line = (n: number, amountCents: number, payee: string) => ({
  lineId: `line-${n}`, importedId: `statement:${n}`, date: `2026-09-0${n}`, amountCents, payee, notes: `UPI-${payee.toUpperCase()}`,
});

const readRow = (n: number, amountCents: number, payee: string, status: ReadRowStatus, patch: Partial<ReadStatementRow> = {}): ReadStatementRow => ({
  status, line: line(n, amountCents, payee), source: n + 1, description: `UPI-${n}`, balanceCents: null, reference: null,
  verified: true, categoryId: null, categorySource: "none", transactionIds: [],
  bookable: status === "new" || status === "card_payment", selectedByDefault: status === "new", ...patch,
});

const ai = vi.hoisted(() => ({ enabled: true }));

const result: StatementUpload = {
  accountId: "hdfc",
  currency: "INR",
  source: "text",
  rows: [
    readRow(1, -45_000, "Swiggy", "recorded", { transactionIds: ["typed-swiggy"] }),
    readRow(2, 12_500_000, "Acme", "new"),
    readRow(3, -1_500_000, "Cred Club", "card_payment"),
    readRow(4, -67_800, "Zomato", "new", { categoryId: "eating", categorySource: "dictionary" }),
    {
      status: "refused", source: 9, description: "08/09/26 | Mystery | 999.00", reason: "amount_not_in_text",
      refusal: "The amount is not on this line.", bookable: false, selectedByDefault: false,
    },
  ],
  balanceCheck: { openingBalanceCents: 5_300_000, closingBalanceCents: 16_287_200, netCents: 10_887_200, status: "agrees", differenceCents: 0 },
};

beforeEach(() => {
  ai.enabled = true;
  setCurrencyRegistry([{ code: "INR", minorDigits: 2 }]);
  boundary.get.mockImplementation((path) => {
    const url = new URL(path, "https://worthnook.invalid");
    if (url.pathname === "/api/v1/accounts") return Promise.resolve({ accounts: [account, gold] });
    if (url.pathname === "/api/v1/users") {
      return Promise.resolve({ users: [], aiEnabled: ai.enabled, currencyCode: "INR", minorDigits: 2, currencies: [{ code: "INR", minorDigits: 2 }] });
    }
    if (url.pathname === "/api/v1/categories") return Promise.resolve({ categories: [{ id: "eating", name: "Eating Out", groupId: "g", sortOrder: 0, hidden: false }] });
    if (url.pathname === "/api/v1/category-groups") return Promise.resolve({ groups: [{ id: "g", name: "Everyday", sortOrder: 0 }] });
    throw new Error(`Unexpected GET ${url.pathname}`);
  });
});

afterEach(() => {
  cleanup();
  boundary.get.mockReset();
  boundary.post.mockReset();
  boundary.upload.mockReset();
});

function mount(path = "/import") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}><ImportPage /></MemoryRouter></QueryClientProvider>,
  );
}

async function chooseFile(name = "september.csv") {
  const input = document.querySelector<HTMLInputElement>("input[type=file]");
  if (!input) throw new Error("file input missing");
  await screen.findByRole("option", { name: "HDFC Savings" });
  fireEvent.change(input, { target: { files: [new File(["Date,Narration"], name)] } });
}

test("offers only accounts that take statement rows, and preselects the requested one", async () => {
  mount("/import?account=hdfc");
  await screen.findByRole("option", { name: "HDFC Savings" });
  const select = screen.getByLabelText("Account");
  expect((select as HTMLSelectElement).value).toBe("hdfc");
  expect(within(select).getAllByRole("option").map((option) => option.textContent)).toEqual(["HDFC Savings"]);
  expect(screen.getByText("Drop a statement here, or choose a file")).toBeTruthy();
});

const confirmed = (lineIds: string[]) => ({
  created: lineIds.length, enriched: 0, skipped: 0, createdIds: lineIds.map((id) => `tx-${id}`),
  createdRows: lineIds.map((lineId) => ({ lineId, transactionId: `tx-${lineId}`, categoryId: null, categorySource: "none" })),
});
type ConfirmBody = { accountId: string; selectedMissingLineIds: string[]; lines: { lineId: string; categoryId?: string | null }[] };

test("a read statement books every verified new row and card payment at once, then says what it added", async () => {
  boundary.upload.mockResolvedValue(result);
  boundary.post.mockImplementation(async (_path, body) => confirmed((body as ConfirmBody).selectedMissingLineIds));
  const view = mount();
  await chooseFile();
  expect(await screen.findByRole("heading", { name: "Added 3 · already there 1" })).toBeTruthy();
  expect(boundary.post).toHaveBeenCalledTimes(1);
  const [path, body] = boundary.post.mock.calls[0]!;
  expect(path).toBe("/api/v1/import/confirm");
  expect(body).toMatchObject({ accountId: "hdfc", selectedMissingLineIds: ["line-2", "line-3", "line-4"] });
  // A new row books the category the server read; other lines go back unchanged.
  expect((body as ConfirmBody).lines.map((item) => item.categoryId)).toEqual([undefined, null, undefined, "eating"]);
  expect(screen.getByText("The transactions add up to the closing balance.")).toBeTruthy();
  expect(screen.getByText("1 line was not read")).toBeTruthy();
  expect(screen.getByText(/The amount is not on this line/)).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Add these" })).toBeNull();
  expect(screen.queryByRole("table")).toBeNull();
  const form = boundary.upload.mock.calls[0]![1];
  expect([form.get("accountId"), form.has("password")]).toEqual(["hdfc", false]);
  await expectNoSeriousAxeViolations(view.baseElement);
});

test("a statement with nothing new books nothing and says so", async () => {
  boundary.upload.mockResolvedValue({ ...result, rows: [result.rows[0]!] });
  mount();
  await chooseFile();
  expect(await screen.findByRole("heading", { name: "Added 0 · already there 1" })).toBeTruthy();
  expect(boundary.post).not.toHaveBeenCalled();
});

test("a failed booking adds nothing and offers Try again", async () => {
  boundary.upload.mockResolvedValue(result);
  boundary.post.mockRejectedValueOnce(new ApiError("Database is busy", 503)).mockImplementation(async (_path, body) => confirmed((body as ConfirmBody).selectedMissingLineIds));
  mount();
  await chooseFile();
  expect(await screen.findByText("No transactions were added.")).toBeTruthy();
  expect(screen.getByText("Database is busy")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("heading", { name: "Added 3 · already there 1" })).toBeTruthy();
});

test("a protected PDF asks for its password, sends it once, and keeps no copy", async () => {
  boundary.upload
    .mockRejectedValueOnce(new ApiError("This PDF is protected. Enter its password.", 422, { code: "password_required" }))
    .mockResolvedValueOnce(result);
  boundary.post.mockImplementation(async (_path, body) => confirmed((body as ConfirmBody).selectedMissingLineIds));
  mount();
  await chooseFile("statement.pdf");
  const field = await screen.findByLabelText("PDF password");
  fireEvent.change(field, { target: { value: "SYNTH0101" } });
  fireEvent.click(screen.getByRole("button", { name: "Open the PDF" }));
  await screen.findByRole("heading", { name: /^Added/ });
  expect(boundary.upload.mock.calls[1]![1].get("password")).toBe("SYNTH0101");
  expect(screen.queryByLabelText("PDF password")).toBeNull();
  expect(document.body.innerHTML).not.toContain("SYNTH0101");
});

test("a refused file says why and keeps the drop zone", async () => {
  boundary.upload.mockRejectedValue(new ApiError("Upload a PDF, CSV or XLSX statement.", 415, { code: "unsupported_file_type" }));
  mount();
  await chooseFile("photo.png");
  expect(await screen.findByText("Upload a PDF, CSV or XLSX statement.")).toBeTruthy();
  expect(screen.getByText("Drop a statement here, or choose a file")).toBeTruthy();
});

test("rows read from a scan are not booked; Add these books the ones the person keeps", async () => {
  boundary.upload.mockResolvedValue({ ...result, source: "images", rows: result.rows.map((row) => row.status === "refused" ? row : { ...row, verified: false, selectedByDefault: false }) });
  boundary.post.mockImplementation(async (_path, body) => confirmed((body as ConfirmBody).selectedMissingLineIds));
  mount();
  await chooseFile("scan.pdf");
  expect(await screen.findByRole("heading", { name: "Added 0 · already there 1" })).toBeTruthy();
  expect(boundary.post).not.toHaveBeenCalled();
  const addThese = screen.getByRole("region", { name: "Add these" });
  const boxes = within(addThese).getAllByRole("checkbox");
  expect(boxes.map((box) => box.getAttribute("aria-label"))).toEqual([
    expect.stringContaining("Acme"), expect.stringContaining("Cred Club"), expect.stringContaining("Zomato"),
  ]);
  expect(boxes.map((box) => box.getAttribute("aria-checked"))).toEqual(["true", "true", "true"]);
  fireEvent.click(boxes[1]!);
  fireEvent.click(within(addThese).getByRole("button", { name: "Add 2 transactions" }));
  expect(await screen.findByRole("heading", { name: "Added 2 · already there 1" })).toBeTruthy();
  expect(boundary.post.mock.calls[0]![1]).toMatchObject({ selectedMissingLineIds: ["line-2", "line-4"] });
  const left = within(screen.getByRole("region", { name: "Add these" })).getAllByRole("checkbox");
  expect(left.map((box) => box.getAttribute("aria-label"))).toEqual([expect.stringContaining("Cred Club")]);
});

test("a row that may already be in the ledger is listed, not booked, until the person adds it anyway", async () => {
  boundary.upload.mockResolvedValue({ ...result, rows: [...result.rows, readRow(5, -9_900, "Uber", "possible_duplicate", { transactionIds: ["maybe-uber", "other-uber"], selectedByDefault: false })] });
  boundary.post.mockImplementation(async (_path, body) => confirmed((body as ConfirmBody).selectedMissingLineIds));
  mount();
  await chooseFile();
  expect(await screen.findByRole("heading", { name: "Added 3 · already there 1" })).toBeTruthy();
  expect((boundary.post.mock.calls[0]![1] as ConfirmBody).selectedMissingLineIds).not.toContain("line-5");
  const maybe = screen.getByRole("region", { name: "Maybe already there" });
  expect(maybe.textContent).toContain("Uber");
  expect(within(maybe).getByRole("link", { name: "Open" }).getAttribute("href")).toBe("/transactions?range=all&transaction=maybe-uber");
  fireEvent.click(within(maybe).getByRole("button", { name: /Add Uber.*anyway/ }));
  await waitFor(() => expect((boundary.post.mock.calls.at(-1)![1] as ConfirmBody).selectedMissingLineIds).toEqual(["line-5"]));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Maybe already there" })).toBeNull());
});

test("before a file is chosen, the page says the file goes to the AI provider", async () => {
  mount();
  expect(await screen.findByText(/the server sends the file text to its AI provider/)).toBeTruthy();
  expect(screen.getByText(/For a scanned PDF, it sends images of the pages/)).toBeTruthy();
});

test("with AI off, the page says upload cannot read files before a file is chosen", async () => {
  ai.enabled = false;
  mount();
  await screen.findByRole("option", { name: "HDFC Savings" });
  expect(await screen.findByText("Upload cannot read files on this server.")).toBeTruthy();
  expect((document.querySelector("input[type=file]") as HTMLInputElement).disabled).toBe(true);
});
