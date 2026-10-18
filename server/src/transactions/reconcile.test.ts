import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { ProjectionValidationError } from "../db/integrity.ts";
import { patchTransaction } from "./mutations.ts";
import { computeClearedBalance } from "./reconcile.ts";
import { memoryDatabase } from "../db/test_database.ts";

/** An as-of date past every fixture row: the whole cleared ledger. */
const END_OF_LEDGER = "9999-12-31";

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeApp() {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  const dataDir = mkdtempSync(join(tmpdir(), "worthnook-recon-"));
  tmpDirs.push(dataDir);
  const config = {
    dataDir,
    ai: { enabled: false },
    rateLimit: { aiPerMinute: 0 },
  } as unknown as AppConfig;
  return { app: createApp({ db, config }), db };
}

const at = 1_700_000_000_000;

function addAccount(db: Db, id: string, openingBalanceCents = 0) {
  db.insert(schema.accounts)
    .values({ id, name: id, openingBalanceCents, createdAt: at })
    .run();
}

function addTxn(
  db: Db,
  opts: {
    id: string;
    accountId: string;
    amountCents: number;
    date?: string;
    cleared?: boolean;
    reconciled?: boolean;
    notes?: string | null;
  },
) {
  db.insert(schema.transactions)
    .values({
      id: opts.id,
      accountId: opts.accountId,
      amountCents: opts.amountCents,
      date: opts.date ?? "2026-02-01",
      cleared: opts.cleared ?? false,
      reconciled: opts.reconciled ?? false,
      notes: opts.notes ?? null,
      createdAt: at,
      updatedAt: at,
    })
    .run();
}

function rowById(db: Db, id: string) {
  return db
    .select()
    .from(schema.transactions)
    .where(eq(schema.transactions.id, id))
    .get();
}

function accountById(db: Db, id: string) {
  return db.select().from(schema.accounts).where(eq(schema.accounts.id, id)).get();
}

async function reconcile(app: ReturnType<typeof makeApp>["app"], id: string, body: unknown) {
  return app.request(`/api/v1/accounts/${id}/reconcile`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("cleared balance: opening + cleared only; uncleared rows excluded", () => {
  const { db } = makeApp();
  addAccount(db, "a1", 1000_00);
  addTxn(db, { id: "cleared", accountId: "a1", amountCents: -200_00, cleared: true });
  addTxn(db, { id: "uncleared", accountId: "a1", amountCents: -500_00, cleared: false });
  addTxn(db, { id: "other", accountId: "a1", amountCents: -100_00, cleared: true });

  expect(computeClearedBalance(db, "a1", END_OF_LEDGER)).toBe(700_00);
});

test("cleared balance: missing account contributes a 0 opening", () => {
  const { db } = makeApp();
  expect(computeClearedBalance(db, "nope", END_OF_LEDGER)).toBe(0);
});

test("cleared balance and reconciliation honor the as-of date", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1", 1_000_00);
  addTxn(db, {
    id: "statement-row",
    accountId: "a1",
    amountCents: -300_00,
    date: "2026-06-30",
    cleared: true,
  });
  addTxn(db, {
    id: "later-row",
    accountId: "a1",
    amountCents: -200_00,
    date: "2026-07-02",
    cleared: true,
  });

  expect(computeClearedBalance(db, "a1", "2026-06-30")).toBe(700_00);
  expect(computeClearedBalance(db, "a1", END_OF_LEDGER)).toBe(500_00);

  const res = await reconcile(app, "a1", {
    targetBalanceCents: 650_00,
    createAdjustment: true,
    asOf: "2026-06-30",
  });
  expect(res.status).toBe(200);
  const body = await res.json() as {
    clearedCents: number;
    diffCents: number;
    adjustmentId: string;
    reconciledCount: number;
  };
  expect(body.clearedCents).toBe(700_00);
  expect(body.diffCents).toBe(-50_00);
  expect(body.reconciledCount).toBe(1);
  expect(rowById(db, body.adjustmentId)!.date).toBe("2026-06-30");
  expect(rowById(db, "statement-row")!.reconciled).toBe(true);
  expect(rowById(db, "later-row")!.reconciled).toBe(false);
  expect(computeClearedBalance(db, "a1", "2026-06-30")).toBe(650_00);
  expect(computeClearedBalance(db, "a1", END_OF_LEDGER)).toBe(450_00);
});

test("diff==0: all cleared txns get reconciled=true, account stamped, no adjustment", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1", 0);
  addTxn(db, { id: "c1", accountId: "a1", amountCents: -300_00, cleared: true });
  addTxn(db, { id: "u1", accountId: "a1", amountCents: -900_00, cleared: false });

  const res = await reconcile(app, "a1", { targetBalanceCents: -300_00 });
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    clearedCents: number;
    diffCents: number;
    locked: boolean;
    adjustmentId: string | null;
    reconciledCount: number;
  };
  expect(body.clearedCents).toBe(-300_00);
  expect(body.diffCents).toBe(0);
  expect(body.locked).toBe(true);
  expect(body.adjustmentId).toBeNull();
  expect(body.reconciledCount).toBe(1);

  expect(rowById(db, "c1")!.reconciled).toBe(true);
  expect(rowById(db, "u1")!.reconciled).toBe(false);

  const acct = accountById(db, "a1")!;
  expect(acct.reconciledBalanceCents).toBe(-300_00);
  expect(acct.reconciledAt).not.toBeNull();
});

