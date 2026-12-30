export const skills = {
  bootstrap_household: [
    "Set up a first budget",
    "Read bootstrap. Check settings.currencyCode, settings.minorDigits and settings.timezone. If rows exist, ask what to keep before proposing additions.",
    "Ask in short turns. Which accounts and balances today, including card debt? What net income arrives where and when? Which fixed bills, paying accounts, amounts, cadences and next dates? How much for everyday spending? What one goal, amount and date?",
    "Show one proposal. Assign only cash on hand. After approval call bootstrap_ledger once with body.id (new UUID). Omit month for the current period. settings.salaryDay sets the budget start (1 to 28).",
    "Give accounts, categoryGroups, categories and bills distinct local keys in key. Use negative openingBalanceCents for debt. Link categories by groupKey. Mark the income group isIncome: true. For SIPs, use a separate group with isInvesting: true. Never set both flags. Set a one-time category target with kind by_date, positive amountCents, dueDate and repeatMonths null.",
    "Use assignments with categoryKey and total assignedCents. Schedule bills with accountKey, categoryKey, cadence, nextDueDate and signed amountCents (negative outgoing, positive income). Use cadence once for a single payment, and endDate for a loan or a contract that ends. Reuse the exact body on retry. Check returned bootstrap.budget.readyToAssign and bills.",
  ],
  log_purchases: [
    "Log purchases, transfers or refunds",
    "Read budget_snapshot for today and account and category IDs. Check list_payees and search_transactions for matches and duplicates. Ask about ambiguous entries. Omit payeeName if the owner named no payee.",
    "Call create_transaction with body containing a new UUID id, date, accountId, payeeName, categoryId and amountCents. Use negative amounts for spending and positive refunds in the original category. For transfers use a negative source amount and transferAccountId without a category.",
    "Check get_transaction with id before retrying the same UUID. Verify transfers with get_account for both IDs.",
  ],
  review_budget: [
    "Review available money and shortfalls",
    "Read budget_snapshot, then budget_plan and bills_summary for its month. Separate readyToAssign from category balances. Snapshot bills show positive costs.",
    "List overdue bills and possible payment matches. Order target gaps by due date. Explain cash overspending and card debt separately. Suggest options without moving money.",
  ],
  plan_payday: [
    "Allocate money after payday",
    "Read budget_snapshot and bills_summary. Check that the deposit is recorded with search_transactions. Call preview_plan with body {month, scenario: {kind: 'payday'}} using the snapshot month.",
    "Show changes, readyAfterCents, shortCents, warnings and reviewPath. If canApply and approved, send only month, scenario and revision in apply_plan body. On conflict preview again and reconfirm. Verify budget_plan for that month and retain undo.",
  ],
  evaluate_purchase: [
    "Compare ways to fund a purchase",
    "Read budget_snapshot for month and category IDs. Check goal_outlook and bills_summary. Call compare_plans with body {month, options}. Give each of two or three options a distinct name and scenario.",
    "Use kind purchase, categoryId and positive amountCents per payment. months reserves 1 to 12 payments up front. Set fromCategoryId to a category ID or null for Ready to Assign.",
    "Compare shortCents, goalDelayDays, remaining balances and warnings. Share reviewPath. Leave funding and purchase logging for separate decisions.",
  ],
  audit_subscriptions: [
    "Check recurring charges and price changes",
    "Read budget_snapshot for IDs, recurring_report for changes and list_bills for schedules. Verify charges with search_transactions. Exclude refunds. Show evidence and annual cost.",
    "After approval use update_bill with id and body, or create_bill with body containing name, accountId, categoryId, negative amountCents, cadence and nextDueDate. Verify list_bills. Setting active to false only pauses tracking. endDate stops it after a date. skip_bill passes over one payment.",
  ],
  monthly_close: [
    "Reconcile accounts and review a month",
    "Read budget_snapshot and confirm the month. For each account call review_account with id. Ask for the posted balance excluding pending entries. Card debt is negative.",
    "After approval call reconcile_account with id and body {revision, statementBalanceCents, transactionIds}. Use the reviewed revision and only IDs whose cleared flag must flip. If a difference stays unexplained, ask before sending it as adjustmentCents. Recheck review_account.",
    "Read monthly_review, bills_summary and budget_plan with month. Show investingCents separately from income less spending. Money returned from investments reduces Invested. Explain cash overspending and card debt. Use get_month with month, then preview_plan with body {month: nextMonth, scenario: {kind: 'payday'}}. Leave it for review.",
  ],
} as const;
