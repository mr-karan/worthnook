import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test, vi } from "vitest";

vi.mock("../ai/sms_parser.ts", async (original) => ({
  ...(await original<typeof import("../ai/sms_parser.ts")>()), parseSms: vi.fn(),
}));
import { parseSms, type SmsCandidate, type SmsParseResult } from "../ai/sms_parser.ts";
import { createApp } from "../app.ts";
import { insertUsers } from "../auth/test_users.ts";
import type { AppConfig } from "../config.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase } from "../db/test_database.ts";

const mockedParse = vi.mocked(parseSms);
const body = "Rs.480 debited at Blinkit via HDFC UPI Ref REF123456";
function parsed(bankRef: string | null, overrides: Partial<SmsCandidate> = {}): SmsParseResult {
  return { status: "transaction", candidate: {
    amountCents: 48000, isIncome: false, currency: "INR", payee: "Blinkit",
    accountHint: "HDFC", categoryHint: null, categoryId: null,
    bankRef, date: "2026-09-26", confidence: 0.9, parserVersion: 8,
    confidenceLevel: "high",
    cardPayment: null, kind: "purchase",
    grounding: { amount: "grounded", direction: "grounded", bankRef: "grounded", date: "grounded" },
    selfTransfer: false,
    ...overrides,
  } };
}

function fixture(aiPerMinute = 0) {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  db.insert(schema.accounts).values({ id: "a1", name: "HDFC" }).run();
  insertUsers(db);
  const app = createApp({ db, config: {
    ai: { enabled: true },
    rateLimit: { aiPerMinute, aiConcurrent: 0 }, defaultCurrency: "INR",
  } as AppConfig });
  return { db, app, sqlite };
}

function ingest(app: ReturnType<typeof fixture>["app"], payload: Record<string, unknown>) {
  return app.request("/api/v1/sms/ingest", { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
}

test("a parsed message with one account books a cleared sms row", async () => {
  const { db, app, sqlite } = fixture();
  try {
    mockedParse.mockResolvedValue(parsed("REF123456"));
    const response = await ingest(app, { sender: "HDFCBK", body, receivedAt: 1_790_000_000_000 });
    expect(response.status).toBe(200);
    const capture = (await response.json() as { capture: { status: string; transactionId: string } }).capture;
    const rows = db.select().from(schema.transactions).all();
    expect(rows).toHaveLength(1);
    expect(capture).toMatchObject({ status: "confirmed", transactionId: rows[0]!.id });
    expect(rows[0]).toMatchObject({
      accountId: "a1", amountCents: -48000, date: "2026-09-26", payeeName: "Blinkit", notes: null,
      cleared: true, origin: "sms", originRef: "sms:ref:REF123456", occurredAt: 1_790_000_000_000,
    });
  } finally { sqlite.close(); mockedParse.mockReset(); }
});

test("one message sent twice at once, as two matching automations do, books one row", async () => {
  const { db, app, sqlite } = fixture();
  try {
    let release = () => {};
    const modelAnswer = new Promise<void>((resolve) => { release = resolve; });
    mockedParse.mockImplementation(async () => { await modelAnswer; return parsed("REF123456"); });
    const first = ingest(app, { sender: "VM-HDFCBK-S", body, receivedAt: 1_790_000_000_000 });
    const second = ingest(app, { sender: "VM-HDFCBK-S", body, receivedAt: 1_790_000_000_400 });
    await vi.waitFor(() => expect(mockedParse).toHaveBeenCalledTimes(2));
    release();
    const captures = await Promise.all([first, second].map(async (response) =>
      (await (await response).json() as { capture: { id: string; status: string; transactionId: string } }).capture));
    const rows = db.select().from(schema.transactions).all();
    expect(rows).toHaveLength(1);
    expect(db.select().from(schema.smsCaptures).all()).toHaveLength(1);
    expect(captures).toEqual([captures[0], captures[0]]);
    expect(captures[0]).toMatchObject({ status: "confirmed", transactionId: rows[0]!.id });
  } finally { sqlite.close(); mockedParse.mockReset(); }
});

test("an exact bank reference links, fills in and clears the stored row instead of booking a second", async () => {
  const { db, app, sqlite } = fixture();
  try {
    db.insert(schema.transactions).values({ id: "existing", accountId: "a1", date: "2026-09-20",
      amountCents: -48000, originRef: "sms:ref:REF123456", cleared: false }).run();
    mockedParse.mockResolvedValue(parsed("REF123456"));
    const response = await ingest(app, { sender: "HDFCBK", body });
    expect(response.status).toBe(200);
    const capture = (await response.json() as { capture: { status: string; transactionId: string } }).capture;
    expect(capture).toMatchObject({ status: "linked", transactionId: "existing" });
    expect(db.select().from(schema.transactions).all()).toHaveLength(1);
    expect(db.select().from(schema.transactions).get()).toMatchObject({ payeeName: "Blinkit", notes: body, cleared: true });
  } finally { sqlite.close(); mockedParse.mockReset(); }
});

test("a typed row with the same payee and amount within two days is the same payment", async () => {
  const { db, app, sqlite } = fixture();
  try {
    const created = await app.request("/api/v1/transactions", { method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ accountId: "a1", amountCents: -48000, date: "2026-09-24",
        origin: "manual", payeeName: "blinkit ", cleared: false }),
    });
    expect(created.status).toBe(201);
    const transactionId = (await created.json() as { transaction: { id: string } }).transaction.id;
    mockedParse.mockResolvedValue(parsed("REF123456"));
    const ingested = await ingest(app, { sender: "HDFCBK", body });
    expect(ingested.status).toBe(200);
    expect((await ingested.json() as { capture: { status: string; transactionId: string } }).capture)
      .toMatchObject({ status: "linked", transactionId });
    expect(db.select().from(schema.transactions).all()).toHaveLength(1);
    expect(db.select().from(schema.transactions).get())
      .toMatchObject({ id: transactionId, cleared: true, originRef: "sms:ref:REF123456", notes: body });
  } finally { sqlite.close(); mockedParse.mockReset(); }
});

