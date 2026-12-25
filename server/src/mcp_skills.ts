export const skills = {
  bootstrap_household: [
    "Set up an empty household",
    "Read bootstrap. Check currency, minor digits and existing rows. Ask for the household timezone, salary day, opening balances, groups, categories, targets and recurring payments.",
    "Show the proposed budget. After approval, call bootstrap_ledger once with a new UUID, local keys and signed amounts. Use negative debt and outgoing bills. Reuse the same UUID and body on retry.",
    "Check the returned ID maps, Ready to Assign, card envelopes and bills against the proposal.",
  ],
  log_purchases: [
    "Log a purchase, transfer or refund",
    "Read budget_snapshot. Use list_payees and search_transactions to check spelling, category and possible duplicates. Resolve ambiguous names with the owner.",
    "Use create_transaction with a new UUID and the household date. Expenses are negative. Refunds are positive in the original expense category. For transfers, send a negative source amount and transferAccountId without a category.",
    "Verify get_transaction by UUID before retrying. Check both account balances for a transfer.",
  ],
  review_budget: [
    "Review this month’s budget",
    "Read budget_snapshot and budget_plan. Separate unassigned cash from category balances. Identify cash overspending, card debt and target shortfalls.",
    "Check bills_summary for overdue bills, payment matches and card reminders. Order shortfalls by due date. Report options without moving money.",
  ],
  plan_payday: [
    "Plan payday allocations",
    "Read budget_snapshot and bills_summary. Call preview_plan with a payday scenario. Compare it with custom total assignments using compare_plans.",
    "Show reserves, remaining cash, shortfalls, warnings and reviewPath. After approval, pass only the selected month, scenario and revision to apply_plan.",
    "On conflict, preview again. Verify budget_plan and retain the returned undo for this revision.",
  ],
  evaluate_purchase: [
    "Compare purchase tradeoffs",
    "Read budget_snapshot and goal_outlook. Use compare_plans with two or three named purchase options. Use a positive price and compare alternative funding sources or payment counts.",
    "Show shortfalls, goal delays, protected bills, remaining balances and reviewPath. Keep this hypothetical. Applying funding and logging a purchase are separate decisions.",
  ],
  audit_subscriptions: [
    "Review recurring charges",
    "Read recurring_report and list_bills. Check price changes, stale schedules and suggested subscriptions against search_transactions. A refund does not establish a new price.",
    "Show evidence and annual cost changes. Ask before calling update_bill or create_bill. Verify dates in bills_summary. Pausing a schedule does not cancel a merchant subscription.",
  ],
  monthly_close: [
    "Close the month",
    "Read list_accounts and review_account. Match statement balances and cleared entries with the owner. Only call reconcile_account after approval with the reviewed revision and exact transaction IDs.",
    "Check monthly_review, income_expense, bills_summary and budget_plan. Explain cash overspending and remaining card debt. Preview next month’s funding and leave it for review.",
  ],
} as const;
