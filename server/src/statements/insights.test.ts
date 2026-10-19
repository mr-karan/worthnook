import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { describe, expect, test } from "vitest";

import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { canonicalCreditCardPaymentCategoryId } from "../canonical_ids.ts";
import type { ReconcileLineInput } from "./reconciliation.ts";
import {
  buildStatementInsights,
  type StatementInsightsInput,
} from "./insights.ts";
import { memoryDatabase } from "../db/test_database.ts";

const at = 1_700_000_000_000;

function makeDb(): Db {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  return db;
}

function addAccount(
  db: Db,
  id: string,
  options: {
    kind?: string;
    onBudget?: boolean;
    openingBalanceCents?: number;
  } = {},
) {
  db.insert(schema.accounts)
    .values({
      id,
      name: id,
      kind: options.kind ?? "checking",
      onBudget: options.onBudget ?? true,
      openingBalanceCents: options.openingBalanceCents ?? 0,
      createdAt: at,
    })
    .run();
}

function addCategory(db: Db, id: string) {
  db.insert(schema.categoryGroups)
    .values({ id: `group:${id}`, name: `group:${id}` })
    .run();
  db.insert(schema.categories)
    .values({
      id,
      name: id,
      groupId: `group:${id}`,
    })
    .run();
}

function addTxn(
  db: Db,
  id: string,
  options: Partial<typeof schema.transactions.$inferInsert> & {
    accountId: string;
    amountCents: number;
    date: string;
  },
) {
  db.insert(schema.transactions)
    .values({ id, createdAt: at, updatedAt: at, ...options })
    .run();
}

function lineFor(
  id: string,
  date: string,
  amountCents: number,
  payee = "Merchant",
): ReconcileLineInput {
  return {
    lineId: id,
    importedId: `statement:${id}`,
    date,
    amountCents,
    payee,
    notes: null,
  };
}

function input(
  accountId: string,
  over: Partial<StatementInsightsInput> = {},
): StatementInsightsInput {
  return {
    accountId,
    lines: [],
    acknowledgedLedgerOnlyIds: [],
    statementTotalCents: null,
    paymentDueDate: null,
    targetMonths: 6,
    historyMonths: 3,
    essentialCategoryIds: [],
    liquidAccountIds: [],
    asOf: "2026-07-15",
    ...over,
  };
}

describe("statement insight reconciliation gate", () => {
  test("returns no computed advice while a row is missing", () => {
    const db = makeDb();
    addAccount(db, "card", { kind: "credit_card" });

    const result = buildStatementInsights(
      db,
      input("card", {
        lines: [lineFor("missing", "2026-07-01", -1_000)],
        statementTotalCents: 10_000,
        paymentDueDate: "2026-07-30",
      }),
    );

    expect(result).toEqual({
      ready: false,
      reason: expect.stringContaining("every statement row"),
      reconciliationCounts: {
        matched: 0,
        ambiguous: 0,
        missing: 1,
        ledgerOnly: 0,
      },
    });
    expect(result).not.toHaveProperty("upcomingDue");
    expect(result).not.toHaveProperty("emergencyFund");
  });

  test("also blocks ambiguous matches", () => {
    const db = makeDb();
    addAccount(db, "bank");
    addTxn(db, "a", {
      accountId: "bank",
      date: "2026-07-01",
      amountCents: -1_000,
    });
    addTxn(db, "b", {
      accountId: "bank",
      date: "2026-07-01",
      amountCents: -1_000,
    });

    const result = buildStatementInsights(
      db,
      input("bank", {
        lines: [lineFor("same", "2026-07-01", -1_000)],
      }),
    );
    expect(result.ready).toBe(false);
    expect(result.reconciliationCounts.ambiguous).toBe(1);
  });

  test("requires every current ledger-only entry to be explicitly acknowledged", () => {
    const db = makeDb();
    addAccount(db, "bank");
    addTxn(db, "matched", {
      accountId: "bank",
      date: "2026-07-01",
      amountCents: -1_000,
    });
    addTxn(db, "ledger-only", {
      accountId: "bank",
      date: "2026-07-01",
      amountCents: -2_000,
    });
    const lines = [lineFor("statement", "2026-07-01", -1_000)];

    const unacknowledged = buildStatementInsights(
      db,
      input("bank", { lines }),
    );
    expect(unacknowledged).toEqual({
      ready: false,
      reason: expect.stringContaining("ledger-only"),
      reconciliationCounts: {
        matched: 1,
        ambiguous: 0,
        missing: 0,
        ledgerOnly: 1,
      },
    });

    const acknowledged = buildStatementInsights(
      db,
      input("bank", {
        lines,
        acknowledgedLedgerOnlyIds: ["ledger-only"],
      }),
    );
    expect(acknowledged.ready).toBe(true);
  });

  test("rejects acknowledgement ids absent from the fresh reconciliation", () => {
    const db = makeDb();
    addAccount(db, "bank");

    expect(() =>
      buildStatementInsights(
        db,
        input("bank", {
          acknowledgedLedgerOnlyIds: ["stale-or-guessed"],
        }),
      ),
    ).toThrow(/acknowledgedLedgerOnlyIds contains unknown transaction ids/);
  });
});

