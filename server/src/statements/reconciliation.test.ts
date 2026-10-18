import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { describe, expect, test } from "vitest";

import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import {
  buildStatementReconciliation,
  confirmStatementReconciliation,
  type ReconcileLineInput,
} from "./reconciliation.ts";
import { memoryDatabase } from "../db/test_database.ts";

const at = 1_700_000_000_000;

function makeDb(): Db {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  return db;
}

function account(db: Db, id = "bank", kind = "checking") {
  db.insert(schema.accounts)
    .values({ id, name: id, kind, createdAt: at })
    .run();
}

function txn(
  db: Db,
  id: string,
  over: Partial<typeof schema.transactions.$inferInsert> = {},
) {
  db.insert(schema.transactions)
    .values({
      id,
      accountId: "bank",
      amountCents: -10_00,
      date: "2026-07-10",
      createdAt: at,
      updatedAt: at,
      ...over,
    })
    .run();
}

function line(
  id: string,
  over: Partial<ReconcileLineInput> = {},
): ReconcileLineInput {
  return {
    lineId: id,
    importedId: `statement:${id}`,
    date: "2026-07-10",
    amountCents: -10_00,
    payee: "Merchant",
    notes: "Statement detail",
    ...over,
  };
}

describe("buildStatementReconciliation", () => {
  test("matches one confident candidate through the shared matcher", () => {
    const db = makeDb();
    account(db);
    txn(db, "t1", { payeeName: null, notes: null });

    const report = buildStatementReconciliation(db, "bank", [line("l1")]);
    expect(report.counts).toEqual({
      matched: 1,
      ambiguous: 0,
      missing: 0,
      ledgerOnly: 0,
    });
    expect(report.lines[0]).toMatchObject({
      status: "matched",
      matchType: "fuzzy-amount",
      transactionIds: ["t1"],
      enrichment: { payee: true, notes: true, originRef: true },
    });
  });

  test("two identical same-day charges are ambiguous, never auto-picked", () => {
    const db = makeDb();
    account(db);
    txn(db, "a");
    txn(db, "b");

    const report = buildStatementReconciliation(db, "bank", [line("l1")]);
    expect(report.lines[0]).toMatchObject({
      status: "ambiguous",
      matchType: "fuzzy-amount",
      candidateTransactionIds: [["a"], ["b"]],
    });
    expect(report.counts.ambiguous).toBe(1);
  });

  test("a selected ambiguous line books as a new row; an unselected one books nothing", () => {
    const db = makeDb();
    account(db);
    txn(db, "a");
    txn(db, "b");
    const rows = () => db.select().from(schema.transactions).all().length;

    expect(confirmStatementReconciliation(db, "bank", [line("l1")], new Set()).created).toBe(0);
    expect(rows()).toBe(2);
    expect(confirmStatementReconciliation(db, "bank", [line("l1")], new Set(["l1"])).created).toBe(1);
    expect(rows()).toBe(3);
  });

  test("claims a ledger row at most once across repeated statement lines", () => {
    const db = makeDb();
    account(db);
    txn(db, "only");

    const report = buildStatementReconciliation(db, "bank", [
      line("l1"),
      line("l2"),
    ]);
    expect(report.lines.map((item) => item.status)).toEqual([
      "matched",
      "missing",
    ]);
  });

  test("fails closed when card rows have indistinguishable content ids", () => {
    const db = makeDb();
    account(db);
    const duplicate = line("same");
    const report = buildStatementReconciliation(db, "bank", [
      duplicate,
      { ...duplicate },
    ]);
    expect(report.lines).toHaveLength(2);
    expect(report.lines.every((item) => item.status === "ambiguous")).toBe(
      true,
    );
    expect(report.lines[0]).toMatchObject({
      reason: expect.stringContaining("indistinguishable duplicate"),
    });
  });

  test("different line IDs with one source identity cannot book two payments", () => {
    const db = makeDb();
    account(db);
    const first = line("first", { importedId: "stmt:same", payee: "First shop" });
    const second = line("second", { importedId: "stmt:same", payee: "Second shop" });
    const report = buildStatementReconciliation(db, "bank", [first, second]);
    expect(report.lines.map((item) => item.status)).toEqual(["ambiguous", "ambiguous"]);
    expect(report.lines[0]).toMatchObject({
      reason: expect.stringContaining("indistinguishable duplicate"),
    });
    expect(confirmStatementReconciliation(db, "bank", [first, second],
      new Set(["first", "second"])).created).toBe(0);
    expect(db.select().from(schema.transactions).all()).toEqual([]);
  });

  test("matches a unique same-day split payment by its exact sum", () => {
    const db = makeDb();
    account(db);
    txn(db, "part-a", { amountCents: -6_00 });
    txn(db, "part-b", { amountCents: -4_00 });

    const report = buildStatementReconciliation(db, "bank", [line("whole")]);
    expect(report.lines[0]).toMatchObject({
      status: "matched",
      matchType: "split",
      transactionIds: ["part-a", "part-b"],
    });
  });

  test("matches split components that already carry imported ids", () => {
    const db = makeDb();
    account(db);
    txn(db, "sms-part-a", {
      amountCents: -6_00,
      originRef: "sms:part-a",
    });
    txn(db, "sms-part-b", {
      amountCents: -4_00,
      originRef: "sms:part-b",
    });

    const report = buildStatementReconciliation(db, "bank", [line("whole")]);
    expect(report.lines[0]).toMatchObject({
      status: "matched",
      matchType: "split",
      transactionIds: ["sms-part-a", "sms-part-b"],
    });
  });

  test("fails closed when a day has too many possible split rows", () => {
    const db = makeDb();
    account(db);
    for (let index = 0; index < 201; index++) {
      txn(db, `part-${String(index).padStart(3, "0")}`, {
        amountCents: -1,
      });
    }

    const report = buildStatementReconciliation(db, "bank", [
      line("oversized-split", { amountCents: -500 }),
    ]);
    expect(report.lines[0]).toMatchObject({
      status: "ambiguous",
      matchType: "split",
      reason: expect.stringContaining("Too many same-day ledger rows"),
    });
  });

  test("direct matches take priority over splits regardless of statement order", () => {
    for (const statementOrder of ["split-first", "direct-first"] as const) {
      const db = makeDb();
      account(db);
      txn(db, "part-600", { amountCents: -600 });
      txn(db, "part-400", { amountCents: -400 });
      const whole = line("whole", { amountCents: -1000 });
      const direct = line("direct", { amountCents: -600 });
      const input =
        statementOrder === "split-first" ? [whole, direct] : [direct, whole];

      const report = buildStatementReconciliation(db, "bank", input);
      const byId = new Map(
        report.lines.map((item) => [item.line.lineId, item]),
      );
      expect(byId.get("direct")).toMatchObject({
        status: "matched",
        transactionIds: ["part-600"],
      });
      expect(byId.get("whole")).toMatchObject({ status: "missing" });
    }
  });

  test("competing split lines are ambiguous regardless of statement order", () => {
    for (const statementOrder of ["whole-first", "partial-first"] as const) {
      const db = makeDb();
      account(db);
      txn(db, "part-600", { amountCents: -600 });
      txn(db, "shared-400", { amountCents: -400 });
      txn(db, "part-300", { amountCents: -300 });
      const whole = line("whole", { amountCents: -1000 });
      const partial = line("partial", { amountCents: -700 });
      const input =
        statementOrder === "whole-first" ? [whole, partial] : [partial, whole];

      const report = buildStatementReconciliation(db, "bank", input);
      expect(report.lines.map((item) => item.line.lineId)).toEqual(
        input.map((item) => item.lineId),
      );
      const byId = new Map(
        report.lines.map((item) => [item.line.lineId, item]),
      );
      expect(byId.get("whole")).toMatchObject({
        status: "ambiguous",
        matchType: "split",
        candidateTransactionIds: [["part-600", "shared-400"]],
        reason: expect.stringContaining("another statement line"),
      });
      expect(byId.get("partial")).toMatchObject({
        status: "ambiguous",
        matchType: "split",
        candidateTransactionIds: [["part-300", "shared-400"]],
        reason: expect.stringContaining("another statement line"),
      });
    }
  });

  test("fails closed when the statement-wide split work budget is exhausted", () => {
    const db = makeDb();
    account(db);
    for (let index = 0; index < 200; index++) {
      txn(db, `part-${String(index).padStart(3, "0")}`, {
        amountCents: -1,
      });
    }

    const report = buildStatementReconciliation(db, "bank", [
      line("search-a", { amountCents: -500 }),
      line("search-b", { amountCents: -501 }),
      line("search-c", { amountCents: -502 }),
    ]);
    expect(report.lines.some((item) => item.status === "ambiguous")).toBe(true);
    for (const item of report.lines.filter(
      (candidate) => candidate.status === "ambiguous",
    )) {
      expect(item).toMatchObject({
        matchType: "split",
        reason: expect.stringContaining("work limit"),
      });
    }
    expect(report.lines.every((item) => item.status !== "matched")).toBe(true);
  });

  test("keeps refunds direction-safe", () => {
    const db = makeDb();
    account(db);
    txn(db, "charge", { amountCents: -10_00 });
    txn(db, "refund", { amountCents: 10_00 });

    const report = buildStatementReconciliation(db, "bank", [
      line("refund-line", { amountCents: 10_00 }),
    ]);
    expect(report.lines[0]).toMatchObject({
      status: "matched",
      transactionIds: ["refund"],
    });
    expect(report.ledgerOnly.map((row) => row.transactionId)).toEqual([
      "charge",
    ]);
  });

  test("monthly EMI instalments match by their own dates", () => {
    const db = makeDb();
    account(db);
    txn(db, "emi-june", { date: "2026-06-05", amountCents: -25_000 });
    txn(db, "emi-july", { date: "2026-07-05", amountCents: -25_000 });

    const report = buildStatementReconciliation(db, "bank", [
      line("june", { date: "2026-06-05", amountCents: -25_000 }),
      line("july", { date: "2026-07-05", amountCents: -25_000 }),
    ]);
    expect(
      report.lines.map((item) =>
        item.status === "matched" ? item.transactionIds[0] : item.status,
      ),
    ).toEqual(["emi-june", "emi-july"]);
  });

  test("recognizes an existing card-payment transfer leg without enriching it", () => {
    const db = makeDb();
    account(db, "bank", "checking");
    account(db, "card", "credit_card");
    txn(db, "bank-leg", {
      amountCents: -50_000,
      transferAccountId: "card",
      transferGroupId: "payment",
    });
    txn(db, "card-leg", {
      accountId: "card",
      amountCents: 50_000,
      transferAccountId: "bank",
      transferGroupId: "payment",
    });

    const bankReport = buildStatementReconciliation(db, "bank", [
      line("bank-payment", { amountCents: -50_000 }),
    ]);
    const cardReport = buildStatementReconciliation(db, "card", [
      line("card-payment", { amountCents: 50_000 }),
    ]);
    expect(bankReport.lines[0]).toMatchObject({
      status: "matched",
      matchType: "transfer",
      transactionIds: ["bank-leg"],
    });
    expect(cardReport.lines[0]).toMatchObject({
      status: "matched",
      matchType: "transfer",
      transactionIds: ["card-leg"],
    });
  });

  test("reports ledger-only rows as questions and takes no action", () => {
    const db = makeDb();
    account(db);
    txn(db, "ledger-only", { amountCents: -99_00 });

    const before = db.select().from(schema.transactions).all();
    const report = buildStatementReconciliation(db, "bank", [line("missing")]);
    const after = db.select().from(schema.transactions).all();
    expect(report.lines[0]?.status).toBe("missing");
    expect(report.ledgerOnly).toMatchObject([{ transactionId: "ledger-only" }]);
    expect(after).toEqual(before);
  });

  // A row claimed by its originRef must not absorb the next equal-sized debit through fuzzy matching.
  test("a human-confirmed SMS row does not absorb the next equal debit", () => {
    const db = makeDb();
    account(db);
    txn(db, "confirmed-sms", {
      amountCents: -10_00,
      date: "2026-07-10",
      payeeName: "Shop One",
      cleared: true,
      origin: "sms",
      originRef: "sms:message:77",
    });

    // A different payment: same amount, two days later, another shop.
    const second = line("second", { date: "2026-07-12", payee: "Shop Two" });
    const report = buildStatementReconciliation(db, "bank", [second]);
    expect(report.lines[0]).toMatchObject({ status: "missing" });

    confirmStatementReconciliation(db, "bank", [second], new Set([second.lineId]));
    const rows = db.select().from(schema.transactions).all();
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.payeeName).sort()).toEqual(["Shop One", "Shop Two"]);
  });

  test("content-id match recognizes an existing reconciled statement row", () => {
    const db = makeDb();
    account(db);
    txn(db, "locked", {
      originRef: "statement:same",
      reconciled: true,
    });
    const report = buildStatementReconciliation(db, "bank", [line("same")]);
    expect(report.lines[0]).toMatchObject({
      status: "matched",
      matchType: "already-imported",
      transactionIds: ["locked"],
    });
  });
});

