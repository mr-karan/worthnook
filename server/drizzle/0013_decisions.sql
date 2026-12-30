CREATE TABLE `password_resets` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`created_by_user_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`used_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `password_resets_token_hash_unique` ON `password_resets` (`token_hash`);--> statement-breakpoint
CREATE INDEX `password_resets_user` ON `password_resets` (`user_id`);--> statement-breakpoint
CREATE TABLE `__new_recurrences` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`payee_name` text,
	`account_id` text NOT NULL,
	`category_id` text,
	`amount_cents` integer NOT NULL,
	`cadence` text NOT NULL,
	`next_due_date` text NOT NULL,
	`end_date` text,
	`anchor_day` integer,
	`autopay` integer DEFAULT false NOT NULL,
	`remind_days_before` integer DEFAULT 2 NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`notes` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	CONSTRAINT "recurrences_cadence_valid" CHECK("__new_recurrences"."cadence" IN ('once', 'weekly', 'biweekly', 'monthly', 'quarterly', 'semiannual', 'yearly'))
);
--> statement-breakpoint
INSERT INTO `__new_recurrences`("id", "name", "payee_name", "account_id", "category_id", "amount_cents", "cadence", "next_due_date", "end_date", "anchor_day", "autopay", "remind_days_before", "active", "notes", "created_at", "updated_at") SELECT "id", "name", "payee_name", "account_id", "category_id", "amount_cents", "cadence", "next_due_date", NULL, "anchor_day", "autopay", "remind_days_before", "active", "notes", "created_at", "updated_at" FROM `recurrences`;--> statement-breakpoint
DROP TABLE `recurrences`;--> statement-breakpoint
ALTER TABLE `__new_recurrences` RENAME TO `recurrences`;--> statement-breakpoint
CREATE INDEX `idx_recurrences_next_due` ON `recurrences` (`next_due_date`);--> statement-breakpoint
ALTER TABLE `transactions` ADD `created_by_user_id` text;--> statement-breakpoint
ALTER TABLE `transactions` ADD `reconciled_at` integer;