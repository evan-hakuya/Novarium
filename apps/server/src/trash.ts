import { Hono } from "hono";
import { and, desc, eq, getTableColumns, gt, inArray, lte, sql, type SQL } from "drizzle-orm";
import type { AppDeps } from "./app";
import type { BatchQuery } from "./books";
import { bookGroups, bookPeople, bookPeopleCounts, books, bookScrapeSources, bookTags, chapters, oldVersions, readingLog, readingProgress, readingSpots, trashedBooks, versions } from "./db/schema";
import { guardedBatch, StateChangedError } from "./db/guarded-batch";
import { deleteStaleFiles, serveCover, staleFileEntries } from "./metadata";
import { batchBeforeMigration, beforeMigration, moveReading } from "./reading";
import { currentOriginalKey, isUuid, versionTextKey } from "./storage/keys";

type Env = { Variables: { deps: AppDeps } };

/** 回收站里的书与旧版本的保留时长（ADR 0013）。 */
export const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** 到期后再过这么久才清理：到期就不能恢复或回退，所以清理不会碰上正在进行的操作。 */
const PURGE_GRACE_MS = 60 * 60 * 1000;
/** 每次清理最多处理的本数，避免撞上 Workers 免费版每次调用 50 次查询的上限。 */
const PURGE_BATCH = 2;
/** 每本书最多保留的旧版本数，不算当前版本。 */
const MAX_PREVIOUS = 3;

/** 这个时间及以前删除的书、保留的旧版本已到期。 */
export const trashCutoff = (now = Date.now()) => new Date(now - RETENTION_MS);
const expiresAt = (from: Date) => new Date(from.getTime() + RETENTION_MS);

/** 书的当前版本与原稿，用于找出切换后不再使用的文件。 */
type BookOriginal = { id: string; currentVersionId: string; originalKey: string | null; originalName: string; originalSize: number };
type Previous = typeof oldVersions.$inferSelect;

/** 书的旧版本，最近被换下的在前。 */
export const getPrevious = (db: AppDeps["db"], bookId: string) =>
  db.select().from(oldVersions).where(eq(oldVersions.bookId, bookId)).orderBy(desc(oldVersions.savedAt), sql`rowid desc`);

/** 用于 guardedBatch：书在书库中，当前版本仍是 versionId。原稿只随版本切换，所以也没有变。 */
export const isCurrentVersion = (bookId: string, versionId: string): SQL =>
  sql`exists (select 1 from ${books} where ${books.id} = ${bookId} and ${books.currentVersionId} = ${versionId})`;
const isPrevious = ({ bookId, versionId, savedAt }: Previous): SQL =>
  sql`exists (select 1 from ${oldVersions} where ${oldVersions.bookId} = ${bookId}
    and ${oldVersions.versionId} = ${versionId} and ${oldVersions.savedAt} = ${savedAt.getTime()})`;
/** 删除旧版本时：书还在书库中，当前版本和其他旧版本都不用它的原稿。 */
const isOriginalUnused = ({ bookId, versionId, originalKey }: Previous): SQL =>
  sql`exists (select 1 from ${books} where ${books.id} = ${bookId} and coalesce(${books.originalKey}, 'books/' || ${books.id} || '/original') <> ${originalKey})
    and not exists (select 1 from ${oldVersions} where ${oldVersions.bookId} = ${bookId} and ${oldVersions.versionId} <> ${versionId} and ${oldVersions.originalKey} = ${originalKey})`;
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

/** 把书的当前版本与原稿记为旧版本。 */
export function keepAsPrevious(db: AppDeps["db"], book: BookOriginal, savedAt: Date): BatchQuery {
  return db.insert(oldVersions).values({
    bookId: book.id,
    versionId: book.currentVersionId,
    originalKey: currentOriginalKey(book),
    originalName: book.originalName,
    originalSize: book.originalSize,
    savedAt,
  });
}

type Drop = { queries: BatchQuery[]; files: string[]; expected: SQL };

/**
 * 删除一个旧版本的全部记录，并给出不再使用的文件。usedOriginals 是当前版本与其余旧版本的原稿，不删。
 * expected 要放进 guardedBatch：读取之后可能回退过，原稿又有版本在用。
 */
function dropPrevious(db: AppDeps["db"], previous: Previous, usedOriginals: string[]): Drop {
  const keepOriginal = usedOriginals.includes(previous.originalKey);
  return {
    expected: keepOriginal ? isPrevious(previous) : sql`${isPrevious(previous)} and ${isOriginalUnused(previous)}`,
    queries: [
      db.delete(oldVersions).where(and(eq(oldVersions.bookId, previous.bookId), eq(oldVersions.versionId, previous.versionId))),
      db.delete(chapters).where(eq(chapters.versionId, previous.versionId)),
      db.delete(versions).where(eq(versions.id, previous.versionId)),
    ],
    files: [versionTextKey(previous.bookId, previous.versionId), ...(keepOriginal ? [] : [previous.originalKey])],
  };
}

/** 再换下一个版本就会超出上限时，删除最先变成旧版本的那个。previous 来自 getPrevious，currentKey 是书现在的原稿。 */
export function dropOldest(db: AppDeps["db"], previous: Previous[], currentKey: string): Drop {
  const oldest = previous[MAX_PREVIOUS - 1];
  if (!oldest) return { queries: [], files: [], expected: sql`1` };
  return dropPrevious(db, oldest, [currentKey, ...previous.filter((p) => p !== oldest).map((p) => p.originalKey)]);
}

