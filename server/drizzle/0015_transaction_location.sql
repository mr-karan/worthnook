ALTER TABLE `transactions` ADD `location` text;--> statement-breakpoint
CREATE INDEX `idx_tx_located` ON `transactions` (`date`) WHERE location IS NOT NULL;