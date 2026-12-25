PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_previous_versions` (
	`book_id` text NOT NULL,
	`version_id` text NOT NULL,
	`original_key` text NOT NULL,
	`original_name` text NOT NULL,
	`original_size` integer NOT NULL,
	`saved_at` integer NOT NULL,
	PRIMARY KEY(`book_id`, `version_id`)
);
--> statement-breakpoint
INSERT INTO `__new_previous_versions`("book_id", "version_id", "original_key", "original_name", "original_size", "saved_at") SELECT "book_id", "version_id", "original_key", "original_name", "original_size", "saved_at" FROM `previous_versions`;--> statement-breakpoint
DROP TABLE `previous_versions`;--> statement-breakpoint
ALTER TABLE `__new_previous_versions` RENAME TO `previous_versions`;--> statement-breakpoint
PRAGMA foreign_keys=ON;