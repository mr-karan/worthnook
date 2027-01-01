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

import type { AppAccess } from "../auth/apps.ts";
import type { RowChange } from "../ledger/journal.ts";
import type { ReportFilters } from "../reports/saved.ts";
import type { Location } from "../transactions/places.ts";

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

const roles = ["owner", "member"] as const;
export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  username: text("username").notNull().unique(),
  name: text("name").notNull(),
  role: text("role", { enum: roles }).notNull(),
  passwordHash: text("password_hash"),
  disabled: integer("disabled", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at").notNull().default(now),
  updatedAt: integer("updated_at").notNull().default(now),
}, t => [
  check("users_role", sql`${t.role} IN ${inList(roles)}`),
  check("users_username_lowercase", sql`${t.username} = lower(${t.username})`),
]);

const userId = () => text("user_id").references(() => users.id, { onDelete: "cascade" });

export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(),
  userId: userId().notNull(),
  recovery: integer("recovery", { mode: "boolean" }).notNull().default(false),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: integer("expires_at").notNull(),
  userAgent: text("user_agent"),
  createdAt: integer("created_at").notNull().default(now),
}, t => [index("sessions_user").on(t.userId)]);

export const passkeys = sqliteTable("passkeys", {
  id: text("id").primaryKey(),
  userId: userId().notNull(),
  credentialId: text("credential_id").notNull().unique(),
  publicKey: text("public_key").notNull(),
  counter: integer("counter").notNull().default(0),
  transports: text("transports", { mode: "json" }).$type<string[]>(),
  deviceType: text("device_type").notNull(),
  backedUp: integer("backed_up", { mode: "boolean" }).notNull().default(false),
  name: text("name").notNull(),
  createdAt: integer("created_at").notNull().default(now),
  lastUsedAt: integer("last_used_at"),
}, t => [index("passkeys_user").on(t.userId)]);

export const challenges = sqliteTable("webauthn_challenges", {
  id: text("id").primaryKey(),
  challenge: text("challenge").notNull().unique(),
  purpose: text("purpose", { enum: ["register", "login"] }).notNull(),
  userId: userId(),
  sessionId: text("session_id").references(() => sessions.id, { onDelete: "cascade" }),
  expiresAt: integer("expires_at").notNull(),
  createdAt: integer("created_at").notNull().default(now),
}, t => [index("challenge_expiry").on(t.expiresAt)]);

export const recoveryCodes = sqliteTable("recovery_codes", {
  id: text("id").primaryKey(),
  userId: userId().notNull(),
  codeHash: text("code_hash").notNull().unique(),
  usedAt: integer("used_at"),
  createdAt: integer("created_at").notNull().default(now),
}, t => [index("codes_user").on(t.userId)]);