test("a same-amount row three days away or with another payee is a different payment, so the message books", async () => {
  const { db, app, sqlite } = fixture();
  try {
    db.insert(schema.transactions).values([
      { id: "too-early", accountId: "a1", date: "2026-09-23", amountCents: -48000, payeeName: "Blinkit" },
      { id: "other-shop", accountId: "a1", date: "2026-09-26", amountCents: -48000, payeeName: "Zepto" },
    ]).run();
    mockedParse.mockResolvedValue(parsed("REF123456"));
    const ingested = await ingest(app, { sender: "HDFCBK", body });
    const capture = (await ingested.json() as { capture: { status: string; transactionId: string } }).capture;
    expect(capture.status).toBe("confirmed");
    expect(["too-early", "other-shop"]).not.toContain(capture.transactionId);
    expect(db.select().from(schema.transactions).all()).toHaveLength(3);
  } finally { sqlite.close(); mockedParse.mockReset(); }
});

test("a message that names no known account books nothing and waits, with its draft, for a person", async () => {
  const { db, app, sqlite } = fixture();
  try {
    mockedParse.mockResolvedValue(parsed("REF123456", { accountHint: "Kotak" }));
    const ingested = await ingest(app, { sender: "KOTAKB", body });
    expect(ingested.status).toBe(200);
    expect((await ingested.json() as { capture: unknown }).capture).toMatchObject({
      status: "unreadable", parseError: "No matching account", transactionId: null,
      draft: { payee: "Blinkit", amountCents: 48000, accountId: null },
    });
    expect(db.select().from(schema.transactions).all()).toHaveLength(0);
    const waiting = await app.request("/api/v1/captures?status=pending&status=unreadable");
    expect((await waiting.json() as { captures: unknown[] }).captures).toHaveLength(1);
  } finally { sqlite.close(); mockedParse.mockReset(); }
});

test("an amount or direction the message contradicts books nothing", async () => {
  const { db, app, sqlite } = fixture();
  try {
    mockedParse.mockResolvedValueOnce(parsed(null, { grounding: { amount: "conflict", direction: "grounded", bankRef: "ungrounded", date: "grounded" } }))
      .mockResolvedValueOnce(parsed(null, { grounding: { amount: "grounded", direction: "conflict", bankRef: "ungrounded", date: "grounded" } }));
    const balance = await ingest(app, { sender: "HDFCBK", body: `${body} Avl bal Rs 90000` });
    expect((await balance.json() as { capture: unknown }).capture)
      .toMatchObject({ status: "unreadable", parseError: "The amount is not in the message" });
    const flipped = await ingest(app, { sender: "HDFCBK", body: `${body} credited` });
    expect((await flipped.json() as { capture: unknown }).capture)
      .toMatchObject({ status: "unreadable", parseError: "The message says the money moved the other way" });
    expect(db.select().from(schema.transactions).all()).toHaveLength(0);
  } finally { sqlite.close(); mockedParse.mockReset(); }
});

