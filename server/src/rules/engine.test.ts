import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { beforeEach, describe, expect, test } from "vitest";

import * as schema from "../db/schema.ts";
import type { Db } from "../db/index.ts";
import {
  runRules,
  runRulesForWrite,
  runRulesForWriteTraced,
  runRulesTraced,
} from "./engine.ts";
import type { Condition, Stage } from "./conditions.ts";
import type { Action } from "./actions.ts";
import { memoryDatabase } from "../db/test_database.ts";

function makeDb(): Db {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  return db as unknown as Db;
}

let seq = 0;
function addRule(
  db: Db,
  o: {
    name?: string;
    triggerType?: string;
    enabled?: boolean;
    priority?: number;
    stage?: Stage;
    match?: "all" | "any";
    conditions?: Condition[];
    actions?: Action[];
    createdAt?: number;
  },
) {
  db.insert(schema.rules)
    .values({
      id: `rule-${seq++}`,
      name: o.name ?? "r",
      enabled: o.enabled ?? true,
      stage: o.stage ?? "main",
      priority: o.priority ?? 100,
      triggerType: o.triggerType ?? "user",
      triggerPayload: JSON.stringify({
        match: o.match ?? "all",
        conditions: o.conditions ?? [],
      }),
      actionPayload: JSON.stringify({ actions: o.actions ?? [] }),
      createdAt: o.createdAt ?? Date.now(),
      updatedAt: Date.now(),
    })
    .run();
}

let db: Db;
beforeEach(() => {
  seq = 0;
  db = makeDb();
});