test("diff!=0 + createAdjustment: adjustment created (amount=diff), cleared+reconciled, cleared==target, all locked", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1", 0);
  addTxn(db, { id: "c1", accountId: "a1", amountCents: -300_00, cleared: true });

  const res = await reconcile(app, "a1", {
    targetBalanceCents: -500_00,
    createAdjustment: true,
    asOf: "2026-06-01",
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    clearedCents: number;
    diffCents: number;
    locked: boolean;
    adjustmentId: string | null;
    reconciledCount: number;
  };
  expect(body.clearedCents).toBe(-300_00);
  expect(body.diffCents).toBe(-200_00);
  expect(body.locked).toBe(true);
  expect(body.adjustmentId).not.toBeNull();
  expect(body.reconciledCount).toBe(1);

  const adj = rowById(db, body.adjustmentId!)!;
  expect(adj.amountCents).toBe(-200_00);
  expect(adj.cleared).toBe(true);
  expect(adj.reconciled).toBe(true);
  expect(adj.categoryId).toBeNull();
  expect(adj.payeeName).toBe("Reconciliation adjustment");
  expect(adj.notes).toBe("Reconciliation adjustment");
  expect(adj.origin).toBe("reconcile");
  expect(adj.date).toBe("2026-06-01");

  expect(computeClearedBalance(db, "a1", END_OF_LEDGER)).toBe(-500_00);
  expect(rowById(db, "c1")!.reconciled).toBe(true);
  expect(accountById(db, "a1")!.reconciledBalanceCents).toBe(-500_00);
});

test("diff!=0 without createAdjustment: nothing locked, correct diff returned", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1", 0);
  addTxn(db, { id: "c1", accountId: "a1", amountCents: -300_00, cleared: true });

  const res = await reconcile(app, "a1", { targetBalanceCents: -500_00 });
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    diffCents: number;
    locked: boolean;
    adjustmentId: string | null;
    reconciledCount: number;
  };
  expect(body.diffCents).toBe(-200_00);
  expect(body.locked).toBe(false);
  expect(body.adjustmentId).toBeNull();
  expect(body.reconciledCount).toBe(0);

  expect(rowById(db, "c1")!.reconciled).toBe(false);
  expect(accountById(db, "a1")!.reconciledBalanceCents).toBeNull();
  expect(db.select().from(schema.transactions).all()).toHaveLength(1);
});

