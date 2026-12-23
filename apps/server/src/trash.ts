import { Hono } from "hono";
import { and, desc, eq, getTableColumns, gt, inArray, lte, sql, type SQL } from "drizzle-orm";
import type { AppDeps } from "./app";
import type { BatchQuery } from "./books";
import { books, bookScrapeSources, bookTags, chapters, previousVersions, readingLog, readingProgress, trashedBooks, versions } from "./db/schema";
import { guardedBatch, StateChangedError } from "./db/guarded-batch";
import { deleteStaleFiles, serveCover, staleFileEntries } from "./metadata";
import { beforeMigration, moveReading } from "./reading";
import { currentOriginalKey, isUuid, versionTextKey } from "./storage/keys";

type Env = { Variables: { deps: AppDeps } };

/** 回收站里的书与上一版的保留时长（ADR 0013）。 */
export const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** 到期后再过这么久才清理：到期就不能恢复或回退，所以清理不会碰上正在进行的操作。 */
const PURGE_GRACE_MS = 60 * 60 * 1000;
/** 每次清理最多处理的本数，避免撞上 Workers 免费版每次调用 50 次查询的上限。 */
const PURGE_BATCH = 2;

/** 这个时间及以前删除的书、保留的上一版已到期。 */
export const trashCutoff = (now = Date.now()) => new Date(now - RETENTION_MS);
const expiresAt = (from: Date) => new Date(from.getTime() + RETENTION_MS);

/** 书与上一版的原稿，用于找出切换后不再使用的文件。 */
type BookOriginal = { id: string; currentVersionId: string; originalKey: string | null; originalName: string; originalSize: number };
type Previous = typeof previousVersions.$inferSelect;

export const getPrevious = (db: AppDeps["db"], bookId: string) =>
  db.select().from(previousVersions).where(eq(previousVersions.bookId, bookId)).get();

/** 用于 guardedBatch：书在书库中，当前版本仍是 versionId。原稿只随版本切换，所以也没有变。 */
export const isCurrentVersion = (bookId: string, versionId: string): SQL =>
  sql`exists (select 1 from ${books} where ${books.id} = ${bookId} and ${books.currentVersionId} = ${versionId})`;
const isPrevious = ({ bookId, versionId, savedAt }: Previous): SQL =>
  sql`exists (select 1 from ${previousVersions} where ${previousVersions.bookId} = ${bookId}
    and ${previousVersions.versionId} = ${versionId} and ${previousVersions.savedAt} = ${savedAt.getTime()})`;
const isInTrash = (id: string): SQL => sql`exists (select 1 from ${trashedBooks} where ${trashedBooks.id} = ${id})`;

/**
 * 书在回收站里，不能用同一个 ID 新建。已到期、还没轮到清理的书先彻底删除，返回 false：
 * 回收站页已经不显示它，不能再让所有者到那里恢复。
 */
export async function blockedByTrash(deps: Pick<AppDeps, "db" | "batch">, id: string): Promise<boolean> {
  const row = await deps.db.select({ deletedAt: trashedBooks.deletedAt }).from(trashedBooks).where(eq(trashedBooks.id, id)).get();
  if (!row) return false;
  if (row.deletedAt > trashCutoff()) return true;
  await purgeTrashed(deps, id);
  return false;
}

/** 把书的当前版本与原稿记为上一版。 */
export function keepAsPrevious(db: AppDeps["db"], book: BookOriginal, savedAt: Date): BatchQuery {
  const kept = {
    versionId: book.currentVersionId,
    originalKey: currentOriginalKey(book),
    originalName: book.originalName,
    originalSize: book.originalSize,
    savedAt,
  };
  return db.insert(previousVersions).values({ bookId: book.id, ...kept }).onConflictDoUpdate({ target: previousVersions.bookId, set: kept });
}

/** 删除上一版的版本与章节记录，并给出不再使用的文件。currentKey 是书现在的原稿，仍在使用，不删。 */
export function dropPrevious(db: AppDeps["db"], previous: Previous, currentKey: string): { queries: BatchQuery[]; files: string[] } {
  return {
    queries: [
      db.delete(chapters).where(eq(chapters.versionId, previous.versionId)),
      db.delete(versions).where(eq(versions.id, previous.versionId)),
    ],
    files: [versionTextKey(previous.bookId, previous.versionId), ...(previous.originalKey === currentKey ? [] : [previous.originalKey])],
  };
}