describe("confirmStatementReconciliation", () => {
  test("creates only selected missing rows and enriches empty matched fields", () => {
    const db = makeDb();
    account(db);
    txn(db, "existing", { payeeName: null, notes: null });
    const lines = [
      line("matched"),
      line("chosen", { date: "2026-07-20", amountCents: -20_00 }),
      line("not-chosen", { date: "2026-07-21", amountCents: -30_00 }),
    ];

    const result = confirmStatementReconciliation(
      db,
      "bank",
      lines,
      new Set(["chosen"]),
    );
    expect(result).toMatchObject({ created: 1, enriched: 1, skipped: 1 });

    const rows = db.select().from(schema.transactions).all();
    expect(rows).toHaveLength(2);
    const existing = rows.find((row) => row.id === "existing")!;
    expect(existing).toMatchObject({
      payeeName: "Merchant",
      notes: "Statement detail",
      originRef: "statement:matched",
      cleared: true,
    });
    const created = rows.find((row) => row.id !== "existing")!;
    expect(created).toMatchObject({
      amountCents: -20_00,
      cleared: true,
      origin: "statement",
      originRef: "statement:chosen",
    });
  });
  test("the statement line clears the matched row, which is bank evidence, and a repeat changes nothing", () => {
    const db = makeDb();
    account(db);
    // An SMS row the bank has not posted yet: every field is filled, so clearing is the only change.
    txn(db, "typed", { payeeName: "Merchant", notes: "Typed note", origin: "sms", originRef: "sms:ref:1", cleared: false });
    const lines = [line("matched")];
    expect(buildStatementReconciliation(db, "bank", lines).lines[0]).toMatchObject({
      status: "matched", enrichment: { payee: false, notes: false, originRef: false, cleared: true },
    });

    expect(confirmStatementReconciliation(db, "bank", lines, new Set())).toMatchObject({ created: 0, enriched: 1 });
    const row = db.select().from(schema.transactions).where(eq(schema.transactions.id, "typed")).get();
    expect(row).toMatchObject({ cleared: true, reconciled: false, notes: "Typed note", originRef: "sms:ref:1" });
    expect(confirmStatementReconciliation(db, "bank", lines, new Set())).toMatchObject({ created: 0, enriched: 0 });
  });

  test("resolves selected rows by rule, learned rule, unique hint, then history", () => {
    const db = makeDb();
    account(db);
    db.insert(schema.categoryGroups).values({ id: "g", name: "Living" }).run();
    for (const [id, name] of [["food", "Food"], ["travel", "Travel"], ["travel-local", "Local Travel"]] as const) {
      db.insert(schema.categories).values({ id, name, groupId: "g" }).run();
    }
    for (const [id, triggerType, payee, category] of [
      ["rule", "user", "Rule Shop", "food"],
      ["learned", "learned", "Learned Shop", "food"],
    ] as const) {
      db.insert(schema.rules).values({
        id, name: id, triggerType,
        triggerPayload: JSON.stringify({ conditions: [{ field: "payee", op: "is", value: payee }] }),
        actionPayload: JSON.stringify({ actions: [{ type: "set_category", value: category }] }),
      }).run();
    }
    txn(db, "historical", { payeeName: "History Shop", categoryId: "food", date: "2026-06-01", amountCents: -999 });
    const lines = [
      line("rule", { payee: "Rule Shop", categoryHint: "Travel" }),
      line("learned", { payee: "Learned Shop", categoryHint: "Travel", amountCents: -1100 }),
      line("hint", { payee: "Hint Shop", categoryHint: "Travel", amountCents: -1200 }),
      line("ambiguous", { payee: "Unknown Shop", categoryHint: "Trav", amountCents: -1300 }),
      line("history", { payee: "History Shop", categoryHint: "Trav", amountCents: -1400 }),
      line("empty-hint", { payee: "History Shop", categoryHint: "", amountCents: -1500 }),
    ];
    const result = confirmStatementReconciliation(db, "bank", lines, new Set(lines.map((item) => item.lineId)));
    expect(result.createdRows.map(({ lineId, categoryId, categorySource }) => ({ lineId, categoryId, categorySource }))).toEqual([
      { lineId: "rule", categoryId: "food", categorySource: "rule" },
      { lineId: "learned", categoryId: "food", categorySource: "learned" },
      { lineId: "hint", categoryId: "travel", categorySource: "hint" },
      { lineId: "ambiguous", categoryId: null, categorySource: "none" },
      { lineId: "history", categoryId: "food", categorySource: "history" },
      { lineId: "empty-hint", categoryId: "food", categorySource: "history" },
    ]);
    for (const item of result.createdRows) {
      const row = db.select().from(schema.transactions).where(eq(schema.transactions.id, item.transactionId)).get();
      expect(row).toMatchObject({ categoryId: item.categoryId });
    }
  });

  test("merchant dictionary applies to statement rows after unique hints and before history", () => {
    const db = makeDb();
    account(db);
    db.insert(schema.categoryGroups).values({ id: "g", name: "Living" }).run();
    db.insert(schema.categories).values([
      { id: "groceries", name: "Groceries", groupId: "g" },
      { id: "travel", name: "Travel", groupId: "g" },
    ]).run();
    const lines = [
      line("dictionary", { payee: "Blinkit", amountCents: -2200 }),
      line("hint", { payee: "Blinkit", amountCents: -3300, categoryHint: "Travel" }),
    ];
    const result = confirmStatementReconciliation(db, "bank", lines, new Set(lines.map((item) => item.lineId)));
    expect(result.createdRows.map(({ categoryId, categorySource }) => [categoryId, categorySource]))
      .toEqual([["groceries", "dictionary"], ["travel", "hint"]]);
  });


  test("a source identity claimed after preview is a 409 naming its holder", () => {
    const db = makeDb();
    account(db);
    const incoming = line("late", { date: "2026-07-20", importedId: "stmt:race" });
    class CompetingSelection extends Set<string> {
      override has(id: string): boolean {
        txn(db, "concurrent", { date: "2026-06-01", originRef: "stmt:race" });
        this.has = (value) => super.has(value);
        return super.has(id);
      }
    }
    try {
      confirmStatementReconciliation(db, "bank", [incoming], new CompetingSelection(["late"]));
      throw new Error("Expected a source identity conflict");
    } catch (error) {
      expect(error).toMatchObject({
        status: 409, code: "source_identity_conflict", transactionId: "concurrent",
      });
    }
    expect(db.select().from(schema.transactions).all().map((row) => row.id)).toEqual(["concurrent"]);
  });

  test("a proposed transfer leg collision is a 409 without half-linking the existing leg", () => {
    const db = makeDb();
    account(db, "bank", "checking");
    account(db, "card", "credit_card");
    txn(db, "payment", {
      accountId: "bank", amountCents: -50_000,
      payeeName: "Credit card payment", origin: "statement", originRef: "stmt:payment",
    });
    const incoming = line("card-payment", { amountCents: 50_000, importedId: "stmt:card" });
    expect(buildStatementReconciliation(db, "card", [incoming]).lines[0])
      .toMatchObject({ status: "missing", proposedTransfer: { transactionId: "payment" } });
    class CompetingSelection extends Set<string> {
      override has(id: string): boolean {
        txn(db, "concurrent", { accountId: "card", date: "2026-06-01",
          amountCents: -1000, originRef: "stmt:card" });
        this.has = (value) => super.has(value);
        return super.has(id);
      }
    }
    try {
      confirmStatementReconciliation(db, "card", [incoming], new CompetingSelection(["card-payment"]));
      throw new Error("Expected a transfer source identity conflict");
    } catch (error) {
      expect(error).toMatchObject({
        status: 409, code: "source_identity_conflict", transactionId: "concurrent",
      });
    }
    expect(db.select().from(schema.transactions).all()
      .find((row) => row.id === "payment")).toMatchObject({
        transferGroupId: null, transferAccountId: null,
      });
  });

  test("never overwrites user-set matched metadata", () => {
    const db = makeDb();
    account(db);
    txn(db, "existing", { payeeName: "Mine", notes: "Keep me" });
    confirmStatementReconciliation(db, "bank", [line("l1")], new Set());

    expect(db.select().from(schema.transactions).all()[0]).toMatchObject({
      payeeName: "Mine",
      notes: "Keep me",
      originRef: "statement:l1",
    });
  });

  test.each([
    {
      name: "bank statement arrives first",
      firstAccountId: "bank",
      first: line("bank-payment", {
        amountCents: -50_000,
        payee: "Credit card bill payment",
        categoryHint: "Travel",
      }),
      secondAccountId: "card",
      second: line("card-payment", {
        amountCents: 50_000,
        payee: "Issuer",
      }),
    },
    {
      name: "card statement arrives first",
      firstAccountId: "card",
      first: line("card-payment", {
        amountCents: 50_000,
        notes: "Payment received - thank you",
      }),
      secondAccountId: "bank",
      second: line("bank-payment", {
        amountCents: -50_000,
        payee: "Bank transfer",
      }),
    },
  ])(
    "converts statement payment legs into one transfer pair when $name",
    ({ firstAccountId, first, secondAccountId, second }) => {
      const db = makeDb();
      account(db, "bank", "checking");
      account(db, "card", "credit_card");
      db.insert(schema.categoryGroups).values({ id: "g", name: "Living" }).run();
      db.insert(schema.categories).values({ id: "travel", groupId: "g", name: "Travel" }).run();
      db.insert(schema.rules).values({
        id: "payment-rule", name: "Payment rule", triggerType: "user",
        triggerPayload: JSON.stringify({ conditions: [{ field: "payee", op: "contains", value: "card" }] }),
        actionPayload: JSON.stringify({ actions: [{ type: "set_category", value: "travel" }] }),
      }).run();

      const firstResult = confirmStatementReconciliation(
        db,
        firstAccountId,
        [first],
        new Set([first.lineId]),
      );
      const firstId = firstResult.createdIds[0]!;
      expect(firstResult.createdRows).toEqual([{
        lineId: first.lineId, transactionId: firstId, categoryId: null, categorySource: "none",
      }]);
      // One card in the household makes the wording unambiguous, so the first statement synthesised this leg.
      const synthesised = db
        .select()
        .from(schema.transactions)
        .all()
        .find((row) => row.id !== firstId)!;
      expect(synthesised).toMatchObject({
        accountId: secondAccountId,
        origin: "transfer",
        cleared: false,
        originRef: null,
      });
      const proposal = buildStatementReconciliation(db, secondAccountId, [
        second,
      ]);
      expect(proposal.lines[0]).toMatchObject({
        status: "matched",
        matchType: "transfer",
        transactionIds: [synthesised.id],
      });

      const result = confirmStatementReconciliation(
        db,
        secondAccountId,
        [second],
        new Set([second.lineId]),
      );
      expect(result).toMatchObject({ created: 0, enriched: 1 });
      const rows = db.select().from(schema.transactions).all();
      expect(rows).toHaveLength(2);
      const firstLeg = rows.find((row) => row.id === firstId)!;
      const secondLeg = rows.find((row) => row.id === synthesised.id)!;
      // The identity carries the stable id, never the request-scoped lineId, which would collide across statements.
      expect(firstLeg).toMatchObject({
        accountId: firstAccountId,
        categoryId: null,
        transferAccountId: secondAccountId,
        origin: "statement",
        originRef: first.importedId,
      });
      expect(secondLeg).toMatchObject({
        accountId: secondAccountId,
        categoryId: null,
        transferAccountId: firstAccountId,
        origin: "statement",
        originRef: second.importedId,
        cleared: true,
      });
      expect(firstLeg.transferGroupId).toBeTruthy();
      expect(secondLeg.transferGroupId).toBe(firstLeg.transferGroupId);
      expect(secondLeg.amountCents).toBe(-firstLeg.amountCents);
    },
  );

  test("keeps tied opposite-account payment candidates ambiguous", () => {
    const db = makeDb();
    account(db, "card", "credit_card");
    account(db, "bank-a", "checking");
    account(db, "bank-b", "savings");
    txn(db, "bank-a-payment", {
      accountId: "bank-a",
      amountCents: -50_000,
      payeeName: "Credit card payment",
      origin: "statement",
      originRef: "statement:bank-a-payment",
    });
    txn(db, "bank-b-payment", {
      accountId: "bank-b",
      amountCents: -50_000,
      payeeName: "Autopay card payment",
      origin: "statement",
      originRef: "statement:bank-b-payment",
    });

    const incoming = line("card-payment", { amountCents: 50_000 });
    const report = buildStatementReconciliation(db, "card", [incoming]);
    expect(report.lines[0]).toMatchObject({
      status: "ambiguous",
      matchType: "transfer",
      candidateTransactionIds: [["bank-a-payment"], ["bank-b-payment"]],
    });
    const result = confirmStatementReconciliation(
      db,
      "card",
      [incoming],
      new Set([incoming.lineId]),
    );
    expect(result.created).toBe(0);
    expect(db.select().from(schema.transactions).all()).toHaveLength(2);
  });

  test("does not propose a transfer for an opposite refund without payment wording", () => {
    const db = makeDb();
    account(db, "bank", "checking");
    account(db, "card", "credit_card");
    txn(db, "bank-refund", {
      accountId: "bank",
      amountCents: -50_000,
      payeeName: "Merchant refund reversal",
      notes: "Purchase correction",
      origin: "statement",
      originRef: "statement:bank-refund",
    });

    const incoming = line("card-refund", {
      amountCents: 50_000,
      payee: "Merchant refund",
      notes: "Purchase correction",
    });
    expect(
      buildStatementReconciliation(db, "card", [incoming]).lines[0],
    ).toEqual({
      line: incoming,
      status: "missing",
    });
  });

  test("does not pair two credit-card accounts", () => {
    const db = makeDb();
    account(db, "card-a", "credit_card");
    account(db, "card-b", "credit_card");
    txn(db, "other-card-payment", {
      accountId: "card-a",
      amountCents: -50_000,
      payeeName: "Credit card payment",
      origin: "statement",
      originRef: "statement:other-card-payment",
    });

    const incoming = line("card-b-payment", {
      amountCents: 50_000,
      payee: "Payment received",
    });
    expect(
      buildStatementReconciliation(db, "card-b", [incoming]).lines[0],
    ).toEqual({
      line: incoming,
      status: "missing",
    });
  });

  test("repeated confirmation is idempotent after transfer conversion", () => {
    const db = makeDb();
    account(db, "bank", "checking");
    account(db, "card", "credit_card");
    const bankLine = line("bank-payment", {
      amountCents: -50_000,
      payee: "Card autopay",
    });
    const cardLine = line("card-payment", { amountCents: 50_000 });
    confirmStatementReconciliation(
      db,
      "bank",
      [bankLine],
      new Set([bankLine.lineId]),
    );
    const first = confirmStatementReconciliation(
      db,
      "card",
      [cardLine],
      new Set([cardLine.lineId]),
    );
    const repeated = confirmStatementReconciliation(
      db,
      "card",
      [cardLine],
      new Set([cardLine.lineId]),
    );
    // The card statement confirms the already-synthesised leg rather than creating a third row.
    expect(first).toMatchObject({ created: 0, enriched: 1 });
    expect(repeated).toEqual({
      created: 0,
      enriched: 0,
      skipped: 0,
      createdIds: [],
      createdRows: [],
    });
    expect(db.select().from(schema.transactions).all()).toHaveLength(2);
  });

  test("reruns reconciliation and never converts a stale proposed leg", () => {
    const db = makeDb();
    account(db, "bank", "checking");
    account(db, "card", "credit_card");
    // A second card keeps the wording ambiguous, so the card statement can only propose.
    account(db, "card-2", "credit_card");
    db.insert(schema.categoryGroups).values({ id: "g", name: "Living" }).run();
    db.insert(schema.categories)
      .values({ id: "rent", groupId: "g", name: "Rent" })
      .run();
    const bankLine = line("bank-payment", {
      amountCents: -50_000,
      payee: "Credit card payment",
    });
    const cardLine = line("card-payment", { amountCents: 50_000 });
    const bankResult = confirmStatementReconciliation(
      db,
      "bank",
      [bankLine],
      new Set([bankLine.lineId]),
    );
    expect(
      buildStatementReconciliation(db, "card", [cardLine]).lines[0],
    ).toMatchObject({
      status: "missing",
      proposedTransfer: { transactionId: bankResult.createdIds[0] },
    });

    db.update(schema.transactions)
      .set({ categoryId: "rent" })
      .where(eq(schema.transactions.id, bankResult.createdIds[0]!))
      .run();
    const result = confirmStatementReconciliation(
      db,
      "card",
      [cardLine],
      new Set([cardLine.lineId]),
    );

    expect(result.created).toBe(1);
    const rows = db.select().from(schema.transactions).all();
    expect(rows).toHaveLength(2);
    expect(
      rows.find((row) => row.id === bankResult.createdIds[0]),
    ).toMatchObject({
      categoryId: "rent",
      transferAccountId: null,
      transferGroupId: null,
    });
    expect(rows.find((row) => row.id === result.createdIds[0])).toMatchObject({
      accountId: "card",
      transferAccountId: null,
      transferGroupId: null,
    });
  });
});

