CREATE TABLE `api_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`token_hash` text NOT NULL,
	`prefix` text NOT NULL,
	`scope` text NOT NULL,
	`paused` integer DEFAULT false NOT NULL,
	`expires_at` integer,
	`last_used_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	CONSTRAINT "api_tokens_scope" CHECK("api_tokens"."scope" IN ('full', 'read-only'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `api_tokens_token_hash_unique` ON `api_tokens` (`token_hash`);--> statement-breakpoint
CREATE TABLE `bootstrap_receipts` (
	`id` text PRIMARY KEY NOT NULL,
	`request_hash` text NOT NULL,
	`ids` text NOT NULL,
	`month` text NOT NULL
);
--> statement-breakpoint
DROP INDEX `idx_tx_category`;--> statement-breakpoint
CREATE INDEX `idx_tx_category_date` ON `transactions` (`category_id`,`date`);--> statement-breakpoint
CREATE INDEX `idx_tx_unlinked_charge` ON `transactions` (`account_id`,`payee_name`,`date`,`created_at`) WHERE recurrence_id IS NULL;