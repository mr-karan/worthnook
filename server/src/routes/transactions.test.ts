import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { z } from "zod";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { validateProjectedState } from "../db/integrity.ts";
import { memoryDatabase } from "../db/test_database.ts";

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0))
    rmSync(d, { recursive: true, force: true });
});

function makeApp() {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  const dataDir = mkdtempSync(join(tmpdir(), "worthnook-txns-"));
  tmpDirs.push(dataDir);
  const config = {
    dataDir,
    ai: { enabled: false },
    rateLimit: { aiPerMinute: 0 },
  } as unknown as AppConfig;
  return { app: createApp({ db, config }), db };
}

const at = 1_700_000_000_000;

function addAccount(
  db: Db,
  id: string,
  openingBalanceCents = 0,
  archived = false,
) {
  db.insert(schema.accounts)
    .values({
      id,
      name: id,
      openingBalanceCents,
      archived,
      createdAt: at,
    })
    .run();
}

function addTxn(
  db: Db,
  id: string,
  accountId: string,
  amountCents: number,
  date: string,
) {
  db.insert(schema.transactions)
    .values({
      id,
      accountId,
      amountCents,
      date,
      createdAt: at,
      updatedAt: at,
    })
    .run();
}

let ruleSeq = 0;
function addRule(
  db: Db,
  o: {
    conditions: Array<{ field: string; op: string; value?: unknown }>;
    actions: Array<{ type: string; value?: unknown }>;
  },
) {
  db.insert(schema.rules)
    .values({
      id: `rule-${ruleSeq++}`,
      name: `rule-${ruleSeq}`,
      enabled: true,
      stage: "main",
      priority: 100,
      triggerType: "user",
      triggerPayload: JSON.stringify({
        match: "all",
        conditions: o.conditions,
      }),
      actionPayload: JSON.stringify({ actions: o.actions }),
      createdAt: at,
      updatedAt: at,
    })
    .run();
}

