import { eq } from "drizzle-orm";
import { beforeEach, expect, test } from "vitest";

import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import type { NewTransaction } from "../db/schema.ts";
import { createTransferPair } from "./transfers.ts";
import { migratedTestDb } from "../db/test_database.ts";

/** The generated leg claims no bank confirmation and copies nothing it did not see. */

const makeDb = (): Db => migratedTestDb();

const at = 1_700_000_000_000;
const seen = 1_760_000_000_000;
let db: Db;

beforeEach(() => {
  db = makeDb();
  db.insert(schema.accounts)
    .values([
      { id: "bank", name: "HDFC Savings", kind: "savings", openingBalanceCents: 0, createdAt: at },
      { id: "broker", name: "Zerodha", kind: "savings", openingBalanceCents: 0, createdAt: at },
    ])
    .run();
});

function clearedTransfer(): NewTransaction {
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
    origin: "manual",
    transferAccountId: "broker",
    createdAt: at,
    updatedAt: at,
  };
}

test("the generated leg inherits no evidence from the leg that has it", () => {
  const { primary, mirror } = createTransferPair(db, clearedTransfer());

  expect(primary.cleared).toBe(true);
  expect(primary.origin).toBe("manual");

  expect(mirror.cleared).toBe(false);
  expect(mirror.origin).toBe("transfer");
  expect(mirror.occurredAt).toBeNull();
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
  createTransferPair(db, clearedTransfer());
  const stored = db
    .select()
    .from(schema.transactions)
    .where(eq(schema.transactions.accountId, "broker"))
    .all();
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({
    cleared: false,
    origin: "transfer",
    occurredAt: null,
  });
});
