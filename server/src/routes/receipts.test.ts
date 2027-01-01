import { afterEach, expect, test, vi } from "vitest";

vi.mock("../llm/client.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../llm/client.ts")>()),
  chatJson: vi.fn(),
}));

import * as schema from "../db/schema.ts";
import { chatJson, LlmHttpError } from "../llm/client.ts";
import { send, testApp } from "../test_support.ts";

const mockChat = vi.mocked(chatJson);
afterEach(() => vi.clearAllMocks());

function makeApp(ai = false) {
  const { app, db } = testApp({ ai: { enabled: ai } });
  db.insert(schema.accounts).values([
    { id: "hdfc", name: "HDFC Savings", kind: "savings", last4: "4821" },
    { id: "millennia", name: "HDFC Millennia", kind: "credit_card", last4: "7730" },
  ]).run();
  db.insert(schema.categoryGroups).values([{ id: "g", name: "Everyday" }, { id: "in", name: "Income", isIncome: true }]).run();
  db.insert(schema.categories).values([
    { id: "food", groupId: "g", name: "Eating out" }, { id: "groc", groupId: "g", name: "Groceries" },
    { id: "health", groupId: "g", name: "Health" }, { id: "fuel", groupId: "g", name: "Fuel" }, { id: "home", groupId: "g", name: "Home" },
    { id: "salary", groupId: "in", name: "Salary" },
  ]).run();
  const read = (text: string) => send(app, "POST", "/api/v1/receipts/read", { text, today: "2026-12-16" });
  return { app, db, read };
}

const SUPERMARKET = `AVENUE SUPERMARTS LTD
DMart - Koramangala
80 Feet Road, Bengaluru 560034
GSTIN : 29AACCA8432H1ZQ
TAX INVOICE
Bill No: 4410023918   Date: 14/12/2026 19:42
TATA SALT 1KG  2  28.00  56.00
AASHIRVAAD ATTA 5KG  1  265.00  265.00
AMUL BUTTER 500G  1  285.00  285.00
Total Qty 4
Sub Total 606.00
CGST 2.5% 7.21
SGST 2.5% 7.21
Round Off -0.42
Total 620.00
You Saved 84.00
Cash Received 1,000.00
Change 380.00
THANK YOU VISIT AGAIN`;

const RESTAURANT = `HOTEL SARAVANA BHAVAN PVT LTD
Kamaraj Road
GSTIN 33AAACS8577K1ZR
Table: 12  Date: 15-Dec-26 21:05
Ghee Roast 2 x 145.00 290.00
Filter Coffee 2 x 55.00 110.00
Sub Total 400.00
GST 5% 20.00
Grand Total ₹ 420.00
VISA XXXX XXXX XXXX 7730
Thank you`;

const UPI = `9:41
Payment successful
₹1,250
Paid to Apollo Pharmacy
apollo.pharmacy@hdfcbank
16 Dec 2026, 7:12 PM
UPI transaction ID
634918273645`;

test.each([
  ["a supermarket bill", SUPERMARKET, { amountCents: 62000, payeeName: "DMart", categoryId: "groc", date: "2026-12-14" }],
  ["a restaurant bill", RESTAURANT, { amountCents: 42000, payeeName: "Hotel Saravana Bhavan", date: "2026-12-15", accountId: "millennia" }],
  ["a UPI screen", UPI, { amountCents: 125000, payeeName: "Apollo Pharmacy", categoryId: "health", date: "2026-12-16" }],
  ["an amount printed under its label", "KFC\nNet Payable\n349.00", { amountCents: 34900, payeeName: "KFC", categoryId: "food" }],
  ["an amount with Indian commas", "Croma\nInvoice Total Rs. 1,24,990.00", { amountCents: 12499000, payeeName: "Croma" }],
  ["no total at all", "Indian Oil\nPump 3", { amountCents: null, payeeName: "Indian Oil", categoryId: "fuel" }],
])("reads %s with the assistant off", async (_, text, expected) => {
  const res = await makeApp().read(text);
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ ...expected, readBy: "rules" });
  expect(mockChat).not.toHaveBeenCalled();
});

test("a shop logged before keeps its name and category", async () => {
  const { app, read } = makeApp();
  await send(app, "POST", "/api/v1/transactions", { accountId: "hdfc", amountCents: -100, date: "2026-12-01", payeeName: "Saravana Bhavan", categoryId: "home" });
  expect((await read(RESTAURANT)).body).toMatchObject({ payeeName: "Saravana Bhavan", categoryId: "home", categorySource: "payee_memory" });
});

test("a date that is in the future or years ago is not the day it was bought", async () => {
  const { read } = makeApp();
  for (const day of ["12/2027", "14/12/2027", "14/12/2019"]) {
    expect((await read(`Medplus\nExp ${day}\nTotal 90.00`)).body).toMatchObject({ date: "2026-12-16", amountCents: 9000 });
  }
});

test("a rupee sign read as a dollar is still rupees on an Indian receipt", async () => {
  const { read } = makeApp();
  expect((await read("To Truffles\n$340\nCompleted\n16 Dec 2026, 1:24 pm\nUPI transaction ID\n634512907745")).body).toMatchObject({ amountCents: 34000, payeeName: "Truffles", date: "2026-12-16" });
  expect(await read("Blue Bottle\nUS$ 9.50\nPaid by UPI")).toMatchObject({ status: 422 });
});

test("a receipt in another currency is refused, and a dollar is home in Canada", async () => {
  const { db, read } = makeApp();
  expect(await read("Blue Bottle\nTotal $ 9.50")).toMatchObject({ status: 422, body: { code: "unsupported_currency", currency: "USD" } });
  db.update(schema.settings).set({ currencyCode: "CAD" }).run();
  expect((await read("Blue Bottle\nTotal $ 9.50")).body.amountCents).toBe(950);
});

test("the model reads what the rules cannot, but its total must be printed and memory decides the category", async () => {
  const { app, read } = makeApp(true);
  mockChat.mockResolvedValue({ amount_minor: 42000, payee: "Saravana Bhavan", category_hint: "Eating out", card_last4: "7730", date: "2026-12-15", currency: "INR" });
  expect((await read(RESTAURANT)).body).toEqual({
    amountCents: 42000, payeeName: "Saravanaa Bhavan", categoryId: "food", categorySource: "dictionary", accountId: "millennia", date: "2026-12-15", readBy: "model",
  });
  mockChat.mockResolvedValue({ amount_minor: 99900, payee: "Saravana Bhavan", category_hint: "Salary", date: "2031-01-01" });
  expect((await read(RESTAURANT)).body).toMatchObject({ amountCents: 42000, categoryId: "food", categorySource: "dictionary", date: "2026-12-15" });
  await send(app, "POST", "/api/v1/transactions", { accountId: "hdfc", amountCents: -100, date: "2026-12-01", payeeName: "Saravana Bhavan", categoryId: "home" });
  expect((await read(RESTAURANT)).body).toMatchObject({ categoryId: "home", categorySource: "payee_memory" });
});

test("a model that is down leaves the rules' draft", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  const { read } = makeApp(true);
  mockChat.mockRejectedValue(new LlmHttpError(503, "down"));
  expect((await read(SUPERMARKET)).body).toMatchObject({ amountCents: 62000, readBy: "rules" });
  vi.restoreAllMocks();
});
