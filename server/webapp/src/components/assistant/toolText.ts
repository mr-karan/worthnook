// What a tool call does, in words a person checks before approving it. The
// assistant's arguments are model output: names shown here come from the
// household's own lists, and an id the lists do not hold is shown as unknown.

import { fmtCents, fmtOther } from "@/lib/money";

export interface Lookup {
  account: (id: unknown) => { name: string; currencyCode: string } | undefined;
  category: (id: unknown) => string | undefined;
}

type Args = Record<string, unknown>;

const READ_TITLES: Record<string, string> = {
  get_context: "Read accounts and categories",
  search_transactions: "Searched transactions",
  get_transaction: "Read a transaction",
  get_overview: "Read spending and income",
  get_budget_plan: "Read the plan",
  get_standing: "Read Where you stand",
  get_net_position: "Read balances and net position",
  get_spending_report: "Read the spending breakdown",
  get_spending_trends: "Read spending trends",
  get_income_expense: "Read income and expenses",
  list_upcoming_bills: "Read upcoming bills",
  list_payees: "Read payee names",
};

export const WRITE_TOOLS = new Set([
  "record_transaction", "create_transfer", "correct_transaction",
  "set_transaction_category", "set_transaction_tags", "assign_budget", "move_budget",
]);

export const PAGE_PATHS: Record<string, { path: string; label: string }> = {
  overview: { path: "/overview", label: "Overview" },
  activity: { path: "/transactions", label: "Activity" },
  plan: { path: "/budget", label: "Plan" },
  accounts: { path: "/accounts", label: "Accounts" },
  insights: { path: "/insights", label: "Insights" },
  rules: { path: "/rules", label: "Rules" },
  settings: { path: "/settings", label: "Settings" },
};

function integer(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function accountMoney(cents: number | null, accountId: unknown, lookup: Lookup): string {
  if (cents === null) return "an unknown amount";
  const account = lookup.account(accountId);
  return account ? fmtOther(Math.abs(cents), account.currencyCode) : fmtCents(Math.abs(cents));
}

function accountName(id: unknown, lookup: Lookup): string {
  return lookup.account(id)?.name ?? "an unknown account";
}

function categoryName(id: unknown, lookup: Lookup): string {
  return lookup.category(id) ?? "an unknown category";
}

/** One line naming what the call does. For a write it is the approval question's subject. */
export function toolTitle(name: string, args: Args, lookup: Lookup): string {
  const read = READ_TITLES[name];
  if (read) return read;
  const date = text(args.date);
  const on = date ? ` on ${date}` : "";
  switch (name) {
    case "record_transaction": {
      const cents = integer(args.amountCents);
      const payee = text(args.payeeName);
      const verb = cents !== null && cents > 0 ? "Record income of" : "Record a spend of";
      return `${verb} ${accountMoney(cents, args.accountId, lookup)}${payee ? ` at ${payee}` : ""} in ${accountName(args.accountId, lookup)}${on}`;
    }
    case "create_transfer": {
      const cents = integer(args.amountCents);
      const [from, to] = cents !== null && cents > 0 ? [args.transferAccountId, args.accountId] : [args.accountId, args.transferAccountId];
      return `Transfer ${accountMoney(cents, args.accountId, lookup)} from ${accountName(from, lookup)} to ${accountName(to, lookup)}${on}`;
    }
    case "correct_transaction": {
      const fields = Object.keys(args).filter((key) => key !== "id" && key !== "expectedRevision");
      return `Change ${fields.length > 0 ? fields.join(", ") : "nothing"} on a transaction`;
    }
    case "set_transaction_category":
      return args.categoryId === null ? "Clear a transaction's category" : `Set a transaction's category to ${categoryName(args.categoryId, lookup)}`;
    case "set_transaction_tags":
      return Array.isArray(args.tagIds) && args.tagIds.length > 0 ? `Set ${args.tagIds.length} tags on a transaction` : "Remove every tag from a transaction";
    case "assign_budget":
      return `Assign ${fmtCents(integer(args.assignedCents) ?? 0)} to ${categoryName(args.categoryId, lookup)} for ${text(args.month) ?? "a month"}`;
    case "move_budget":
      return `Move ${fmtCents(integer(args.amountCents) ?? 0)} from ${args.fromCategoryId === null ? "Ready to Assign" : categoryName(args.fromCategoryId, lookup)} to ${categoryName(args.toCategoryId, lookup)} in ${text(args.month) ?? "a month"}`;
    case "navigate":
      return `Open ${PAGE_PATHS[String(args.page)]?.label ?? "a page"}`;
    case "filter_activity":
      return "Open Activity with filters";
    case "open_plan_category":
      return `Open ${categoryName(args.categoryId, lookup)} in Plan`;
    case "open_log_expense":
      return "Open Log expense";
    case "open_import":
      return "Open statement import";
    default:
      return name;
  }
}