describe("upcoming card due", () => {
  test("reports the plan's payment envelope Available and a nonnegative gap", () => {
    const db = makeDb();
    addAccount(db, "bank");
    addAccount(db, "card", { kind: "credit_card" });
    addCategory(db, "food");
    const paymentCategoryId = canonicalCreditCardPaymentCategoryId("card");
    addCategory(db, paymentCategoryId);
    db.insert(schema.budgets)
      .values([
        {
          categoryId: paymentCategoryId,
          month: "2026-06",
          assignedCents: 2_000,
        },
        {
          categoryId: paymentCategoryId,
          month: "2026-07",
          assignedCents: 1_000,
        },
        { categoryId: "food", month: "2026-07", assignedCents: 3_000 },
      ])
      .run();
    addTxn(db, "spend", {
      accountId: "card",
      categoryId: "food",
      date: "2026-07-01",
      amountCents: -5_000,
    });
    addTxn(db, "payment", {
      accountId: "card",
      date: "2026-07-05",
      amountCents: 2_000,
      transferAccountId: "bank",
      transferGroupId: "pay",
    });
    // Card-to-card transfers do not count as cash payments.
    addAccount(db, "other-card", { kind: "credit_card" });
    addTxn(db, "balance-transfer", {
      accountId: "card",
      date: "2026-07-06",
      amountCents: 9_000,
      transferAccountId: "other-card",
      transferGroupId: "bt",
    });

    const before = {
      transactions: db.select().from(schema.transactions).all(),
      categories: db.select().from(schema.categories).all(),
      budgets: db.select().from(schema.budgets).all(),
    };
    const result = buildStatementInsights(
      db,
      input("card", {
        statementTotalCents: 7_500,
        paymentDueDate: "2026-07-25",
      }),
    );
    expect(result.ready).toBe(true);
    if (!result.ready) return;
    // 3,000 carried and assigned, plus the 3,000 of food spend food had money for, minus the 2,000 paid.
    // The 2,000 food overspent stays card debt, so it earmarks nothing.
    expect(result.upcomingDue).toMatchObject({
      available: true,
      paymentCategoryId,
      calculationMonth: "2026-07",
      availableCents: 4_000,
      gapCents: 3_500,
      daysRemaining: 10,
      status: "upcoming",
      fundingStatus: "gap",
    });
    const funded = buildStatementInsights(
      db,
      input("card", {
        statementTotalCents: 4_000,
        paymentDueDate: "2026-07-25",
      }),
    );
    expect(funded.ready && funded.upcomingDue).toMatchObject({
      available: true,
      availableCents: 4_000,
      gapCents: 0,
      fundingStatus: "funded",
    });
    expect(db.select().from(schema.transactions).all()).toEqual(
      before.transactions,
    );
    expect(db.select().from(schema.categories).all()).toEqual(before.categories);
    expect(db.select().from(schema.budgets).all()).toEqual(before.budgets);
  });

  test("reports factual unavailable reasons instead of creating metadata", () => {
    const db = makeDb();
    addAccount(db, "bank");
    addAccount(db, "card", { kind: "credit_card" });

    const missingEnvelope = buildStatementInsights(
      db,
      input("card", {
        statementTotalCents: 1_000,
        paymentDueDate: "2026-07-20",
      }),
    );
    expect(missingEnvelope.ready && missingEnvelope.upcomingDue).toMatchObject({
      available: false,
      reason: expect.stringContaining("existing payment envelope"),
    });
    expect(db.select().from(schema.categories).all()).toHaveLength(0);

    const notCard = buildStatementInsights(
      db,
      input("bank", {
        statementTotalCents: 1_000,
        paymentDueDate: "2026-07-20",
      }),
    );
    expect(notCard.ready && notCard.upcomingDue).toMatchObject({
      available: false,
      reason: expect.stringContaining("credit-card account"),
    });
  });
});

