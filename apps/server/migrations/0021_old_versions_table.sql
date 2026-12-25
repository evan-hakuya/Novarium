CREATE TABLE `old_versions` (
	`book_id` text NOT NULL,
	`version_id` text NOT NULL,
	`original_key` text NOT NULL,
	`original_name` text NOT NULL,
	`original_size` integer NOT NULL,
	`saved_at` integer NOT NULL,
	PRIMARY KEY(`book_id`, `version_id`)
);
--> statement-breakpoint
-- 已有的旧版本搬进新表（#434）；previous_versions 停用，以后再删。
INSERT INTO `old_versions` (`book_id`, `version_id`, `original_key`, `original_name`, `original_size`, `saved_at`)
SELECT `book_id`, `version_id`, `original_key`, `original_name`, `original_size`, `saved_at` FROM `previous_versions`;
