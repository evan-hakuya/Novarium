import { Hono } from "hono";
import type { BatchItem } from "drizzle-orm/batch";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  DEFAULT_PROCESS_OPTIONS,
  findNumberAnomalies,
  parseProcessOptions,
  validateChapterIndex,
  type NumberAnomalyKind,
} from "@novarium/core/validate";
import type { AppDeps } from "./app";
import { assembleText, toDownloadText } from "./assemble-text";
import { bookGroups, books, bookScrapeSources, bookTags, chapters, pendingUploads, readingLog, readingProgress, versions } from "./db/schema";
import { deleteStaleFiles, getTags, MAX_INTRO_LENGTH, staleFileEntries } from "./metadata";
import { guardedBatch } from "./db/guarded-batch";
import { getGroup } from "./groups";
import { getPeople } from "./people";
import { beforeMigration, moveReading, readingFields } from "./reading";
import { blockedByTrash, dropOldest, getPrevious, isCurrentVersion, keepAsPrevious } from "./trash";
import { currentOriginalKey, isUuid, originalKey, replacementOriginalKey, versionTextKey } from "./storage/keys";

/** 单个上传文件（原稿或版本正文）的上限。 */
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

type Env = { Variables: { deps: AppDeps } };

// 导入流程：
// 1. 浏览器自行生成书 ID 与版本 ID（UUID），在本地整理原稿。
// 2. PUT 原稿与版本正文，服务端以流的方式写入存储。
// 3. POST 书的元数据与章节索引；服务端核对两个文件的大小、校验索引，再原子写入数据库。
export function createBookRoutes() {
  const app = new Hono<Env>();

  app.put("/books/:bookId/original", async (c) => {
    const bookId = c.req.param("bookId");
    if (!isUuid(bookId)) return c.json({ error: "invalid_id" }, 400);
    const { db } = c.get("deps");
    if (await bookExists(db, bookId)) return c.json({ error: "book_exists" }, 409);
    if (await blockedByTrash(c.get("deps"), bookId)) return c.json({ error: "book_in_trash" }, 409);
    return storeUpload(c, originalKey(bookId));
  });

  // 以新版本替换已有书的原稿时，先上传新原稿；提交新版本时才替换。
  app.put("/books/:bookId/originals/:uploadId", async (c) => {
    const { bookId, uploadId } = c.req.param();
    if (!isUuid(bookId) || !isUuid(uploadId)) return c.json({ error: "invalid_id" }, 400);
    if (!(await bookExists(c.get("deps").db, bookId))) return c.json({ error: "not_found" }, 404);
    return storeUpload(c, replacementOriginalKey(bookId, uploadId));
  });

  // 导入前检查书库中是否已有同名同作者的书（去掉首尾空白后完全相同）。
  app.get("/books/duplicates", async (c) => {
    const { db } = c.get("deps");
    const title = (c.req.query("title") ?? "").trim();
    const author = (c.req.query("author") ?? "").trim();
    if (!title) return c.json({ books: [] });
    const rows = await db
      .select({
        id: books.id,
        title: books.title,
        author: books.author,
        originalName: books.originalName,
        chapterCount: versions.chapterCount,
        createdAt: books.createdAt,
        updatedAt: books.updatedAt,
      })
      .from(books)
      .innerJoin(versions, eq(versions.id, books.currentVersionId))
      .where(and(eq(books.title, title), eq(books.author, author)))
      .orderBy(desc(books.createdAt));
    return c.json({ books: rows });
  });

  app.put("/books/:bookId/versions/:versionId/text", async (c) => {
    const { bookId, versionId } = c.req.param();
    if (!isUuid(bookId) || !isUuid(versionId)) return c.json({ error: "invalid_id" }, 400);
    const { db } = c.get("deps");
    const existing = await db.select({ id: versions.id }).from(versions).where(eq(versions.id, versionId)).get();
    if (existing) return c.json({ error: "version_exists" }, 409);
    return storeUpload(c, versionTextKey(bookId, versionId));
  });

  app.post("/books", async (c) => {
    const { db, storage, batch } = c.get("deps");
    const body = (await c.req.json().catch(() => null)) as CreateBookBody | null;
    if (!body || typeof body !== "object") return c.json({ error: "invalid_body" }, 400);
    const { id, versionId, title, author = "", intro = "", originalName, options } = body;
    if (typeof id !== "string" || !isUuid(id) || typeof versionId !== "string" || !isUuid(versionId)) {
      return c.json({ error: "invalid_id" }, 400);
    }
    if (typeof title !== "string" || !title.trim() || title.length > 200) return c.json({ error: "invalid_title" }, 400);
    if (typeof author !== "string" || author.length > 100) return c.json({ error: "invalid_author" }, 400);
    if (typeof intro !== "string" || intro.length > MAX_INTRO_LENGTH) return c.json({ error: "invalid_intro" }, 400);
    if (typeof originalName !== "string" || originalName.length > 255) return c.json({ error: "invalid_original_name" }, 400);
    const parsedOptions = parseProcessOptions(options);
    if (!parsedOptions.ok) return c.json({ error: "invalid_options", details: [parsedOptions.error] }, 400);
    if (await bookExists(db, id)) return c.json({ error: "book_exists" }, 409);
    if (await blockedByTrash(c.get("deps"), id)) return c.json({ error: "book_in_trash" }, 409);

    const [originalSize, textSize] = await Promise.all([
      storage.size(originalKey(id)),
      storage.size(versionTextKey(id, versionId)),
    ]);
    if (originalSize === null) return c.json({ error: "original_missing" }, 400);
    if (textSize === null) return c.json({ error: "version_text_missing" }, 400);

    const errors = validateChapterIndex(body.chapters, textSize);
    if (errors.length > 0) return c.json({ error: "invalid_chapter_index", details: errors }, 400);
    const index = body.chapters as IndexEntry[];

    const now = new Date();
    await batch([
      db.insert(versions).values({
        id: versionId,
        bookId: id,
        options: parsedOptions.options,
        textSize,
        chapterCount: index.length,
        health: bookHealth(index, parsedOptions.options),
        createdAt: now,
      }),
      insertChapters(db, versionId, index),
      db.insert(books).values({
        id,
        title: title.trim(),
        author: author.trim(),
        intro: intro.trim(),
        originalName,
        originalSize,
        currentVersionId: versionId,
        createdAt: now,
        updatedAt: now,
      }),
      db.delete(pendingUploads).where(inArray(pendingUploads.key, [originalKey(id), versionTextKey(id, versionId)])),
    ]);
    return c.json({ id }, 201);
  });

  app.get("/books", async (c) => {
    const { db } = c.get("deps");
    const rows = await db
      .select({
        id: books.id,
        title: books.title,
        author: books.author,
        aliases: books.aliases,
        coverKey: books.coverKey,
        versionId: versions.id,
        options: versions.options,
        health: versions.health,
        processedAt: versions.createdAt,
        chapterCount: versions.chapterCount,
        textSize: versions.textSize,
        createdAt: books.createdAt,
        updatedAt: books.updatedAt,
        // 书库筛选用的刮削字段（#165）。
        genre: books.genre,
        subgenre: books.subgenre,
        serialStatus: books.serialStatus,
        scrapeRef: books.scrapeRef,
        facets: books.facets,
        released: books.released,
        tags: sql<string>`(select json_group_array(${bookTags.tag}) from ${bookTags} where ${bookTags.bookId} = ${books.id})`,
      })
      .from(books)
      .innerJoin(versions, eq(versions.id, books.currentVersionId))
      .orderBy(desc(books.createdAt));
    // 整理健康度随版本保存（#145）。早于此的版本没有：一条语句读出这些版本的章节索引，补算后一条语句写回，之后不再读。
    // 版本 id 用一个 JSON 参数传入，不受 D1 的参数个数与查询次数上限影响。
    const missing = rows.filter((r) => !r.health);
    if (missing.length > 0) {
      const index = await db
        .select({
          versionId: chapters.versionId,
          order: chapters.ord,
          title: chapters.title,
          number: chapters.number,
          volume: chapters.volume,
          byteLength: chapters.byteLength,
          notice: chapters.notice,
        })
        .from(chapters)
        .where(sql`${chapters.versionId} in (select value from json_each(${JSON.stringify(missing.map((r) => r.versionId))}))`)
        .orderBy(chapters.versionId, chapters.ord);
      const byVersion = new Map<string, typeof index>();
      for (const row of index) {
        const list = byVersion.get(row.versionId);
        if (list) list.push(row);
        else byVersion.set(row.versionId, [row]);
      }
      const computed: Record<string, BookHealth> = {};
      for (const row of missing) {
        const list = byVersion.get(row.versionId) ?? [];
        // 章节数对不上：读列表后刚切换了版本，旧版本的章节已删除。这次不给健康度，不当作正常。
        if (list.length !== row.chapterCount) continue;
        row.health = computed[row.versionId] = bookHealth(list, row.options);
      }
      if (Object.keys(computed).length > 0) {
        await db.run(sql`update versions set health = j.value from json_each(${JSON.stringify(computed)}) j where versions.id = j.key`);
      }
    }
    const readings = await db.select({ bookId: readingProgress.bookId, ...readingFields }).from(readingProgress).catch(beforeMigration);
    const readingOf = new Map(readings.map(({ bookId, ...reading }) => [bookId, reading]));
    const groupOf = new Map((await db.select().from(bookGroups).catch(beforeMigration)).map((g) => [g.bookId, g.groupId]));
    // json_group_array 不保证顺序，在 JS 里排。
    return c.json({
      books: rows.map(({ versionId, options, tags, ...book }) => ({ ...book, tags: (JSON.parse(tags) as string[]).sort(), reading: readingOf.get(book.id) ?? null, groupId: groupOf.get(book.id) ?? null })),
    });
  });

  app.get("/books/:bookId", async (c) => {
    const { db } = c.get("deps");
    const bookId = c.req.param("bookId");
    // 一条语句取书与当前版本，切换版本时不会读到新旧混合的数据。
    const row = await db
      .select({ book: books, version: { id: versions.id, options: versions.options, textSize: versions.textSize, createdAt: versions.createdAt } })
      .from(books)
      .innerJoin(versions, eq(versions.id, books.currentVersionId))
      .where(eq(books.id, bookId))
      .get();
    if (!row) return c.json({ error: "not_found" }, 404);
    const list = await db
      .select({
        order: chapters.ord,
        title: chapters.title,
        number: chapters.number,
        byteOffset: chapters.byteOffset,
        byteLength: chapters.byteLength,
        volume: chapters.volume,
        notice: chapters.notice,
      })
      .from(chapters)
      .where(eq(chapters.versionId, row.version.id))
      .orderBy(chapters.ord);
    // 早期版本保存的整理选项缺少后来新增的字段，读出时按当前规则补齐。
    const parsed = parseProcessOptions(row.version.options);
    if (!parsed.ok) console.warn(`version ${row.version.id} has invalid options: ${parsed.error}`);
    const options = parsed.ok ? parsed.options : { ...DEFAULT_PROCESS_OPTIONS, ...(row.version.options as object) };
    const version = { ...row.version, options };
    // 每个刮削源的刮削记录（ADR 0009），书详情页列出各源的链接。
    const scrapes = await db
      .select({ source: bookScrapeSources.source, ref: bookScrapeSources.ref, url: bookScrapeSources.url, scrapedAt: bookScrapeSources.scrapedAt })
      .from(bookScrapeSources)
      .where(eq(bookScrapeSources.bookId, bookId));
    const restricted = c.get("restricted");
    const [reading = null] = restricted ? [] : await db.select(readingFields).from(readingProgress).where(eq(readingProgress.bookId, bookId)).catch(beforeMigration);
    // 阅读记录可能很长，只在备份时带上；角色名单另有接口，这里也只供备份。
    const log = !restricted && c.req.query("log") === "1" && {
      readingLog: await db
        .select({ quarter: readingLog.quarter, order: readingLog.ord, title: readingLog.title, finished: readingLog.finished })
        .from(readingLog)
        .where(eq(readingLog.bookId, bookId))
        .catch(beforeMigration),
      people: await getPeople(db, bookId),
    };
    const group = restricted ? null : await getGroup(db, bookId);
    return c.json({ book: { ...row.book, tags: await getTags(db, bookId), scrapes }, version, chapters: list, reading, group, ...log });
  });

  // 原稿下载，重新整理时浏览器从这里取回原稿。
  app.get("/books/:bookId/original", async (c) => {
    const bookId = c.req.param("bookId");
    const { db, storage } = c.get("deps");
    const book = await db.select({ id: books.id, originalKey: books.originalKey, versionId: books.currentVersionId }).from(books).where(eq(books.id, bookId)).get();
    if (!book) return c.json({ error: "not_found" }, 404);
    const stream = await storage.get(currentOriginalKey(book));
    if (!stream) return c.json({ error: "original_missing" }, 500);
    // 和原稿键名一条语句读出：重新整理保存时用它核对原稿没有换过。
    return new Response(stream, { headers: { "content-type": "application/octet-stream", "x-version-id": book.versionId } });
  });

  // 整理稿下载：按当前版本的章节索引把标题和正文拼成一份 TXT。
  app.get("/books/:bookId/text", async (c) => {
    const bookId = c.req.param("bookId");
    const { db, storage } = c.get("deps");
    const book = await db
      .select({ title: books.title, author: books.author, versionId: books.currentVersionId })
      .from(books)
      .where(eq(books.id, bookId))
      .get();
    if (!book) return c.json({ error: "not_found" }, 404);
    const list = await db
      .select({ title: chapters.title, volume: chapters.volume, byteOffset: chapters.byteOffset, byteLength: chapters.byteLength })
      .from(chapters)
      .where(eq(chapters.versionId, book.versionId))
      .orderBy(chapters.ord);
    const stream = await storage.get(versionTextKey(bookId, book.versionId));
    if (!stream) return c.json({ error: "text_missing" }, 500);
    const head = `${book.title}\n${book.author ? `作者：${book.author}\n` : ""}`;
    const name = `${book.title}${book.author ? ` - ${book.author}` : ""}.txt`;
    // 插图行在拼好之后再去掉：章节索引的字节区间按原正文计算。
    return new Response(toDownloadText(assembleText(stream, head, list)), {
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
      },
    });
  });

  // 重新整理：浏览器先 PUT 新版本正文，再提交章节索引。
  // 新版本的记录、章节索引与当前版本的切换在一个批次中原子完成。被换下的版本与原稿留作旧版本（ADR 0013），超出上限的同批删除。
  // 提交时可以带上新原稿（original.uploadId），在同一批次中替换原稿，用于把重复导入的原稿作为新版本。
  // 被替换的旧文件随后删除，并先登记为待清理文件，删除失败时由定时清理补上。
  // baseVersionId 是整理所用原稿对应的版本：期间换过版本时不保存，否则新正文会配上另一份原稿。带新原稿时不用。
  app.post("/books/:bookId/versions", async (c) => {
    const { db, storage } = c.get("deps");
    const bookId = c.req.param("bookId");
    const body = (await c.req.json().catch(() => null)) as {
      versionId?: unknown;
      baseVersionId?: unknown;
      options?: unknown;
      chapters?: unknown;
      original?: { uploadId?: unknown; name?: unknown };
    } | null;
    const versionId = body?.versionId;
    if (typeof versionId !== "string" || !isUuid(versionId)) return c.json({ error: "invalid_id" }, 400);
    const parsedOptions = parseProcessOptions(body?.options);
    if (!parsedOptions.ok) return c.json({ error: "invalid_options", details: [parsedOptions.error] }, 400);
    const book = await db
      .select({
        id: books.id,
        currentVersionId: books.currentVersionId,
        originalKey: books.originalKey,
        originalName: books.originalName,
        originalSize: books.originalSize,
      })
      .from(books)
      .where(eq(books.id, bookId))
      .get();
    if (!book) return c.json({ error: "not_found" }, 404);
    if (body?.baseVersionId !== undefined && body.baseVersionId !== book.currentVersionId) return c.json({ error: "book_changed" }, 409);
    if (await db.select({ id: versions.id }).from(versions).where(eq(versions.id, versionId)).get()) {
      return c.json({ error: "version_exists" }, 409);
    }
    let newOriginal: { key: string; name: string; size: number } | null = null;
    if (body?.original !== undefined) {
      if (c.get("restricted")) return c.json({ error: "not_permitted" }, 403);
      const { uploadId, name } = body.original ?? {};
      if (typeof uploadId !== "string" || !isUuid(uploadId)) return c.json({ error: "invalid_id" }, 400);
      if (typeof name !== "string" || name.length > 255) return c.json({ error: "invalid_original_name" }, 400);
      const key = replacementOriginalKey(bookId, uploadId);
      const size = await storage.size(key);
      if (size === null) return c.json({ error: "original_missing" }, 400);
      newOriginal = { key, name, size };
    }
    const newKey = versionTextKey(bookId, versionId);
    const textSize = await storage.size(newKey);
    if (textSize === null) return c.json({ error: "version_text_missing" }, 400);
    const errors = validateChapterIndex(body?.chapters, textSize);
    if (errors.length > 0) return c.json({ error: "invalid_chapter_index", details: errors }, 400);
    const index = body!.chapters as IndexEntry[];

    const previous = await getPrevious(db, bookId);
    // 旧版本的原稿不能再当作新原稿：这次可能会被删除。
    if (newOriginal && previous.some((p) => p.originalKey === newOriginal.key)) return c.json({ error: "invalid_id" }, 400);
    const dropped = dropOldest(db, previous, currentOriginalKey(book));
    const now = new Date();
    await guardedBatch(c.get("deps"), sql`${isCurrentVersion(bookId, book.currentVersionId)} and ${dropped.expected}`, [
      db.insert(versions).values({
        id: versionId,
        bookId,
        options: parsedOptions.options,
        textSize,
        chapterCount: index.length,
        health: bookHealth(index, parsedOptions.options),
        createdAt: now,
      }),
      insertChapters(db, versionId, index),
      db
        .update(books)
        .set({
          currentVersionId: versionId,
          updatedAt: now,
          ...(newOriginal && { originalKey: newOriginal.key, originalName: newOriginal.name, originalSize: newOriginal.size }),
        })
        .where(eq(books.id, bookId)),
      ...moveReading(db, bookId, book.currentVersionId, versionId),
      keepAsPrevious(db, book, now),
      ...dropped.queries,
      db.delete(pendingUploads).where(inArray(pendingUploads.key, newOriginal ? [newKey, newOriginal.key] : [newKey])),
      ...staleFileEntries(db, dropped.files),
    ]);
    await deleteStaleFiles(c.get("deps"), dropped.files);
    return c.json({ versionId }, 201);
  });

  app.get("/books/:bookId/chapters/:order", async (c) => {
    const result = await readChapter(c.get("deps"), c.req.param("bookId"), c.req.param("order"));
    if (result === "not_found") return c.json({ error: "not_found" }, 404);
    if (result === "text_missing") return c.json({ error: "version_text_missing" }, 500);
    return c.json(result);
  });

  return app;
}