test("adjustment sign: target > cleared → positive; target < cleared → negative", async () => {
  const { app, db } = makeApp();
  addAccount(db, "pos", 0);
  addTxn(db, { id: "pc", accountId: "pos", amountCents: -300_00, cleared: true });
  addAccount(db, "neg", 0);
  addTxn(db, { id: "nc", accountId: "neg", amountCents: -300_00, cleared: true });

  const posBody = (await (
    await reconcile(app, "pos", { targetBalanceCents: -100_00, createAdjustment: true })
  ).json()) as { adjustmentId: string };
  expect(rowById(db, posBody.adjustmentId)!.amountCents).toBe(200_00);

  const negBody = (await (
    await reconcile(app, "neg", { targetBalanceCents: -500_00, createAdjustment: true })
  ).json()) as { adjustmentId: string };
  expect(rowById(db, negBody.adjustmentId)!.amountCents).toBe(-200_00);
});

test("reconcile atomically updates every affected entity", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1", 0);
  addTxn(db, { id: "c1", accountId: "a1", amountCents: -300_00, cleared: true });
  addTxn(db, { id: "c2", accountId: "a1", amountCents: -50_00, cleared: true });

  const body = (await (
    await reconcile(app, "a1", { targetBalanceCents: -500_00, createAdjustment: true })
  ).json()) as { adjustmentId: string };

  // One command: all of it or none of it.
  expect(rowById(db, "c1")!.reconciled).toBe(true);
  expect(rowById(db, "c2")!.reconciled).toBe(true);
  expect(rowById(db, body.adjustmentId)!.reconciled).toBe(true);
  const account = db
    .select()
    .from(schema.accounts)
    .where(eq(schema.accounts.id, "a1"))
    .get();
  expect(account?.reconciledAt).not.toBeNull();
  expect(account?.reconciledBalanceCents).toBe(-500_00);
});

test("reconcile on a missing account is 404", async () => {
  const { app } = makeApp();
  expect((await reconcile(app, "missing", { targetBalanceCents: 0 })).status).toBe(404);
});

