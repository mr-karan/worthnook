import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import type { Db } from "../db/index.ts";
import { categories, rules, transactions } from "../db/schema.ts";
import { log } from "../log.ts";
import { newId, type DbOrTx } from "../repos/command.ts";
import { nowMs } from "../time.ts";

// A habit is THRESHOLD of the payee's last LEARN_LOOKBACK categorized transactions agreeing on one category.
const LEARN_LOOKBACK = 5;
const LEARN_THRESHOLD = 3;

export interface LearnCategoryArgs {
  payeeName?: string | null;
  categoryId?: string | null;
}

/** Best-effort: never throws into the caller, so a failure cannot break the categorize that triggered it. */
export function learnCategory(db: Db, args: LearnCategoryArgs): void {
  try {
    learnCategoryImpl(db, args);
  } catch (e) {
    log.warn("learn_category_failed", { err: e instanceof Error ? e.message : String(e) });
  }
}

function learnCategoryImpl(db: Db, args: LearnCategoryArgs): void {
  const categoryId = args.categoryId?.trim();
  if (!categoryId) return;

  const payeeName = args.payeeName?.trim() || null;
  // The learned condition matches on payee name, so one is required.
  if (!payeeName) return;

  const payeeFilter = sql`lower(${transactions.payeeName}) = ${payeeName.toLowerCase()}`;

  const recent = db
    .select({ categoryId: transactions.categoryId })
    .from(transactions)
    .where(
      and(
        payeeFilter,
        isNotNull(transactions.categoryId),
      ),
    )
    .orderBy(desc(transactions.date), desc(transactions.createdAt))
    .limit(LEARN_LOOKBACK)
    .all();

  if (recent.length < LEARN_THRESHOLD) return;

  // With a 5-row window a count of 3 or more is necessarily unique (3+3 > 5).
  const counts = new Map<string, number>();
  for (const r of recent) {
    if (!r.categoryId) continue;
    counts.set(r.categoryId, (counts.get(r.categoryId) ?? 0) + 1);
  }
  let topCategory: string | null = null;
  let topCount = 0;
  for (const [cat, n] of counts) {
    if (n > topCount) {
      topCount = n;
      topCategory = cat;
    }
  }
  if (!topCategory || topCount < LEARN_THRESHOLD) return;

  upsertLearnedRule(db, payeeName, topCategory);
}

/** Bypasses LEARN_THRESHOLD after a person fixes a category; only LEARNED rules are repointed, never user rules. */
export function relearnCategory(
  db: DbOrTx,
  args: { payeeName: string; categoryId: string },
): void {
  const payeeName = args.payeeName.trim();
  const categoryId = args.categoryId.trim();
  if (!payeeName || !categoryId) return;
  upsertLearnedRule(db, payeeName, categoryId);
}

/** One learned rule per payee, with the single condition {field:'payee', op:'is', value:<normalized name>}. */
function upsertLearnedRule(
  db: DbOrTx,
  payeeName: string,
  categoryId: string,
): void {
  const normalized = payeeName.trim().toLowerCase();

  const learnedRows = db
    .select()
    .from(rules)
    .where(eq(rules.triggerType, "learned"))
    .all();

  const existing = learnedRows.find((row) => {
    try {
      const trigger = JSON.parse(row.triggerPayload) as {
        conditions?: { field?: string; op?: string; value?: unknown }[];
      };
      const conds = Array.isArray(trigger?.conditions) ? trigger.conditions : [];
      return conds.some(
        (c) =>
          c &&
          c.field === "payee" &&
          c.op === "is" &&
          typeof c.value === "string" &&
          c.value.trim().toLowerCase() === normalized,
      );
    } catch {
      return false;
    }
  });

  const actionPayload = JSON.stringify({
    actions: [{ type: "set_category", value: categoryId }],
  });
  const at = nowMs();

  if (existing) {
    // Habit changed: repoint the existing rule instead of adding a duplicate.
    db.update(rules)
      .set({ actionPayload, updatedAt: at })
      .where(eq(rules.id, existing.id))
      .run();
    return;
  }

  const category = db
    .select({ name: categories.name })
    .from(categories)
    .where(eq(categories.id, categoryId))
    .get();
  const label = category?.name ?? categoryId;

  db.insert(rules)
    .values({
      id: newId(),
      name: `Learned: ${payeeName} → ${label}`,
      enabled: true,
      stage: "main",
      priority: 100,
      triggerType: "learned",
      triggerPayload: JSON.stringify({
        match: "all",
        conditions: [{ field: "payee", op: "is", value: normalized }],
      }),
      actionPayload,
      createdAt: at,
      updatedAt: at,
    })
    .run();
}