/** 书库列表中一本书的整理健康度（GLOSSARY「整理健康度」）：当前版本未处理的章节异常与空章节。 */
export interface BookHealth {
  /** 各类未忽略的章节异常条数；分卷边界无需处理，不算。 */
  anomalies: Partial<Record<Exclude<NumberAnomalyKind, "sectionReset">, number>>;
  /** 没有正文的章节数；只有标题的作者公告不算。 */
  emptyChapters: number;
}

/** 从保存的章节索引算出整理健康度，不重新整理。已忽略的异常不算；已修复的异常已经不在索引中。 */
export function bookHealth(
  index: { order: number; title: string; number: number | null; volume?: string | null; byteLength: number; notice?: boolean }[],
  storedOptions: unknown,
): BookHealth {
  const parsed = parseProcessOptions(storedOptions);
  const ignored = new Set((parsed.ok ? parsed.options : DEFAULT_PROCESS_OPTIONS).numberIgnores);
  const anomalies: BookHealth["anomalies"] = {};
  for (const a of findNumberAnomalies(index)) {
    if (a.kind === "sectionReset" || ignored.has(a.key)) continue;
    anomalies[a.kind] = (anomalies[a.kind] ?? 0) + 1;
  }
  return { anomalies, emptyChapters: index.filter((c) => c.byteLength === 0 && !c.notice).length };
}