test("a message for a foreign-currency account books nothing, because its amount is in the plan currency", async () => {
  const { db, app, sqlite } = fixture();
  try {
    db.insert(schema.currencies).values({ code: "USD", minorDigits: 2 }).run();
    db.insert(schema.accounts).values({ id: "usd", name: "Wise USD", currencyCode: "USD" }).run();
    mockedParse.mockResolvedValue(parsed(null, { accountHint: "Wise USD" }));
    const ingested = await ingest(app, { sender: "WISE", body });
    expect((await ingested.json() as { capture: unknown }).capture)
      .toMatchObject({ status: "unreadable", parseError: "The account is in another currency", draft: { accountId: "usd" } });
    expect(db.select().from(schema.transactions).all()).toHaveLength(0);
  } finally { sqlite.close(); mockedParse.mockReset(); }
});

test("card-payment wording still auto-converts the booked row into a transfer", async () => {
  const { db, app, sqlite } = fixture();
  try {
    db.insert(schema.accounts).values({ id: "amex", name: "Amex Platinum", kind: "credit_card" }).run();
    mockedParse.mockResolvedValue(parsed(null, {
      payee: "UPI-AMERICAN EXPRESS-AEBC378282246310005@SC", categoryHint: "Shopping", amountCents: 14_001_00,
    }));
    const ingested = await ingest(app, { sender: "HDFCBK", body: "Rs 14001.00 debited from HDFC to AMERICAN EXPRESS" });
    const capture = (await ingested.json() as { capture: { status: string; transactionId: string } }).capture;
    expect(capture.status).toBe("confirmed");
    const rows = db.select().from(schema.transactions).all();
    expect(rows).toHaveLength(2);
    const bank = rows.find((row) => row.id === capture.transactionId)!;
    const card = rows.find((row) => row.accountId === "amex")!;
    expect(bank).toMatchObject({ accountId: "a1", origin: "sms", categoryId: null, transferAccountId: "amex" });
    expect(card).toMatchObject({ origin: "transfer", cleared: false, amountCents: 14_001_00, transferGroupId: bank.transferGroupId });
  } finally { sqlite.close(); mockedParse.mockReset(); }
});

test("a model-invented reference does not claim an existing source identity", async () => {
  const { db, app, sqlite } = fixture();
  try {
    db.insert(schema.transactions).values({ id: "unrelated", accountId: "a1", date: "2026-09-26",
      amountCents: -1, originRef: "sms:ref:INVENTED123" }).run();
    mockedParse.mockResolvedValue(parsed("INVENTED123"));
    const response = await app.request("/api/v1/sms/ingest", { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ sender: "HDFCBK", body }) });
    const capture = (await response.json() as { capture: { status: string; sourceRef: string } }).capture;
    expect(capture.status).toBe("confirmed");
    expect(capture.sourceRef).toMatch(/^sms:[a-f0-9]{40}$/);
    expect(db.select().from(schema.transactions).all()).toHaveLength(2);
    expect(db.select().from(schema.transactions).get()).toMatchObject({ id: "unrelated", payeeName: null });
  } finally { sqlite.close(); mockedParse.mockReset(); }
});

const utr = "612345678901";
const hdfcText = `Rs 480 debited from HDFC to ICICI UPI Ref ${utr}`;
const iciciText = `Rs 480 credited to ICICI from HDFC UPI Ref ${utr}`;

async function flows(app: ReturnType<typeof fixture>["app"]) {
  const response = await app.request("/api/v1/reports/period?startDate=2026-09-01&endDate=2026-09-30");
  return await response.json() as { spendingCents: number; incomeCents: number };
}

