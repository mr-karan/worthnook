CREATE TABLE `accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text DEFAULT 'checking' NOT NULL,
	`last4` text,
	`opening_balance_cents` integer DEFAULT 0 NOT NULL,
	`statement_day` integer,
	`payment_due_day` integer,
	`archived` integer DEFAULT false NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	CONSTRAINT "accounts_kind_valid" CHECK("accounts"."kind" IN ('checking', 'savings', 'credit_card', 'cash')),
	CONSTRAINT "accounts_last4_valid" CHECK("accounts"."last4" IS NULL OR (length("accounts"."last4") BETWEEN 1 AND 4 AND "accounts"."last4" NOT GLOB '*[^0-9]*')),
	CONSTRAINT "accounts_statement_day_valid" CHECK("accounts"."statement_day" BETWEEN 1 AND 31),
	CONSTRAINT "accounts_payment_due_day_valid" CHECK("accounts"."payment_due_day" BETWEEN 1 AND 31)
);
--> statement-breakpoint
CREATE TABLE `budgets` (
	`category_id` text NOT NULL,
	`month` text NOT NULL,
	`assigned_cents` integer NOT NULL,
	PRIMARY KEY(`category_id`, `month`)
);
--> statement-breakpoint
CREATE TABLE `categories` (
	`id` text PRIMARY KEY NOT NULL,
	`group_id` text NOT NULL,
	`name` text NOT NULL,
	`color` integer,
	`icon` text,
	`hidden` integer DEFAULT false NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_categories_group` ON `categories` (`group_id`);--> statement-breakpoint
CREATE TABLE `category_groups` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`is_income` integer DEFAULT false NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `category_targets` (
	`category_id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`behavior` text,
	`amount_cents` integer NOT NULL,
	`due_day` integer,
	`due_date` text,
	`repeat_months` integer,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `owner` (
	`id` text PRIMARY KEY NOT NULL,
	`username` text NOT NULL,
	`name` text NOT NULL,
	`password_hash` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	CONSTRAINT "owner_singleton" CHECK("owner"."id" = 'owner'),
	CONSTRAINT "owner_username_lowercase" CHECK("owner"."username" = lower("owner"."username"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `owner_username_unique` ON `owner` (`username`);--> statement-breakpoint
CREATE TABLE `payee_categories` (
	`normalized_payee` text PRIMARY KEY NOT NULL,
	`category_id` text NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `recurrences` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`payee_name` text,
	`account_id` text NOT NULL,
	`category_id` text,
	`amount_cents` integer NOT NULL,
	`cadence` text NOT NULL,
	`next_due_date` text NOT NULL,
	`anchor_day` integer,
	`autopay` integer DEFAULT false NOT NULL,
	`remind_days_before` integer DEFAULT 2 NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`notes` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	CONSTRAINT "recurrences_cadence_valid" CHECK("recurrences"."cadence" IN ('weekly', 'monthly', 'quarterly', 'yearly'))
);
--> statement-breakpoint
CREATE INDEX `idx_recurrences_next_due` ON `recurrences` (`next_due_date`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`expires_at` integer NOT NULL,
	`user_agent` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sessions_token_hash_unique` ON `sessions` (`token_hash`);--> statement-breakpoint
CREATE TABLE `settings` (
	`id` text PRIMARY KEY NOT NULL,
	`currency_code` text NOT NULL,
	`salary_day` integer DEFAULT 1 NOT NULL,
	`timezone` text DEFAULT 'UTC' NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	CONSTRAINT "settings_salary_day_valid" CHECK("settings"."salary_day" BETWEEN 1 AND 28)
);
--> statement-breakpoint
CREATE TABLE `transactions` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`category_id` text,
	`payee_name` text,
	`amount_cents` integer NOT NULL,
	`date` text NOT NULL,
	`occurred_at` integer,
	`notes` text,
	`cleared` integer DEFAULT false NOT NULL,
	`origin` text DEFAULT 'manual' NOT NULL,
	`transfer_account_id` text,
	`transfer_group_id` text,
	`recurrence_id` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	CONSTRAINT "transactions_origin_valid" CHECK("transactions"."origin" IN ('manual', 'transfer', 'recurrence'))
);
--> statement-breakpoint
CREATE INDEX `idx_tx_date_occurred` ON `transactions` (`date`,`occurred_at`);--> statement-breakpoint
CREATE INDEX `idx_tx_account_date` ON `transactions` (`account_id`,`date`);--> statement-breakpoint
CREATE INDEX `idx_tx_category` ON `transactions` (`category_id`);--> statement-breakpoint
CREATE INDEX `idx_tx_transfer_group` ON `transactions` (`transfer_group_id`) WHERE transfer_group_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_tx_recurrence` ON `transactions` (`recurrence_id`) WHERE recurrence_id IS NOT NULL;