CREATE TABLE `reading_log` (
	`book_id` text NOT NULL,
	`quarter` integer NOT NULL,
	`ord` integer NOT NULL,
	`title` text NOT NULL,
	`finished` integer DEFAULT false NOT NULL,
	PRIMARY KEY(`book_id`, `quarter`, `ord`)
);