for (const order of ["debit first", "credit first"] as const) {
  test(`two messages for one UTR from two accounts become one transfer pair, ${order}`, async () => {
    const { db, app, sqlite } = fixture();
    try {
      db.insert(schema.accounts).values({ id: "a2", name: "ICICI" }).run();
      const debit = { sender: "HDFCBK", body: hdfcText, result: parsed(utr, { accountHint: "HDFC" }) };
      const credit = { sender: "ICICIB", body: iciciText, result: parsed(utr, { accountHint: "ICICI", isIncome: true, date: "2026-09-27" }) };
      const sequence = order === "debit first" ? [debit, credit] : [credit, debit];
      const captures = [];
      for (const message of sequence) {
        mockedParse.mockResolvedValueOnce(message.result);
        captures.push((await (await ingest(app, { sender: message.sender, body: message.body })).json() as { capture: { id: string; status: string; sourceRef: string } }).capture);
      }
      // Two messages stay two captures: identity is the message, not the bank reference.
      expect(captures.map((capture) => capture.status)).toEqual(["confirmed", "confirmed"]);
      expect(new Set(captures.map((capture) => capture.sourceRef)).size).toBe(2);
      const rows = db.select().from(schema.transactions).all().sort((a, b) => a.accountId.localeCompare(b.accountId));
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({ accountId: "a1", amountCents: -48000, transferAccountId: "a2", categoryId: null, originRef: `sms:ref:${utr}` });
      expect(rows[1]).toMatchObject({ accountId: "a2", amountCents: 48000, transferAccountId: "a1", categoryId: null, originRef: `sms:ref:${utr}` });
      expect(rows[0]!.transferGroupId).not.toBeNull();
      expect(rows[0]!.transferGroupId).toBe(rows[1]!.transferGroupId);
      expect(await flows(app)).toMatchObject({ spendingCents: 0, incomeCents: 0 });
    } finally { sqlite.close(); mockedParse.mockReset(); }
  });
}

test("two rows that could be the other side of one UTR leave the message booked as it is", async () => {
  const { db, app, sqlite } = fixture();
  try {
    db.insert(schema.accounts).values([{ id: "a2", name: "ICICI" }, { id: "a3", name: "SBI" }]).run();
    db.insert(schema.transactions).values([
      { id: "icici-in", accountId: "a2", date: "2026-09-26", amountCents: 48000, originRef: `sms:ref:${utr}` },
      { id: "sbi-in", accountId: "a3", date: "2026-09-26", amountCents: 48000, originRef: `sms:ref:${utr}` },
    ]).run();
    mockedParse.mockResolvedValue(parsed(utr, { accountHint: "HDFC" }));
    expect((await (await ingest(app, { sender: "HDFCBK", body: hdfcText })).json() as { capture: { status: string } }).capture.status).toBe("confirmed");
    expect(db.select().from(schema.transactions).all().every((row) => row.transferGroupId === null)).toBe(true);
  } finally { sqlite.close(); mockedParse.mockReset(); }
});

test("a different amount, the same account, an off-budget account or a far date does not pair", async () => {
  const { db, app, sqlite } = fixture();
  try {
    db.insert(schema.accounts).values([
      { id: "a2", name: "ICICI" }, { id: "broker", name: "Zerodha", onBudget: false },
    ]).run();
    db.insert(schema.transactions).values([
      { id: "other-amount", accountId: "a2", date: "2026-09-26", amountCents: 47000, originRef: `sms:ref:${utr}` },
      { id: "same-account", accountId: "a1", date: "2026-09-26", amountCents: 48000, notes: `Refund UPI Ref ${utr}` },
      { id: "off-budget", accountId: "broker", date: "2026-09-26", amountCents: 48000, notes: `UPI Ref ${utr}` },
      { id: "far", accountId: "a2", date: "2026-09-20", amountCents: 48000, notes: `UPI Ref ${utr}` },
    ]).run();
    mockedParse.mockResolvedValue(parsed(utr, { accountHint: "HDFC" }));
    expect((await (await ingest(app, { sender: "HDFCBK", body: hdfcText })).json() as { capture: { status: string } }).capture.status).toBe("confirmed");
    expect(db.select().from(schema.transactions).all().every((row) => row.transferGroupId === null)).toBe(true);
    expect(await flows(app)).toMatchObject({ spendingCents: 48000 });
  } finally { sqlite.close(); mockedParse.mockReset(); }
});

test("a message naming a household member pairs with the next one from another account, and books alone until then", async () => {
  const { db, app, sqlite } = fixture();
  try {
    db.insert(schema.accounts).values({ id: "a2", name: "ICICI" }).run();
    mockedParse.mockResolvedValueOnce(parsed(null, { accountHint: "HDFC", payee: null, kind: "transfer", selfTransfer: true }));
    await ingest(app, { sender: "HDFCBK", body: "Rs 480 sent from HDFC to Person 1" });
    // One side so far: an ordinary uncategorised row.
    expect(db.select().from(schema.transactions).all()).toMatchObject([{ accountId: "a1", transferGroupId: null, categoryId: null }]);

    mockedParse.mockResolvedValueOnce(parsed(null, { accountHint: "ICICI", isIncome: true, payee: null, kind: "transfer", selfTransfer: true, date: "2026-09-27" }));
    await ingest(app, { sender: "ICICIB", body: "Rs 480 received in ICICI from Person 1" });
    const rows = db.select().from(schema.transactions).all();
    expect(rows).toHaveLength(2);
    expect(rows[0]!.transferGroupId).not.toBeNull();
    expect(rows[0]!.transferGroupId).toBe(rows[1]!.transferGroupId);
    expect(await flows(app)).toMatchObject({ spendingCents: 0, incomeCents: 0 });
  } finally { sqlite.close(); mockedParse.mockReset(); }
});

