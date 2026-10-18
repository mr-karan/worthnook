CREATE TABLE `accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text DEFAULT 'checking' NOT NULL,
	`currency_code` text,
	`opening_balance_cents` integer DEFAULT 0 NOT NULL,
	`opening_balance_plan_override_cents` integer,
	`opening_balance_plan_cents` integer GENERATED ALWAYS AS (COALESCE(opening_balance_plan_override_cents, opening_balance_cents)) VIRTUAL NOT NULL,
	`reconciled_balance_cents` integer,
	`reconciled_at` integer,
	`on_budget` integer DEFAULT true NOT NULL,
	`archived` integer DEFAULT false NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`owner_user_id` text,
	`statement_day` integer,
	`payment_due_day` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	CONSTRAINT "accounts_kind_valid" CHECK("accounts"."kind" IN ('savings', 'checking', 'credit_card', 'cash', 'wallet', 'loan', 'asset', 'liability')),
	CONSTRAINT "accounts_statement_day_valid" CHECK("accounts"."statement_day" BETWEEN 1 AND 31),
	CONSTRAINT "accounts_payment_due_day_valid" CHECK("accounts"."payment_due_day" BETWEEN 1 AND 31)
);
--> statement-breakpoint
CREATE TABLE `auth_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`user_id` text NOT NULL,
	`access_token` text,
	`refresh_token` text,
	`id_token` text,
	`access_token_expires_at` integer,
	`refresh_token_expires_at` integer,
	`scope` text,
	`password` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `auth_users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_auth_accounts_user_id` ON `auth_accounts` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_auth_accounts_provider` ON `auth_accounts` (`provider_id`,`account_id`);--> statement-breakpoint
CREATE TABLE `auth_api_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`config_id` text DEFAULT 'default' NOT NULL,
	`name` text,
	`start` text,
	`reference_id` text NOT NULL,
	`prefix` text,
	`key` text NOT NULL,
	`refill_interval` integer,
	`refill_amount` integer,
	`last_refill_at` integer,
	`enabled` integer DEFAULT true,
	`rate_limit_enabled` integer DEFAULT true,
	`rate_limit_time_window` integer,
	`rate_limit_max` integer,
	`request_count` integer DEFAULT 0,
	`remaining` integer,
	`last_request` integer,
	`expires_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`permissions` text,
	`metadata` text,
	FOREIGN KEY (`reference_id`) REFERENCES `auth_users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_auth_api_keys_config_id` ON `auth_api_keys` (`config_id`);--> statement-breakpoint
CREATE INDEX `idx_auth_api_keys_reference_id` ON `auth_api_keys` (`reference_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_auth_api_keys_key` ON `auth_api_keys` (`key`);--> statement-breakpoint
CREATE TABLE `auth_oauth_access_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`token` text NOT NULL,
	`client_id` text NOT NULL,
	`session_id` text,
	`user_id` text,
	`reference_id` text,
	`authorization_code_id` text,
	`resources` text,
	`requested_user_info_claims` text,
	`refresh_id` text,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`revoked` integer,
	`confirmation` text,
	`scopes` text NOT NULL,
	FOREIGN KEY (`client_id`) REFERENCES `auth_oauth_clients`(`client_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`session_id`) REFERENCES `auth_sessions`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`user_id`) REFERENCES `auth_users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`refresh_id`) REFERENCES `auth_oauth_refresh_tokens`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `auth_oauth_access_tokens_token_unique` ON `auth_oauth_access_tokens` (`token`);--> statement-breakpoint