/** 彻底删除回收站里的一本书：记录在一个批次中删除，文件登记为待清理，返回这些文件。书不在回收站时返回 null。 */
async function purgeTrashed(deps: Pick<AppDeps, "db" | "batch">, id: string): Promise<string[] | null> {
  const { db } = deps;
  const book = await db.select().from(trashedBooks).where(eq(trashedBooks.id, id)).get();
  if (!book) return null;
  const previous = await getPrevious(db, id);
  const versionIds = (await db.select({ id: versions.id }).from(versions).where(eq(versions.bookId, id))).map((v) => v.id);
  const files = new Set([currentOriginalKey(book), ...versionIds.map((v) => versionTextKey(id, v))]);
  if (previous) files.add(previous.originalKey);
  if (book.coverKey) files.add(book.coverKey);
  // 期间被放回书库时不删。
  const queries = [
    db.delete(trashedBooks).where(eq(trashedBooks.id, id)),
    db.delete(bookTags).where(eq(bookTags.bookId, id)),
    db.delete(bookScrapeSources).where(eq(bookScrapeSources.bookId, id)),
    db.delete(previousVersions).where(eq(previousVersions.bookId, id)),
    db.delete(readingProgress).where(eq(readingProgress.bookId, id)),
    db.delete(chapters).where(inArray(chapters.versionId, versionIds)),
    db.delete(versions).where(eq(versions.bookId, id)),
    ...staleFileEntries(db, [...files]),
  ];
  await guardedBatch(deps, isInTrash(id), [...queries, db.delete(readingLog).where(eq(readingLog.bookId, id))]).catch((error: unknown) => {
    beforeMigration(error); // 阅读记录的表还没建时，整批已回滚：不带它再做一次
    return guardedBatch(deps, isInTrash(id), queries);
  });
  return [...files];
}

/** 清理到期的回收站与上一版。只删记录并登记文件，文件由 cleanupStaleUploads 分批删除。 */
export async function cleanupExpired(deps: Pick<AppDeps, "db" | "batch">, now = Date.now()): Promise<void> {
  const { db } = deps;
  const before = trashCutoff(now - PURGE_GRACE_MS);
  const trashed = await db.select({ id: trashedBooks.id }).from(trashedBooks).where(lte(trashedBooks.deletedAt, before)).limit(PURGE_BATCH);
  for (const { id } of trashed) await purgeTrashed(deps, id);
  // 回收站里的书连同上一版一起保留，到期时由上面清理。
  const old = await db
    .select({ previous: previousVersions, originalKey: books.originalKey })
    .from(previousVersions)
    .innerJoin(books, eq(books.id, previousVersions.bookId))
    .where(lte(previousVersions.savedAt, before))
    .limit(PURGE_BATCH);
  for (const { previous, originalKey } of old) {
    const { queries, files } = dropPrevious(db, previous, currentOriginalKey({ id: previous.bookId, originalKey }));
    const drop = [db.delete(previousVersions).where(eq(previousVersions.bookId, previous.bookId)), ...queries, ...staleFileEntries(db, files)];
    // 期间保存了新版本时，上一版已经换了，不用清理。
    await guardedBatch(deps, isPrevious(previous), drop).catch((error: unknown) => {
      if (!(error instanceof StateChangedError)) throw error;
    });
  }
}

/** 把符合条件的书移到回收站；文件和其他记录都留在原处。 */
export const moveToTrash = (db: AppDeps["db"], where: SQL): [BatchQuery, ...BatchQuery[]] => [
  db.insert(trashedBooks).select(
    db
      .select({ ...getTableColumns(books), deletedAt: sql<Date>`${Date.now()}`.as("deleted_at") })
      .from(books)
      .where(where),
  ),
  db.delete(books).where(where),
];

/** 把符合条件的书从回收站放回书库。 */
export function putBackFromTrash(db: AppDeps["db"], where: SQL): BatchQuery[] {
  const { deletedAt: _, ...columns } = getTableColumns(trashedBooks);
  return [db.insert(books).select(db.select(columns).from(trashedBooks).where(where)), db.delete(trashedBooks).where(where)];
}