export const invites = sqliteTable("household_invites", {
  id: text("id").primaryKey(),
  tokenHash: text("token_hash").notNull().unique(),
  createdByUserId: text("created_by_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  role: text("role", { enum: roles }).notNull().default("member"),
  label: text("label"),
  expiresAt: integer("expires_at").notNull(),
  usedAt: integer("used_at"),
  usedByUserId: text("used_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: integer("created_at").notNull().default(now),
}, t => [check("invites_role", sql`${t.role} IN ${inList(roles)}`)]);

// One use, made by an owner for a member who forgot their password.
export const passwordResets = sqliteTable("password_resets", {
  id: text("id").primaryKey(),
  userId: userId().notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  createdByUserId: text("created_by_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  expiresAt: integer("expires_at").notNull(),
  usedAt: integer("used_at"),
  createdAt: integer("created_at").notNull().default(now),
}, t => [index("password_resets_user").on(t.userId)]);

export const apiTokens = sqliteTable("api_tokens", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  prefix: text("prefix").notNull(),
  scope: text("scope", { enum: ["full", "read-only"] }).notNull(),
  paused: integer("paused", { mode: "boolean" }).notNull().default(false),
  expiresAt: integer("expires_at"),
  lastUsedAt: integer("last_used_at"),
  createdAt: integer("created_at").notNull().default(now),
}, t => [check("api_tokens_scope", sql`${t.scope} IN ('full', 'read-only')`)]);

// Tokens that can only add expenses. They have their own table so that an older version, which gives an unknown scope full
// access, finds no row for them and refuses.
export const expenseTokens = sqliteTable("expense_tokens", {
  id: text("id").primaryKey(),
  userId: userId().notNull(),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  prefix: text("prefix").notNull(),
  // The first is used when the agent names no account.
  accountIds: text("account_ids", { mode: "json" }).$type<string[]>().notNull(),
  maxAmountCents: integer("max_amount_cents").notNull(),
  paused: integer("paused", { mode: "boolean" }).notNull().default(false),
  expiresAt: integer("expires_at"),
  // How many expenses it tried to add on that day, refused ones included.
  triesOn: text("tries_on"),
  tries: integer("tries").notNull().default(0),
  lastUsedAt: integer("last_used_at"),
  createdAt: integer("created_at").notNull().default(now),
});

// Programs an owner lets in, each with its own access. A table of its own for the same reason as expense_tokens.
export const apps = sqliteTable("apps", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  // What it may read and change, by area. A newer version may have saved areas or levels this one does not know.
  access: text("access", { mode: "json" }).$type<AppAccess>().notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  prefix: text("prefix").notNull(),
  paused: integer("paused", { mode: "boolean" }).notNull().default(false),
  expiresAt: integer("expires_at"),
  lastUsedAt: integer("last_used_at"),
  createdAt: integer("created_at").notNull().default(now),
});

export const bootstrapReceipts = sqliteTable("bootstrap_receipts", {
  id: text("id").primaryKey(),
  requestHash: text("request_hash").notNull(),
  ids: text("ids", { mode: "json" }).$type<Record<string, Record<string, string>>>().notNull(),
  month: text("month").notNull(),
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
  isInvesting: integer("is_investing", { mode: "boolean" }).notNull().default(false),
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
// One row per run of months, so a category's target can change over time. A category's rows never overlap.
export const categoryTargets = sqliteTable("category_targets", {
  categoryId: text("category_id").notNull(),
  kind: text("kind").notNull(),
  behavior: text("behavior"),
  amountCents: integer("amount_cents").notNull(),
  dueDay: integer("due_day"),
  dueDate: text("due_date"),
  repeatMonths: integer("repeat_months"),
  // Empty means every month up to the end.
  startMonth: text("start_month").notNull().default(""),
  // The last month, or null for no end.
  endMonth: text("end_month"),
  updatedAt: integer("updated_at").notNull().default(now),
}, (t) => [primaryKey({ columns: [t.categoryId, t.startMonth] })]);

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
  // Sorted names. No tag entity: a tag exists while a transaction has it, spelled the same on every one.
  tags: text("tags", { mode: "json" }).$type<string[]>().notNull().default([]),
  // Where the money was spent, if the person chose to save it.
  location: text("location", { mode: "json" }).$type<Location>(),
  // The person who logged it. Null for rows from before this was recorded and for those an app, token or import made.
  createdByUserId: text("created_by_user_id"),
  // When a reconciliation last included it, or null.
  reconciledAt: integer("reconciled_at"),
  createdAt: integer("created_at").notNull().default(now),
  updatedAt: integer("updated_at").notNull().default(now),
}, (t) => [
  // (date, occurred_at) also serves date alone.
  index("idx_tx_date_occurred").on(t.date, t.occurredAt),
  index("idx_tx_account_date").on(t.accountId, t.date),
  index("idx_tx_category_date").on(t.categoryId, t.date),
  index("idx_tx_unlinked_charge").on(t.accountId, t.payeeName, t.date, t.createdAt).where(sql`recurrence_id IS NULL`),
  index("idx_tx_transfer_group").on(t.transferGroupId).where(sql`transfer_group_id IS NOT NULL`),
  index("idx_tx_tags").on(t.tags).where(sql`tags <> '[]'`),
  index("idx_tx_located").on(t.date).where(sql`location IS NOT NULL`),
  index("idx_tx_recurrence").on(t.recurrenceId).where(sql`recurrence_id IS NOT NULL`),
  check("transactions_origin_valid", sql`${t.origin} IN ${inList(TRANSACTION_ORIGINS)}`),
]);

export const RECURRENCE_CADENCES = ["once", "weekly", "biweekly", "monthly", "quarterly", "semiannual", "yearly"] as const;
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
  // No payment falls due after this date. Null means no end.
  endDate: text("end_date"),
  // Day-of-month anchor for the cadences counted in months, so Jan 31 steps to Feb 28 and back to Mar 31.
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

// Every committed ledger write: who, what, and each row before and after. Undo reads it.
export const changes = sqliteTable("changes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  at: integer("at").notNull().default(now),
  // The person's or token's name at the time; either may be removed later.
  actor: text("actor"),
  operation: text("operation"),
  undoes: integer("undoes"),
  // The app or expense token that made it. Names can be reused, so undo and limits go by this.
  accessId: text("access_id"),
  // Sent by make_changes, so a retry finds what it already saved. add_expense stores only the hash.
  requestId: text("request_id").unique(),
  requestHash: text("request_hash"),
  // The name of the imported file.
  fileName: text("file_name"),
  rows: text("rows", { mode: "json" }).$type<RowChange[]>().notNull(),
}, (t) => [index("idx_changes_access").on(t.accessId, t.at).where(sql`access_id IS NOT NULL`)]);

// What an owner set in the app for the assistant, alerts and backups, over the server's own configuration.
// Not a ledger table: it holds keys, which the change history must never record.
export const serverSettings = sqliteTable("server_settings", {
  name: text("name").primaryKey(),
  value: text("value", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
});

// A name for a set of transaction search filters. Figures are never stored: a report reads the ledger each time.
export const savedReports = sqliteTable("saved_reports", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  filters: text("filters", { mode: "json" }).$type<ReportFilters>().notNull(),
  createdAt: integer("created_at").notNull().default(now),
  updatedAt: integer("updated_at").notNull().default(now),
});

// Alerts already sent and still true.
export const sentAlerts = sqliteTable("sent_alerts", {
  id: text("id").primaryKey(),
  sentAt: integer("sent_at").notNull().default(now),
});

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