test("a household-name message two days from the other side, or with no name on either side, does not pair", async () => {
  const { db, app, sqlite } = fixture();
  try {
    db.insert(schema.accounts).values({ id: "a2", name: "ICICI" }).run();
    db.insert(schema.transactions).values([
      { id: "two-days", accountId: "a2", date: "2026-09-28", amountCents: 48000, payeeName: "Person 1" },
      { id: "nameless", accountId: "a2", date: "2026-09-26", amountCents: 48000, payeeName: "Rent refund" },
    ]).run();
    mockedParse.mockResolvedValue(parsed(null, { accountHint: "HDFC", payee: null, kind: "transfer", selfTransfer: true }));
    await ingest(app, { sender: "HDFCBK", body: "Rs 480 sent from HDFC to Person 1" });
    expect(db.select().from(schema.transactions).all().every((row) => row.transferGroupId === null)).toBe(true);
  } finally { sqlite.close(); mockedParse.mockReset(); }
});

test("a statement line that prints the UTR pairs with the bank message from the other account", async () => {
  const { db, app, sqlite } = fixture();
  try {
    db.insert(schema.accounts).values({ id: "a2", name: "ICICI" }).run();
    mockedParse.mockResolvedValue(parsed(utr, { accountHint: "ICICI", isIncome: true }));
    await ingest(app, { sender: "ICICIB", body: iciciText });
    const line = { lineId: "l1", importedId: "stmt:l1", date: "2026-09-26", amountCents: -48000, payee: "UPI/ICICI", notes: `UPI-${utr}-TRANSFER` };
    const confirmed = await app.request("/api/v1/import/confirm", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ accountId: "a1", lines: [line], selectedMissingLineIds: ["l1"] }),
    });
    expect(confirmed.status).toBe(200);
    expect(await confirmed.json()).toMatchObject({ created: 1, createdRows: [{ categoryId: null, categorySource: "none" }] });
    const rows = db.select().from(schema.transactions).all();
    expect(rows).toHaveLength(2);
    expect(rows[0]!.transferGroupId).not.toBeNull();
    expect(rows[0]!.transferGroupId).toBe(rows[1]!.transferGroupId);
  } finally { sqlite.close(); mockedParse.mockReset(); }
});

test("a reconciled row holding the reference is linked as it stands", async () => {
  const { db, app, sqlite } = fixture();
  try {
    db.insert(schema.transactions).values({
      id: "locked", accountId: "a1", date: "2026-09-26", amountCents: -48000,
      originRef: "sms:ref:REF123456", reconciled: true, cleared: true,
    }).run();
    mockedParse.mockResolvedValue(parsed("REF123456"));
    const response = await ingest(app, { sender: "HDFCBK", body });
    expect((await response.json() as { capture: unknown }).capture).toMatchObject({ status: "linked", transactionId: "locked" });
    expect(db.select().from(schema.transactions).all()).toHaveLength(1);
    expect(db.select().from(schema.transactions).get()).toMatchObject({ id: "locked", notes: null, payeeName: null });
  } finally { sqlite.close(); mockedParse.mockReset(); }
});

test("pending SMS retry reparses with the new hint and persists that hint", async () => {
  const { db, app, sqlite } = fixture();
  try {
    mockedParse.mockRejectedValueOnce(new Error("model unavailable"))
      .mockResolvedValueOnce(parsed("REF123456"));
    const ingest = (parseHint: string) => app.request("/api/v1/sms/ingest", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ sender: "HDFCBK", body, parseHint }),
    });
    const pending = await ingest("original");
    expect(pending.status).toBe(202);
    const retried = await ingest("corrected");
    expect(retried.status).toBe(200);
    expect(mockedParse).toHaveBeenCalledTimes(2);
    expect(mockedParse.mock.calls[1]?.[1].userHint).toBe("corrected");
    expect(db.select().from(schema.smsCaptures).get()?.parseHint).toBe("corrected");
  } finally { sqlite.close(); mockedParse.mockReset(); }
});