describe("statement-origin recurrence discovery", () => {
  test("clusters monthly and annual charges with auditable evidence", () => {
    const db = makeDb();
    addAccount(db, "card", { kind: "credit_card" });
    for (const [id, date] of [
      ["music-june", "2026-06-01"],
      ["music-july", "2026-07-01"],
    ] as const) {
      addTxn(db, id, {
        accountId: "card",
        date,
        amountCents: -999,
        payeeName: id === "music-june" ? "Music  Plus" : "MUSIC-PLUS",
        origin: "statement",
        originRef: `statement:${id}`,
      });
    }
    for (const [id, date] of [
      ["storage-2025", "2025-07-01"],
      ["storage-2026", "2026-07-01"],
    ] as const) {
      addTxn(db, id, {
        accountId: "card",
        date,
        amountCents: -4_999,
        payeeName: "Cloud Storage",
        origin: "statement",
        originRef: `statement:${id}`,
      });
    }

    const result = buildStatementInsights(
      db,
      input("card", {
        lines: [
          lineFor("music-july", "2026-07-01", -999, "MUSIC-PLUS"),
          lineFor("storage-2026", "2026-07-01", -4_999, "Cloud Storage"),
        ],
      }),
    );
    expect(result.ready).toBe(true);
    if (!result.ready) return;
    expect(result.recurringCandidates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          cadence: "monthly",
          normalizedPayee: "music plus",
          amountCents: 999,
          evidence: {
            transactionIds: ["music-june", "music-july"],
            dates: ["2026-06-01", "2026-07-01"],
            intervalDays: [30],
          },
        }),
        expect.objectContaining({
          cadence: "annual",
          normalizedPayee: "cloud storage",
          amountCents: 4_999,
          evidence: {
            transactionIds: ["storage-2025", "storage-2026"],
            dates: ["2025-07-01", "2026-07-01"],
            intervalDays: [365],
          },
        }),
      ]),
    );
  });

  test("catches a single explicit annual fee but does not write a recurrence", () => {
    const db = makeDb();
    addAccount(db, "card", { kind: "credit_card" });
    addTxn(db, "fee", {
      accountId: "card",
      date: "2026-07-01",
      amountCents: -5_000,
      payeeName: "Card Annual Fee",
      origin: "statement",
      originRef: "statement:fee",
    });

    const result = buildStatementInsights(
      db,
      input("card", {
        lines: [lineFor("fee", "2026-07-01", -5_000, "Card Annual Fee")],
      }),
    );
    expect(result.ready).toBe(true);
    if (!result.ready) return;
    expect(result.recurringCandidates).toMatchObject([
      {
        cadence: "annual",
        basis: "fee-text",
        annualFeeCandidate: true,
        evidence: {
          transactionIds: ["fee"],
          dates: ["2026-07-01"],
          intervalDays: [],
        },
      },
    ]);
    expect(db.select().from(schema.recurrences).all()).toHaveLength(0);
  });
});

