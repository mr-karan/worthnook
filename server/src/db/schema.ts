import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

// Money is integer minor units, dates YYYY-MM-DD text, timestamps epoch ms.
// References are checked by validateProjectedState (db/integrity.ts), which answers 422 instead of a constraint error.

const now = sql`(unixepoch() * 1000)`;

const inList = (values: readonly string[]) => sql.raw(`(${values.map((v) => `'${v}'`).join(", ")})`);

// The currency is locked on first boot: stored amounts mean something only with it.
export const settings = sqliteTable("settings", {
  id: text("id").primaryKey(),
  currencyCode: text("currency_code").notNull(),
  // 1 is the calendar month.
  salaryDay: integer("salary_day").notNull().default(1),
  timezone: text("timezone").notNull().default("UTC"),
  updatedAt: integer("updated_at").notNull().default(now),
}, (t) => [
  check("settings_salary_day_valid", sql`${t.salaryDay} BETWEEN 1 AND 28`),
]);

export const OWNER_ID = "owner";

// One row at most: the fixed id makes a second setup a primary-key conflict.
export const owner = sqliteTable("owner", {
  id: text("id").primaryKey(),
  username: text("username").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  createdAt: integer("created_at").notNull().default(now),
  updatedAt: integer("updated_at").notNull().default(now),
}, (t) => [
  check("owner_singleton", sql`${t.id} = 'owner'`),
  check("owner_username_lowercase", sql`${t.username} = lower(${t.username})`),
]);

// Only the SHA-256 of a session token is stored, so a copied database grants no login.
export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: integer("expires_at").notNull(),
  userAgent: text("user_agent"),
  createdAt: integer("created_at").notNull().default(now),
});

export const ACCOUNT_KINDS = ["checking", "savings", "credit_card", "cash"] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

export const accounts = sqliteTable("accounts", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  kind: text("kind", { enum: ACCOUNT_KINDS }).notNull().default("checking"),
  // The last digits a bank prints for the card or account.
  last4: text("last4"),
  openingBalanceCents: integer("opening_balance_cents").notNull().default(0),
  // Credit card billing days. A day past the month's length means its last day.
  statementDay: integer("statement_day"),
  paymentDueDay: integer("payment_due_day"),
  archived: integer("archived", { mode: "boolean" }).notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: integer("created_at").notNull().default(now),
}, (t) => [
  check("accounts_kind_valid", sql`${t.kind} IN ${inList(ACCOUNT_KINDS)}`),
  check("accounts_last4_valid", sql`${t.last4} IS NULL OR (length(${t.last4}) BETWEEN 1 AND 4 AND ${t.last4} NOT GLOB '*[^0-9]*')`),
  check("accounts_statement_day_valid", sql`${t.statementDay} BETWEEN 1 AND 31`),
  check("accounts_payment_due_day_valid", sql`${t.paymentDueDay} BETWEEN 1 AND 31`),
]);

export const categoryGroups = sqliteTable("category_groups", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  isIncome: integer("is_income", { mode: "boolean" }).notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
});

export const categories = sqliteTable("categories", {
  id: text("id").primaryKey(),
  groupId: text("group_id").notNull(),
  name: text("name").notNull(),
  color: integer("color"),
  icon: text("icon"),
  hidden: integer("hidden", { mode: "boolean" }).notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
}, (t) => [index("idx_categories_group").on(t.groupId)]);

// One funding target per envelope; it never moves money. `kind` picks the columns, shapes in src/budget/targets.ts.
export const categoryTargets = sqliteTable("category_targets", {
  categoryId: text("category_id").primaryKey(),
  kind: text("kind").notNull(),
  behavior: text("behavior"),
  amountCents: integer("amount_cents").notNull(),
  dueDay: integer("due_day"),
  dueDate: text("due_date"),
  repeatMonths: integer("repeat_months"),
  updatedAt: integer("updated_at").notNull().default(now),
});