CREATE INDEX `idx_auth_oauth_access_tokens_client_id` ON `auth_oauth_access_tokens` (`client_id`);--> statement-breakpoint
CREATE INDEX `idx_auth_oauth_access_tokens_session_id` ON `auth_oauth_access_tokens` (`session_id`);--> statement-breakpoint
CREATE INDEX `idx_auth_oauth_access_tokens_user_id` ON `auth_oauth_access_tokens` (`user_id`);--> statement-breakpoint
CREATE INDEX `idx_auth_oauth_access_tokens_authorization_code_id` ON `auth_oauth_access_tokens` (`authorization_code_id`);--> statement-breakpoint
CREATE INDEX `idx_auth_oauth_access_tokens_refresh_id` ON `auth_oauth_access_tokens` (`refresh_id`);--> statement-breakpoint
CREATE TABLE `auth_oauth_client_assertions` (
	`id` text PRIMARY KEY NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `auth_oauth_client_resources` (
	`id` text PRIMARY KEY NOT NULL,
	`client_id` text NOT NULL,
	`resource_id` text NOT NULL,
	`metadata` text,
	`created_at` integer,
	FOREIGN KEY (`client_id`) REFERENCES `auth_oauth_clients`(`client_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`resource_id`) REFERENCES `auth_oauth_resources`(`identifier`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_auth_oauth_client_resources_client_id` ON `auth_oauth_client_resources` (`client_id`);--> statement-breakpoint
CREATE INDEX `idx_auth_oauth_client_resources_resource_id` ON `auth_oauth_client_resources` (`resource_id`);--> statement-breakpoint
CREATE TABLE `auth_oauth_clients` (
	`id` text PRIMARY KEY NOT NULL,
	`client_id` text NOT NULL,
	`client_secret` text,
	`client_discovery_id` text,
	`disabled` integer,
	`skip_consent` integer,
	`enable_end_session` integer,
	`subject_type` text,
	`scopes` text,
	`client_credentials_scopes` text,
	`user_id` text,
	`created_at` integer,
	`updated_at` integer,
	`name` text,
	`uri` text,
	`icon` text,
	`contacts` text,
	`tos` text,
	`policy` text,
	`software_id` text,
	`software_version` text,
	`software_statement` text,
	`redirect_uris` text NOT NULL,
	`post_logout_redirect_uris` text,
	`backchannel_logout_uri` text,
	`backchannel_logout_session_required` integer,
	`token_endpoint_auth_method` text,
	`application_type` text,
	`jwks` text,
	`jwks_uri` text,
	`grant_types` text,
	`response_types` text,
	`require_pkce` integer,
	`dpop_bound_access_tokens` integer,
	`reference_id` text,
	`metadata` text,
	FOREIGN KEY (`user_id`) REFERENCES `auth_users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `auth_oauth_clients_client_id_unique` ON `auth_oauth_clients` (`client_id`);--> statement-breakpoint
CREATE INDEX `idx_auth_oauth_clients_user_id` ON `auth_oauth_clients` (`user_id`);--> statement-breakpoint
CREATE TABLE `auth_oauth_consents` (
	`id` text PRIMARY KEY NOT NULL,
	`client_id` text NOT NULL,
	`user_id` text,
	`reference_id` text,
	`resources` text,
	`requested_user_info_claims` text,
	`scopes` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`client_id`) REFERENCES `auth_oauth_clients`(`client_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `auth_users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_auth_oauth_consents_client_id` ON `auth_oauth_consents` (`client_id`);--> statement-breakpoint
CREATE INDEX `idx_auth_oauth_consents_user_id` ON `auth_oauth_consents` (`user_id`);--> statement-breakpoint
CREATE TABLE `auth_oauth_refresh_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`token` text NOT NULL,
	`client_id` text NOT NULL,
	`session_id` text,
	`user_id` text NOT NULL,
	`reference_id` text,
	`authorization_code_id` text,
	`resources` text,
	`requested_user_info_claims` text,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`revoked` integer,
	`rotated_at` integer,
	`rotation_replay_response` text,
	`rotation_replay_expires_at` integer,
	`auth_time` integer,
	`confirmation` text,
	`scopes` text NOT NULL,
	FOREIGN KEY (`client_id`) REFERENCES `auth_oauth_clients`(`client_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`session_id`) REFERENCES `auth_sessions`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`user_id`) REFERENCES `auth_users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `auth_oauth_refresh_tokens_token_unique` ON `auth_oauth_refresh_tokens` (`token`);--> statement-breakpoint
CREATE INDEX `idx_auth_oauth_refresh_tokens_client_id` ON `auth_oauth_refresh_tokens` (`client_id`);--> statement-breakpoint
CREATE INDEX `idx_auth_oauth_refresh_tokens_session_id` ON `auth_oauth_refresh_tokens` (`session_id`);--> statement-breakpoint
CREATE INDEX `idx_auth_oauth_refresh_tokens_user_id` ON `auth_oauth_refresh_tokens` (`user_id`);--> statement-breakpoint
CREATE INDEX `idx_auth_oauth_refresh_tokens_authorization_code_id` ON `auth_oauth_refresh_tokens` (`authorization_code_id`);--> statement-breakpoint
CREATE TABLE `auth_oauth_resources` (
	`id` text PRIMARY KEY NOT NULL,
	`identifier` text NOT NULL,
	`name` text NOT NULL,
	`access_token_ttl` integer,
	`refresh_token_ttl` integer,
	`signing_algorithm` text,
	`signing_key_id` text,
	`allowed_scopes` text,
	`custom_claims` text,
	`dpop_bound_access_tokens_required` integer,
	`disabled` integer,
	`created_at` integer,
	`updated_at` integer,
	`policy_version` integer,
	`metadata` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `auth_oauth_resources_identifier_unique` ON `auth_oauth_resources` (`identifier`);--> statement-breakpoint
CREATE TABLE `auth_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`token` text NOT NULL,
	`user_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`ip_address` text,
	`user_agent` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `auth_users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `auth_sessions_token_unique` ON `auth_sessions` (`token`);--> statement-breakpoint
CREATE INDEX `idx_auth_sessions_user_id` ON `auth_sessions` (`user_id`);--> statement-breakpoint
CREATE TABLE `auth_users` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`email_verified` integer DEFAULT false NOT NULL,
	`image` text,
	`username` text NOT NULL,
	`role` text DEFAULT 'admin' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `auth_users_email_unique` ON `auth_users` (`email`);--> statement-breakpoint
CREATE UNIQUE INDEX `auth_users_username_unique` ON `auth_users` (`username`);--> statement-breakpoint
CREATE TABLE `auth_verifications` (
	`id` text PRIMARY KEY NOT NULL,
	`identifier` text NOT NULL,
	`value` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_auth_verifications_identifier` ON `auth_verifications` (`identifier`);--> statement-breakpoint
CREATE TABLE `budgets` (
	`category_id` text NOT NULL,
	`month` text NOT NULL,
	`assigned_cents` integer NOT NULL,
	PRIMARY KEY(`category_id`, `month`)
);
--> statement-breakpoint
CREATE TABLE `categories` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`group_id` text NOT NULL,
	`color` integer,
	`icon` text,
	`hidden` integer DEFAULT false NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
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
CREATE TABLE `currencies` (
	`code` text PRIMARY KEY NOT NULL,
	`minor_digits` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `recurrences` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`category_id` text,
	`payee_name` text,
	`amount_cents` integer NOT NULL,
	`notes` text,
	`cadence` text NOT NULL,
	`interval` integer DEFAULT 1 NOT NULL,
	`next_date` text NOT NULL,
	`anchor_day` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	CONSTRAINT "recurrences_interval_supported" CHECK("recurrences"."interval" between 1 and 12)
);
--> statement-breakpoint
CREATE TABLE `review_decisions` (
	`kind` text NOT NULL,
	`transaction_id` text NOT NULL,
	`decided_at` integer NOT NULL,
	`decided_by` text NOT NULL,
	PRIMARY KEY(`kind`, `transaction_id`)
);
--> statement-breakpoint
CREATE TABLE `rules` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`stage` text DEFAULT 'main' NOT NULL,
	`priority` integer DEFAULT 100 NOT NULL,
	`trigger_type` text NOT NULL,
	`trigger_payload` text NOT NULL,
	`action_payload` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `settings` (
	`id` text PRIMARY KEY NOT NULL,
	`currency_code` text NOT NULL,
	`salary_day` integer DEFAULT 1 NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	CONSTRAINT "settings_salary_day_valid" CHECK("settings"."salary_day" BETWEEN 1 AND 28)
);
--> statement-breakpoint
CREATE TABLE `sms_captures` (
	`id` text PRIMARY KEY NOT NULL,
	`sender` text NOT NULL,
	`body` text NOT NULL,
	`received_at` integer NOT NULL,
	`captured_by` text,
	`source_ref` text NOT NULL,
	`status` text NOT NULL,
	`parse_hint` text,
	`draft_json` text,
	`parse_error` text,
	`transaction_id` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sms_captures_source_ref_unique` ON `sms_captures` (`source_ref`);--> statement-breakpoint
CREATE INDEX `idx_sms_captures_status` ON `sms_captures` (`status`);--> statement-breakpoint
CREATE INDEX `idx_sms_captures_transaction_id` ON `sms_captures` (`transaction_id`);--> statement-breakpoint
CREATE TABLE `tags` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`color` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_tag_name` ON `tags` (lower("name"));--> statement-breakpoint
CREATE TABLE `transaction_tags` (
	`transaction_id` text NOT NULL,
	`tag_id` text NOT NULL,
	PRIMARY KEY(`transaction_id`, `tag_id`)
);
--> statement-breakpoint
CREATE TABLE `transactions` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`category_id` text,
	`payee_name` text,
	`amount_cents` integer NOT NULL,
	`plan_amount_override_cents` integer,
	`plan_amount_cents` integer GENERATED ALWAYS AS (COALESCE(plan_amount_override_cents, amount_cents)) VIRTUAL NOT NULL,
	`date` text NOT NULL,
	`occurred_at` integer,
	`notes` text,
	`cleared` integer DEFAULT false NOT NULL,
	`reconciled` integer DEFAULT false NOT NULL,
	`origin` text DEFAULT 'manual' NOT NULL,
	`origin_ref` text,
	`transfer_account_id` text,
	`transfer_group_id` text,
	`booking_reference` text,
	`document_reference` text,
	`reward_points_used` integer,
	`original_amount_cents` integer,
	`original_currency` text,
	`duplicate_of_transaction_id` text,
	`reviewed_at` integer,
	`reviewed_by` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	CONSTRAINT "transactions_origin_valid" CHECK("transactions"."origin" IN ('manual', 'sms', 'statement', 'mcp', 'transfer', 'reconcile', 'recurrence'))
);
--> statement-breakpoint
CREATE INDEX `idx_tx_date_occurred` ON `transactions` (`date`,`occurred_at`);--> statement-breakpoint
CREATE INDEX `idx_tx_account_date` ON `transactions` (`account_id`,`date`);--> statement-breakpoint
CREATE INDEX `idx_tx_category` ON `transactions` (`category_id`);--> statement-breakpoint
CREATE INDEX `idx_tx_transfer_group` ON `transactions` (`transfer_group_id`) WHERE transfer_group_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_tx_reviewed_at` ON `transactions` (`reviewed_at`,`id`) WHERE reviewed_at IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_tx_origin_ref` ON `transactions` (`origin_ref`,`account_id`) WHERE origin_ref IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_tx_duplicate_of` ON `transactions` (`duplicate_of_transaction_id`) WHERE duplicate_of_transaction_id IS NOT NULL;