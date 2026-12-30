import { Hono } from "hono";
import { and, desc, eq, sql } from "drizzle-orm";
import type { AppDeps } from "./app";
import type { BatchQuery } from "./books";
import { errorMessages, guardedBatch, StateChangedError } from "./db/guarded-batch";
import { books, chapters, readingLog, readingProgress } from "./db/schema";
import { isCurrentVersion } from "./trash";

type Env = { Variables: { deps: AppDeps } };

/** 同一章在这段时间内重复上报时不写库：客户端翻一页、退出或切到后台都会再报一次。 */
const SAME_CHAPTER_MS = 60 * 1000;
/** 阅读记录的时间粒度，见 readingLog。 */
export const QUARTER_MS = 15 * 60 * 1000;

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

/** 整批执行；optional 里的表还没建时，整批已回滚，去掉那一条再做一次。 */
export async function batchBeforeMigration(run: (queries: BatchQuery[]) => Promise<void>, queries: BatchQuery[], optional: Partial<Record<string, BatchQuery>>): Promise<void> {
  try {
    await run([...queries, ...Object.values(optional).filter((q) => q !== undefined)]);
  } catch (error) {
    const table = /no such table: (?:main\.)?(\w+)/.exec(errorMessages(error))?.[1];
    if (!table || !optional[table]) throw error;
    await batchBeforeMigration(run, queries, { ...optional, [table]: undefined });
  }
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

/** 连载中的书读到最后一章，也不自动算读完。 */
const isFinishedAtEnd = (book: { serialStatus: string | null }) => book.serialStatus !== "ongoing";

/**
 * 记下阅读客户端上报的位置（ADR 0015）。客户端可能还拿着重新整理之前的目录，所以 title 与 order 处的章节不同时，
 * 改用同名章节中最近的一个。书不存在时返回 null。
 * resume：客户端打开书后还没换过章。这时记着的是另一章，说明在别的客户端读过了，不覆盖，用 elsewhere 告诉客户端。
 * first：这个客户端第一次上报这本书。
 */
export async function recordReading(
  deps: Pick<AppDeps, "db" | "batch">,
  bookId: string,
  { order, title, resume, first }: { order: number; title?: string; resume?: boolean; first?: boolean },
): Promise<{ elsewhere?: string } | null> {
  const { db } = deps;
  const book = await db.select({ versionId: books.currentVersionId, serialStatus: books.serialStatus }).from(books).where(eq(books.id, bookId)).get();
  const last = book && (await lastBodyChapter(db, book.versionId));
  if (!book || !last) return null;
  const inVersion = eq(chapters.versionId, book.versionId);
  const fields = { order: chapters.ord, title: chapters.title };
  const reported = await db.select(fields).from(chapters).where(and(inVersion, eq(chapters.ord, order))).get();
  const sameTitle =
    title && reported?.title !== title
      ? await db.select(fields).from(chapters).where(and(inVersion, eq(chapters.title, title))).orderBy(sql`abs(${chapters.ord} - ${order})`).limit(1).get()
      : undefined;
  const chapter = sameTitle ?? reported ?? last;
  // 给了标题却对不上时，序号来自旧目录，只当作大概位置，不判读完：读完不会自动撤销。
  const matched = !!sameTitle || (!!reported && (!title || reported.title === title));
  const atEnd = matched && chapter.order >= last.order;
  const finished = atEnd && isFinishedAtEnd(book);

  const now = new Date();
  // 阅读记录只记真正翻开的章：序号和标题都对不上时，不知道翻开的是哪一章。
  if (sameTitle ?? reported) {
    await db
      .insert(readingLog)
      .values({ bookId, quarter: Math.floor(now.getTime() / QUARTER_MS), ord: chapter.order, title: chapter.title, finished })
      // 重复上报不写库；只在这次才算读完时补上。
      .onConflictDoUpdate({
        target: [readingLog.bookId, readingLog.quarter, readingLog.ord],
        set: { finished: true },
        setWhere: sql`excluded.finished = 1 and ${readingLog.finished} = 0`,
      })
      .catch(beforeMigration);
  }
  const before = await db.select().from(readingProgress).where(eq(readingProgress.bookId, bookId)).get();
  // 第一次就直接打开最后一章时照常记：后面没有章可换，忽略了就再也不会更新。不是第一次的，可能只是停在那里，别处正在重读。
  if (resume && !(first && atEnd) && before?.status === "reading" && before.ord !== chapter.order) return { elsewhere: before.title };
  const unchanged = before && (before.status === "finished" || (before.ord === chapter.order && !finished));
  if (unchanged && before.readAt && now.getTime() - before.readAt.getTime() < SAME_CHAPTER_MS) return {};
  // 读完的书再翻开仍是读完，只更新最近阅读时间。在语句里判断：两次上报可能重叠，读到的 before 会过时。
  const keepFinished = (column: string) => sql.raw(`case when reading_progress.status = 'finished' then reading_progress.${column} else excluded.${column} end`);
  // 期间切换了版本时不写（409）：位置对应的是旧版本，下次翻章会再报。
  await guardedBatch(deps, isCurrentVersion(bookId, book.versionId), [
    db
      .insert(readingProgress)
      .values({ bookId, status: finished ? "finished" : "reading", ord: chapter.order, title: chapter.title, readAt: now })
      .onConflictDoUpdate({
        target: readingProgress.bookId,
        set: { status: keepFinished("status"), ord: keepFinished("ord"), title: keepFinished("title"), readAt: now },
      }),
  ]);
  return {};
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

  // 所有者手动标记。标为未读就是删掉记录，下次上报时按打开的章节重新记录。
  // reading：设到选中的章节，order 是它在 versionId 这个版本中的序号；读到哪一章算读完，规则与上报相同。
  app.put("/books/:bookId/reading", async (c) => {
    const { db } = c.get("deps");
    const bookId = c.req.param("bookId");
    const body = (await c.req.json().catch(() => null)) as { status?: unknown; versionId?: unknown; order?: unknown } | null;
    if (body?.status !== "finished" && body?.status !== "unread" && body?.status !== "reading") return c.json({ error: "invalid_body" }, 400);
    const book = await db.select({ versionId: books.currentVersionId, serialStatus: books.serialStatus }).from(books).where(eq(books.id, bookId)).get();
    const last = book && (await lastBodyChapter(db, book.versionId));
    if (!book || !last) return c.json({ error: "not_found" }, 404);
    if (body.status === "reading") {
      const { versionId, order } = body;
      if (typeof versionId !== "string" || !Number.isInteger(order)) return c.json({ error: "invalid_body" }, 400);
      // 页面打开后换过版本：序号对应的是另一份目录。
      if (versionId !== book.versionId) throw new StateChangedError();
      const chapter = await db
        .select({ ord: chapters.ord, title: chapters.title })
        .from(chapters)
        .where(and(eq(chapters.versionId, versionId), eq(chapters.ord, order as number)))
        .get();
      if (!chapter) return c.json({ error: "invalid_body" }, 400);
      const status = chapter.ord >= last.order && isFinishedAtEnd(book) ? "finished" : "reading";
      // 时间改为现在：客户端看到服务端的位置比本机新，才会从这一章打开（ADR 0015）。没有真的翻开，不写阅读记录。
      const row = { status, ...chapter, readAt: new Date() } as const;
      await guardedBatch(c.get("deps"), isCurrentVersion(bookId, versionId), [
        db.insert(readingProgress).values({ bookId, ...row }).onConflictDoUpdate({ target: readingProgress.bookId, set: row }),
      ]);
      return c.json({ ok: true });
    }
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