test("SMS ingest and capture reparse share one model-cost window", async () => {
  const { app, sqlite } = fixture(2);
  try {
    mockedParse.mockResolvedValue(parsed("REF123456"));
    const request = () => app.request("/api/v1/sms/ingest", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ sender: "HDFCBK", body }),
    });
    const first = await request();
    expect(first.status).toBe(200);
    const capture = await first.json() as { capture: { id: string } };
    expect((await request()).status).toBe(200);
    const reparse = await app.request(`/api/v1/captures/${capture.capture.id}/reparse`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: '{"parseHint":"changed"}',
    });
    expect(reparse.status).toBe(429);
    expect(reparse.headers.get("retry-after")).not.toBeNull();
  } finally { sqlite.close(); mockedParse.mockReset(); }
});

test("SMS parser receives learned payee categories and server rules outrank model hints", async () => {
  const { db, app, sqlite } = fixture();
  try {
    db.insert(schema.categoryGroups).values({ id: "g", name: "Everyday", sortOrder: 0 }).run();
    db.insert(schema.categories).values([
      { id: "groceries", name: "Groceries", groupId: "g" },
      { id: "shopping", name: "Shopping", groupId: "g" },
    ]).run();
    db.insert(schema.transactions).values({ id: "t-blinkit", accountId: "a1", amountCents: -100, date: "2026-09-01", payeeName: "Blinkit" }).run();
    db.insert(schema.rules).values({
      id: "learned", name: "Learned Blinkit", triggerType: "learned",
      triggerPayload: JSON.stringify({ match: "all", conditions: [{ field: "payee", op: "is", value: "blinkit" }] }),
      actionPayload: JSON.stringify({ actions: [{ type: "set_category", value: "groceries" }] }),
    }).run();
    mockedParse.mockResolvedValue(parsed(null, { categoryId: "shopping", categoryHint: "Shopping" }));
    const response = await app.request("/api/v1/sms/ingest", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ sender: "HDFCBK", body }),
    });
    expect(response.status).toBe(200);
    expect(mockedParse.mock.calls[0]?.[1].payees).toContainEqual({
      name: "Blinkit", categoryId: "groceries",
    });
    const result = await response.json() as { capture: { transactionId: string; draft: { categoryId: string } } };
    expect(result.capture.draft.categoryId).toBe("groceries");
    expect(db.select().from(schema.transactions).all().find((row) => row.id === result.capture.transactionId))
      .toMatchObject({ categoryId: "groceries", origin: "sms" });
  } finally { sqlite.close(); mockedParse.mockReset(); }
});

test("SMS static merchant category outranks conflicting payee history", async () => {
  const { db, app, sqlite } = fixture();
  try {
    db.insert(schema.categoryGroups).values({ id: "g", name: "Everyday", sortOrder: 0 }).run();
    db.insert(schema.categories).values([
      { id: "groceries", name: "Groceries", groupId: "g" },
      { id: "shopping", name: "Shopping", groupId: "g" },
    ]).run();
    db.insert(schema.transactions).values({
      id: "prior", accountId: "a1", date: "2026-09-20", amountCents: -48000,
      payeeName: "Blinkit", categoryId: "shopping",
    }).run();
    mockedParse.mockResolvedValue(parsed(null));
    const response = await app.request("/api/v1/sms/ingest", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ sender: "HDFCBK", body }),
    });
    expect(response.status).toBe(200);
    const result = await response.json() as { capture: { draft: { categoryId: string } } };
    expect(result.capture.draft.categoryId).toBe("groceries");
  } finally { sqlite.close(); mockedParse.mockReset(); }
});

test("a grounded model category outranks the built-in merchant dictionary", async () => {
  const { db, app, sqlite } = fixture();
  try {
    db.insert(schema.categoryGroups).values({ id: "g", name: "Everyday", sortOrder: 0 }).run();
    db.insert(schema.categories).values([
      { id: "groceries", name: "Groceries", groupId: "g" },
      { id: "shopping", name: "Shopping", groupId: "g" },
    ]).run();
    mockedParse.mockResolvedValue(parsed(null, { categoryId: "shopping", categoryHint: "Shopping" }));
    const response = await app.request("/api/v1/sms/ingest", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ sender: "HDFCBK", body }),
    });
    const result = await response.json() as { capture: { draft: { categoryId: string; categoryHint: string } } };
    expect(result.capture.draft).toMatchObject({ categoryId: "shopping", categoryHint: "Shopping" });
  } finally { sqlite.close(); mockedParse.mockReset(); }
});

