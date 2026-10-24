import { and, desc, eq, isNotNull, sql } from "drizzle-orm";

import type { DbOrTx } from "../repos/command.ts";
import { categories, categoryGroups, transactions } from "../db/schema.ts";
import { matchUnique } from "../ai/name_matching.ts";
import { staticCategoryForPayee } from "../ai/payee_rules.ts";
import { runRules } from "../rules/engine.ts";
import { cardChargeCategoryName, classifyCardCharge } from "./card_charges.ts";
import { isOrdinaryFlow } from "./predicates.ts";

export type CategorySuggestionSource = "rule" | "dictionary" | "history";

export interface CategorySuggestion {
  categoryId: string;
  source: CategorySuggestionSource;
}

const HISTORY_LOOKBACK = 50;

function knownCategoryIds(db: DbOrTx): Set<string> {
  const rows = db.select({ id: categories.id }).from(categories).all();
  return new Set(rows.map((r) => r.id));
}

/** Transfers and adjustments never count toward the habit. */
export function historicalCategoryForPayee(
  db: DbOrTx,
  payeeName: string | null | undefined,
  known?: Set<string>,
): string | null {
  const name = payeeName?.trim();
  if (!name) return null;
  const rows = db
    .select({ categoryId: transactions.categoryId })
    .from(transactions)
    .where(
      and(
        sql`lower(${transactions.payeeName}) = ${name.toLowerCase()}`,
        isNotNull(transactions.categoryId),
        isOrdinaryFlow(),
      ),
    )
    .orderBy(desc(transactions.date))
    .limit(HISTORY_LOOKBACK)
    .all();
  if (rows.length === 0) return null;
  const ids = known ?? knownCategoryIds(db);
  const counts = new Map<string, number>();
  for (const row of rows) {
    const id = row.categoryId;
    if (!id || !ids.has(id)) continue;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  if (counts.size === 0) return null;
  let best: string | null = null;
  let bestCount = 0;
  let total = 0;
  for (const [id, count] of counts) {
    total += count;
    if (count > bestCount) {
      best = id;
      bestCount = count;
    }
  }
  // Under 60% of the last 50 is not a habit.
  if (best === null || bestCount * 5 < total * 3) return null;
  return best;
}

/** Rules first, so a preview matches what a create applies. */
export function suggestCategory(
  db: DbOrTx,
  input: { payeeName?: string | null; notes?: string | null },
): CategorySuggestion | null {
  const ruled = runRules(db, {
    payeeName: input.payeeName ?? null,
    categoryId: null,
    notes: input.notes ?? null,
  });
  const resolved = resolveCategory(db, { ruledCategoryId: ruled.categoryId, payeeName: ruled.payeeName });
  if (resolved.categoryId === null || resolved.source === "none" || resolved.source === "hint") return null;
  return { categoryId: resolved.categoryId, source: resolved.source };
}

export function resolveCategory(
  db: DbOrTx,
  input: {
    ruledCategoryId?: string | null;
    hint?: string | null;
    hintId?: string | null;
    payeeName?: string | null;
    /** The row's card narration; an EMI or card fee outranks the model's hint. */
    charge?: { notes: string | null; amountCents: number; accountKind: string };
    categories?: { id: string; name: string }[];
    /** An inflow whose evidence does not say refund: a guess may only name an income category, since a spending one makes it a refund. */
    income?: boolean;
  },
): { categoryId: string | null; source: "rule" | "hint" | "dictionary" | "history" | "none" } {
  const all = input.categories ?? db.select({ id: categories.id, name: categories.name }).from(categories).all();
  const allKnown = new Set(all.map(category => category.id));
  if (input.ruledCategoryId && allKnown.has(input.ruledCategoryId)) return { categoryId: input.ruledCategoryId, source: "rule" };
  if (input.charge) {
    const kind = classifyCardCharge({ payeeName: input.payeeName ?? null, ...input.charge });
    const charge = matchUnique(cardChargeCategoryName(kind), all);
    if (charge) return { categoryId: charge, source: "dictionary" };
  }
  const list = input.income ? all.filter((category) => incomeCategoryIds(db).has(category.id)) : all;
  const known = new Set(list.map(category => category.id));
  const hint = input.hintId && known.has(input.hintId) ? input.hintId : matchUnique(input.hint, list);
  if (hint) return { categoryId: hint, source: "hint" };
  const dictionary = matchUnique(staticCategoryForPayee(input.payeeName), list);
  if (dictionary) return { categoryId: dictionary, source: "dictionary" };
  const history = historicalCategoryForPayee(db, input.payeeName, known);
  return { categoryId: history, source: history ? "history" : "none" };
}

function incomeCategoryIds(db: DbOrTx): Set<string> {
  return new Set(db.select({ id: categories.id }).from(categories)
    .innerJoin(categoryGroups, eq(categoryGroups.id, categories.groupId))
    .where(eq(categoryGroups.isIncome, true)).all().map((row) => row.id));
}