describe("card payments", () => {
  test("a card statement's payment-received line links the bank leg that already paid it", () => {
    const db = makeDb();
    account(db, "bank", "checking");
    account(db, "card", "credit_card");
    txn(db, "bank-leg", {
      accountId: "bank",
      amountCents: -62_617_64,
      date: "2026-07-09",
      payeeName: "UPI-CRED-CRED.CLUB@AXISB-UTIB0000114-PAYMENT ON CRED",
      origin: "sms",
    });
    const report = buildStatementReconciliation(db, "card", [
      line("l1", { amountCents: 62_617_64, payee: "BBPS Payment received", notes: null }),
    ]);
    expect(report.lines[0]).toMatchObject({
      status: "missing",
      proposedTransfer: { transactionId: "bank-leg", accountId: "bank" },
    });

    const result = confirmStatementReconciliation(db, "card", [
      line("l1", { amountCents: 62_617_64, payee: "BBPS Payment received", notes: null }),
    ], new Set(["l1"]));
    expect(result.created).toBe(1);
    const rows = db.select().from(schema.transactions).all();
    expect(rows).toHaveLength(2);
    const bank = rows.find((r) => r.id === "bank-leg")!;
    const card = rows.find((r) => r.id !== "bank-leg")!;
    expect(bank.transferGroupId).not.toBeNull();
    expect(bank.transferGroupId).toBe(card.transferGroupId);
    expect(bank.categoryId).toBeNull();
    expect(card).toMatchObject({ accountId: "card", amountCents: 62_617_64, originRef: "statement:l1" });
  });

  test("a bank statement's CRED line with two cards and no product word stays ordinary for review", () => {
    const db = makeDb();
    account(db, "bank", "checking");
    account(db, "card-a", "credit_card");
    account(db, "card-b", "credit_card");
    const result = confirmStatementReconciliation(db, "bank", [
      line("l1", { amountCents: -50_000_00, payee: "UPI/DR/558128851055/CRED Clu/UTIB/cred.cl/payment", notes: null }),
    ], new Set(["l1"]));
    expect(result.created).toBe(1);
    const rows = db.select().from(schema.transactions).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.transferGroupId).toBeNull();
  });

  test("a bank statement line that names the card becomes a transfer with a synthesised card leg", () => {
    const db = makeDb();
    account(db, "bank", "checking");
    db.insert(schema.accounts)
      .values({ id: "magnus", name: "Axis Magnus", kind: "credit_card", createdAt: at })
      .run();
    account(db, "amex", "credit_card");
    const result = confirmStatementReconciliation(db, "bank", [
      line("l1", { amountCents: -255_328, payee: "Ecom/61135935/IndiaIdeas/CRED/Ccaxismagnus", notes: null }),
    ], new Set(["l1"]));
    expect(result.created).toBe(1);
    const rows = db.select().from(schema.transactions).all();
    expect(rows).toHaveLength(2);
    const bank = rows.find((r) => r.accountId === "bank")!;
    const card = rows.find((r) => r.accountId === "magnus")!;
    expect(bank.transferGroupId).toBe(card.transferGroupId);
    expect(card).toMatchObject({ amountCents: -bank.amountCents, cleared: false, origin: "transfer" });
  });
});