async function patchTxn(app: ReturnType<typeof makeApp>["app"], id: string, body: unknown, force = false) {
  return app.request(`/api/v1/transactions/${id}${force ? "?force=true" : ""}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("lock: PATCH a reconciled txn → 409; force=true → 200; DELETE → 409; force=true → 200", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1", 0);
  addTxn(db, { id: "r1", accountId: "a1", amountCents: -100_00, cleared: true, reconciled: true });
  addTxn(db, { id: "r2", accountId: "a1", amountCents: -100_00, cleared: true, reconciled: true });

  expect((await patchTxn(app, "r1", { amountCents: -150_00 })).status).toBe(409);
  expect(rowById(db, "r1")!.amountCents).toBe(-100_00);

  expect((await patchTxn(app, "r1", { amountCents: -150_00 }, true)).status).toBe(200);
  expect(rowById(db, "r1")!.amountCents).toBe(-150_00);

  const bodyForce = await app.request(`/api/v1/transactions/r1`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ amountCents: -175_00, force: true }),
  });
  expect(bodyForce.status).toBe(200);
  expect(rowById(db, "r1")!.amountCents).toBe(-175_00);

  expect((await app.request(`/api/v1/transactions/r2`, { method: "DELETE" })).status).toBe(409);
  expect(rowById(db, "r2")).toBeDefined();
  expect((await app.request(`/api/v1/transactions/r2?force=true`, { method: "DELETE" })).status).toBe(200);
  expect(rowById(db, "r2")).toBeUndefined();
});

test("lock: a non-reconciled txn PATCH/DELETE is unaffected (regression)", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1", 0);
  addTxn(db, { id: "n1", accountId: "a1", amountCents: -100_00, cleared: true, reconciled: false });
  expect((await patchTxn(app, "n1", { amountCents: -120_00 })).status).toBe(200);
  expect(rowById(db, "n1")!.amountCents).toBe(-120_00);
  expect((await app.request(`/api/v1/transactions/n1`, { method: "DELETE" })).status).toBe(200);
  expect(rowById(db, "n1")).toBeUndefined();
});

// Reconciliation protects what the bank told us, so the statement row can still carry tags and booking notes.

async function setTags(app: ReturnType<typeof makeApp>["app"], id: string, tagIds: string[]) {
  return app.request(`/api/v1/transactions/${id}/tags`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ tagIds }),
  });
}

/** Every stored ledger row, to prove a refused command wrote nothing at all. */
function ledgerSnapshot(db: Db) {
  return db.select().from(schema.transactions).all();
}

test("annotation lock: a reconciled row accepts notes and tags", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1", 0);
  addTxn(db, {
    id: "stmt",
    accountId: "a1",
    amountCents: -1_234_00,
    date: "2026-06-01",
    cleared: true,
    reconciled: true,
    notes: "Statement row",
  });
  db.insert(schema.tags)
    .values({ id: "tag-trip", name: "Langkawi Trip", createdAt: at })
    .run();

  const annotated = await patchTxn(app, "stmt", {
    notes: "Hotel booking ref ABC123",
    bookingReference: "ABC123",
  });
  expect(annotated.status).toBe(200);
  expect(rowById(db, "stmt")).toMatchObject({
    notes: "Hotel booking ref ABC123",
    bookingReference: "ABC123",
    accountId: "a1",
    amountCents: -1_234_00,
    date: "2026-06-01",
    cleared: true,
    reconciled: true,
  });

  expect((await setTags(app, "stmt", ["tag-trip"])).status).toBe(200);
  expect(
    db
      .select()
      .from(schema.transactionTags)
      .where(eq(schema.transactionTags.transactionId, "stmt"))
      .all(),
  ).toHaveLength(1);
});

test("annotation lock: a reconciled row still refuses each financial field, naming what it refused", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1", 0);
  addAccount(db, "a2", 0);
  addTxn(db, {
    id: "stmt",
    accountId: "a1",
    amountCents: -1_234_00,
    date: "2026-06-01",
    cleared: true,
    reconciled: true,
    notes: "Statement row",
  });
  const before = ledgerSnapshot(db);

  const cases: Array<[string, Record<string, unknown>]> = [
    ["amountCents", { amountCents: -1_500_00 }],
    ["date", { date: "2026-06-02" }],
    ["accountId", { accountId: "a2" }],
    ["cleared", { cleared: false }],
    ["occurredAt", { occurredAt: 1_760_000_000_000 }],
    // categoryId stays frozen deliberately: it moves budget envelopes and feeds rules and learning.
    ["categoryId", { categoryId: "cat-travel" }],
    ["payeeName", { payeeName: "Langkawi Hotel" }],
  ];
  for (const [field, body] of cases) {
    const res = await patchTxn(app, "stmt", body);
    expect(res.status, field).toBe(409);
    const { error } = (await res.json()) as { error: string };
    expect(error, field).toContain(`${field} cannot be changed`);
  }

  expect(rowById(db, "stmt")).toMatchObject({
    accountId: "a1",
    amountCents: -1_234_00,
    date: "2026-06-01",
    cleared: true,
    categoryId: null,
    payeeName: null,
    notes: "Statement row",
  });
  expect(ledgerSnapshot(db)).toEqual(before);

  expect((await patchTxn(app, "stmt", { amountCents: -1_500_00 }, true)).status).toBe(200);
  expect(rowById(db, "stmt")!.amountCents).toBe(-1_500_00);
});

test("annotation lock: a mixed notes+amount patch on a reconciled row fails whole, applying nothing", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1", 0);
  addTxn(db, {
    id: "stmt",
    accountId: "a1",
    amountCents: -1_234_00,
    date: "2026-06-01",
    cleared: true,
    reconciled: true,
    notes: "Statement row",
  });
  const before = ledgerSnapshot(db);

  const res = await patchTxn(app, "stmt", {
    notes: "PNR XY12AB",
    amountCents: -1_500_00,
    date: "2026-06-02",
  });
  expect(res.status).toBe(409);
  const { error } = (await res.json()) as { error: string };
  expect(error).toContain("amountCents, date cannot be changed");

  expect(rowById(db, "stmt")).toMatchObject({
    notes: "Statement row",
    amountCents: -1_234_00,
    date: "2026-06-01",
  });
  expect(ledgerSnapshot(db)).toEqual(before);
});

test("annotation lock: restating a reconciled row's own financial values is not a financial edit", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1", 0);
  addTxn(db, {
    id: "stmt",
    accountId: "a1",
    amountCents: -1_234_00,
    date: "2026-06-01",
    cleared: true,
    reconciled: true,
    notes: "Statement row",
  });

  const res = await patchTxn(app, "stmt", {
    accountId: "a1",
    amountCents: -1_234_00,
    date: "2026-06-01",
    cleared: true,
    notes: "Hotel booking ref ABC123",
  });
  expect(res.status).toBe(200);
  expect(rowById(db, "stmt")).toMatchObject({
    amountCents: -1_234_00,
    notes: "Hotel booking ref ABC123",
    reconciled: true,
  });
});

test("annotation lock: restating the payee name is not an edit, but a real rename is still refused", async () => {
  const { app, db } = makeApp();
  addAccount(db, "a1", 0);
  db.insert(schema.transactions)
    .values({
      id: "stmt",
      accountId: "a1",
      payeeName: "Langkawi Hotel",
      amountCents: -1_234_00,
      date: "2026-06-01",
      cleared: true,
      reconciled: true,
      notes: "Statement row",
      createdAt: at,
      updatedAt: at,
    })
    .run();

  // An unchanged payee name echoed back is not a financial edit.
  const echoed = await patchTxn(app, "stmt", {
    notes: "PNR XY12AB",
    payeeName: "Langkawi Hotel",
  });
  expect(echoed.status).toBe(200);
  expect(rowById(db, "stmt")).toMatchObject({
    notes: "PNR XY12AB",
    payeeName: "Langkawi Hotel",
  });

  const renamed = await patchTxn(app, "stmt", {
    notes: "PNR XY12AB",
    payeeName: "Langkawi Resort",
  });
  expect(renamed.status).toBe(409);
  expect(((await renamed.json()) as { error: string }).error).toContain(
    "payeeName cannot be changed",
  );
  expect(rowById(db, "stmt")?.payeeName).toBe("Langkawi Hotel");

  // An empty payee name is validation (400), not the lock (409).
  expect((await patchTxn(app, "stmt", { payeeName: "   " })).status).toBe(400);
});

test("annotation lock: a notes-only PATCH cannot silently null a reconciled transfer leg's category", () => {
  const { db } = makeApp();
  addAccount(db, "a1", 0);
  addAccount(db, "a2", 0);
  db.insert(schema.categoryGroups)
    .values({ id: "g1", name: "Everyday", sortOrder: 0 })
    .run();
  db.insert(schema.categories)
    .values({ id: "cat-invalid", name: "Invalid", groupId: "g1" })
    .run();
  addTxn(db, { id: "warm", accountId: "a1", amountCents: -100_00 });
  for (const leg of [
    { id: "legA", accountId: "a1", other: "a2", amountCents: -500_00 },
    { id: "legB", accountId: "a2", other: "a1", amountCents: 500_00 },
  ]) {
    db.insert(schema.transactions)
      .values({
        id: leg.id,
        accountId: leg.accountId,
        transferAccountId: leg.other,
        transferGroupId: "tg1",
        amountCents: leg.amountCents,
        date: "2026-06-01",
        notes: "Statement row",
        cleared: true,
        reconciled: leg.id === "legA",
        createdAt: at,
        updatedAt: at,
      })
      .run();
  }
  // Plant an invalid categorised transfer leg directly; ordinary writes cannot produce it.
  expect(patchTransaction(db, "warm", { notes: "seed" }).ok).toBe(true);
  db.update(schema.transactions)
    .set({ categoryId: "cat-invalid" })
    .where(eq(schema.transactions.id, "legA"))
    .run();

  expect(() => patchTransaction(db, "legA", { notes: "trip note" })).toThrow(
    ProjectionValidationError,
  );
  expect(rowById(db, "legA")).toMatchObject({
    categoryId: "cat-invalid",
    notes: "Statement row",
  });

  const forced = patchTransaction(
    db,
    "legA",
    { notes: "trip note" },
    { force: true },
  );
  expect(forced.ok).toBe(true);
  expect(rowById(db, "legA")).toMatchObject({
    categoryId: null,
    notes: "trip note",
  });
});
