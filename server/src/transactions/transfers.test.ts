import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { beforeEach, expect, test } from "vitest";

import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import type { NewTransaction } from "../db/schema.ts";
import { createTransferPair } from "./transfers.ts";
import { memoryDatabase } from "../db/test_database.ts";

/** The generated leg claims no bank confirmation or SMS origin. */

function makeDb(): Db {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  return db as unknown as Db;
}

const at = 1_700_000_000_000;
const seen = 1_760_000_000_000;
let db: Db;

beforeEach(() => {
  db = makeDb();
  db.insert(schema.accounts)
    .values([
      { id: "bank", name: "HDFC Savings", kind: "savings", openingBalanceCents: 0, createdAt: at },
      { id: "broker", name: "Zerodha", kind: "savings", onBudget: false, openingBalanceCents: 0, createdAt: at },
    ])
    .run();
});

function smsTransfer(): NewTransaction {
  return {
    id: "move-1",
    accountId: "bank",
    categoryId: null,
    payeeName: "Karan",
    amountCents: -500_00,
    date: "2026-09-01",
    occurredAt: seen,
    notes: "moved to broker",
    cleared: true,
    reconciled: false,
    origin: "sms",
    originRef: "sms:abc",
    transferAccountId: "broker",
    bookingReference: "PNR1",
    documentReference: "DOC1",
    rewardPointsUsed: 120,
    createdAt: at,
    updatedAt: at,
  };
}

test("the generated leg inherits no evidence from the leg that has it", () => {
  const { primary, mirror } = createTransferPair(db, smsTransfer());

  expect(primary.cleared).toBe(true);
  expect(primary.origin).toBe("sms");
  expect(primary.originRef).toBe("sms:abc");

  expect(mirror.cleared).toBe(false);
  expect(mirror.reconciled).toBe(false);
  expect(mirror.origin).toBe("transfer");
  expect(mirror.originRef).toBeNull();
  expect(mirror.occurredAt).toBeNull();
  expect(mirror.bookingReference).toBeNull();
  expect(mirror.documentReference).toBeNull();
  expect(mirror.rewardPointsUsed).toBeNull();
  expect(mirror.payeeName).toBeNull();

  expect(mirror.accountId).toBe("broker");
  expect(mirror.transferAccountId).toBe("bank");
  expect(mirror.transferGroupId).toBe(primary.transferGroupId);
  expect(mirror.amountCents).toBe(500_00);
  expect(mirror.date).toBe("2026-09-01");
  expect(mirror.notes).toBe("moved to broker");
  expect(mirror.categoryId).toBeNull();
});

test("what was written matches what was returned", () => {
  createTransferPair(db, smsTransfer());
  const stored = db
    .select()
    .from(schema.transactions)
    .where(eq(schema.transactions.accountId, "broker"))
    .all();
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({
    cleared: false,
    reconciled: false,
    origin: "transfer",
    originRef: null,
    occurredAt: null,
  });
});