describe("emergency fund formula", () => {
  test("uses complete months and excludes transfers and inflows", () => {
    const db = makeDb();
    addAccount(db, "bank", { openingBalanceCents: 10_000 });
    addCategory(db, "essential");
    addTxn(db, "april", {
      accountId: "bank",
      categoryId: "essential",
      date: "2026-04-02",
      amountCents: -1_000,
    });
    addTxn(db, "may", {
      accountId: "bank",
      categoryId: "essential",
      date: "2026-05-02",
      amountCents: -3_000,
    });
    addTxn(db, "june", {
      accountId: "bank",
      categoryId: "essential",
      date: "2026-06-02",
      amountCents: -5_000,
    });
    addTxn(db, "transfer", {
      accountId: "bank",
      categoryId: "essential",
      date: "2026-05-03",
      amountCents: -90_000,
      transferGroupId: "transfer",
    });
    addTxn(db, "inflow", {
      accountId: "bank",
      categoryId: "essential",
      date: "2026-05-04",
      amountCents: 80_000,
    });
    // Current July is incomplete and does not enter the median.
    addTxn(db, "current", {
      accountId: "bank",
      categoryId: "essential",
      date: "2026-07-01",
      amountCents: -99_000,
    });

    const result = buildStatementInsights(
      db,
      input("bank", {
        targetMonths: 2,
        essentialCategoryIds: ["essential"],
        liquidAccountIds: ["bank"],
      }),
    );
    expect(result.ready).toBe(true);
    if (!result.ready) return;
    expect(result.emergencyFund).toMatchObject({
      available: true,
      historyStartMonth: "2026-04",
      historyEndMonth: "2026-06",
      monthlyEssentialOutflowCents: [1_000, 3_000, 5_000],
      medianMonthlyEssentialOutflowCents: 3_000,
      targetCents: 6_000,
      liquidOpeningBalanceCents: 10_000,
      // All top-level, non-virtual activity through asOf is balance activity.
      liquidActivityCents: -118_000,
      liquidBalanceCents: -108_000,
      gapCents: 114_000,
      formula: expect.stringContaining("median([1000, 3000, 5000])"),
    });
  });

  test("zero-fills missing months and computes even and odd medians", () => {
    const db = makeDb();
    addAccount(db, "bank");
    addCategory(db, "essential");
    addTxn(db, "april", {
      accountId: "bank",
      categoryId: "essential",
      date: "2026-04-02",
      amountCents: -100,
    });
    addTxn(db, "june", {
      accountId: "bank",
      categoryId: "essential",
      date: "2026-06-02",
      amountCents: -300,
    });

    addTxn(db, "adjustment", {
      accountId: "bank", categoryId: "essential", date: "2026-05-02",
      amountCents: -9_000, origin: "reconcile",
    });
    const even = buildStatementInsights(
      db,
      input("bank", {
        historyMonths: 4,
        essentialCategoryIds: ["essential"],
        liquidAccountIds: ["bank"],
      }),
    );
    expect(even.ready && even.emergencyFund).toMatchObject({
      monthlyEssentialOutflowCents: [0, 100, 0, 300],
      medianMonthlyEssentialOutflowCents: 50,
    });

    addTxn(db, "may", {
      accountId: "bank",
      categoryId: "essential",
      date: "2026-05-02",
      amountCents: -900,
    });
    const odd = buildStatementInsights(
      db,
      input("bank", {
        historyMonths: 3,
        essentialCategoryIds: ["essential"],
        liquidAccountIds: ["bank"],
      }),
    );
    expect(odd.ready && odd.emergencyFund).toMatchObject({
      monthlyEssentialOutflowCents: [100, 900, 300],
      medianMonthlyEssentialOutflowCents: 300,
    });
  });

  test("requires explicit selections and rejects unknown ids", () => {
    const db = makeDb();
    addAccount(db, "bank");
    addCategory(db, "essential");

    const unavailable = buildStatementInsights(db, input("bank"));
    expect(unavailable.ready && unavailable.emergencyFund).toMatchObject({
      available: false,
      reason: expect.stringContaining("selected explicitly"),
    });

    expect(() =>
      buildStatementInsights(
        db,
        input("bank", {
          essentialCategoryIds: ["unknown"],
          liquidAccountIds: ["bank"],
        }),
      ),
    ).toThrow(/essentialCategoryIds contains unknown ids/);
    expect(() =>
      buildStatementInsights(
        db,
        input("bank", {
          essentialCategoryIds: ["essential"],
          liquidAccountIds: ["unknown"],
        }),
      ),
    ).toThrow(/liquidAccountIds contains unknown ids/);
  });
});

test("validates ranges and dates once reconciliation is complete", () => {
  const db = makeDb();
  addAccount(db, "bank");
  expect(() =>
    buildStatementInsights(db, input("bank", { historyMonths: 2 })),
  ).toThrow(/historyMonths/);
  expect(() =>
    buildStatementInsights(db, input("bank", { targetMonths: 25 })),
  ).toThrow(/targetMonths/);
  expect(() =>
    buildStatementInsights(db, input("bank", { asOf: "2026-02-30" })),
  ).toThrow(/asOf/);
});

