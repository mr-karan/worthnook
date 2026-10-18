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
const parse = vi.mocked(parseSms);
const message = { sender: "HDFCBK", body: "Rs.480 debited at Blinkit Ref REF123456", receivedAt: 1_700_000_000_000 };
function draft(payee: string, overrides: Partial<SmsCandidate> = {}): SmsParseResult {
  return { status: "transaction", candidate: {
    amountCents: 48000, isIncome: false, currency: "INR", payee,
    accountHint: "HDFC", categoryHint: null, categoryId: null,
    bankRef: "REF123456", date: "2026-09-26", confidence: 0.8,
    confidenceLevel: "medium",
    parserVersion: 8, cardPayment: null, kind: "purchase",
    grounding: { amount: "grounded", direction: "grounded", bankRef: "grounded", date: "grounded" },
    selfTransfer: false,
    ...overrides,
  } };
}

function fixture(ai = true) {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  db.insert(schema.accounts).values({ id: "a1", name: "HDFC" }).run();
  insertUsers(db);
  const config = {
    ai: { enabled: ai }, rateLimit: { aiPerMinute: 0, aiConcurrent: 0 },
    defaultCurrency: "INR", timezone: "Asia/Kolkata" } as AppConfig;
  return { app: createApp({ db, config }), db, sqlite };
}
function post(app: ReturnType<typeof fixture>["app"], path: string, body: unknown) {
  return app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

test("two phones ingest one shared capture; unknown users and stale keys fail", async () => {
  const { app, db, sqlite } = fixture();
  try {
    parse.mockResolvedValue(draft("Blinkit"));
    const first = await post(app, "/api/v1/sms/ingest", { ...message, capturedBy: "p1" });
    expect(first.status).toBe(200);
    const capture = (await first.json() as { capture: { id: string; status: string; draft: { payee: string }; capturedBy: string } }).capture;
    expect(capture).toMatchObject({ status: "confirmed", draft: { payee: "Blinkit" } });
    const second = await post(app, "/api/v1/sms/ingest", { ...message, capturedBy: "p2" });
    expect((await second.json() as { capture: { id: string } }).capture.id).toBe(capture.id);
    expect(db.select().from(schema.smsCaptures).all()).toHaveLength(1);
    expect(db.select().from(schema.smsCaptures).get()?.capturedBy).toBe("p1");
    expect(parse).toHaveBeenCalledTimes(1);
    expect(db.select().from(schema.transactions).all()).toHaveLength(1);
    expect((await post(app, "/api/v1/sms/ingest", { ...message, capturedBy: "stranger" })).status).toBe(400);
    for (const body of [{ ...message, autoBook: true }, { ...message, stableSmsId: "old" }]) {
      expect((await post(app, "/api/v1/sms/ingest", body)).status).toBe(400);
    }
  } finally { sqlite.close(); parse.mockReset(); }
});

test("model outage leaves committed evidence, retry parses it, non-transactions and filter rejects leave none", async () => {
  const { app, db, sqlite } = fixture();
  try {
    parse.mockRejectedValueOnce(new Error("model offline")).mockResolvedValueOnce(draft("Blinkit"));
    const pending = await post(app, "/api/v1/sms/ingest", message);
    expect(pending.status).toBe(202);
    expect((await pending.json() as { capture: { status: string } }).capture.status).toBe("pending");
    expect(db.select().from(schema.smsCaptures).get()?.body).toBe(message.body);
    const retry = await post(app, "/api/v1/sms/ingest", { ...message, capturedBy: "p2" });
    expect((await retry.json() as { capture: { status: string } }).capture.status).toBe("confirmed");
    parse.mockResolvedValue({ status: "not_a_txn", candidate: null });
    expect((await post(app, "/api/v1/sms/ingest", { ...message, body: "Rs.100 bank offer expires" })).status).toBe(200);
    expect(db.select().from(schema.smsCaptures).all()).toHaveLength(1);
    expect((await post(app, "/api/v1/sms/ingest", { ...message, body: "hello from Alice 1234" })).status).toBe(200);
    expect(db.select().from(schema.smsCaptures).all()).toHaveLength(1);
  } finally { sqlite.close(); parse.mockReset(); }
});

test("Add it books an unreadable capture once, with no reviewer; a deleted row leaves the capture settled", async () => {
  const { app, db, sqlite } = fixture();
  try {
    parse.mockResolvedValue(draft("Blinkit", { accountHint: null }));
    const ingested = await post(app, "/api/v1/sms/ingest", message);
    const unread = (await ingested.json() as { capture: { id: string; status: string; parseError: string } }).capture;
    expect(unread).toMatchObject({ status: "unreadable", parseError: "No matching account" });
    const id = unread.id;
    const body = { accountId: "a1", amountCents: -48000, date: "2026-09-26", payeeName: "Blinkit" };
    // A client that still names a reviewer fails by name instead of looking saved.
    const stale = await post(app, `/api/v1/captures/${id}/confirm`, { ...body, reviewedBy: "p2" });
    expect(stale.status).toBe(400);
    expect(await stale.json()).toMatchObject({ code: "validation_failed" });
    const response = await post(app, `/api/v1/captures/${id}/confirm`, body);
    expect(response.status).toBe(200);
    const capture = (await response.json() as { capture: { status: string; transactionId: string } }).capture;
    const transaction = db.select().from(schema.transactions).get()!;
    expect({ origin: transaction.origin, originRef: transaction.originRef,
      cleared: transaction.cleared, occurredAt: transaction.occurredAt }).toEqual({ origin: "sms", originRef: "sms:ref:REF123456",
      cleared: true, occurredAt: message.receivedAt });
    expect(capture).toMatchObject({ status: "confirmed", transactionId: transaction.id });
    expect((await post(app, `/api/v1/captures/${id}/confirm`, body)).status).toBe(409);
    expect(db.select().from(schema.transactions).all()).toHaveLength(1);

    const deleted = await app.request(`/api/v1/transactions/${transaction.id}`, { method: "DELETE" });
    expect(deleted.status).toBe(200);
    expect(db.select().from(schema.smsCaptures).get()).toMatchObject({ status: "confirmed", transactionId: null });
    // The second phone sends the same message: it is the same capture, and nothing books again.
    const again = await post(app, "/api/v1/sms/ingest", { ...message, capturedBy: "p2" });
    expect((await again.json() as { capture: { id: string } }).capture.id).toBe(id);
    expect((await post(app, `/api/v1/captures/${id}/confirm`, body)).status).toBe(409);
    expect(db.select().from(schema.transactions).all()).toHaveLength(0);
    expect(parse).toHaveBeenCalledTimes(1);
  } finally { sqlite.close(); parse.mockReset(); }
});

test("a booked message whose row was deleted does not book again when re-sent", async () => {
  const { app, db, sqlite } = fixture();
  try {
    parse.mockResolvedValue(draft("Blinkit"));
    const booked = (await (await post(app, "/api/v1/sms/ingest", message)).json() as { capture: { id: string; transactionId: string } }).capture;
    expect((await app.request(`/api/v1/transactions/${booked.transactionId}`, { method: "DELETE" })).status).toBe(200);
    const resent = await post(app, "/api/v1/sms/ingest", { ...message, capturedBy: "p2" });
    expect((await resent.json() as { capture: unknown }).capture).toMatchObject({ id: booked.id, status: "confirmed", transactionId: null });
    expect(db.select().from(schema.transactions).all()).toHaveLength(0);
    expect(parse).toHaveBeenCalledTimes(1);
  } finally { sqlite.close(); parse.mockReset(); }
});

test("confirmed category choices teach payee habits", async () => {
  const { app, db, sqlite } = fixture(false);
  try {
    db.insert(schema.categoryGroups).values({ id: "g", name: "Everyday", sortOrder: 0 }).run();
    db.insert(schema.categories).values({ id: "groceries", name: "Groceries", groupId: "g" }).run();
    for (const payeeName of ["Blinkit"]) {
      for (let i = 0; i < 3; i++) {
        const id = `${payeeName}-${i}`;
        db.insert(schema.smsCaptures).values({
          id, sender: message.sender, body: `Rs ${i + 101} debited at ${payeeName}`,
          sourceRef: `sms:source:${id}`, receivedAt: message.receivedAt + i, status: "pending",
        }).run();
        const confirmed = await post(app, `/api/v1/captures/${id}/confirm`, {
          accountId: "a1", amountCents: -(i + 101) * 100,
          date: `2026-09-${String(i + 20).padStart(2, "0")}`,
          payeeName, categoryId: "groceries",
        });
        expect(confirmed.status).toBe(200);
      }
    }
    const learned = db.select().from(schema.rules).all();
    expect(learned).toHaveLength(1);
    expect(learned[0]?.triggerType).toBe("learned");
    expect(learned[0]?.triggerPayload).toContain("blinkit");
    expect(learned[0]?.actionPayload).toContain("groceries");
  } finally { sqlite.close(); parse.mockReset(); }
});

test("dismiss removes evidence, reparse replaces draft using fresh hint", async () => {
  const { app, db, sqlite } = fixture();
  try {
    parse.mockResolvedValueOnce(draft("Wrong", { accountHint: null })).mockResolvedValueOnce(draft("Correct", { accountHint: null }));
    const id = (await (await post(app, "/api/v1/sms/ingest", message)).json() as { capture: { id: string } }).capture.id;
    expect((await post(app, `/api/v1/captures/${id}/confirm`, { accountId: "a1", amountCents: -1, date: "2026-09-26", reviewedBy: "bad" })).status).toBe(400);
    const parsed = await post(app, `/api/v1/captures/${id}/reparse`, { parseHint: "merchant is Correct" });
    expect((await parsed.json() as { capture: { draft: { payee: string }; parseHint: string } }).capture)
      .toMatchObject({ draft: { payee: "Correct" }, parseHint: "merchant is Correct" });
    expect(parse.mock.calls.at(-1)?.[1].userHint).toBe("merchant is Correct");
    expect((await post(app, `/api/v1/captures/${id}/dismiss`, {})).status).toBe(200);
    expect(db.select().from(schema.smsCaptures).all()).toHaveLength(0);
  } finally { sqlite.close(); parse.mockReset(); }
});

test("AI disabled leaves pending capture that a person can explicitly confirm", async () => {
  const { app, db, sqlite } = fixture(false);
  try {
    const pending = await post(app, "/api/v1/sms/ingest", message);
    expect(pending.status).toBe(202);
    const id = (await pending.json() as { capture: { id: string } }).capture.id;
    const confirmed = await post(app, `/api/v1/captures/${id}/confirm`, {
      accountId: "a1", amountCents: -48000, date: "2026-09-26",
    });
    expect(confirmed.status).toBe(200);
    expect(db.select().from(schema.transactions).get()).toMatchObject({ origin: "sms", cleared: true });
  } finally { sqlite.close(); parse.mockReset(); }
});

test("capture listing pages a stable newest-first queue and refuses unknown query keys", async () => {
  const { app, db, sqlite } = fixture(false);
  try {
    db.insert(schema.smsCaptures).values([
      { id: "a", sender: "BANK", body: "Rs 1 debit", receivedAt: 1, sourceRef: "sms:a", status: "unreadable", createdAt: 10, updatedAt: 10 },
      { id: "b", sender: "BANK", body: "Rs 2 debit", receivedAt: 2, sourceRef: "sms:b", status: "pending", createdAt: 10, updatedAt: 10 },
      { id: "c", sender: "BANK", body: "Rs 3 debit", receivedAt: 3, sourceRef: "sms:c", status: "linked", createdAt: 11, updatedAt: 11 },
    ]).run();
    const first = await app.request("/api/v1/captures?limit=1");
    const one = await first.json() as { captures: Array<{ id: string }>; nextCursor: string };
    expect(one.captures.map((row) => row.id)).toEqual(["b"]);
    expect(one.nextCursor).toBeTruthy();
    const second = await app.request(`/api/v1/captures?limit=1&cursor=${one.nextCursor}`);
    const two = await second.json() as { captures: Array<{ id: string }>; nextCursor: string | null };
    expect(two.captures.map((row) => row.id)).toEqual(["a"]);
    expect(two.nextCursor).toBeNull();
    const linked = await app.request("/api/v1/captures?status=linked&status=unreadable");
    expect((await linked.json() as { captures: Array<{ id: string }> }).captures.map((row) => row.id)).toEqual(["c", "a"]);
    expect((await app.request("/api/v1/captures?other=1")).status).toBe(400);
    expect((await app.request("/api/v1/captures?status=draft")).status).toBe(400);
    expect((await app.request("/api/v1/captures?cursor=abc")).status).toBe(400);
  } finally { sqlite.close(); parse.mockReset(); }
});

test("a source identity conflict links the capture to the existing row and names it", async () => {
  const { app, db, sqlite } = fixture(false);
  try {
    const pending = await post(app, "/api/v1/sms/ingest", message);
    const id = (await pending.json() as { capture: { id: string; sourceRef: string } }).capture;
    db.insert(schema.transactions).values({
      id: "already-booked", accountId: "a1", amountCents: -48000, date: "2026-09-26",
      origin: "manual", originRef: id.sourceRef,
    }).run();
    const confirmed = await post(app, `/api/v1/captures/${id.id}/confirm`, {
      accountId: "a1", amountCents: -48000, date: "2026-09-26",
    });
    expect(confirmed.status).toBe(409);
    expect(await confirmed.json()).toMatchObject({
      code: "source_identity_conflict", transactionId: "already-booked",
      capture: { status: "linked", transactionId: "already-booked" },
    });
    expect(db.select().from(schema.transactions).all()).toHaveLength(1);
  } finally { sqlite.close(); parse.mockReset(); }
});

test("a failed or disabled reparse keeps the previous draft while saving the hint", async () => {
  const { app, db, sqlite } = fixture();
  try {
    parse.mockResolvedValueOnce(draft("Original", { accountHint: null })).mockRejectedValueOnce(new Error("model offline"));
    const ingested = await post(app, "/api/v1/sms/ingest", message);
    const id = (await ingested.json() as { capture: { id: string } }).capture.id;
    const retry = await post(app, `/api/v1/captures/${id}/reparse`, { parseHint: "correct this" });
    expect(retry.status).toBe(202);
    expect((await retry.json() as { capture: { status: string; draft: { payee: string }; parseHint: string } }).capture)
      .toMatchObject({ status: "unreadable", draft: { payee: "Original" }, parseHint: "correct this" });
    expect(db.select().from(schema.smsCaptures).get()).toMatchObject({ status: "unreadable", parseHint: "correct this" });
  } finally { sqlite.close(); parse.mockReset(); }

  const disabled = fixture(false);
  try {
    const capture = { id: "old-draft", sender: message.sender, body: message.body,
      receivedAt: message.receivedAt, sourceRef: "sms:old-draft", status: "unreadable" as const,
      draftJson: JSON.stringify(draft("Old").candidate) };
    disabled.db.insert(schema.smsCaptures).values(capture).run();
    const retry = await post(disabled.app, "/api/v1/captures/old-draft/reparse", { parseHint: "still readable" });
    expect(retry.status).toBe(202);
    expect((await retry.json() as { capture: { status: string; draft: { payee: string } } }).capture)
      .toMatchObject({ status: "unreadable", draft: { payee: "Old" } });
    expect(parse).not.toHaveBeenCalled();
  } finally { disabled.sqlite.close(); parse.mockReset(); }
});

test("OTP-shaped bank text is discarded before insertion even without AI", async () => {
  const { app, db, sqlite } = fixture(false);
  try {
    for (const text of [
      "123456 is your OTP for txn of Rs 2,499.00 at AMAZON on HDFC Bank card xx1234",
      "OTP 482913 to add beneficiary to a/c XX12",
      "Your verification code is 742153 for payment of Rs 100. Do not share this code.",
      "OTP is 482913 for setting up net banking",
      "verification code: 5521 for HDFC card login",
      "918273 is the One Time Password for your txn of Rs 999 at HDFC",
    ]) {
      const response = await post(app, "/api/v1/sms/ingest", { ...message, body: text });
      expect(await response.json()).toMatchObject({ status: "not_a_txn", ignored: true });
      expect(db.select().from(schema.smsCaptures).all()).toHaveLength(0);
    }
    for (const text of [
      "Rs 480 debited from HDFC for groceries. Never share OTP/PIN with anyone.",
      "Rs 750 debited from HDFC for fuel. Do not share your card details or OTP.",
    ]) {
      const debit = await post(app, "/api/v1/sms/ingest", { ...message, body: text });
      expect(debit.status).toBe(202);
    }
    expect(db.select().from(schema.smsCaptures).all()).toHaveLength(2);
  } finally { sqlite.close(); parse.mockReset(); }
});

test("deleting a linked transaction keeps its capture linked, so the evidence is not offered again", async () => {
  const { app, db, sqlite } = fixture(false);
  try {
    db.insert(schema.transactions).values({ id: "linked-tx", accountId: "a1", date: "2026-09-26", amountCents: -100 }).run();
    db.insert(schema.smsCaptures).values({ id: "linked-cap", sender: message.sender,
      body: message.body, receivedAt: message.receivedAt, sourceRef: "sms:linked",
      status: "linked", transactionId: "linked-tx" }).run();
    expect((await app.request("/api/v1/transactions/linked-tx", { method: "DELETE" })).status).toBe(200);
    expect(db.select().from(schema.smsCaptures).get()).toMatchObject({ status: "linked", transactionId: null });
    expect(((await (await app.request("/api/v1/captures")).json()) as { captures: unknown[] }).captures).toHaveLength(0);
  } finally { sqlite.close(); parse.mockReset(); }
});
