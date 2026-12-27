import { canonicalCreditCardPaymentCategoryId } from "../canonical_ids.ts";
import { addMonths, monthsBetween } from "../time.ts";
import type { DbOrTx } from "../repos/command.ts";
import { computeBudgetPlan } from "../repos/budget.ts";
import type { Entry, Known } from "./write.ts";

const sum = (values: Iterable<number>) => [...values].reduce((total, cents) => total + cents, 0);

type Row = Pick<Entry, "row" | "account" | "date" | "amountCents" | "category">;

/** Actual's own figures for one month, worked out the way Actual does it, from all of the file or only the part that is imported. */
function actualMonth(entries: Row[], accounts: Known["accounts"], known: Known, month: string) {
  const here = new Set(entries.map(e => e.row));
  const linked = new Set(known.pairs.filter(pair => pair.every(row => here.has(row))).flat());
  const past = entries.filter(e => e.date.slice(0, 7) <= month);
  const moves = new Map<string, Map<string, { cents: number; carries: boolean }>>();
  const at = (category: string, when: string) => {
    const months = moves.get(category) ?? new Map<string, { cents: number; carries: boolean }>();
    moves.set(category, months);
    const cell = months.get(when) ?? { cents: 0, carries: false };
    months.set(when, cell);
    return cell;
  };
  let withoutCategory = 0;
  for (const e of past) {
    if (e.category && known.categories.has(e.category)) at(e.category, e.date.slice(0, 7)).cents += e.amountCents;
    else if (!linked.has(e.row)) withoutCategory += e.amountCents;
  }
  for (const { month: when, category, cents, carries } of known.plan!.assigned) {
    if (when > month) continue;
    const cell = at(category, when);
    cell.cents += cents;
    cell.carries = carries;
  }
  const first = [...moves.values()].flatMap(months => [...months.keys()]).reduce((min, when) => when < min ? when : min, month);
  const months = Array.from({ length: monthsBetween(first, month) + 1 }, (_, i) => addMonths(first, i));
  const available = new Map<string, number>();
  for (const [name, { group }] of known.categories) {
    if (group.isIncome) continue;
    let left = 0, carries = false;
    for (const when of months) {
      const cell = moves.get(name)?.get(when);
      // A debt starts the next month at 0, unless the person chose to carry it over.
      left = (left < 0 && !carries ? 0 : left) + (cell?.cents ?? 0);
      carries = cell?.carries ?? false;
    }
    available.set(name, left);
  }
  const held = known.plan!.held.get(month) ?? 0;
  const total = sum([...accounts.values()].map(a => a.openingBalanceCents)) + sum(past.map(e => e.amountCents));
  return { available, held, withoutCategory, ready: total - withoutCategory - held - sum(available.values()) };
}

/** Both apps' figures for one month, and what each difference in Ready to Assign comes from. */
export function comparePlans(tx: DbOrTx, imported: Entry[], known: Known, cards: { id: string; name: string }[], idOf: (category: string) => string, skipped: Set<string>, month: string, today: string) {
  const actual = actualMonth(known.all, known.accounts, known, month);
  // Everything a person left out makes one cause. The others compare only what both apps then hold.
  const kept = new Map([...known.accounts].filter(([name]) => !skipped.has(name)));
  const entries = imported.filter(e => kept.has(e.account));
  const same = actualMonth(entries, kept, known, month);
  const plan = computeBudgetPlan(tx, month, today);
  const cells = new Map(plan.groups.flatMap(g => g.categories.map(c => [c.categoryId, c])));
  const payments = new Set(cards.map(card => canonicalCreditCardPaymentCategoryId(card.id)));
  const envelopes = [...payments].map(id => cells.get(id)?.availableCents ?? 0);
  const names = new Set(cards.map(card => card.name));
  const debt = -sum([...known.accounts].filter(([name]) => names.has(name)).map(([, a]) => a.openingBalanceCents))
    - sum(entries.filter(e => names.has(e.account) && e.date.slice(0, 7) <= month).map(e => e.amountCents));
  // Two categories of the file can go to the same one here.
  const sources = Map.groupBy(actual.available.keys(), idOf);
  // A refund can also go to a category the file does not have.
  for (const id of cells.keys()) if (!sources.has(id) && !payments.has(id)) sources.set(id, []);
  const categories = [...sources].map(([id, names]) => ({ name: names.join(", ") || cells.get(id)!.categoryName,
    actualCents: sum(names.map(name => actual.available.get(name)!)), sameCents: sum(names.map(name => same.available.get(name)!)),
    cents: cells.get(id)?.availableCents ?? 0 }));
  const causes = {
    cardDebtCents: debt - sum(envelopes) - sum([...cells.values()].map(c => c.creditOverspentCents)),
    categoriesCents: sum(categories.map(c => c.sameCents - c.cents)),
    withoutCategoryCents: same.withoutCategory, heldCents: same.held,
    laterMonthsCents: -plan.readyToAssignParts.laterAssignedCents, leftOutCents: same.ready - actual.ready,
  };
  return { month, readyCents: plan.readyToAssign, actualReadyCents: actual.ready, ...causes,
    unexplainedCents: plan.readyToAssign - actual.ready - sum(Object.values(causes)),
    categories: categories.filter(c => c.actualCents !== c.cents).map(({ name, actualCents, cents }) => ({ name, actualCents, cents })) };
}
