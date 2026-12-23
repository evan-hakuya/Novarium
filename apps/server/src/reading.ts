import { Hono } from "hono";
import { and, desc, eq, sql } from "drizzle-orm";
import type { AppDeps } from "./app";
import type { BatchQuery } from "./books";
import { errorMessages, guardedBatch } from "./db/guarded-batch";
import { books, chapters, readingProgress } from "./db/schema";
import { isCurrentVersion } from "./trash";

type Env = { Variables: { deps: AppDeps } };

/** 同一章在这段时间内重复上报时不写库：客户端翻一页、退出或切到后台都会再报一次。 */
const SAME_CHAPTER_MS = 60 * 1000;

export const readingFields = {
  status: readingProgress.status,
  order: readingProgress.ord,
  title: readingProgress.title,
  readAt: readingProgress.readAt,
};

/** 部署先发布代码、再执行迁移：表还不存在时按没有进度处理，书库与书详情照常打开。 */
export function beforeMigration(error: unknown): [] {
  if (/no such table/.test(errorMessages(error))) return [];
  throw error;
}

/** 最后一个正文章节，不含作者公告；全是作者公告时取最后一章。 */
async function lastBodyChapter(db: AppDeps["db"], versionId: string) {
  return db
    .select({ order: chapters.ord, title: chapters.title })
    .from(chapters)
    .where(eq(chapters.versionId, versionId))
    .orderBy(chapters.notice, desc(chapters.ord))
    .limit(1)
    .get();
}

/**
 * 记下阅读客户端上报的位置（ADR 0015）。客户端可能还拿着重新整理之前的目录，所以 title 与 order 处的章节不同时，
 * 改用同名章节中最近的一个。书不存在时返回 false。
 */
export async function recordReading(deps: Pick<AppDeps, "db" | "batch">, bookId: string, order: number, title?: string): Promise<boolean> {
  const { db } = deps;
  const book = await db.select({ versionId: books.currentVersionId, serialStatus: books.serialStatus }).from(books).where(eq(books.id, bookId)).get();
  const last = book && (await lastBodyChapter(db, book.versionId));
  if (!book || !last) return false;
  const inVersion = eq(chapters.versionId, book.versionId);
  const fields = { order: chapters.ord, title: chapters.title };
  const reported = await db.select(fields).from(chapters).where(and(inVersion, eq(chapters.ord, order))).get();
  const sameTitle =
    title && reported?.title !== title
      ? await db.select(fields).from(chapters).where(and(inVersion, eq(chapters.title, title))).orderBy(sql`abs(${chapters.ord} - ${order})`).limit(1).get()
      : undefined;
  const found = sameTitle ?? reported;
  const chapter = found ?? last;

  const now = new Date();
  const before = await db.select().from(readingProgress).where(eq(readingProgress.bookId, bookId)).get();
  // 序号超出现在的目录、也没有同名章节时只知道读到很后面，不算读完。
  const finished = !!found && found.order >= last.order && book.serialStatus !== "ongoing";
  if (!before && chapter.order === 0 && !finished) return true;
  // 读完的书再翻开仍是读完，只更新最近阅读时间。
  const next = before?.status === "finished" ? before : { status: finished ? ("finished" as const) : ("reading" as const), ord: chapter.order, title: chapter.title };
  if (before && before.status === next.status && before.ord === next.ord && before.readAt && now.getTime() - before.readAt.getTime() < SAME_CHAPTER_MS) return true;
  const set = { status: next.status, ord: next.ord, title: next.title, readAt: now };
  // 期间切换了版本时不写（409）：位置对应的是旧版本，下次翻章会再报。
  await guardedBatch(deps, isCurrentVersion(bookId, book.versionId), [
    db.insert(readingProgress).values({ bookId, ...set }).onConflictDoUpdate({ target: readingProgress.bookId, set }),
  ]);
  return true;
}

/**
 * 切换版本时把进度对应到新版本的章节：按章节标题找，同名取位置最近的；找不到按原来的比例估。
 * 放在切换版本的同一批次里，新旧两个版本的记录都要在。
 */
export function moveReading(db: AppDeps["db"], bookId: string, from: string, to: string): BatchQuery[] {
  const ofBook = eq(readingProgress.bookId, bookId);
  return [
    db
      .update(readingProgress)
      .set({
        ord: sql`coalesce(
          (select c.ord from chapters c where c.version_id = ${to} and c.title = reading_progress.title
            order by abs(c.ord - reading_progress.ord), c.ord limit 1),
          (select cast(round(reading_progress.ord * 1.0 * (n.chapter_count - 1) / max(o.chapter_count - 1, 1)) as integer)
            from versions n, versions o where n.id = ${to} and o.id = ${from}),
          0)`,
      })
      .where(ofBook),
    db
      .update(readingProgress)
      .set({ title: sql`coalesce((select c.title from chapters c where c.version_id = ${to} and c.ord = reading_progress.ord), reading_progress.title)` })
      .where(ofBook),
  ];
}

export function createReadingRoutes() {
  const app = new Hono<Env>();

  // 所有者手动标记。标为未读就是删掉记录，下次翻章重新变成在读。
  app.put("/books/:bookId/reading", async (c) => {
    const { db } = c.get("deps");
    const bookId = c.req.param("bookId");
    const body = (await c.req.json().catch(() => null)) as { status?: unknown } | null;
    if (body?.status !== "finished" && body?.status !== "unread") return c.json({ error: "invalid_body" }, 400);
    const book = await db.select({ versionId: books.currentVersionId }).from(books).where(eq(books.id, bookId)).get();
    const last = book && (await lastBodyChapter(db, book.versionId));
    if (!book || !last) return c.json({ error: "not_found" }, 404);
    if (body.status === "unread") {
      await db.delete(readingProgress).where(eq(readingProgress.bookId, bookId));
    } else {
      // 没在客户端里读过的书没有最近阅读时间。
      await guardedBatch(c.get("deps"), isCurrentVersion(bookId, book.versionId), [
        db
          .insert(readingProgress)
          .values({ bookId, status: "finished", ord: last.order, title: last.title })
          .onConflictDoUpdate({ target: readingProgress.bookId, set: { status: "finished" } }),
      ]);
    }
    return c.json({ ok: true });
  });

  return app;
}
