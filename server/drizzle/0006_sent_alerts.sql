CREATE TABLE `sent_alerts` (
	`id` text PRIMARY KEY NOT NULL,
	`sent_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
