import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { beforeEach, describe, expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { recordCommand } from "../repos/command.ts";
import {
  autoConvertIfUnambiguousInCommand,
  cardPaymentHint,
  convertToTransfer,
} from "./card_payments.ts";
import { memoryDatabase, seedPlanCurrency } from "../db/test_database.ts";

/** Wording rules are tested in `card_payments/rules.test.ts`; this file covers conversion. */

describe("conversion", () => {
  let db: Db;
  let app: ReturnType<typeof createApp>;

  const headers = { "content-type": "application/json" };
  const row = (id: string) => {
    const found = db.select().from(schema.transactions).where(eq(schema.transactions.id, id)).get();
    if (!found) throw new Error(`no row ${id}`);
    return found;
  };
  // periodFlows spending, signed like an outflow so it reads beside the amounts.
  const summary = async (): Promise<{ incomeCents: number; expenseCents: number }> => {
    const res = await app.request("/api/v1/reports/period?startDate=2026-08-01&endDate=2026-08-31", { headers });
    const period = (await res.json()) as { incomeCents: number; spendingCents: number };
    return { incomeCents: period.incomeCents, expenseCents: -period.spendingCents };
  };

  beforeEach(() => {
    const sqlite = memoryDatabase();
    db = drizzle(sqlite, { schema });
    migrate(db, { migrationsFolder: "./drizzle" });
    app = createApp({
      db,
      config: {
            ai: { enabled: false },
        rateLimit: { aiPerMinute: 0 },
      } as unknown as AppConfig,
    });
    seedPlanCurrency(db, "INR", 2);
    db.insert(schema.accounts)
      .values([
        { id: "hdfc", name: "HDFC Regalia", kind: "savings", openingBalanceCents: 100_000_00 },
        { id: "magnus", name: "Axis Magnus", kind: "credit_card", openingBalanceCents: 0 },
        { id: "amex", name: "Amex Platinum", kind: "credit_card", openingBalanceCents: 0 },
      ])
      .run();
    db.insert(schema.categoryGroups).values({ id: "g", name: "Living" }).run();
    db.insert(schema.categories).values({ id: "groceries", groupId: "g", name: "Groceries" }).run();
    db.insert(schema.transactions)
      .values([
        tx("buy-1", "magnus", -30_000_00, "2026-08-10", { categoryId: "groceries", payeeName: "DMart" }),
        tx("buy-2", "magnus", -32_617_64, "2026-08-14", { categoryId: "groceries", payeeName: "Blinkit" }),
      ])
      .run();
  });

  function tx(
    id: string,
    accountId: string,
    amountCents: number,
    date: string,
    extra: Partial<typeof schema.transactions.$inferInsert> = {},
  ): typeof schema.transactions.$inferInsert {
    return {
      id,
      accountId,
      amountCents,
      date,
      categoryId: null,
      payeeName: null,
      origin: "manual",
      createdAt: 1,
      updatedAt: 1,
      ...extra,
    };
  }

  test("a bank debit with card-payment wording is counted as spending until converted", async () => {
    db.insert(schema.transactions)
      .values(tx("pay", "hdfc", -62_617_64, "2026-08-26", {
        payeeName: "Ecom/61135935/IndiaIdeas/CRED/Ccaxismagnus",
        origin: "sms",
      }))
      .run();
    const before = await summary();
    expect(before.expenseCents).toBe(-30_000_00 - 32_617_64 - 62_617_64);

    expect(cardPaymentHint(db, row("pay"))).toMatchObject({ suggestedCounterpartAccountId: "magnus", counterpartTransactionIds: [] });

    const result = convertToTransfer(db, "pay", "magnus");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.linkedExisting).toBe(false);
    expect(result.primary.transferGroupId).toBeTruthy();
    expect(result.mirror.accountId).toBe("magnus");
    expect(result.mirror.amountCents).toBe(62_617_64);
    expect(result.mirror.cleared).toBe(false);
    expect(result.mirror.origin).toBe("transfer");

    const after = await summary();
    expect(after.expenseCents).toBe(-30_000_00 - 32_617_64);
    expect(after.incomeCents).toBe(0);
    expect(cardPaymentHint(db, row("pay"))).toBeNull();
    const cardRows = db.select().from(schema.transactions).where(eq(schema.transactions.accountId, "magnus")).all();
    expect(cardRows.reduce((s, r) => s + r.amountCents, 0)).toBe(0);
  });

  test("when the card side was already captured, the two legs are linked, not tripled", async () => {
    db.insert(schema.transactions)
      .values([
        tx("pay", "hdfc", -62_617_64, "2026-08-26", { payeeName: "UPI-CRED-CRED.CLUB@AXISB-UTIB0000114-PAYMENT ON CRED", origin: "sms" }),
        tx("recv", "magnus", 62_617_64, "2026-08-27", { payeeName: "BBPS Payment received", origin: "statement" }),
      ])
      .run();
    const before = await summary();
    expect(before.incomeCents).toBe(62_617_64);

    expect(cardPaymentHint(db, row("pay"))?.counterpartTransactionIds).toEqual(["recv"]);

    const result = convertToTransfer(db, "pay", "magnus");
    expect(result.ok && result.linkedExisting).toBe(true);
    if (!result.ok) return;
    expect(result.mirror.id).toBe("recv");
    expect(result.primary.transferGroupId).toBe(result.mirror.transferGroupId);

    const after = await summary();
    expect(after.expenseCents).toBe(-30_000_00 - 32_617_64);
    expect(after.incomeCents).toBe(0);
    expect(db.select().from(schema.transactions).all()).toHaveLength(4);
  });

  test("a strong, unambiguous signal converts at capture time; ambiguity waits for a human", () => {
    db.insert(schema.transactions)
      .values([
        // Names Amex: unambiguous even with two cards.
        tx("amex-pay", "hdfc", -14_001_00, "2026-08-05", { payeeName: "UPI-AMERICAN EXPRESS-AEBC378282246310005@SC", origin: "sms" }),
        // CRED with no product word: which card? A human decides.
        tx("cred-pay", "hdfc", -50_000_00, "2026-08-06", { payeeName: "UPI/DR/558128851055/CRED Clu/UTIB/cred.cl/payment", origin: "sms" }),
      ])
      .run();
    const auto = recordCommand(db, (tx) => autoConvertIfUnambiguousInCommand(tx, "amex-pay"));
    expect(auto?.ok).toBe(true);
    expect(auto && auto.ok ? auto.mirror.accountId : null).toBe("amex");
    expect(recordCommand(db, (tx) => autoConvertIfUnambiguousInCommand(tx, "cred-pay"))).toBeNull();
    expect(cardPaymentHint(db, row("amex-pay"))).toBeNull();
    expect(cardPaymentHint(db, row("cred-pay"))).toMatchObject({ suggestedCounterpartAccountId: null });
  });

  test("refuses what it must", () => {
    db.insert(schema.transactions)
      .values([
        tx("locked", "hdfc", -1000, "2026-08-03", { payeeName: "CRED", reconciled: true, cleared: true }),
        tx("a", "hdfc", -5000, "2026-08-04", { payeeName: "CRED" }),
        tx("b", "magnus", 5000, "2026-08-04", { payeeName: "BBPS Payment received" }),
        tx("c", "magnus", 5000, "2026-08-05", { payeeName: "BBPS Payment received" }),
      ])
      .run();
    expect(convertToTransfer(db, "locked", "magnus")).toMatchObject({ ok: false, status: 409 });
    expect(convertToTransfer(db, "a", "hdfc")).toMatchObject({ ok: false, status: 400 });
    expect(convertToTransfer(db, "missing", "magnus")).toMatchObject({ ok: false, status: 404 });
    // Two equal candidates on the card: never guess.
    const ambiguous = convertToTransfer(db, "a", "magnus");
    expect(ambiguous).toMatchObject({ ok: false, status: 409 });
    expect(ambiguous.ok ? [] : ambiguous.candidates).toEqual(["b", "c"]);
    const chosen = convertToTransfer(db, "a", "magnus", { counterpartTransactionId: "c" });
    expect(chosen.ok && chosen.mirror.id).toBe("c");
    expect(convertToTransfer(db, "a", "amex")).toMatchObject({ ok: false, status: 400 });
  });
});

test.each([false, true])("conflicting transfer amounts return 409 inside or outside a command (%s)", (nested) => {
  const db = drizzle(memoryDatabase(), { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  db.insert(schema.accounts).values([{ id: "bank", name: "Bank" }, { id: "card", name: "Card", kind: "credit_card" }]).run();
  db.insert(schema.transactions).values([
    { id: "debit", accountId: "bank", date: "2026-08-01", amountCents: 0 },
    { id: "credit", accountId: "card", date: "2026-08-01", amountCents: 0 },
  ]).run();
  const result = nested
    ? recordCommand(db, tx => convertToTransfer(tx, "debit", "card"))
    : convertToTransfer(db, "debit", "card");
  expect(result).toMatchObject({ ok: false, status: 409, error: "Transfer amounts must be exact opposites" });
  expect(db.select().from(schema.transactions).all().every(row => row.transferGroupId === null)).toBe(true);
});
