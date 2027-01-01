import type { Change, ChangedRow, Values } from "@/api/changes";
import { monthTitle, parseIsoDate } from "@/lib/dates";
import { fmtExact } from "@/lib/money";
import { formatPeriodDate } from "@/pages/overview/periodDates";

export interface Names { categories: ReadonlyMap<string, string>; accounts: ReadonlyMap<string, string> }

/** Where the operation's own name would not say what happened. */
const OPERATIONS: Record<string, string> = {
  make_changes: "Several changes together", undo_change: "Undo", undo_app: "Undo an app’s change", undo_expense: "Undo an agent’s expense",
  undo_expense_token: "Undo an agent’s expenses", bulk_update_transactions: "Update transactions together", bulk_delete_transactions: "Delete transactions together", tag_matching_transactions: "Tag transactions",
  assign_budget: "Assign money", move_budget: "Move money", auto_assign: "Auto-Assign", bootstrap_ledger: "Set up the ledger",
  convert_to_transfer: "Turn into a transfer", import_actual: "Import from Actual",
};

export function operationText(operation: string | null): string {
  if (!operation) return "Change";
  return OPERATIONS[operation] ?? operation[0]!.toUpperCase() + operation.slice(1).replaceAll("_", " ");
}

const FIELDS: Record<string, string> = {
  name: "Name", payeeName: "Payee", amountCents: "Amount", assignedCents: "Assigned", openingBalanceCents: "Opening balance", date: "Date",
  nextDueDate: "Due", dueDate: "Due", categoryId: "Category", accountId: "Account", notes: "Notes", tags: "Tags", location: "Place", cleared: "Cleared", reconciledAt: "Balance checked",
  archived: "Archived", hidden: "Hidden", autopay: "Autopay", active: "Active", cadence: "Repeats", salaryDay: "Month starts on",
  currencyCode: "Currency", timezone: "Timezone",
};
const YES_NO = new Set(["cleared", "reconciledAt", "archived", "hidden", "autopay", "active"]);
/** What identifies a row that was added or deleted. */
const FACTS = ["amountCents", "assignedCents", "openingBalanceCents", "date", "nextDueDate", "categoryId", "accountId"];
const TABLES: Record<string, string> = {
  transactions: "Transaction", recurrences: "Bill", accounts: "Account", categories: "Category", category_groups: "Group", budgets: "Plan amount",
  category_targets: "Target", saved_reports: "Report", settings: "Settings",
};
/** It follows from the transaction in the same change. */
const UNSHOWN = new Set(["payee_categories", "bootstrap_receipts"]);

function valueText(field: string, value: string | number | null | undefined, names: Names): string {
  if (field === "categoryId") return value ? names.categories.get(String(value)) ?? "another category" : "Uncategorised";
  if (value === null || value === undefined || value === "" || value === "[]") return "none";
  if (field === "accountId") return names.accounts.get(String(value)) ?? "another account";
  if (field.endsWith("Cents")) return fmtExact(Number(value));
  if (YES_NO.has(field)) return value ? "yes" : "no";
  if (field === "date" || field.endsWith("Date")) return formatPeriodDate(String(value));
  if (field === "location") return (JSON.parse(String(value)) as { name: string | null }).name ?? "on the map";
  if (field === "tags") return (JSON.parse(String(value)) as string[]).join(", ");
  return String(value);
}

function rowName({ table, key, name, before, after }: ChangedRow, names: Names): string {
  if (name) return name;
  const category = key.categoryId ? names.categories.get(String(key.categoryId)) : undefined;
  const month = key.month ?? key.startMonth;
  const what = category ?? (table === "transactions" && (after ?? before)?.transferAccountId ? "Transfer" : TABLES[table] ?? "Item");
  const first = month ? parseIsoDate(`${month}-01`) : null;
  return first ? `${what} (${monthTitle(first)})` : what;
}

function edits(before: NonNullable<Values>, after: NonNullable<Values>, names: Names): string {
  return Object.keys(FIELDS).filter((field) => before[field] !== after[field] && (field in before || field in after))
    .map((field) => `${FIELDS[field]} ${valueText(field, before[field], names)} → ${valueText(field, after[field], names)}`).join(", ");
}

/** What the change did, a line for each row the server sent, then how many more there are. */
export function changeLines({ rows, rowCounts, operation }: Pick<Change, "rows" | "rowCounts" | "operation">, names: Names): string[] {
  const shown = rows.filter((row) => !UNSHOWN.has(row.table));
  // The operation's own name says so when it only adds or deletes.
  const obvious = /^(create|delete|add)_/.test(operation ?? "");
  const lines = shown.map((row) => {
    const { before, after } = row;
    const name = rowName(row, names);
    const { amountCents } = row;
    if (before && after) {
      const changed = edits(before, after, names);
      // An edit that shows the amount before and after needs no other amount.
      const which = amountCents === undefined || before.amountCents !== after.amountCents ? name : `${name} (${fmtExact(amountCents)})`;
      return `${which}: ${changed || "updated"}`;
    }
    const values = (after ?? before)!;
    const facts = FACTS.filter((field) => values[field] !== undefined && values[field] !== null).map((field) => valueText(field, values[field], names));
    return [obvious ? name : `${after ? "Added" : "Deleted"} ${name}`, ...facts].join(" · ");
  });
  const total = Object.entries(rowCounts).reduce((sum, [table, count]) => UNSHOWN.has(table) ? sum : sum + count, 0);
  if (total > shown.length) lines.push(`and ${(total - shown.length).toLocaleString()} more`);
  return lines;
}
