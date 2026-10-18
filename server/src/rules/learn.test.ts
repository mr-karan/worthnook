import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vitest";

import * as schema from "../db/schema.ts";
import type { Db } from "../db/index.ts";
import { runRules } from "./engine.ts";
import { learnCategory } from "./learn.ts";
import { memoryDatabase } from "../db/test_database.ts";

function makeDb(): Db {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  return db as unknown as Db;
}

let txSeq = 0;
function addTxn(
  db: Db,
  o: {
    payeeName?: string | null;
    categoryId?: string | null;
    date?: string;
  },
) {
  const at = Date.now() + txSeq;
  db.insert(schema.transactions)
    .values({
      id: `tx-${txSeq++}`,
      accountId: "acct-1",
      categoryId: o.categoryId ?? null,
      payeeName: o.payeeName ?? null,
      amountCents: -100,
      date: o.date ?? "2026-07-01",
      createdAt: at,
      updatedAt: at,
    })
    .run();
}

function learnedRules(db: Db) {
  return db
    .select()
    .from(schema.rules)
    .where(eq(schema.rules.triggerType, "learned"))
    .all()
    .map((r) => ({
      ...r,
      trigger: JSON.parse(r.triggerPayload) as {
        conditions: { field: string; op: string; value: unknown }[];
      },
      action: JSON.parse(r.actionPayload) as {
        actions: { type: string; value: unknown }[];
      },
    }));
}

let db: Db;
beforeEach(() => {
  txSeq = 0;
  db = makeDb();
});

describe("learnCategory", () => {
  test("3-of-5 threshold: learns a rule when ≥3 recent txns agree", () => {
    // 3 in cat-X, 2 in cat-Y among the last 5.
    addTxn(db, { payeeName: "Zomato", categoryId: "cat-X" });
    addTxn(db, { payeeName: "Zomato", categoryId: "cat-X" });
    addTxn(db, { payeeName: "Zomato", categoryId: "cat-X" });
    addTxn(db, { payeeName: "Zomato", categoryId: "cat-Y" });
    addTxn(db, { payeeName: "Zomato", categoryId: "cat-Y" });

    learnCategory(db, { payeeName: "Zomato", categoryId: "cat-X" });

    const rules = learnedRules(db);
    expect(rules).toHaveLength(1);
    expect(rules[0]!.trigger.conditions).toEqual([
      { field: "payee", op: "is", value: "zomato" },
    ]);
    expect(rules[0]!.action.actions).toEqual([
      { type: "set_category", value: "cat-X" },
    ]);
  });

  test("below threshold: only 2 agree → no rule", () => {
    addTxn(db, { payeeName: "Zomato", categoryId: "cat-X" });
    addTxn(db, { payeeName: "Zomato", categoryId: "cat-X" });
    addTxn(db, { payeeName: "Zomato", categoryId: "cat-Y" });

    learnCategory(db, { payeeName: "Zomato", categoryId: "cat-X" });

    expect(learnedRules(db)).toHaveLength(0);
  });

  test("update-in-place: habit change repoints the existing rule, no duplicate", () => {
    addTxn(db, { payeeName: "Zomato", categoryId: "cat-X" });
    addTxn(db, { payeeName: "Zomato", categoryId: "cat-X" });
    addTxn(db, { payeeName: "Zomato", categoryId: "cat-X" });
    learnCategory(db, { payeeName: "Zomato", categoryId: "cat-X" });

    let rules = learnedRules(db);
    expect(rules).toHaveLength(1);
    const originalId = rules[0]!.id;

    // Habit shifts to cat-Y: three newer cat-Y txns now dominate the last 5.
    addTxn(db, { payeeName: "Zomato", categoryId: "cat-Y" });
    addTxn(db, { payeeName: "Zomato", categoryId: "cat-Y" });
    addTxn(db, { payeeName: "Zomato", categoryId: "cat-Y" });
    learnCategory(db, { payeeName: "Zomato", categoryId: "cat-Y" });

    rules = learnedRules(db);
    expect(rules).toHaveLength(1);
    expect(rules[0]!.id).toBe(originalId);
    expect(rules[0]!.action.actions).toEqual([
      { type: "set_category", value: "cat-Y" },
    ]);
  });

  test("learned rule then applies via runRules on a fresh txn", () => {
    addTxn(db, { payeeName: "Zomato", categoryId: "cat-X" });
    addTxn(db, { payeeName: "Zomato", categoryId: "cat-X" });
    addTxn(db, { payeeName: "Zomato", categoryId: "cat-X" });
    learnCategory(db, { payeeName: "Zomato", categoryId: "cat-X" });

    // A brand-new, uncategorized txn for the same payee gets categorized.
    const out = runRules(db, { payeeName: "Zomato", categoryId: null });
    expect(out.categoryId).toBe("cat-X");
  });

  test("learning does not clobber a user rule", () => {
    db.insert(schema.rules)
      .values({
        id: "user-rule-1",
        name: "user: zomato",
        enabled: true,
        stage: "main",
        priority: 100,
        triggerType: "user",
        triggerPayload: JSON.stringify({
          match: "all",
          conditions: [{ field: "payee", op: "is", value: "zomato" }],
        }),
        actionPayload: JSON.stringify({
          actions: [{ type: "set_category", value: "cat-user" }],
        }),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      .run();

    addTxn(db, { payeeName: "Zomato", categoryId: "cat-X" });
    addTxn(db, { payeeName: "Zomato", categoryId: "cat-X" });
    addTxn(db, { payeeName: "Zomato", categoryId: "cat-X" });
    learnCategory(db, { payeeName: "Zomato", categoryId: "cat-X" });

    const userRule = db
      .select()
      .from(schema.rules)
      .where(eq(schema.rules.id, "user-rule-1"))
      .get()!;
    expect(JSON.parse(userRule.actionPayload).actions).toEqual([
      { type: "set_category", value: "cat-user" },
    ]);
    expect(learnedRules(db)).toHaveLength(1);
  });
});