const paidCardText = "PAYMENT OF Rs. 900.00 RECEIVED TOWARDS YOUR CREDIT CARD ENDING WITH 1111 ON 26-09-2026.";
const paidAgainText = "Online Payment of Rs.900 vide Ref# 111AAAAAA000A1 was credited to your card ending 1111 On 26/SEP/2026";
const sentText = "Sent Rs.900.00 From HDFC Bank A/C *2222 To Some Wallet Payments On 26/09/26 Ref 100000000001";

function withCard(db: ReturnType<typeof fixture>["db"]) {
  // Two cash accounts, so the card payment's source is not decided by elimination.
  db.insert(schema.accounts).values([{ id: "a2", name: "ICICI" }, { id: "card", name: "HDFC Card", kind: "credit_card" }]).run();
}
const cardCredit = () => parsed(null, { accountHint: "HDFC Card", payee: null, isIncome: true, amountCents: 90000, kind: "card_payment" });
const bankDebit = () => parsed("100000000001", { accountHint: "HDFC", payee: "Some Wallet", amountCents: 90000, kind: "purchase" });

for (const order of ["card message first", "bank message first"] as const) {
  test(`an issuer's payment-received message and the one cash debit of that amount become one card payment, ${order}`, async () => {
    const { db, app, sqlite } = fixture();
    try {
      withCard(db);
      const card = { sender: "HDFCBK", body: paidCardText, result: cardCredit() };
      const bank = { sender: "HDFCBN", body: sentText, result: bankDebit() };
      for (const message of order === "card message first" ? [card, bank] : [bank, card]) {
        mockedParse.mockResolvedValueOnce(message.result);
        await ingest(app, { sender: message.sender, body: message.body });
      }
      const rows = db.select().from(schema.transactions).all().sort((a, b) => a.accountId.localeCompare(b.accountId));
      expect(rows).toMatchObject([
        { accountId: "a1", amountCents: -90000, transferAccountId: "card", categoryId: null },
        { accountId: "card", amountCents: 90000, transferAccountId: "a1", categoryId: null },
      ]);
      expect(rows[0]!.transferGroupId).toBe(rows[1]!.transferGroupId);
      expect(await flows(app)).toMatchObject({ spendingCents: 0, incomeCents: 0 });

      // The issuer's second message about the same payment is that leg, not a second credit.
      mockedParse.mockResolvedValueOnce(cardCredit());
      const again = (await (await ingest(app, { sender: "HDFCBK", body: paidAgainText })).json() as { capture: { status: string; transactionId: string } }).capture;
      expect(again).toMatchObject({ status: "linked", transactionId: rows[1]!.id });
      expect(db.select().from(schema.transactions).all()).toHaveLength(2);
    } finally { sqlite.close(); mockedParse.mockReset(); }
  });
}

test("a card credit pairs with nothing when two cash debits could be its source, or when it is a refund", async () => {
  const { db, app, sqlite } = fixture();
  try {
    withCard(db);
    db.insert(schema.transactions).values([
      { id: "hdfc-out", accountId: "a1", date: "2026-09-26", amountCents: -90000, payeeName: "Some Shop" },
      { id: "icici-out", accountId: "a2", date: "2026-09-25", amountCents: -90000, payeeName: "Other Shop" },
    ]).run();
    mockedParse.mockResolvedValueOnce(cardCredit());
    await ingest(app, { sender: "HDFCBK", body: paidCardText });
    db.delete(schema.transactions).where(eq(schema.transactions.id, "icici-out")).run();
    mockedParse.mockResolvedValueOnce(parsed(null, { accountHint: "HDFC Card", payee: "Some Shop", isIncome: true, amountCents: 90000, kind: "refund" }));
    await ingest(app, { sender: "HDFCBK", body: "Alert! Rs. 900 refunded by SOME SHOP on 26/SEP/2026 & adjusted against HDFC Bank Credit Card 1111" });
    expect(db.select().from(schema.transactions).all().every((row) => row.transferGroupId === null)).toBe(true);
  } finally { sqlite.close(); mockedParse.mockReset(); }
});

