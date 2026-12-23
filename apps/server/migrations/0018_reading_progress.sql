CREATE TABLE `reading_progress` (
	`book_id` text PRIMARY KEY NOT NULL,
	`status` text NOT NULL,
	`ord` integer NOT NULL,
	`title` text NOT NULL,
	`read_at` integer
);
