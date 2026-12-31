CREATE TABLE `book_groups` (
	`book_id` text PRIMARY KEY NOT NULL,
	`group_id` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `library_groups` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`ord` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `library_groups_name_unique` ON `library_groups` (`name`);