describe("runRules", () => {
  test("applies a matching rule's actions", () => {
    addRule(db, {
      conditions: [{ field: "payee", op: "contains", value: "blink" }],
      actions: [{ type: "set_category", value: "cat-groceries" }],
    });
    const out = runRules(db, { payeeName: "Blinkit", categoryId: null });
    expect(out.categoryId).toBe("cat-groceries");
  });

  test("maps an SMS body to an account", () => {
    addRule(db, {
      conditions: [{ field: "smsBody", op: "contains", value: "Kotak UPI" }],
      actions: [{ type: "set_account", value: "acc-kotak" }],
    });
    expect(runRules(db, { smsBody: "Paid with KOTAK UPI" }).accountId).toBe("acc-kotak");
  });

  test("skips a rule whose conditions don't match", () => {
    addRule(db, {
      conditions: [{ field: "payee", op: "is", value: "zomato" }],
      actions: [{ type: "set_category", value: "cat-food" }],
    });
    const out = runRules(db, { payeeName: "Blinkit", categoryId: "keep" });
    expect(out.categoryId).toBe("keep");
  });

  test("disabled rules are skipped", () => {
    addRule(db, {
      enabled: false,
      conditions: [{ field: "payee", op: "is", value: "blinkit" }],
      actions: [{ type: "set_category", value: "should-not-apply" }],
    });
    const out = runRules(db, { payeeName: "Blinkit", categoryId: "keep" });
    expect(out.categoryId).toBe("keep");
  });

  test("stage order: pre → main → post (later stage wins the same field)", () => {
    // All match; each sets a different payee. Last one applied wins.
    addRule(db, { stage: "post", actions: [{ type: "set_payee", value: "from-post" }] });
    addRule(db, { stage: "pre", actions: [{ type: "set_payee", value: "from-pre" }] });
    addRule(db, { stage: "main", actions: [{ type: "set_payee", value: "from-main" }] });
    const out = runRules(db, { payeeName: "orig" });
    expect(out.payeeName).toBe("from-post");
  });

  test("priority order within a stage: lower priority runs first (later wins)", () => {
    addRule(db, { stage: "main", priority: 200, actions: [{ type: "set_payee", value: "p200" }] });
    addRule(db, { stage: "main", priority: 50, actions: [{ type: "set_payee", value: "p50" }] });
    const out = runRules(db, { payeeName: "orig" });
    expect(out.payeeName).toBe("p200");
  });

  test("threads txn through multiple rules (categorize, then note)", () => {
    addRule(db, {
      priority: 10,
      conditions: [{ field: "payee", op: "contains", value: "blink" }],
      actions: [{ type: "set_category", value: "cat-groceries" }],
    });
    addRule(db, {
      priority: 20,
      conditions: [{ field: "category", op: "is", value: "cat-groceries" }],
      actions: [{ type: "set_notes", value: { mode: "replace", text: "groceries run" } }],
    });
    const out = runRules(db, { payeeName: "Blinkit", categoryId: null, notes: null });
    expect(out.categoryId).toBe("cat-groceries");
    expect(out.notes).toBe("groceries run");
  });

  test("match=any applies when at least one condition holds", () => {
    addRule(db, {
      match: "any",
      conditions: [
        { field: "payee", op: "is", value: "zomato" },
        { field: "amount", op: "outflow" },
      ],
      actions: [{ type: "set_category", value: "cat-x" }],
    });
    const out = runRules(db, { payeeName: "Blinkit", amountCents: -100, categoryId: null });
    expect(out.categoryId).toBe("cat-x");
  });

  test("a malformed rule row is skipped, others still run", () => {
    db.insert(schema.rules)
      .values({
        id: "bad",
        name: "bad",
        enabled: true,
        priority: 1,
        triggerType: "user",
        triggerPayload: "{not json",
        actionPayload: "{not json",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      .run();
    addRule(db, {
      priority: 2,
      conditions: [{ field: "payee", op: "is", value: "blinkit" }],
      actions: [{ type: "set_category", value: "cat-ok" }],
    });
    const out = runRules(db, { payeeName: "Blinkit", categoryId: null });
    expect(out.categoryId).toBe("cat-ok");
  });

  test("no rules: returns txn unchanged", () => {
    const txn = { payeeName: "Blinkit", categoryId: "c" };
    expect(runRules(db, txn)).toEqual(txn);
  });
});

describe("runRulesForWrite", () => {
  test("a rule fills a field the caller left unset", () => {
    addRule(db, {
      conditions: [{ field: "payee", op: "contains", value: "blink" }],
      actions: [{ type: "set_category", value: "cat-groceries" }],
    });
    const out = runRulesForWrite(
      db,
      { payeeName: "Blinkit", categoryId: null },
      new Set(),
    );
    expect(out.categoryId).toBe("cat-groceries");
  });

  test("an explicit caller field wins over a rule's suggestion", () => {
    addRule(db, {
      conditions: [{ field: "payee", op: "contains", value: "blink" }],
      actions: [{ type: "set_category", value: "cat-groceries" }],
    });
    const out = runRulesForWrite(
      db,
      { payeeName: "Blinkit", categoryId: "user-chose-this" },
      new Set(["categoryId"]),
    );
    expect(out.categoryId).toBe("user-chose-this");
  });

  test("explicit fields only protect themselves; rules still chain and fill others", () => {
    addRule(db, {
      priority: 10,
      conditions: [{ field: "payee", op: "contains", value: "blink" }],
      actions: [{ type: "set_category", value: "cat-groc" }],
    });
    addRule(db, {
      priority: 20,
      conditions: [{ field: "category", op: "is", value: "cat-groc" }],
      actions: [
        { type: "set_notes", value: { mode: "replace", text: "groceries run" } },
      ],
    });
    // categoryId is explicit → protected; but the engine still threaded through
    // (saw its own intermediate cat-groc) so the notes rule fills notes.
    const out = runRulesForWrite(
      db,
      { payeeName: "Blinkit", categoryId: "user", notes: null },
      new Set(["categoryId"]),
    );
    expect(out.categoryId).toBe("user");
    expect(out.notes).toBe("groceries run");
  });

  test("no explicit fields = behaves exactly like runRules", () => {
    addRule(db, {
      conditions: [{ field: "payee", op: "contains", value: "blink" }],
      actions: [{ type: "set_payee", value: "Blinkit Store" }],
    });
    const txn = { payeeName: "Blinkit", categoryId: null };
    expect(runRulesForWrite(db, txn, new Set())).toEqual(runRules(db, txn));
  });
});

describe("runRulesTraced", () => {
  test("returns the firing rule and the field it moved", () => {
    db.insert(schema.rules)
      .values({
        id: "rule-groc",
        name: "Blinkit → Groceries",
        enabled: true,
        stage: "main",
        priority: 100,
        triggerType: "user",
        triggerPayload: JSON.stringify({
          match: "all",
          conditions: [{ field: "payee", op: "contains", value: "blink" }],
        }),
        actionPayload: JSON.stringify({
          actions: [{ type: "set_category", value: "cat-groceries" }],
        }),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      .run();
    const { txn, trace } = runRulesTraced(db, {
      payeeName: "Blinkit",
      categoryId: null,
    });
    expect(txn.categoryId).toBe("cat-groceries");
    expect(trace).toHaveLength(1);
    expect(trace[0]).toMatchObject({
      ruleId: "rule-groc",
      ruleName: "Blinkit → Groceries",
      triggerType: "user",
    });
    expect(trace[0]?.changes).toEqual([
      { field: "categoryId", before: null, after: "cat-groceries" },
    ]);
  });

  test("a matching rule that changes nothing records no application", () => {
    addRule(db, {
      conditions: [{ field: "payee", op: "contains", value: "blink" }],
      actions: [{ type: "set_category", value: "cat-x" }],
    });
    // The row already has cat-x, so the set_category is a no-op → no trace.
    const { trace } = runRulesTraced(db, {
      payeeName: "Blinkit",
      categoryId: "cat-x",
    });
    expect(trace).toEqual([]);
  });
});

describe("runRulesForWriteTraced", () => {
  test("drops trace entries for a field the caller chose explicitly", () => {
    addRule(db, {
      conditions: [{ field: "payee", op: "contains", value: "blink" }],
      actions: [{ type: "set_category", value: "cat-groceries" }],
    });
    // categoryId is explicit → the rule's category must not be claimed as
    // provenance, even though the engine still ran.
    const { txn, trace } = runRulesForWriteTraced(
      db,
      { payeeName: "Blinkit", categoryId: "user-chose" },
      new Set(["categoryId"]),
    );
    expect(txn.categoryId).toBe("user-chose");
    expect(trace).toEqual([]);
  });

  test("keeps trace entries for fields the caller did NOT name", () => {
    addRule(db, {
      conditions: [{ field: "payee", op: "contains", value: "blink" }],
      actions: [{ type: "set_category", value: "cat-groceries" }],
    });
    const { trace } = runRulesForWriteTraced(
      db,
      { payeeName: "Blinkit", categoryId: null },
      new Set(["payeeName"]),
    );
    expect(trace).toHaveLength(1);
    expect(trace[0]?.changes).toEqual([
      { field: "categoryId", before: null, after: "cat-groceries" },
    ]);
  });
});

 test.each([true, false])("user rules beat learned rules regardless of creation order (%s)", (userFirst) => {
  addRule(db, { triggerType: "user", createdAt: userFirst ? 1 : 2,
    actions: [{ type: "set_category", value: "food" }] });
  addRule(db, { triggerType: "learned", createdAt: userFirst ? 2 : 1,
    actions: [{ type: "set_category", value: "fun" }] });
  expect(runRules(db, { payeeName: "Swiggy" }).categoryId).toBe("food");
});
