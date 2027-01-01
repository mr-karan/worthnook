import { IMPORT_PREVIEWS, IMPORTS } from "../imports/kinds.ts";
import { type AppAccess, appAccess } from "./apps.ts";

export type Area = keyof AppAccess;
/** The areas an operation needs. None is open to any app, and null is closed to every app. */
export type Needs = { readonly [A in Area]?: "read" | "change" } | null;

/**
 * What an app must be allowed before it can use each operation. An operation needs every area whose rows or figures it
 * shows or changes. A new operation needs an entry here: without one, apps cannot use it and a test fails.
 */
export const NEEDS: readonly (readonly [needs: Needs, operations: readonly string[]])[] = [
  // They hold no amounts. events only says that something changed, and get_app shows the app itself.
  [{}, ["get_app", "get_settings", "get_month", "events"]],

  [{ transactions: "read" }, ["search_transactions", "get_transaction", "list_tags"]],
  [{ transactions: "change" }, ["create_transaction", "update_transaction", "bulk_update_transactions", "bulk_delete_transactions",
    // Deleting a payment also moves its bill's date back. The reply names the bill only to apps that can read bills.
    "tag_matching_transactions", "delete_transaction", "convert_to_transfer", "rename_tag", "delete_tag"]],

  [{ accounts: "read" }, ["list_accounts", "get_account"]],
  [{ accounts: "change" }, ["create_account", "update_account"]],
  [{ accounts: "read", transactions: "read" }, ["review_account"]],
  [{ accounts: "read", transactions: "change" }, ["reconcile_account"]],
  // It lists transactions with a later date.
  [{ accounts: "read", transactions: "read", bills: "read" }, ["cash_flow"]],

  [{ plan: "read" }, ["list_category_groups", "list_categories", "budget_plan", "preview_auto_assign"]],
  [{ plan: "change" }, ["create_category_group", "update_category_group", "delete_category_group", "create_category",
    "update_category", "move_category", "move_category_group", "assign_budget", "move_budget", "set_target", "set_targets", "clear_target", "auto_assign"]],
  // Payday covers what is owed on each card, which is the card's balance.
  [{ plan: "read", accounts: "read" }, ["preview_plan", "compare_plans"]],
  [{ plan: "change", accounts: "read" }, ["apply_plan"]],
  // It takes the category off its transactions and bills.
  [{ plan: "change", transactions: "change", bills: "change" }, ["delete_category"]],
  [{ plan: "read", accounts: "read", bills: "read" }, ["budget_snapshot"]],
  // An alert or a reminder can name the later transaction that leaves an account short.
  [{ plan: "read", accounts: "read", bills: "read", transactions: "read" }, ["list_alerts", "list_reminders"]],

  [{ bills: "read" }, ["list_bills"]],
  // It names the bills a deleted payment makes due again.
  [{ bills: "read", transactions: "read" }, ["preview_delete_transaction"]],
  // It lists possible payments, what each bill's category has left, and what is owed on each card.
  [{ bills: "read", transactions: "read", plan: "read", accounts: "read" }, ["bills_summary"]],
  [{ bills: "change" }, ["create_bill", "update_bill"]],
  // Deleting a bill takes it off its payments. Skipping a date also links earlier charges that match the bill.
  [{ bills: "change", transactions: "change" }, ["mark_bill_paid", "skip_bill", "delete_bill"]],

  [{ payees: "read" }, ["list_payees"]],
  // Its lines have account names.
  [{ payees: "read", accounts: "read" }, ["entry_suggestions"]],

  [{ reports: "read" }, ["period_report", "monthly_history", "spending_trends", "income_expense", "age_of_money", "list_saved_reports"]],
  // They list the latest or the largest transactions.
  [{ reports: "read", transactions: "read" }, ["overview", "spending_breakdown", "read_saved_report", "spending_places"]],
  [{ reports: "read", plan: "read" }, ["goal_outlook", "monthly_review"]],
  // It suggests bills from past transactions, and shows a bill's last payment when its price changed.
  [{ reports: "read", bills: "read", transactions: "read" }, ["recurring_report"]],
  [{ reports: "read", accounts: "read", bills: "read" }, ["compare_forecast"]],
  [{ reports: "read", accounts: "read", bills: "read", plan: "read" }, ["spending_room"]],

  // Sign-in, people, devices, tokens and the server itself.
  [null, [...IMPORT_PREVIEWS, ...IMPORTS, "list_imports", "health", "auth_status", "setup_owner", "login", "logout", "change_password", "get_user", "recovery_login",
    "regenerate_recovery_codes", "passkey_login_options", "passkey_login", "passkey_registration_options", "create_passkey",
    "list_sessions", "end_session", "end_other_sessions", "create_password_reset", "check_password_reset", "reset_password",
    "list_passkeys", "rename_passkey", "delete_passkey", "list_members", "remove_member", "create_invite", "revoke_invite",
    "check_invite", "accept_invite", "get_server_settings", "update_assistant", "test_assistant", "update_alerts",
    "test_alerts", "update_backups", "get_push", "add_push_device", "test_push", "remove_push_device",
    "list_tokens", "create_token", "update_token", "revoke_token", "list_apps", "add_app", "update_app", "remove_app", "list_app_changes", "undo_app",
    "list_expense_tokens", "create_expense_token", "update_expense_token", "revoke_expense_token", "undo_expense_token"]],
  // For tokens that can only add expenses.
  [null, ["expense_choices", "add_expense", "undo_expense"]],
  // These run other operations without coming through here, or show the rows of every area.
  [null, ["make_changes", "preview_changes", "list_changes", "undo_change", "bootstrap", "bootstrap_ledger"]],
  // Deletes the account's transactions and bills as well.
  [null, ["delete_account"]],
  // It says which category a payee is filed under, which neither payee nor plan access shows.
  [null, ["payee_category"]],
  // They cost money and read across areas.
  [null, ["ask", "parse_expense", "read_receipt"]],
  [null, ["update_settings", "create_saved_report", "update_saved_report", "delete_saved_report"]],
];

/** What a filter needs besides, because the totals it gives say more than the reply without it. */
export const FILTER_NEEDS: Record<string, Record<string, Needs>> = {
  spending_trends: { accountId: { accounts: "read" } },
  income_expense: { accountId: { accounts: "read" } },
};

const needs = new Map(NEEDS.flatMap(([areas, names]) => names.map(name => [name, areas] as const)));
export const needsOf = (operation: string) => needs.get(operation) ?? null;

/** Whether the saved access allows this. An area or level this version does not know allows nothing. */
function allows(access: unknown, area: Area, level: "read" | "change") {
  if (typeof access !== "object" || access === null || !Object.hasOwn(access, area)) return false;
  const saved = appAccess.shape[area].safeParse((access as AppAccess)[area]).data;
  return saved === "change" || (level === "read" && saved === "read");
}

/** What an app lacks for these operations with these filters: an empty object if it may go on, null if they are closed to every app. */
export function lacks(access: unknown, operations: readonly string[], filters: readonly string[] = []): Needs {
  const missing: { [A in Area]?: "read" | "change" } = {};
  if (!operations.length) return null;
  for (const name of operations) {
    const areas = needsOf(name);
    if (!areas) return null;
    const wanted = [areas, ...filters.map(filter => FILTER_NEEDS[name]?.[filter] ?? {})].flatMap(Object.entries);
    for (const [area, level] of wanted as [Area, "read" | "change"][]) {
      if (!allows(access, area, level) && missing[area] !== "change") missing[area] = level;
    }
  }
  return missing;
}
