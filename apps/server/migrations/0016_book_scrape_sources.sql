CREATE TABLE `book_scrape_sources` (
	`book_id` text NOT NULL,
	`source` text NOT NULL,
	`ref` text NOT NULL,
	`url` text NOT NULL,
	`scraped_at` integer NOT NULL,
	PRIMARY KEY(`book_id`, `source`)
);
--> statement-breakpoint
-- 已有的 DaoSearch 刮削记录搬进新表（#307）。
INSERT INTO `book_scrape_sources` (`book_id`, `source`, `ref`, `url`, `scraped_at`)
SELECT `id`, `scrape_source`, `scrape_ref`, coalesce(`scrape_url`, ''), coalesce(`scraped_at`, `updated_at`)
FROM `books` WHERE `scrape_source` IS NOT NULL AND `scrape_ref` IS NOT NULL;
