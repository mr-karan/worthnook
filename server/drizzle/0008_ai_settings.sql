CREATE TABLE `ai_settings` (
	`id` text PRIMARY KEY NOT NULL,
	`enabled` integer NOT NULL,
	`base_url` text,
	`api_key` text,
	`ask_model` text,
	`parse_model` text,
	`answer_tokens` integer
);