async function postTxn(app: ReturnType<typeof makeApp>["app"], body: unknown): Promise<Response> {
  return app.request("/api/v1/transactions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function patchTxn(
  app: ReturnType<typeof makeApp>["app"],
  id: string,
  body: unknown,
) {
  return app.request(`/api/v1/transactions/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function deleteTxn(app: ReturnType<typeof makeApp>["app"], id: string) {
  return app.request(`/api/v1/transactions/${id}`, { method: "DELETE" });
}

test("transaction occurrence timestamps round-trip and order same-day rows", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");

  for (const [id, occurredAt] of [
    ["unknown-time", null],
    ["morning", 1_785_283_200_000],
    ["evening", 1_785_326_400_000],
  ] as const) {
    const response = await postTxn(app, {
      id,
      accountId: "a1",
      amountCents: -100,
      date: "2026-07-29",
      occurredAt,
    });
    expect(response.status).toBe(201);
  }

  const response = await app.request(
    "/api/v1/transactions/search?startDate=2026-07-29&endDate=2026-07-29",
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    transactions: Array<{ id: string; occurredAt: number | null }>;
  };
  expect(body.transactions.map((row) => row.id)).toEqual([
    "evening",
    "morning",
    "unknown-time",
  ]);
  expect(body.transactions[0]?.occurredAt).toBe(1_785_326_400_000);
});

function rowById(db: Db, id: string) {
  return db
    .select()
    .from(schema.transactions)
    .where(eq(schema.transactions.id, id))
    .get();
}

test("editing a payee name changes that row only", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  for (const id of ["dyson", "other"]) {
    db.insert(schema.transactions)
      .values({
        id,
        accountId: "a1",
        payeeName: "Payu Retail",
        amountCents: -100,
        date: "2026-07-21",
        createdAt: at,
        updatedAt: at,
      })
      .run();
  }

  const renamed = await patchTxn(app, "dyson", { payeeName: "Dyson V15" });
  expect(renamed.status).toBe(200);
  expect(rowById(db, "dyson")?.payeeName).toBe("Dyson V15");
  expect(rowById(db, "other")?.payeeName).toBe("Payu Retail");

  expect((await patchTxn(app, "other", { payeeName: null })).status).toBe(200);
  expect(rowById(db, "other")?.payeeName).toBeNull();
  // The payee entity is gone; a stale client that still sends payeeId is told so.
  expect((await patchTxn(app, "dyson", { payeeId: null, payeeName: "X" })).status).toBe(400);
  expect(rowById(db, "dyson")?.payeeName).toBe("Dyson V15");
});

test("PATCH has no POST defaults that rewrite untouched fields", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  db.insert(schema.transactions)
    .values({
      id: "t1",
      accountId: "a1",
      amountCents: -100,
      date: "2026-07-21",
      notes: null,
      cleared: true,
      origin: "sms",
      createdAt: at,
      updatedAt: at,
    })
    .run();

  expect((await patchTxn(app, "t1", { notes: "probe" })).status).toBe(200);
  expect(rowById(db, "t1")).toMatchObject({
    notes: "probe",
    cleared: true,
    origin: "sms",
  });
});

function transferLegs(db: Db, groupId: string) {
  return db
    .select()
    .from(schema.transactions)
    .where(eq(schema.transactions.transferGroupId, groupId))
    .all();
}

test("transfer create: yields two mirrored legs, shared group, categories nulled", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  addAccount(db, "a2");

  const res = await postTxn(app, {
    accountId: "a1",
    transferAccountId: "a2",
    amountCents: -500_00,
    date: "2026-03-01",
    notes: "rent move",
    categoryId: "cat_should_be_nulled",
  });
  expect(res.status).toBe(201);
  const primary = (
    (await res.json()) as {
      transaction: { id: string; transferGroupId: string };
    }
  ).transaction;

  const legs = transferLegs(db, primary.transferGroupId);
  expect(legs).toHaveLength(2);

  const a1Leg = legs.find((l) => l.accountId === "a1")!;
  const a2Leg = legs.find((l) => l.accountId === "a2")!;
  expect(a1Leg).toBeDefined();
  expect(a2Leg).toBeDefined();

  expect(a1Leg.amountCents).toBe(-500_00);
  expect(a2Leg.amountCents).toBe(500_00);
  expect(a1Leg.amountCents + a2Leg.amountCents).toBe(0);

  expect(a1Leg.transferGroupId).toBe(a2Leg.transferGroupId);
  expect(a1Leg.transferAccountId).toBe("a2");
  expect(a2Leg.transferAccountId).toBe("a1");

  expect(a1Leg.categoryId).toBeNull();
  expect(a2Leg.categoryId).toBeNull();
  expect(a2Leg.date).toBe("2026-03-01");
  expect(a2Leg.notes).toBe("rent move");
});

test("transfer create rejects same source and target account", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  const res = await postTxn(app, {
    accountId: "a1",
    transferAccountId: "a1",
    amountCents: -100_00,
    date: "2026-03-01",
  });
  expect(res.status).toBe(400);
});

test("transfer edit: amount/date/notes propagate to sibling, no recursion", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  addAccount(db, "a2");
  const primary = (
    (await (
      await postTxn(app, {
        accountId: "a1",
        transferAccountId: "a2",
        amountCents: -500_00,
        date: "2026-03-01",
        notes: "orig",
      })
    ).json()) as { transaction: { id: string; transferGroupId: string } }
  ).transaction;

  const legs = transferLegs(db, primary.transferGroupId);
  const primaryLeg = legs.find((l) => l.id === primary.id)!;
  const siblingId = legs.find((l) => l.id !== primary.id)!.id;

  const res = await patchTxn(app, primaryLeg.id, {
    amountCents: -750_00,
    date: "2026-03-05",
    notes: "updated",
    categoryId: "cat_should_be_nulled",
  });
  expect(res.status).toBe(200);

  const primaryAfter = rowById(db, primaryLeg.id)!;
  const siblingAfter = rowById(db, siblingId)!;

  expect(primaryAfter.amountCents).toBe(-750_00);
  expect(primaryAfter.categoryId).toBeNull();
  expect(primaryAfter.date).toBe("2026-03-05");
  expect(primaryAfter.notes).toBe("updated");

  expect(siblingAfter.amountCents).toBe(750_00);
  expect(siblingAfter.categoryId).toBeNull();
  expect(siblingAfter.date).toBe("2026-03-05");
  expect(siblingAfter.notes).toBe("updated");
  expect(primaryAfter.amountCents + siblingAfter.amountCents).toBe(0);

  const res2 = await patchTxn(app, siblingId, { amountCents: 200_00 });
  expect(res2.status).toBe(200);
  expect(rowById(db, siblingId)!.amountCents).toBe(200_00);
  expect(rowById(db, primaryLeg.id)!.amountCents).toBe(-200_00);
});

test("transfer delete: removing either leg removes both", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  addAccount(db, "a2");
  const primary = (
    (await (
      await postTxn(app, {
        accountId: "a1",
        transferAccountId: "a2",
        amountCents: -500_00,
        date: "2026-03-01",
      })
    ).json()) as { transaction: { id: string; transferGroupId: string } }
  ).transaction;
  const legs = transferLegs(db, primary.transferGroupId);
  const siblingId = legs.find((l) => l.id !== primary.id)!.id;

  const res = await deleteTxn(app, siblingId);
  expect(res.status).toBe(200);

  expect(rowById(db, primary.id)).toBeUndefined();
  expect(rowById(db, siblingId)).toBeUndefined();
});

test("FIX 2: a reconciled transfer sibling blocks PATCH/DELETE of the unlocked leg", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  addAccount(db, "a2");
  const primary = (
    (await (
      await postTxn(app, {
        accountId: "a1",
        transferAccountId: "a2",
        amountCents: -500_00,
        date: "2026-03-01",
      })
    ).json()) as { transaction: { id: string; transferGroupId: string } }
  ).transaction;
  const legs = transferLegs(db, primary.transferGroupId);
  const aLeg = legs.find((l) => l.id === primary.id)!;
  const bLeg = legs.find((l) => l.id !== primary.id)!;

  db.update(schema.transactions)
    .set({ reconciled: true, cleared: true })
    .where(eq(schema.transactions.id, bLeg.id))
    .run();

  const res = await patchTxn(app, aLeg.id, { amountCents: -600_00 });
  expect(res.status).toBe(409);
  expect(rowById(db, aLeg.id)!.amountCents).toBe(-500_00);

  const resF = await patchTxn(app, aLeg.id, {
    amountCents: -600_00,
    force: true,
  });
  expect(resF.status).toBe(200);
  expect(rowById(db, aLeg.id)!.amountCents).toBe(-600_00);

  const del = await deleteTxn(app, aLeg.id);
  expect(del.status).toBe(409);
  expect(rowById(db, aLeg.id)).toBeDefined();

  const delF = await app.request(`/api/v1/transactions/${aLeg.id}?force=true`, {
    method: "DELETE",
  });
  expect(delF.status).toBe(200);
  expect(rowById(db, aLeg.id)).toBeUndefined();
  expect(rowById(db, bLeg.id)).toBeUndefined();
});

test("the annotation unlock does not reach transfer siblings: a notes-only PATCH on a leg with a reconciled sibling is still 409", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  addAccount(db, "a2");
  const primary = (
    (await (
      await postTxn(app, {
        accountId: "a1",
        transferAccountId: "a2",
        amountCents: -500_00,
        date: "2026-03-01",
        notes: "original",
      })
    ).json()) as { transaction: { id: string; transferGroupId: string } }
  ).transaction;
  const siblingId = transferLegs(db, primary.transferGroupId).find(
    (l) => l.id !== primary.id,
  )!.id;
  db.update(schema.transactions)
    .set({ reconciled: true, cleared: true })
    .where(eq(schema.transactions.id, siblingId))
    .run();

  // An annotation edit mirrors to the sibling (propagateEdit), so the sibling lock must keep blocking it.
  const res = await patchTxn(app, primary.id, { notes: "trip note" });
  expect(res.status).toBe(409);
  expect(rowById(db, primary.id)!.notes).toBe("original");
  expect(rowById(db, siblingId)!.notes).toBe("original");
});

test("FIX 9: PATCH cannot move a transfer leg to another account", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  addAccount(db, "a2");
  addAccount(db, "a3");
  const primary = (
    (await (
      await postTxn(app, {
        accountId: "a1",
        transferAccountId: "a2",
        amountCents: -500_00,
        date: "2026-03-01",
      })
    ).json()) as { transaction: { id: string; transferGroupId: string } }
  ).transaction;

  const res = await patchTxn(app, primary.id, {
    accountId: "a3",
    notes: "moved?",
  });
  expect(res.status).toBe(409);
  expect(((await res.json()) as { error: string }).error).toContain("accountId cannot change");

  const row = rowById(db, primary.id)!;
  expect(row.accountId).toBe("a1");
  expect(row.notes).toBeNull();
  expect(row.transferAccountId).toBe("a2");

  // A client that resends the stored account with its edit still saves.
  expect((await patchTxn(app, primary.id, { accountId: "a1", notes: "kept" })).status).toBe(200);
  expect(rowById(db, primary.id)!.notes).toBe("kept");

  const sibling = transferLegs(db, primary.transferGroupId).find(
    (l) => l.id !== primary.id,
  )!;
  expect(sibling.transferAccountId).toBe("a1");
  expect(sibling.accountId).toBe("a2");
});

test("FIX 8: transfer to a nonexistent target account is 400 (nothing written)", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  const res = await postTxn(app, {
    accountId: "a1",
    transferAccountId: "ghost",
    amountCents: -100_00,
    date: "2026-03-01",
  });
  expect(res.status).toBe(400);
  expect(db.select().from(schema.transactions).all()).toHaveLength(0);
});

test("FIX 8: transfer from a nonexistent primary account is 400", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a2");
  const res = await postTxn(app, {
    accountId: "ghost",
    transferAccountId: "a2",
    amountCents: -100_00,
    date: "2026-03-01",
  });
  expect(res.status).toBe(400);
  expect(db.select().from(schema.transactions).all()).toHaveLength(0);
});

test("POST onto a stored id is 409 transaction_exists and leaves the row; force is not a create flag", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  addTxn(db, "t1", "a1", -100_00, "2026-04-01");
  db.update(schema.transactions)
    .set({ reconciled: true, cleared: true })
    .where(eq(schema.transactions.id, "t1"))
    .run();
  const before = rowById(db, "t1");
  const res = await postTxn(app, { id: "t1", accountId: "a1", amountCents: -200_00, date: "2026-04-01" });
  expect(res.status).toBe(409);
  expect(await res.json()).toMatchObject({ code: "transaction_exists", transactionId: "t1" });
  const forced = await postTxn(app, { id: "t1", accountId: "a1", amountCents: -200_00, date: "2026-04-01", cleared: true, force: true });
  expect(forced.status).toBe(400);
  expect(await forced.json()).toMatchObject({ code: "validation_failed" });
  expect(rowById(db, "t1")).toEqual(before);
});

test("an advisory parser hint loses to an account rule, and fills only when no rule matches", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  db.insert(schema.categoryGroups).values({ id: "g1", name: "Everyday" }).run();
  db.insert(schema.categories).values([
    { id: "food", name: "Food", groupId: "g1" },
    { id: "shopping", name: "Shopping", groupId: "g1" },
  ]).run();
  addRule(db, {
    conditions: [{ field: "payee", op: "contains", value: "Acme" }, { field: "account", op: "is", value: "a1" }],
    actions: [{ type: "set_category", value: "food" }],
  });
  const base = { accountId: "a1", amountCents: -25000, date: "2026-09-15", categoryHintId: "shopping" };
  const ruled = await postTxn(app, { ...base, payeeName: "Acme" });
  expect(ruled.status).toBe(201);
  expect(db.select().from(schema.transactions).where(eq(schema.transactions.payeeName, "Acme")).get()?.categoryId).toBe("food");
  const hinted = await postTxn(app, { ...base, payeeName: "Unknown Store" });
  expect(hinted.status).toBe(201);
  expect(db.select().from(schema.transactions).where(eq(schema.transactions.payeeName, "Unknown Store")).get()?.categoryId).toBe("shopping");
});

test("replaying a client-id create is a 409 naming the stored row, which the retry reads back", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  db.insert(schema.categoryGroups).values({ id: "g1", name: "Everyday" }).run();
  db.insert(schema.categories).values({ id: "cat-groc", name: "Groceries", groupId: "g1" }).run();
  addRule(db, {
    conditions: [{ field: "payee", op: "contains", value: "blink" }],
    actions: [{ type: "set_category", value: "cat-groc" }],
  });
  const body = { id: "retry-id", accountId: "a1", amountCents: -500, date: "2026-07-01", payeeName: "Blinkit" };
  const first = await postTxn(app, body);
  expect(first.status).toBe(201);
  const before = rowById(db, "retry-id")!;
  expect(before.categoryId).toBe("cat-groc");
  for (const replay of [body, { ...body, notes: "Corrected" }]) {
    const retry = await postTxn(app, replay);
    expect(retry.status).toBe(409);
    const conflict = await retry.json() as { code: string; transactionId: string };
    expect(conflict).toMatchObject({ code: "transaction_exists", transactionId: "retry-id" });
    const stored = await app.request(`/api/v1/transactions/${conflict.transactionId}`);
    expect(await stored.json()).toMatchObject({ transaction: { id: "retry-id", categoryId: "cat-groc", notes: null } });
  }
  expect(rowById(db, "retry-id")).toEqual(before);
});

test("#74: a user-supplied category is NOT overwritten by a rule", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  db.insert(schema.categoryGroups)
    .values({ id: "g1", name: "Everyday", sortOrder: 0 })
    .run();
  db.insert(schema.categories)
    .values({ id: "cat-food", name: "Food", groupId: "g1" })
    .run();
  db.insert(schema.categories)
    .values({ id: "cat-groc", name: "Groceries", groupId: "g1" })
    .run();
  // The rule would force Groceries, but the user explicitly chose Food.
  addRule(db, {
    conditions: [{ field: "payee", op: "contains", value: "blink" }],
    actions: [{ type: "set_category", value: "cat-groc" }],
  });

  const res = await postTxn(app, {
    accountId: "a1",
    amountCents: -500_00,
    date: "2026-07-01",
    payeeName: "Blinkit",
    categoryId: "cat-food",
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as {
    transaction: { categoryId: string | null };
  };
  expect(body.transaction.categoryId).toBe("cat-food");
});

test("transaction tags use canonical stored memberships and decorate list/detail payloads", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  for (const id of ["tag-first", "tag-second"]) {
    const response = await postTxn(app, {
      id,
      accountId: "a1",
      amountCents: -500,
      date: "2026-08-10",
      payeeName: id,
    });
    expect(response.status).toBe(201);
  }
  const create = await app.request("/api/v1/tags", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "To be expensed", color: 0x1d4ed8 }),
  });
  expect(create.status).toBe(201);
  const tag = (await create.json()) as { tag: { id: string; name: string; color: number | null } };

  for (const id of ["tag-first", "tag-second"]) {
    const response = await app.request(`/api/v1/transactions/${id}/tags`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tagIds: [tag.tag.id] }),
    });
    expect(response.status).toBe(200);
    expect((await response.json()) as { transaction: { tags: Array<{ name: string }> } }).toMatchObject({
      transaction: { tags: [{ name: "To be expensed" }] },
    });
  }

  expect(db.select().from(schema.transactionTags).all().sort((x, y) => x.transactionId.localeCompare(y.transactionId))).toEqual([
    { transactionId: "tag-first", tagId: tag.tag.id },
    { transactionId: "tag-second", tagId: tag.tag.id },
  ]);
  expect(() => validateProjectedState(db)).not.toThrow();

  const firstPage = await app.request(`/api/v1/transactions/search?startDate=2026-08-10&endDate=2026-08-10&tagId=${encodeURIComponent(tag.tag.id)}&limit=1`);
  expect(firstPage.status).toBe(200);
  const first = (await firstPage.json()) as { transactions: Array<{ id: string; tags: Array<{ id: string; color: number | null }> }>; nextCursor: string | null };
  expect(first.transactions).toHaveLength(1);
  expect(first.transactions[0]?.tags).toEqual([{ id: tag.tag.id, name: "To be expensed", color: 0x1d4ed8 }]);
  expect(first.nextCursor).not.toBeNull();
  const secondPage = await app.request(`/api/v1/transactions/search?startDate=2026-08-10&endDate=2026-08-10&tagId=${encodeURIComponent(tag.tag.id)}&limit=1&cursor=${encodeURIComponent(first.nextCursor!)}`);
  const second = (await secondPage.json()) as { transactions: Array<{ id: string }> };
  expect(second.transactions).toHaveLength(1);
  expect(second.transactions[0]?.id).not.toBe(first.transactions[0]?.id);

  const remove = await app.request("/api/v1/transactions/tag-first/tags", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ tagIds: [] }),
  });
  expect(remove.status).toBe(200);
  expect((await remove.json()) as { transaction: { tags: unknown[] } }).toMatchObject({ transaction: { tags: [] } });
  expect(db.select().from(schema.transactionTags).where(eq(schema.transactionTags.transactionId, "tag-first")).all()).toEqual([]);
});

test("a tag name is one tag ignoring case", async () => {
  const { app } = makeApp();
  const post = (name: string) => app.request("/api/v1/tags", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }),
  });
  const created = await post("Claimed");
  expect(created.status).toBe(201);
  const { tag } = (await created.json()) as { tag: { id: string } };
  const again = await post("claimed");
  expect(again.status).toBe(200);
  expect(((await again.json()) as { tag: { id: string; name: string } }).tag).toMatchObject({ id: tag.id, name: "Claimed" });
  expect((await (await app.request("/api/v1/tags")).json()) as { tags: Array<{ id: string }> }).toMatchObject({ tags: [{ id: tag.id }] });
  expect((await app.request("/api/v1/tags?includeArchived=true")).status).toBe(400);
});

test("a CRED debit with no category books as a transfer to the only card; an explicit category is respected", async () => {
  const { app, db } = makeApp();
  addAccount(db, "hdfc");
  db.insert(schema.accounts)
    .values({ id: "magnus", name: "Axis Magnus", kind: "credit_card", createdAt: at })
    .run();
  db.insert(schema.categoryGroups).values({ id: "g-cc", name: "Living" }).run();
  db.insert(schema.categories).values({ id: "rent", groupId: "g-cc", name: "Rent" }).run();

  const auto = await postTxn(app, {
    accountId: "hdfc",
    amountCents: -5000000,
    date: "2026-08-06",
    payeeName: "UPI/DR/558128851055/CRED Clu/UTIB/cred.cl/payment",
  });
  expect(auto.status).toBe(201);
  const { transaction } = (await auto.json()) as { transaction: { id: string; transferGroupId: string | null; transferAccountId: string | null; categoryId: string | null } };
  expect(transaction.transferAccountId).toBe("magnus");
  expect(transaction.transferGroupId).not.toBeNull();
  expect(transaction.categoryId).toBeNull();
  const mirror = db
    .select()
    .from(schema.transactions)
    .where(eq(schema.transactions.accountId, "magnus"))
    .all();
  expect(mirror).toHaveLength(1);
  expect(mirror[0]).toMatchObject({ amountCents: 5000000, transferGroupId: transaction.transferGroupId, origin: "transfer", cleared: false });

  // CRED also pays rent: a caller who categorised the row has said so.
  const explicit = await postTxn(app, {
    accountId: "hdfc",
    amountCents: -2900000,
    date: "2026-08-07",
    payeeName: "UPI/MOB/516339390636/payment on CRED",
    categoryId: "rent",
  });
  expect(explicit.status).toBe(201);
  const rent = ((await explicit.json()) as { transaction: { transferGroupId: string | null; categoryId: string | null } }).transaction;
  expect(rent.transferGroupId).toBeNull();
  expect(rent.categoryId).toBe("rent");
});

function addCategory(db: Db, id: string) {
  const gid = `grp-${id}`;
  db.insert(schema.categoryGroups)
    .values({ id: gid, name: gid, isIncome: false, sortOrder: 0 })
    .run();
  db.insert(schema.categories)
    .values({ id, name: id, groupId: gid, hidden: false, sortOrder: 0 })
    .run();
}

function addLearnedRule(db: Db, id: string, payee: string, categoryId: string) {
  db.insert(schema.rules)
    .values({
      id,
      name: `Learned: ${payee}`,
      enabled: true,
      stage: "main",
      priority: 100,
      triggerType: "learned",
      triggerPayload: JSON.stringify({
        match: "all",
        conditions: [{ field: "payee", op: "is", value: payee.toLowerCase() }],
      }),
      actionPayload: JSON.stringify({ actions: [{ type: "set_category", value: categoryId }] }),
      createdAt: at,
      updatedAt: at,
    })
    .run();
}

test("PATCH {categoryId, relearn:true} corrects AND repoints the learned rule", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  addCategory(db, "cat-groc");
  addCategory(db, "cat-other");
  addLearnedRule(db, "rule-learned", "Blinkit", "cat-groc");

  await postTxn(app, {
    id: "t1",
    accountId: "a1",
    payeeName: "Blinkit",
    amountCents: -100,
    date: "2026-09-01",
  });

  const res = await patchTxn(app, "t1", { categoryId: "cat-other", relearn: true });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { transaction: { categoryId: string } };
  expect(body.transaction.categoryId).toBe("cat-other");

  const rule = db
    .select()
    .from(schema.rules)
    .where(eq(schema.rules.id, "rule-learned"))
    .get();
  expect(rule?.actionPayload).toContain("cat-other");
});

test("PATCH {relearn:true} never rewrites the user's own rule", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  addCategory(db, "cat-groc");
  addCategory(db, "cat-other");
  addRule(db, {
    conditions: [{ field: "payee", op: "contains", value: "blink" }],
    actions: [{ type: "set_category", value: "cat-groc" }],
  });
  const userRuleId = db.select().from(schema.rules).all()[0]!.id;

  await postTxn(app, {
    id: "t1",
    accountId: "a1",
    payeeName: "Blinkit",
    amountCents: -100,
    date: "2026-09-01",
  });

  const res = await patchTxn(app, "t1", { categoryId: "cat-other", relearn: true });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { transaction: { categoryId: string } };
  expect(body.transaction.categoryId).toBe("cat-other");

  // relearn only writes a triggerType='learned' row, so the user's own rule is never rewritten.
  const rule = db
    .select()
    .from(schema.rules)
    .where(eq(schema.rules.id, userRuleId))
    .get();
  expect(rule?.actionPayload).toContain("cat-groc");
  expect(rule?.actionPayload).not.toContain("cat-other");
  const learned = db
    .select()
    .from(schema.rules)
    .where(eq(schema.rules.triggerType, "learned"))
    .all();
  expect(learned).toHaveLength(1);
  expect(learned[0]!.actionPayload).toContain("cat-other");
});

test("PATCH {relearn:true} is one command: a failed relearn rolls the category change back", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  addCategory(db, "cat-groc");
  addCategory(db, "cat-other");
  await postTxn(app, { id: "t1", accountId: "a1", payeeName: "Blinkit", categoryId: "cat-groc", amountCents: -100, date: "2026-09-01" });
  const before = rowById(db, "t1");
  // Any write to the rules table fails, so the relearn half of the command throws.
  db.run(sql.raw("CREATE TRIGGER refuse_rule_insert BEFORE INSERT ON rules BEGIN SELECT RAISE(ABORT, 'rules are read-only'); END"));
  db.run(sql.raw("CREATE TRIGGER refuse_rule_update BEFORE UPDATE ON rules BEGIN SELECT RAISE(ABORT, 'rules are read-only'); END"));
  const res = await patchTxn(app, "t1", { categoryId: "cat-other", relearn: true });
  expect(res.status).toBe(500);
  expect(rowById(db, "t1")).toEqual(before);
});

test("relearn needs a category this PATCH sets and cannot be combined with learn:false", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  addCategory(db, "cat-other");
  await postTxn(app, { id: "t1", accountId: "a1", payeeName: "Blinkit", amountCents: -100, date: "2026-09-01" });
  for (const body of [{ notes: "x", relearn: true }, { categoryId: null, relearn: true }, { categoryId: "cat-other", relearn: true, learn: false }]) {
    const res = await patchTxn(app, "t1", body);
    expect(res.status, JSON.stringify(body)).toBe(400);
  }
  expect(rowById(db, "t1")?.categoryId).toBeNull();
});

test("a PATCH carrying only a dropped column is a 400 naming it, not a silent 200", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  addTxn(db, "t1", "a1", -100_00, "2026-04-01");
  const before = rowById(db, "t1")!;

  const res = await patchTxn(app, "t1", { exchangeRate: 83.1 });
  expect(res.status).toBe(400);
  const body = (await res.json()) as { error: string; code: string };
  expect(body.code).toBe("validation_failed");
  expect(body.error).toContain("exchangeRate");
  // Nothing moved, including updatedAt.
  expect(rowById(db, "t1")).toEqual(before);
});

// A source identity is claimed once per account (idx_tx_origin_ref). The second claim is a 409 naming the row that holds the ref, so a retried write can read it instead of booking a second spend.
test("a second row claiming one source identity is 409 naming the row that holds it", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  addAccount(db, "a2");

  const first = await postTxn(app, {
    id: "t1",
    accountId: "a1",
    amountCents: -100_00,
    date: "2026-04-01",
    origin: "statement",
    originRef: "statement:v1:abc",
  });
  expect(first.status).toBe(201);

  const second = await postTxn(app, {
    id: "t2",
    accountId: "a1",
    amountCents: -100_00,
    date: "2026-04-01",
    origin: "statement",
    originRef: "statement:v1:abc",
  });
  expect(second.status).toBe(409);
  const body = (await second.json()) as { code: string; transactionId: string; originRef: string };
  expect(body.code).toBe("source_identity_conflict");
  expect(body.transactionId).toBe("t1");
  expect(body.originRef).toBe("statement:v1:abc");
  expect(rowById(db, "t2")).toBeUndefined();

  // The scope is the account: the same ref on another account is a real row.
  const elsewhere = await postTxn(app, {
    id: "t3",
    accountId: "a2",
    amountCents: -100_00,
    date: "2026-04-01",
    origin: "statement",
    originRef: "statement:v1:abc",
  });
  expect(elsewhere.status).toBe(201);
});

test("a PATCH source identity collision returns the holder and rolls back", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  addAccount(db, "a2");
  for (const [id, accountId] of [["moving", "a1"], ["holder", "a2"]]) {
    const response = await postTxn(app, { id, accountId, amountCents: -100, date: "2026-04-01", originRef: "same-ref" });
    expect(response.status).toBe(201);
  }
  const before = db.select().from(schema.transactions).all();
  const response = await app.request("/api/v1/transactions/moving", {
    method: "PATCH", headers: { "content-type": "application/json" },
    body: JSON.stringify({ accountId: "a2", notes: "must roll back" }),
  });
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ code: "source_identity_conflict", transactionId: "holder", accountId: "a2", originRef: "same-ref" });
  expect(db.select().from(schema.transactions).all()).toEqual(before);
  const unchangedIdentity = await app.request("/api/v1/transactions/moving", {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ accountId: "a1", notes: "same identity is valid" }),
  });
  expect(unchangedIdentity.status).toBe(200);
  expect(rowById(db, "moving")).toMatchObject({ accountId: "a1", notes: "same identity is valid" });
});

test("a stored id is a 409 naming it for rows and transfers, and createOnly is no longer a field", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  addAccount(db, "a2");
  const first = await postTxn(app, { id: "t1", accountId: "a1", amountCents: -100, date: "2026-09-01" });
  expect(first.status).toBe(201);
  for (const body of [
    { id: "t1", accountId: "a1", amountCents: -900, date: "2026-09-01" },
    { id: "t1", accountId: "a1", transferAccountId: "a2", amountCents: -900, date: "2026-09-01" },
  ]) {
    const res = await postTxn(app, body);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "transaction_exists", transactionId: "t1" });
  }
  expect(rowById(db, "t1")?.amountCents).toBe(-100);
  expect(db.select().from(schema.transactions).all()).toHaveLength(1);
  const stale = await postTxn(app, { id: "t2", accountId: "a1", amountCents: -900, date: "2026-09-01", createOnly: true });
  expect(stale.status).toBe(400);
  expect(await stale.json()).toMatchObject({ code: "validation_failed" });
});

test("transaction write query parameters reject unknown keys before writing", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  const headers = { "content-type": "application/json" };
  const payload = { accountId: "a1", amountCents: -100, date: "2026-09-01" };

  for (const [method, path, body] of [
    ["POST", "/api/v1/transactions?force=true&stale=1", payload],
    ["PATCH", "/api/v1/transactions/kept?stale=1", { notes: "must not save" }],
    ["DELETE", "/api/v1/transactions/kept?stale=1", undefined],
  ] as const) {
    const response = await app.request(path, {
      method,
      ...(body === undefined ? {} : { headers, body: JSON.stringify(body) }),
    });
    expect(response.status, `${method} ${path}`).toBe(400);
    expect(await response.json()).toMatchObject({ code: "validation_failed" });
  }
  expect(db.select().from(schema.transactions).all()).toEqual([]);
});

test("invalid calendar dates fail at the transaction write boundary", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  const created = await postTxn(app, { id: "bad-date", accountId: "a1", amountCents: -100, date: "2026-02-31" });
  expect(created.status).toBe(400);
  expect(await created.json()).toMatchObject({ code: "validation_failed", issues: [{ path: "date" }] });
  expect(rowById(db, "bad-date")).toBeUndefined();
});

test("If-Match protects transaction fields and tag membership with one revision", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  expect((await postTxn(app, { id: "revision-row", accountId: "a1", amountCents: -100, date: "2026-09-01" })).status).toBe(201);

  const read = await app.request("/api/v1/transactions/revision-row");
  expect(read.status).toBe(200);
  const first = z.object({ revision: z.string() }).parse(await read.json());
  expect(read.headers.get("etag")).toBe(`"${first.revision}"`);

  const weakOnly = await app.request("/api/v1/transactions/revision-row", {
    method: "PATCH", headers: { "content-type": "application/json", "if-match": `W/"${first.revision}"` },
    body: JSON.stringify({ notes: "weak edit" }),
  });
  expect(weakOnly.status).toBe(412);
  expect(await weakOnly.json()).toMatchObject({ code: "revision_conflict", currentRevision: first.revision });
  expect(rowById(db, "revision-row")?.notes).toBeNull();

  const edited = await app.request("/api/v1/transactions/revision-row", {
    method: "PATCH", headers: { "content-type": "application/json", "if-match": `W/"${first.revision}", "${first.revision}"` },
    body: JSON.stringify({ notes: "first edit" }),
  });
  expect(edited.status).toBe(200);
  const second = z.object({ revision: z.string() }).parse(await edited.json());
  expect(second.revision).not.toBe(first.revision);

  const stale = await app.request("/api/v1/transactions/revision-row", {
    method: "PATCH", headers: { "content-type": "application/json", "if-match": `"${first.revision}"` },
    body: JSON.stringify({ notes: "stale edit" }),
  });
  expect(stale.status).toBe(412);
  expect(await stale.json()).toMatchObject({ code: "revision_conflict", currentRevision: second.revision });
  expect(rowById(db, "revision-row")?.notes).toBe("first edit");

  db.insert(schema.tags).values({ id: "revision-tag", name: "Review" }).run();
  const tagged = await app.request("/api/v1/transactions/revision-row/tags", {
    method: "PUT", headers: { "content-type": "application/json", "if-match": `"${second.revision}"` },
    body: JSON.stringify({ tagIds: ["revision-tag"] }),
  });
  expect(tagged.status).toBe(200);
  const third = z.object({ revision: z.string() }).parse(await tagged.json());
  expect(third.revision).not.toBe(second.revision);

  const staleTags = await app.request("/api/v1/transactions/revision-row/tags", {
    method: "PUT", headers: { "content-type": "application/json", "if-match": `"${second.revision}"` },
    body: JSON.stringify({ tagIds: [] }),
  });
  expect(staleTags.status).toBe(412);
  expect(await staleTags.json()).toMatchObject({ code: "revision_conflict", currentRevision: third.revision });
  expect(db.select().from(schema.transactionTags).all()).toHaveLength(1);
});

test("search dates reject invalid calendar days and reversed ranges", async () => {
  const { app } = makeApp();
  for (const query of ["startDate=2026-02-30", "startDate=2026-09-02&endDate=2026-09-01"]) {
    const response = await app.request(`/api/v1/transactions/search?${query}`);
    expect(response.status).toBe(400);
  }
});

test("a transfer create carrying a claimed source identity is 409, not a half-written pair", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  addAccount(db, "a2");

  expect(
    (
      await postTxn(app, {
        id: "t1",
        accountId: "a1",
        amountCents: -100_00,
        date: "2026-04-01",
        origin: "statement",
        originRef: "statement:v1:dup",
      })
    ).status,
  ).toBe(201);

  const transfer = await postTxn(app, {
    id: "t2",
    accountId: "a1",
    transferAccountId: "a2",
    amountCents: -100_00,
    date: "2026-04-01",
    origin: "statement",
    originRef: "statement:v1:dup",
  });
  expect(transfer.status).toBe(409);
  expect(((await transfer.json()) as { code: string }).code).toBe("source_identity_conflict");
  expect(db.select().from(schema.transactions).all()).toHaveLength(1);
});

// An illegal projected state is the caller's shape, not a server fault, so it is a 422 the caller can correct.
test("a write that would commit an illegal projection is 422 naming the rule", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");

  const res = await postTxn(app, {
    id: "t1",
    accountId: "a1",
    categoryId: "no-such-category",
    amountCents: -100_00,
    date: "2026-04-01",
  });
  expect(res.status).toBe(422);
  const body = (await res.json()) as { error: string; code: string };
  expect(body.code).toBe("projection_invalid");
  expect(body.error).toContain("no-such-category");
  expect(db.select().from(schema.transactions).all()).toHaveLength(0);
});

test("a PATCH with learn:false sets the category without teaching a rule; the default still learns", async () => {
  const learnedRules = (db: Db) => db.select().from(schema.rules).where(eq(schema.rules.triggerType, "learned")).all();
  for (const learn of [false, undefined]) {
    const { app, db } = makeApp();
    addAccount(db, "a1");
    addCategory(db, "cat-groc");
    const ids = ["t1", "t2", "t3"];
    // Book first, so each create has no payee history to take a category from.
    for (const id of ids) await postTxn(app, { id, accountId: "a1", payeeName: "Blinkit", amountCents: -100, date: "2026-09-01" });
    for (const id of ids) {
      const res = await patchTxn(app, id, { categoryId: "cat-groc", ...(learn === undefined ? {} : { learn }) });
      expect(res.status).toBe(200);
      expect(rowById(db, id)?.categoryId).toBe("cat-groc");
    }
    expect(learnedRules(db), `learn=${learn}`).toHaveLength(learn === false ? 0 : 1);
  }
});

test("a category the server fills in from payee history teaches no rule", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1");
  addCategory(db, "cat-snacks");
  // History a person made earlier, written directly so it teaches nothing itself.
  for (const id of ["h1", "h2", "h3"]) {
    db.insert(schema.transactions).values({
      id, accountId: "a1", payeeName: "Chai Point", categoryId: "cat-snacks", amountCents: -80, date: "2026-08-01",
    }).run();
  }
  for (const id of ["n1", "n2", "n3"]) {
    const res = await postTxn(app, { id, accountId: "a1", payeeName: "Chai Point", amountCents: -90, date: "2026-09-01" });
    expect(res.status).toBe(201);
    expect(rowById(db, id)?.categoryId).toBe("cat-snacks");
  }
  expect(db.select().from(schema.rules).where(eq(schema.rules.triggerType, "learned")).all()).toHaveLength(0);
});

test("a date before 1900 or more than a year ahead is a 400 naming date, and books nothing", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-19T12:00:00Z"));
  try {
    const { app, db } = makeApp();
    addAccount(db, "a1");
    addTxn(db, "t1", "a1", -100_00, "2026-10-01");
    for (const [date, message] of [
      ["9999-12-31", "date: must be on or before 2027-10-21"],
      ["2027-10-22", "date: must be on or before 2027-10-21"],
      ["1899-12-31", "date: must be on or after 1900-01-01"],
    ] as const) {
      const created = await postTxn(app, { accountId: "a1", amountCents: -1_00, date });
      expect(created.status, date).toBe(400);
      const body = (await created.json()) as { code: string; error: string; issues: Array<{ path: string }> };
      expect(body).toMatchObject({ code: "validation_failed", error: `Invalid request: ${message}`, issues: [{ path: "date" }] });
      expect((await patchTxn(app, "t1", { date })).status, date).toBe(400);
    }
    expect(db.select().from(schema.transactions).all().map((row) => row.date)).toEqual(["2026-10-01"]);
    expect((await postTxn(app, { accountId: "a1", amountCents: -1_00, date: "1900-01-01" })).status).toBe(201);
    expect((await postTxn(app, { accountId: "a1", amountCents: -1_00, date: "2027-10-19" })).status).toBe(201);
  } finally {
    vi.useRealTimers();
  }
});