export function createTrashRoutes() {
  const app = new Hono<Env>();

  // 删除书：移到回收站，文件都保留。
  app.delete("/books/:bookId", async (c) => {
    const { db, batch } = c.get("deps");
    const id = c.req.param("bookId");
    const book = await db.select({ id: books.id }).from(books).where(eq(books.id, id)).get();
    if (!book) return c.json({ error: "not_found" }, 404);
    await batch(moveToTrash(db, eq(books.id, id)));
    return c.json({ deleted: true });
  });

  app.get("/trash", async (c) => {
    const { db } = c.get("deps");
    const rows = await db
      .select({
        id: trashedBooks.id,
        title: trashedBooks.title,
        author: trashedBooks.author,
        coverKey: trashedBooks.coverKey,
        chapterCount: versions.chapterCount,
        // 原稿与各版本的正文；封面很小，不算。
        size: sql<number>`${trashedBooks.originalSize}
          + (select sum(v.text_size) from versions v where v.book_id = ${trashedBooks.id})
          + coalesce((select p.original_size from previous_versions p where p.book_id = ${trashedBooks.id}
              and p.original_key <> coalesce(${trashedBooks.originalKey}, 'books/' || ${trashedBooks.id} || '/original')), 0)`,
        deletedAt: trashedBooks.deletedAt,
      })
      .from(trashedBooks)
      .innerJoin(versions, eq(versions.id, trashedBooks.currentVersionId))
      .where(gt(trashedBooks.deletedAt, trashCutoff()))
      .orderBy(desc(trashedBooks.deletedAt));
    return c.json({ books: rows.map((b) => ({ ...b, expiresAt: expiresAt(b.deletedAt) })) });
  });

  app.get("/trash/:bookId/cover", (c) => serveCover(c.get("deps"), c.req.param("bookId"), trashedBooks));

  app.post("/trash/:bookId/restore", async (c) => {
    const { db } = c.get("deps");
    const id = c.req.param("bookId");
    const inTrash = and(eq(trashedBooks.id, id), gt(trashedBooks.deletedAt, trashCutoff()));
    if (!(await db.select({ id: trashedBooks.id }).from(trashedBooks).where(inTrash).get())) return c.json({ error: "not_found" }, 404);
    await guardedBatch(c.get("deps"), isInTrash(id), putBackFromTrash(db, eq(trashedBooks.id, id)));
    return c.json({ id });
  });

  app.delete("/trash/:bookId", async (c) => {
    const deps = c.get("deps");
    const id = c.req.param("bookId");
    const files = isUuid(id) ? await purgeTrashed(deps, id) : null;
    if (!files) return c.json({ error: "not_found" }, 404);
    await deleteStaleFiles(deps, files);
    return c.json({ deleted: true });
  });

  // 可以回退的上一版；没有或已到期时为 null。
  app.get("/books/:bookId/previous", async (c) => {
    const { db } = c.get("deps");
    const row = await db
      .select({
        versionId: previousVersions.versionId,
        processedAt: versions.createdAt,
        chapterCount: versions.chapterCount,
        textSize: versions.textSize,
        originalName: previousVersions.originalName,
        savedAt: previousVersions.savedAt,
      })
      .from(previousVersions)
      .innerJoin(books, eq(books.id, previousVersions.bookId))
      .innerJoin(versions, eq(versions.id, previousVersions.versionId))
      .where(and(eq(previousVersions.bookId, c.req.param("bookId")), gt(previousVersions.savedAt, trashCutoff())))
      .get();
    if (!row) return c.json({ previous: null });
    const volumes = await db.select({ volume: chapters.volume }).from(chapters).where(eq(chapters.versionId, row.versionId)).orderBy(chapters.ord);
    // 相邻章节同名的算一卷，与章节列表的分组一致。
    const volumeCount = volumes.filter((v, i) => v.volume && v.volume !== volumes[i - 1]?.volume).length;
    const { savedAt, ...previous } = row;
    return c.json({ previous: { ...previous, volumeCount, expiresAt: expiresAt(savedAt) } });
  });

  // 回退到上一版：与当前版本互换，原稿一起换。versionId 是所有者确认时看到的那一版，已经变了就不换。
  app.post("/books/:bookId/previous", async (c) => {
    const { db, storage } = c.get("deps");
    const id = c.req.param("bookId");
    const body = (await c.req.json().catch(() => null)) as { versionId?: unknown } | null;
    const book = await db
      .select({
        id: books.id,
        currentVersionId: books.currentVersionId,
        originalKey: books.originalKey,
        originalName: books.originalName,
        originalSize: books.originalSize,
      })
      .from(books)
      .where(eq(books.id, id))
      .get();
    if (!book) return c.json({ error: "not_found" }, 404);
    const previous = await getPrevious(db, id);
    if (!previous || previous.versionId !== body?.versionId || previous.savedAt <= trashCutoff()) return c.json({ error: "previous_changed" }, 409);
    if (!(await storage.exists(versionTextKey(id, previous.versionId)))) return c.json({ error: "text_missing" }, 500);
    const now = new Date();
    await guardedBatch(c.get("deps"), sql`${isCurrentVersion(id, book.currentVersionId)} and ${isPrevious(previous)}`, [
      db
        .update(books)
        .set({
          currentVersionId: previous.versionId,
          originalKey: previous.originalKey,
          originalName: previous.originalName,
          originalSize: previous.originalSize,
          updatedAt: now,
        })
        .where(eq(books.id, id)),
      ...moveReading(db, id, book.currentVersionId, previous.versionId),
      keepAsPrevious(db, book, now),
    ]);
    return c.json({ versionId: previous.versionId });
  });

  return app;
}