// Rollover is derived (budget/rollover.ts), never stored.
export const budgets = sqliteTable("budgets", {
  categoryId: text("category_id").notNull(),
  month: text("month").notNull(),
  assignedCents: integer("assigned_cents").notNull(),
}, (t) => [primaryKey({ columns: [t.categoryId, t.month] })]);

// `transfer` is a synthetic transfer leg, `recurrence` a booked bill.
export const TRANSACTION_ORIGINS = ["manual", "transfer", "recurrence"] as const;
export type TransactionOrigin = (typeof TRANSACTION_ORIGINS)[number];

export const transactions = sqliteTable("transactions", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  categoryId: text("category_id"),
  // No payee entity: the payee list is the distinct names in this column.
  payeeName: text("payee_name"),
  amountCents: integer("amount_cents").notNull(),
  date: text("date").notNull(),
  occurredAt: integer("occurred_at"),
  notes: text("notes"),
  cleared: integer("cleared", { mode: "boolean" }).notNull().default(false),
  origin: text("origin", { enum: TRANSACTION_ORIGINS }).notNull().default("manual"),
  transferAccountId: text("transfer_account_id"),
  transferGroupId: text("transfer_group_id"),
  recurrenceId: text("recurrence_id"),
  createdAt: integer("created_at").notNull().default(now),
  updatedAt: integer("updated_at").notNull().default(now),
}, (t) => [
  // (date, occurred_at) also serves date alone.
  index("idx_tx_date_occurred").on(t.date, t.occurredAt),
  index("idx_tx_account_date").on(t.accountId, t.date),
  index("idx_tx_category").on(t.categoryId),
  index("idx_tx_transfer_group").on(t.transferGroupId).where(sql`transfer_group_id IS NOT NULL`),
  index("idx_tx_recurrence").on(t.recurrenceId).where(sql`recurrence_id IS NOT NULL`),
  check("transactions_origin_valid", sql`${t.origin} IN ${inList(TRANSACTION_ORIGINS)}`),
]);

export const RECURRENCE_CADENCES = ["weekly", "monthly", "quarterly", "yearly"] as const;
export type RecurrenceCadence = (typeof RECURRENCE_CADENCES)[number];

export const recurrences = sqliteTable("recurrences", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  payeeName: text("payee_name"),
  accountId: text("account_id").notNull(),
  categoryId: text("category_id"),
  // Signed like a transaction: a bill is negative.
  amountCents: integer("amount_cents").notNull(),
  cadence: text("cadence", { enum: RECURRENCE_CADENCES }).notNull(),
  nextDueDate: text("next_due_date").notNull(),
  // Day-of-month anchor for monthly, quarterly and yearly, so Jan 31 steps to Feb 28 and back to Mar 31.
  anchorDay: integer("anchor_day"),
  autopay: integer("autopay", { mode: "boolean" }).notNull().default(false),
  remindDaysBefore: integer("remind_days_before").notNull().default(2),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  notes: text("notes"),
  createdAt: integer("created_at").notNull().default(now),
  updatedAt: integer("updated_at").notNull().default(now),
}, (t) => [
  check("recurrences_cadence_valid", sql`${t.cadence} IN ${inList(RECURRENCE_CADENCES)}`),
  index("idx_recurrences_next_due").on(t.nextDueDate),
]);

// The last category a person saved for a payee, keyed by normalizePayeeKey().
export const payeeCategories = sqliteTable("payee_categories", {
  normalizedPayee: text("normalized_payee").primaryKey(),
  categoryId: text("category_id").notNull(),
  updatedAt: integer("updated_at").notNull().default(now),
});

export type Account = typeof accounts.$inferSelect;
export type Category = typeof categories.$inferSelect;
export type Transaction = typeof transactions.$inferSelect;
export type NewTransaction = typeof transactions.$inferInsert;
export type Budget = typeof budgets.$inferSelect;
export type Recurrence = typeof recurrences.$inferSelect;
