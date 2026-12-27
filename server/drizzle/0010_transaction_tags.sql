ALTER TABLE `transactions` ADD `tags` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_tx_tags` ON `transactions` (`tags`) WHERE tags <> '[]';