test("a credit that does not say refund books as income, never under a spending category", async () => {
  const { db, app, sqlite } = fixture();
  try {
    db.insert(schema.categoryGroups).values([
      { id: "g", name: "Everyday", sortOrder: 0 }, { id: "in", name: "Income", isIncome: true, sortOrder: 1 },
    ]).run();
    db.insert(schema.categories).values([
      { id: "investments", name: "Investments", groupId: "g" },
      { id: "eating-out", name: "Eating Out", groupId: "g" },
      { id: "salary", name: "Salary", groupId: "in" },
    ]).run();
    // Payee history files the broker under a spending category; a credit from it must not inherit that.
    db.insert(schema.transactions).values({ id: "earlier", accountId: "a1", date: "2026-09-01", amountCents: -100000,
      payeeName: "Some Broker", categoryId: "investments" }).run();
    const credit = (body: string, overrides: Partial<SmsCandidate>) => {
      mockedParse.mockResolvedValueOnce(parsed(null, { isIncome: true, ...overrides }));
      return ingest(app, { sender: "HDFCBK", body });
    };
    await credit("Your A/c XX1111 has been credited with Rs. 2,000.00. Info: NEFT/SOME BROKER", {
      amountCents: 200000, payee: "Some Broker", categoryId: "investments", categoryHint: "Investments" });
    await credit("Rs 50,000.00 credited to A/c XX1111. Salary for Sep", {
      amountCents: 5000000, payee: "Some Employer", categoryId: "salary", categoryHint: "Salary" });
    await credit("Alert! Rs. 400 refunded by SOME CAFE & adjusted against your account", {
      amountCents: 40000, payee: "Some Cafe", categoryId: "eating-out", categoryHint: "Eating Out" });
    const byPayee = Object.fromEntries(db.select().from(schema.transactions).all().map((row) => [row.payeeName, row.categoryId]));
    expect(byPayee).toMatchObject({ "Some Employer": "salary", "Some Cafe": "eating-out" });
    expect(db.select().from(schema.transactions).all().filter((row) => row.amountCents === 200000)).toMatchObject([{ categoryId: null }]);
  } finally { sqlite.close(); mockedParse.mockReset(); }
});

const autopayAlert = "Spent Rs.499 On HDFC Bank Card 1111 At SOMEAPP *SUBSCR On 2026-09-26:12:05:43";
const autopayDone = "AutoPay (E-mandate) Success! For SOMEAPP Txn Amt:INR499.00 Dt:26/09/2026 Via:HDFC Bank CC 1111 Mandate ID: Abc123";
const siAlert = "Your A/C XXXXX711111 Debited INR 15,000.00 on 26/09/26 -Transferred to Mr. SOMEONE. Avl Balance INR 2,000.00-SBI";
const siDone = "Dear Customer, Standing Instruction has been successfully executed for Rs. 15,000.00 from A/c No.XXXXX711111 to Loan A/c No.XXXXX702222 on 26/09/26.";

for (const order of ["alert first", "confirmation first"] as const) {
  test(`a bank's "executed" message and its own debit alert are one payment, ${order}`, async () => {
    const { db, app, sqlite } = fixture();
    try {
      const pairs = [
        [{ body: autopayAlert, payee: "SomeApp" }, { body: autopayDone, payee: "SomeApp" }, 49900],
        [{ body: siAlert, payee: "Someone" }, { body: siDone, payee: null }, 1_500_000],
      ] as const;
      for (const [alert, done, amountCents] of pairs) {
        for (const message of order === "alert first" ? [alert, done] : [done, alert]) {
          mockedParse.mockResolvedValueOnce(parsed(null, { payee: message.payee, amountCents }));
          await ingest(app, { sender: "BANK", body: message.body });
        }
      }
      expect(db.select().from(schema.transactions).all().map((row) => row.amountCents).sort()).toEqual([-1_500_000, -49900]);
    } finally { sqlite.close(); mockedParse.mockReset(); }
  });
}

test("two debit alerts, or a third message, stay separate payments", async () => {
  const { db, app, sqlite } = fixture();
  try {
    for (const message of [autopayAlert, `${autopayAlert} `, autopayDone, `${autopayDone} `]) {
      mockedParse.mockResolvedValueOnce(parsed(null, { payee: "SomeApp", amountCents: 49900 }));
      await ingest(app, { sender: "BANK", body: message });
    }
    // Two alerts are two charges; each confirmation then has two rows it could name, so it books rather than guess.
    expect(db.select().from(schema.transactions).all()).toHaveLength(4);
  } finally { sqlite.close(); mockedParse.mockReset(); }
});
