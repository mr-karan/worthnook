CREATE TABLE `expense_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`token_hash` text NOT NULL,
	`prefix` text NOT NULL,
	`account_ids` text NOT NULL,
	`max_amount_cents` integer NOT NULL,
	`paused` integer DEFAULT false NOT NULL,
	`expires_at` integer,
	`tries_on` text,
	`tries` integer DEFAULT 0 NOT NULL,
	`last_used_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `expense_tokens_token_hash_unique` ON `expense_tokens` (`token_hash`);--> statement-breakpoint
ALTER TABLE `changes` ADD `access_id` text;--> statement-breakpoint
CREATE INDEX `idx_changes_access` ON `changes` (`access_id`,`at`) WHERE access_id IS NOT NULL;