CREATE TABLE `changes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`actor` text,
	`operation` text,
	`undoes` integer,
	`request_id` text,
	`request_hash` text,
	`rows` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `changes_request_id_unique` ON `changes` (`request_id`);