import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { eq } from "drizzle-orm";
import { expect, test } from "vitest";

import { createApp } from "../app.ts";
import { insertUsers } from "../auth/test_users.ts";
import type { AppConfig } from "../config.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase } from "../db/test_database.ts";

function makeApp() {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  insertUsers(db, [{ id: "owner-a", name: "A" }, { id: "owner-b", name: "B" }]);
  const config = {
    ai: { enabled: false },
    rateLimit: { aiPerMinute: 0 },
  } as unknown as AppConfig;
  return { app: createApp({ db, config }), db };
}

test("GET accounts returns balances with transfers", async () => {
  const { app, db } = makeApp();
  const now = Date.now();
  db.insert(schema.accounts)
    .values([
      { id: "a1", name: "HDFC", openingBalanceCents: 10_000, createdAt: now },
      { id: "a2", name: "SBI", createdAt: now },
    ])
    .run();
  db.insert(schema.transactions)
    .values([
      {
        id: "xf-a1", accountId: "a1", amountCents: -5_000, date: "2026-08-03",
        transferGroupId: "tg1", transferAccountId: "a2", origin: "manual", createdAt: now, updatedAt: now,
      },
      {
        id: "xf-a2", accountId: "a2", amountCents: 5_000, date: "2026-08-03",
        transferGroupId: "tg1", transferAccountId: "a1", origin: "manual", createdAt: now, updatedAt: now,
      },
      {
        id: "plain", accountId: "a1", amountCents: -2_000, date: "2026-08-03",
        origin: "manual", createdAt: now, updatedAt: now,
      },
    ])
    .run();

  const res = await app.request("/api/v1/accounts");
  expect(res.status).toBe(200);
  const body = await res.json() as { accounts: Array<{ id: string; balanceCents: number }> };
  expect(Object.fromEntries(body.accounts.map((row) => [row.id, row.balanceCents]))).toEqual({
    a1: 3_000,
    a2: 5_000,
  });
});

test("GET accounts splits the working balance into cleared and uncleared parts", async () => {
  const { app, db } = makeApp();
  const now = Date.now();
  db.insert(schema.accounts)
    .values({ id: "a1", name: "HDFC", openingBalanceCents: 10_000, createdAt: now })
    .run();
  db.insert(schema.transactions)
    .values([
      { id: "settled", accountId: "a1", amountCents: -2_500, date: "2026-08-03", cleared: true, origin: "manual", createdAt: now, updatedAt: now },
      { id: "pending", accountId: "a1", amountCents: -700, date: "2026-08-04", cleared: false, origin: "manual", createdAt: now, updatedAt: now },
      { id: "refund", accountId: "a1", amountCents: 300, date: "2026-08-05", cleared: false, origin: "manual", createdAt: now, updatedAt: now },
    ])
    .run();

  const res = await app.request("/api/v1/accounts");
  const { accounts } = await res.json() as {
    accounts: Array<{ balanceCents: number; clearedBalanceCents: number; unclearedBalanceCents: number }>;
  };
  expect(accounts).toMatchObject([{ clearedBalanceCents: 7_500, unclearedBalanceCents: -400, balanceCents: 7_100 }]);
  expect(accounts.map((row) => row.clearedBalanceCents + row.unclearedBalanceCents - row.balanceCents)).toEqual([0]);
});

test("PATCH account preserves every omitted field instead of applying create defaults", async () => {
  const { app, db } = makeApp();
  const now = Date.now();
  db.insert(schema.accounts)
    .values({
      id: "card",
      name: "Amex Platinum Reserve",
      kind: "credit_card",
      openingBalanceCents: -10_000,
      reconciledBalanceCents: -8_000,
      reconciledAt: now - 1_000,
      onBudget: false,
      archived: true,
      sortOrder: 17,
      createdAt: now - 2_000,
    })
    .run();

  const res = await app.request("/api/v1/accounts/card", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ openingBalanceCents: -20_000 }),
  });
  expect(res.status).toBe(200);

  const updated = db
    .select()
    .from(schema.accounts)
    .where(eq(schema.accounts.id, "card"))
    .get();
  expect(updated).toMatchObject({
    name: "Amex Platinum Reserve",
    kind: "credit_card",
    openingBalanceCents: -20_000,
    reconciledBalanceCents: -8_000,
    reconciledAt: now - 1_000,
    onBudget: false,
    archived: true,
    sortOrder: 17,
    createdAt: now - 2_000,
  });
});