/** 彻底删除回收站里的一本书：记录在一个批次中删除，文件登记为待清理，返回这些文件。书不在回收站时返回 null。 */
async function purgeTrashed(deps: Pick<AppDeps, "db" | "batch">, id: string): Promise<string[] | null> {
  const { db } = deps;
  const book = await db.select().from(trashedBooks).where(eq(trashedBooks.id, id)).get();
  if (!book) return null;
  const previous = await getPrevious(db, id);
  const versionIds = (await db.select({ id: versions.id }).from(versions).where(eq(versions.bookId, id))).map((v) => v.id);
  const files = new Set([currentOriginalKey(book), ...versionIds.map((v) => versionTextKey(id, v))]);
  for (const { originalKey } of previous) files.add(originalKey);
  if (book.coverKey) files.add(book.coverKey);
  // 期间被放回书库时不删。
  const queries = [
    db.delete(trashedBooks).where(eq(trashedBooks.id, id)),
    db.delete(bookTags).where(eq(bookTags.bookId, id)),
    db.delete(bookScrapeSources).where(eq(bookScrapeSources.bookId, id)),
    db.delete(oldVersions).where(eq(oldVersions.bookId, id)),
    db.delete(readingProgress).where(eq(readingProgress.bookId, id)),
    db.delete(chapters).where(inArray(chapters.versionId, versionIds)),
    db.delete(versions).where(eq(versions.bookId, id)),
    ...staleFileEntries(db, [...files]),
  ];
  await batchBeforeMigration((all) => guardedBatch(deps, isInTrash(id), all), queries, {
    reading_log: db.delete(readingLog).where(eq(readingLog.bookId, id)),
    book_groups: db.delete(bookGroups).where(eq(bookGroups.bookId, id)),
    book_people: db.delete(bookPeople).where(eq(bookPeople.bookId, id)),
    book_people_counts: db.delete(bookPeopleCounts).where(eq(bookPeopleCounts.bookId, id)),
  });
  await db.delete(readingSpots).where(eq(readingSpots.bookId, id)).catch(beforeMigration);
  return [...files];
}

/** 清理到期的回收站与旧版本。只删记录并登记文件，文件由 cleanupStaleUploads 分批删除。 */
export async function cleanupExpired(deps: Pick<AppDeps, "db" | "batch">, now = Date.now()): Promise<void> {
  const { db } = deps;
  const before = trashCutoff(now - PURGE_GRACE_MS);
  const trashed = await db.select({ id: trashedBooks.id }).from(trashedBooks).where(lte(trashedBooks.deletedAt, before)).limit(PURGE_BATCH);
  for (const { id } of trashed) await purgeTrashed(deps, id);
  // 回收站里的书连同旧版本一起保留，到期时由上面清理。
  const old = await db
    .select({ previous: oldVersions, originalKey: books.originalKey })
    .from(oldVersions)
    .innerJoin(books, eq(books.id, oldVersions.bookId))
    .where(lte(oldVersions.savedAt, before))
    .orderBy(oldVersions.savedAt)
    .limit(PURGE_BATCH);
  for (const { previous, originalKey } of old) {
    // 每次重新读取：同一本书的两个旧版本一起到期时，共用的原稿由后删的那个带走。
    const others = (await getPrevious(db, previous.bookId)).filter((p) => p.versionId !== previous.versionId);
    const { queries, files, expected } = dropPrevious(db, previous, [currentOriginalKey({ id: previous.bookId, originalKey }), ...others.map((p) => p.originalKey)]);
    // 期间已经被删掉，或原稿又有版本在用：这次不动，下次清理再看。
    await guardedBatch(deps, expected, [...queries, ...staleFileEntries(db, files)]).catch((error: unknown) => {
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
          + coalesce((select sum(o.original_size) from (select distinct p.original_key, p.original_size from old_versions p
              where p.book_id = ${trashedBooks.id}
              and p.original_key <> coalesce(${trashedBooks.originalKey}, 'books/' || ${trashedBooks.id} || '/original')) o), 0)`,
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

  // 可以回退的旧版本，最近整理的在前；不含已到期的。
  app.get("/books/:bookId/previous", async (c) => {
    const { db } = c.get("deps");
    const rows = await db
      .select({
        versionId: oldVersions.versionId,
        processedAt: versions.createdAt,
        chapterCount: versions.chapterCount,
        textSize: versions.textSize,
        originalName: oldVersions.originalName,
        savedAt: oldVersions.savedAt,
      })
      .from(oldVersions)
      .innerJoin(books, eq(books.id, oldVersions.bookId))
      .innerJoin(versions, eq(versions.id, oldVersions.versionId))
      .where(and(eq(oldVersions.bookId, c.req.param("bookId")), gt(oldVersions.savedAt, trashCutoff())))
      .orderBy(desc(versions.createdAt));
    const list = rows.map(async ({ savedAt, ...row }) => {
      const volumes = await db.select({ volume: chapters.volume }).from(chapters).where(eq(chapters.versionId, row.versionId)).orderBy(chapters.ord);
      // 相邻章节同名的算一卷，与章节列表的分组一致。
      const volumeCount = volumes.filter((v, i) => v.volume && v.volume !== volumes[i - 1]?.volume).length;
      return { ...row, volumeCount, expiresAt: expiresAt(savedAt) };
    });
    return c.json({ versions: await Promise.all(list) });
  });

  // 回退到一个旧版本：与当前版本互换，原稿一起换。versionId 是所有者选的那一版，已经不在或到期就不换。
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
    const previous = (await getPrevious(db, id)).find((p) => p.versionId === body?.versionId);
    if (!previous || previous.savedAt <= trashCutoff()) return c.json({ error: "previous_changed" }, 409);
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
      db.delete(oldVersions).where(and(eq(oldVersions.bookId, id), eq(oldVersions.versionId, previous.versionId))),
      keepAsPrevious(db, book, now),
    ]);
    return c.json({ versionId: previous.versionId });
  });

  return app;
}
