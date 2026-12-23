import { Hono } from "hono";
import { desc, eq, gte, isNotNull, sql } from "drizzle-orm";
import type { AppDeps } from "./app";
import { books, chapters, readingLog } from "./db/schema";
import { beforeMigration, QUARTER_MS } from "./reading";

/** 页面显示最近 26 周，「天数最多的书」也只看这段时间。 */
const WINDOW_DAYS = 26 * 7;
const DAY_MS = 24 * 60 * 60 * 1000;

type Env = { Variables: { deps: AppDeps } };

/** 统计页里书库列表没有的数据；其余由网页从书库列表算。回收站里的书不在 books 中，所以不计入。 */
export function createStatsRoutes() {
  const app = new Hono<Env>();

  // offset：所有者的时区比 UTC 早多少分钟。
  // shortcut: 全部记录用同一个 offset，有夏令时的地区换季前后 0 点附近会差一天；需要时改传时区名在网页端换算。
  app.get("/stats", async (c) => {
    const { db } = c.get("deps");
    const offset = Number(c.req.query("offset") ?? 0);
    if (!Number.isInteger(offset) || Math.abs(offset) > 14 * 60) return c.json({ error: "invalid_query" }, 400);
    const local = (quarter: unknown, format: string) => sql<string>`strftime(${sql.raw(`'${format}'`)}, (${quarter} * 15 + ${offset}) * 60, 'unixepoch')`;
    const day = local(readingLog.quarter, "%Y-%m-%d");
    const localNow = Date.now() + offset * 60_000;
    const since = (Math.floor(localNow / DAY_MS) - WINDOW_DAYS + 1) * DAY_MS - offset * 60_000;
    const thisMonth = new Date(localNow).toISOString().slice(0, 7);

    const [longest, released, days, mostDays, finished] = await Promise.all([
      db
        .select({ bookId: books.id, bytes: chapters.byteLength })
        .from(chapters)
        .innerJoin(books, eq(books.currentVersionId, chapters.versionId))
        .orderBy(desc(chapters.byteLength))
        .limit(1),
      db.select({ bookId: books.id, released: books.released }).from(books).where(isNotNull(books.released)),
      // 同一章一天只算一次。
      db
        .select({ day: day.as("day"), chapters: sql<number>`count(distinct ${readingLog.bookId} || ':' || ${readingLog.ord})` })
        .from(readingLog)
        .innerJoin(books, eq(books.id, readingLog.bookId))
        .groupBy(sql`day`)
        .orderBy(sql`day`)
        .catch(beforeMigration),
      db
        .select({ bookId: readingLog.bookId, days: sql<number>`count(distinct ${day})`.as("days") })
        .from(readingLog)
        .innerJoin(books, eq(books.id, readingLog.bookId))
        .where(gte(readingLog.quarter, since / QUARTER_MS))
        .groupBy(readingLog.bookId)
        .orderBy(sql`days desc`)
        .limit(1)
        .catch(beforeMigration),
      // 只看第一次读完：以后重读到最后一章不再算。
      db
        .select({ month: local(sql`min(${readingLog.quarter})`, "%Y-%m") })
        .from(readingLog)
        .innerJoin(books, eq(books.id, readingLog.bookId))
        .where(eq(readingLog.finished, true))
        .groupBy(readingLog.bookId)
        .catch(beforeMigration),
    ]);
    return c.json({
      longestChapter: longest[0] ?? null,
      released: released.map((r) => ({ bookId: r.bookId, date: r.released!.date, estimated: r.released!.estimated })),
      days,
      mostDays: mostDays[0] ?? null,
      finishedThisMonth: finished.filter((f) => f.month === thisMonth).length,
    });
  });

  return app;
}