test("DELETE account cascades transactions, transfer pair, tags, recurrences", async () => {
  const { app, db } = makeApp();
  const now = Date.now();
  db.insert(schema.accounts)
    .values([
      { id: "a1", name: "HDFC", createdAt: now },
      { id: "a2", name: "ICICI", createdAt: now },
    ])
    .run();
  db.insert(schema.tags)
    .values({ id: "tag1", name: "food", createdAt: now })
    .run();
  db.insert(schema.transactions)
    .values([
      {
        id: "t1",
        accountId: "a1",
        amountCents: -1000,
        date: "2026-06-01",
        origin: "manual",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "xf-a1",
        accountId: "a1",
        amountCents: -5000,
        date: "2026-06-02",
        transferGroupId: "tg1",
        transferAccountId: "a2",
        origin: "manual",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "xf-a2",
        accountId: "a2",
        amountCents: 5000,
        date: "2026-06-02",
        transferGroupId: "tg1",
        transferAccountId: "a1",
        origin: "manual",
        createdAt: now,
        updatedAt: now,
      },
      // An unrelated txn on a2 that must survive.
      {
        id: "keep",
        accountId: "a2",
        amountCents: -700,
        date: "2026-06-03",
        origin: "manual",
        createdAt: now,
        updatedAt: now,
      },
    ])
    .run();
  db.insert(schema.transactionTags)
    .values({ transactionId: "t1", tagId: "tag1" })
    .run();
  db.insert(schema.recurrences)
    .values({
      id: "r1",
      accountId: "a1",
      amountCents: -2000,
      cadence: "monthly",
      nextDate: "2026-07-01",
      createdAt: now,
      updatedAt: now,
    })
    .run();

  const res = await app.request("/api/v1/accounts/a1", { method: "DELETE" });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ deleted: true, id: "a1" });

  expect(
    db.select().from(schema.accounts).where(eq(schema.accounts.id, "a1")).get(),
  ).toBeUndefined();
  const remainingTxns = db
    .select()
    .from(schema.transactions)
    .all()
    .map((t) => t.id)
    .sort();
  expect(remainingTxns).toEqual(["keep"]);
  expect(db.select().from(schema.transactionTags).all()).toHaveLength(0);
  expect(db.select().from(schema.recurrences).all()).toHaveLength(0);
  expect(
    db.select().from(schema.accounts).where(eq(schema.accounts.id, "a2")).get(),
  ).toBeDefined();
});

test("DELETE a missing account is a clean 404, writes nothing", async () => {
  const { app, db } = makeApp();
  db.insert(schema.accounts).values({ id: "keep", name: "Keep", kind: "cash" }).run();
  const res = await app.request("/api/v1/accounts/nope", { method: "DELETE" });
  expect(res.status).toBe(404);
  expect(db.select().from(schema.accounts).all().map((row) => row.id)).toEqual(["keep"]);
});

test("account PATCH rejects id and POST onto a stored id is 409 account_exists, never an edit", async () => {
  const { app, db } = makeApp();
  db.insert(schema.accounts).values({
    id: "a1", name: "Cash", kind: "cash", openingBalanceCents: 500,
    onBudget: false, sortOrder: 6, createdAt: 123 }).run();
  const patch = await app.request("/api/v1/accounts/a1", {
    method: "PATCH", headers: { "content-type": "application/json" }, body: '{"id":"hijacked"}',
  });
  expect(patch.status).toBe(400);
  const replay = await app.request("/api/v1/accounts", {
    method: "POST", headers: { "content-type": "application/json" }, body: '{"id":"a1","name":"Wallet"}',
  });
  expect(replay.status).toBe(409);
  expect(await replay.json()).toMatchObject({ code: "account_exists", accountId: "a1" });
  expect(db.select().from(schema.accounts).where(eq(schema.accounts.id, "a1")).get()).toMatchObject({
    name: "Cash", kind: "cash", openingBalanceCents: 500, onBudget: false, sortOrder: 6, createdAt: 123,
  });
  expect(db.select().from(schema.accounts).where(eq(schema.accounts.id, "hijacked")).get()).toBeUndefined();
});

