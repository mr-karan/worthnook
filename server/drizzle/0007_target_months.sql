CREATE TABLE `__new_category_targets` (
	`category_id` text NOT NULL,
	`kind` text NOT NULL,
	`behavior` text,
	`amount_cents` integer NOT NULL,
	`due_day` integer,
	`due_date` text,
	`repeat_months` integer,
	`start_month` text DEFAULT '' NOT NULL,
	`end_month` text,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`category_id`, `start_month`)
);
--> statement-breakpoint
INSERT INTO `__new_category_targets`("category_id", "kind", "behavior", "amount_cents", "due_day", "due_date", "repeat_months", "start_month", "end_month", "updated_at") SELECT "category_id", "kind", "behavior", "amount_cents", "due_day", "due_date", "repeat_months", coalesce("start_month", ''), NULL, "updated_at" FROM `category_targets`;--> statement-breakpoint
DROP TABLE `category_targets`;--> statement-breakpoint
ALTER TABLE `__new_category_targets` RENAME TO `category_targets`;