// A row holds one source identity, so an SMS and a statement line for one purchase never carry the same one.

describe("cross-source identity", () => {
  test("a statement line for an already auto-booked SMS payment matches it instead of reporting it missing", () => {
    const db = makeDb();
    account(db, "bank");
    txn(db, "t-sms", {
      amountCents: -100_00,
      date: "2026-07-10",
      payeeName: "Merchant",
      cleared: true,
      origin: "sms",
      originRef: "sms:ref:REF123",
    });
    const statementLine = line("l1", { amountCents: -100_00, payee: "Merchant" });

    const report = buildStatementReconciliation(db, "bank", [statementLine]);
    expect(report.counts).toMatchObject({ matched: 1, missing: 0, ledgerOnly: 0 });
    expect(report.lines[0]).toMatchObject({
      status: "matched",
      matchType: "fuzzy-amount",
      transactionIds: ["t-sms"],
    });

    // Must not write a second row or take the SMS's identity away: that identity keeps a re-sent SMS idempotent.
    const result = confirmStatementReconciliation(
      db,
      "bank",
      [statementLine],
      new Set([statementLine.lineId]),
    );
    expect(result.created).toBe(0);
    const rows = db.select().from(schema.transactions).all();
    expect(rows).toHaveLength(1);
    expect(rows.reduce((sum, row) => sum + row.amountCents, 0)).toBe(-100_00);
    expect(rows[0]).toMatchObject({ origin: "sms", originRef: "sms:ref:REF123" });

    const again = confirmStatementReconciliation(
      db,
      "bank",
      [statementLine],
      new Set([statementLine.lineId]),
    );
    expect(again.created).toBe(0);
    expect(db.select().from(schema.transactions).all()).toHaveLength(1);
  });

  test("re-importing after the account was reconciled matches the locked row instead of booking it twice", () => {
    const db = makeDb();
    account(db, "bank");
    txn(db, "t-sms", {
      amountCents: -100_00,
      date: "2026-07-10",
      payeeName: "Merchant",
      notes: "Statement detail",
      cleared: true,
      origin: "sms",
      originRef: "sms:ref:REF123",
    });
    const statementLine = line("l1", { amountCents: -100_00, payee: "Merchant" });
    confirmStatementReconciliation(db, "bank", [statementLine], new Set(["l1"]));

    // The lock is the only thing that can recognise this line; the statement identity was never written.
    db.update(schema.transactions)
      .set({ reconciled: true })
      .where(eq(schema.transactions.id, "t-sms"))
      .run();

    const report = buildStatementReconciliation(db, "bank", [statementLine]);
    expect(report.counts).toMatchObject({ matched: 1, missing: 0 });
    expect(report.lines[0]).toMatchObject({
      status: "matched",
      matchType: "reconciled",
      transactionIds: ["t-sms"],
    });

    const result = confirmStatementReconciliation(
      db,
      "bank",
      [statementLine],
      new Set(["l1"]),
    );
    expect(result).toMatchObject({ created: 0, enriched: 0 });
    const rows = db.select().from(schema.transactions).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ origin: "sms", originRef: "sms:ref:REF123" });
  });

  test("an unlocked equal-amount row is never recognised this way", () => {
    const db = makeDb();
    account(db, "bank");
    // No reconcile has checked this account, so a second identical payment is possible and the line stays missing.
    txn(db, "t-sms", {
      amountCents: -100_00,
      date: "2026-07-10",
      payeeName: "Merchant",
      cleared: true,
      origin: "statement",
      originRef: "statement:earlier",
    });

    const report = buildStatementReconciliation(db, "bank", [
      line("l1", { amountCents: -100_00, payee: "Merchant" }),
    ]);
    expect(report.lines[0]).toMatchObject({ status: "missing" });
  });

  test("two reconciled rows matching one line stay ambiguous", () => {
    const db = makeDb();
    account(db, "bank");
    for (const id of ["locked-a", "locked-b"]) {
      txn(db, id, {
        amountCents: -100_00,
        date: "2026-07-10",
        payeeName: "Merchant",
        cleared: true,
        reconciled: true,
        origin: "sms",
        originRef: `sms:ref:${id}`,
      });
    }

    const report = buildStatementReconciliation(db, "bank", [
      line("l1", { amountCents: -100_00, payee: "Merchant" }),
    ]);
    expect(report.lines[0]).toMatchObject({
      status: "ambiguous",
      matchType: "reconciled",
      candidateTransactionIds: [["locked-a"], ["locked-b"]],
    });
  });

  test("a second statement line still cannot claim a row this statement already identified", () => {
    const db = makeDb();
    account(db, "bank");
    txn(db, "t-first", {
      amountCents: -100_00,
      date: "2026-07-10",
      payeeName: "Merchant",
      cleared: true,
      origin: "statement",
      originRef: "statement:l1",
    });

    const report = buildStatementReconciliation(db, "bank", [
      line("l1", { amountCents: -100_00 }),
      line("l2", { amountCents: -100_00, date: "2026-07-11" }),
    ]);
    expect(report.lines[0]).toMatchObject({
      status: "matched",
      matchType: "already-imported",
      transactionIds: ["t-first"],
    });
    expect(report.lines[1]).toMatchObject({ status: "missing" });
  });

  test("an authoritative identity match outranks a fuzzy claim by an earlier line", () => {
    const db = makeDb();
    account(db, "bank");
    // l1 is an equal-amount line one day earlier; without pre-claiming it would take l2's row first.
    txn(db, "t-owned", {
      amountCents: -100_00,
      date: "2026-07-10",
      payeeName: "Merchant",
      cleared: true,
      origin: "sms",
      originRef: "statement:l2",
    });

    const report = buildStatementReconciliation(db, "bank", [
      line("l1", { amountCents: -100_00, date: "2026-07-09" }),
      line("l2", { amountCents: -100_00 }),
    ]);
    expect(report.lines[1]).toMatchObject({
      status: "matched",
      matchType: "already-imported",
      transactionIds: ["t-owned"],
    });
    expect(report.lines[0]).toMatchObject({ status: "missing" });
  });
});

test("zero-amount payment wording confirms as an ordinary categorized row", () => {
  const db = makeDb();
  account(db);
  account(db, "card", "credit_card");
  db.insert(schema.categoryGroups).values({ id: "g", name: "Everyday" }).run();
  db.insert(schema.categories).values({ id: "fees", name: "Fees", groupId: "g" }).run();
  txn(db, "card-zero", { accountId: "card", amountCents: 0 });
  const result = confirmStatementReconciliation(db, "bank", [line("zero", {
    amountCents: 0, payee: "PAYMENT ON CRED", categoryHint: "Fees",
  })], new Set(["zero"]));
  expect(result.created).toBe(1);
  expect(result.createdRows).toMatchObject([{ categoryId: "fees", categorySource: "hint" }]);
  const row = db.select().from(schema.transactions)
    .where(eq(schema.transactions.originRef, "statement:zero")).get();
  expect(row).toMatchObject({ amountCents: 0, categoryId: "fees", transferGroupId: null });
  expect(db.select().from(schema.transactions).all()).toHaveLength(2);
});