interface CreateBookBody {
  id?: unknown;
  versionId?: unknown;
  title?: unknown;
  author?: unknown;
  intro?: unknown;
  originalName?: unknown;
  options?: unknown;
  chapters?: unknown;
}

export interface IndexEntry {
  order: number;
  title: string;
  number: number | null;
  byteOffset: number;
  byteLength: number;
  volume?: string | null;
  notice?: boolean;
}

export type BatchQuery = BatchItem<"sqlite">;

// 用 json_each 一条语句写入全部章节，避免逐行插入撞上 D1 的参数与查询次数上限。
// 列顺序必须与 chapters 表定义一致。
export function insertChapters(db: AppDeps["db"], versionId: string, index: IndexEntry[]) {
  return db.insert(chapters).select(sql`
    select ${versionId},
           json_extract(value, '$.order'),
           json_extract(value, '$.title'),
           json_extract(value, '$.number'),
           json_extract(value, '$.byteOffset'),
           json_extract(value, '$.byteLength'),
           json_extract(value, '$.volume'),
           coalesce(json_extract(value, '$.notice'), 0)
    from json_each(${JSON.stringify(index)})`);
}

/**
 * 按阅读顺序读取书的当前版本中的一章：只读这一章在正文文件中的字节范围。
 * 当前版本与章节在一条语句中取出，不会读到新旧版本混合的数据。
 * 刚好遇上切换版本、旧正文文件已删除时，重新取一次当前版本。
 */
