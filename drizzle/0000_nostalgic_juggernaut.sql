CREATE TABLE `audit` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`lead_id` text NOT NULL,
	`step` text NOT NULL,
	`details` text NOT NULL,
	`at` text NOT NULL,
	FOREIGN KEY (`lead_id`) REFERENCES `leads`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `audit_lead_idx` ON `audit` (`lead_id`);--> statement-breakpoint
CREATE TABLE `batch_rows` (
	`id` text PRIMARY KEY NOT NULL,
	`batch_id` text NOT NULL,
	`row_number` integer NOT NULL,
	`payload` text NOT NULL,
	`state` text NOT NULL,
	`lead_id` text,
	`error` text,
	`lock_until` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`batch_id`) REFERENCES `batches`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `batch_rows_batch_idx` ON `batch_rows` (`batch_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `batch_row_unique` ON `batch_rows` (`batch_id`,`row_number`);--> statement-breakpoint
CREATE TABLE `batches` (
	`id` text PRIMARY KEY NOT NULL,
	`filename` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `leads` (
	`id` text PRIMARY KEY NOT NULL,
	`fingerprint` text NOT NULL,
	`source` text NOT NULL,
	`raw_text` text NOT NULL,
	`external_id` text,
	`status` text NOT NULL,
	`extracted` text NOT NULL,
	`enrichment` text NOT NULL,
	`routing_reason` text NOT NULL,
	`extraction_ok` integer DEFAULT 0 NOT NULL,
	`webhook_state` text DEFAULT 'NOT_REQUIRED' NOT NULL,
	`webhook_attempts` integer DEFAULT 0 NOT NULL,
	`webhook_lock_until` integer DEFAULT 0 NOT NULL,
	`processing_until` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `leads_fingerprint_unique` ON `leads` (`fingerprint`);--> statement-breakpoint
CREATE INDEX `leads_status_idx` ON `leads` (`status`);--> statement-breakpoint
CREATE TABLE `rate_slots` (
	`key` text PRIMARY KEY NOT NULL,
	`next_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