async function send(app: ReturnType<typeof makeApp>["app"], method: string, path: string, body: unknown) {
  return app.request(path, {
    method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
}

test("account owner and billing days round-trip through POST, PATCH and GET", async () => {
  const { app } = makeApp();
  const created = await send(app, "POST", "/api/v1/accounts", {
    id: "card", name: "Card", kind: "credit_card", ownerUserId: "owner-b",
    statementDay: 31, paymentDueDay: 18,
  });
  expect(created.status).toBe(201);
  expect(await created.json()).toMatchObject({ account: {
    ownerUserId: "owner-b", statementDay: 31, paymentDueDay: 18,
  } });

  const plain = await send(app, "POST", "/api/v1/accounts", { id: "cash", name: "Cash", kind: "cash" });
  expect(await plain.json()).toMatchObject({ account: {
    ownerUserId: null, statementDay: null, paymentDueDay: null,
  } });

  // A sparse PATCH changes only the named field and can return the card to shared.
  const shared = await send(app, "PATCH", "/api/v1/accounts/card", { ownerUserId: null });
  expect(shared.status).toBe(200);
  expect(await shared.json()).toMatchObject({ account: {
    ownerUserId: null, statementDay: 31, paymentDueDay: 18,
  } });

  const listed = await app.request("/api/v1/accounts");
  const body = await listed.json() as { accounts: Array<{ id: string; statementDay: number | null }> };
  expect(body.accounts.find((row) => row.id === "card")?.statementDay).toBe(31);
});

test("an owner that is not a user is a 400 and writes nothing", async () => {
  const { app, db } = makeApp();
  const created = await send(app, "POST", "/api/v1/accounts", {
    id: "a1", name: "Savings", kind: "savings", ownerUserId: "someone-else",
  });
  expect(created.status).toBe(400);
  expect(db.select().from(schema.accounts).all()).toHaveLength(0);

  await send(app, "POST", "/api/v1/accounts", { id: "a1", name: "Savings", kind: "savings" });
  const patched = await send(app, "PATCH", "/api/v1/accounts/a1", { ownerUserId: "someone-else" });
  expect(patched.status).toBe(400);
  expect(db.select().from(schema.accounts).where(eq(schema.accounts.id, "a1")).get()?.ownerUserId).toBeNull();
});

test("billing days outside 1..31 are a 400 and only a credit card may carry them", async () => {
  const { app, db } = makeApp();
  for (const statementDay of [0, 32, 1.5]) {
    const res = await send(app, "POST", "/api/v1/accounts", {
      name: "Card", kind: "credit_card", statementDay,
    });
    expect(res.status).toBe(400);
  }
  const checking = await send(app, "POST", "/api/v1/accounts", {
    id: "chk", name: "Checking", kind: "checking", paymentDueDay: 5,
  });
  expect(checking.status).toBe(422);
  expect(await checking.json()).toMatchObject({ code: "projection_invalid" });

  await send(app, "POST", "/api/v1/accounts", {
    id: "card", name: "Card", kind: "credit_card", statementDay: 12,
  });
  // Changing the kind away from a card while it still bills on a cycle is refused.
  const rekind = await send(app, "PATCH", "/api/v1/accounts/card", { kind: "checking" });
  expect(rekind.status).toBe(422);
  const cleared = await send(app, "PATCH", "/api/v1/accounts/card", { kind: "checking", statementDay: null });
  expect(cleared.status).toBe(200);
  expect(db.select().from(schema.accounts).where(eq(schema.accounts.id, "card")).get()?.kind).toBe("checking");
});