export async function readChapter(
  { db, storage }: Pick<AppDeps, "db" | "storage">,
  bookId: string,
  orderParam: string,
): Promise<{ order: number; title: string; content: string; versionId: string } | "not_found" | "text_missing"> {
  const order = Number(orderParam);
  if (!/^\d+$/.test(orderParam) || !Number.isSafeInteger(order)) return "not_found";
  for (let attempt = 0; attempt < 2; attempt++) {
    const chapter = await db
      .select({
        versionId: chapters.versionId,
        ord: chapters.ord,
        title: chapters.title,
        byteOffset: chapters.byteOffset,
        byteLength: chapters.byteLength,
      })
      .from(chapters)
      .innerJoin(books, eq(books.currentVersionId, chapters.versionId))
      .where(and(eq(books.id, bookId), eq(chapters.ord, order)))
      .get();
    if (!chapter) return "not_found";
    const head = { order: chapter.ord, title: chapter.title, versionId: chapter.versionId };
    if (chapter.byteLength === 0) return { ...head, content: "" };
    const stream = await storage.get(versionTextKey(bookId, chapter.versionId), {
      offset: chapter.byteOffset,
      length: chapter.byteLength,
    });
    if (stream) return { ...head, content: await new Response(stream).text() };
  }
  return "text_missing";
}

export async function bookExists(db: AppDeps["db"], id: string) {
  return !!(await db.select({ id: books.id }).from(books).where(eq(books.id, id)).get());
}

export async function storeUpload(c: import("hono").Context<Env>, key: string, maxBytes = MAX_UPLOAD_BYTES) {
  const length = Number(c.req.header("content-length"));
  if (!Number.isSafeInteger(length) || length <= 0) return c.json({ error: "content_length_required" }, 411);
  if (length > maxBytes) return c.json({ error: "too_large", maxBytes }, 413);
  const body = c.req.raw.body;
  if (!body) return c.json({ error: "empty_body" }, 400);
  const { db, storage } = c.get("deps");
  // 先记录再写入：写入中断或之后没有提交时，定时清理能找到这个文件。
  await db
    .insert(pendingUploads)
    .values({ key, createdAt: new Date() })
    .onConflictDoUpdate({ target: pendingUploads.key, set: { createdAt: new Date() } });
  await storage.put(key, body);
  const size = await storage.size(key);
  if (size !== length) {
    await storage.delete(key);
    await db.delete(pendingUploads).where(eq(pendingUploads.key, key));
    return c.json({ error: "incomplete_upload" }, 400);
  }
  return c.json({ size }, 201);
}
