-- Confirmed duplicates already count in no total, so deleting them keeps every figure. Their capture links and tags go first.
UPDATE `sms_captures` SET `transaction_id` = NULL WHERE `transaction_id` IN (SELECT `id` FROM `transactions` WHERE `duplicate_of_transaction_id` IS NOT NULL);--> statement-breakpoint
DELETE FROM `transaction_tags` WHERE `transaction_id` IN (SELECT `id` FROM `transactions` WHERE `duplicate_of_transaction_id` IS NOT NULL);--> statement-breakpoint
DELETE FROM `transactions` WHERE `duplicate_of_transaction_id` IS NOT NULL;--> statement-breakpoint
-- A draft waited for a verdict that no longer exists; it joins the messages a person adds by hand.
UPDATE `sms_captures` SET `status` = 'unreadable', `parse_error` = COALESCE(`parse_error`, 'Not booked') WHERE `status` = 'draft';--> statement-breakpoint
DROP TABLE `review_decisions`;--> statement-breakpoint
DROP INDEX `idx_tx_reviewed_at`;--> statement-breakpoint
DROP INDEX `idx_tx_duplicate_of`;--> statement-breakpoint
ALTER TABLE `transactions` DROP COLUMN `duplicate_of_transaction_id`;--> statement-breakpoint
ALTER TABLE `transactions` DROP COLUMN `reviewed_at`;--> statement-breakpoint
ALTER TABLE `transactions` DROP COLUMN `reviewed_by`;