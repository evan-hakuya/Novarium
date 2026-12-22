import { Hono } from "hono";
import { desc, eq, inArray } from "drizzle-orm";
import { parseProcessOptions, validateChapterIndex } from "@novarium/core/validate";
import type { AppDeps } from "./app";
import { bookExists, bookHealth, insertChapters, storeUpload, type BatchQuery, type IndexEntry } from "./books";
import { books, bookScrapeSources, bookTags, pendingUploads, settings, versions } from "./db/schema";
import {
  MAX_AUTHOR_LENGTH,
  MAX_COVER_BYTES,
  MAX_GENRE_LENGTH,
  MAX_INTRO_LENGTH,
  MAX_TITLE_LENGTH,
  parseAliases,
  parseTags,
  SERIAL_STATUSES,
  sniffImageType,
} from "./metadata";
import type { Released, ScrapeSnapshot, ScrapeSourceId } from "./scrape";
import { SOURCE_IDS } from "./scrape-routes";
import { coverKey, isUuid, originalKey, versionTextKey } from "./storage/keys";

type Env = { Variables: { deps: AppDeps } };

/** 上次备份：开始读取的时间，以及当时书库中全部书的 ID。之后恢复进来的旧书不在其中，仍算有变化。 */
const LAST_BACKUP_KEY = "last_backup";
type LastBackup = { at: number; ids: string[] };

// 备份与恢复（ADR 0012）。打包与解包都在浏览器里做，服务端只提供逐本读写。
export function createBackupRoutes() {
  const app = new Hono<Env>();

  app.get("/backup", async (c) => {
    const { db } = c.get("deps");
    // 先取时间再读列表：读取期间的修改下次仍算有变化。
    const now = Date.now();
    const row = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, LAST_BACKUP_KEY)).get();
    const last = (row?.value ?? null) as LastBackup | null;
    const known = new Set(last?.ids);
    const rows = await db
      .select({ id: books.id, title: books.title, originalSize: books.originalSize, textSize: versions.textSize, updatedAt: books.updatedAt })
      .from(books)
      .innerJoin(versions, eq(versions.id, books.currentVersionId))
      .orderBy(desc(books.createdAt));
    return c.json({
      now,
      lastAt: last?.at ?? null,
      books: rows.map((b) => ({
        id: b.id,
        title: b.title,
        size: b.originalSize + b.textSize,
        changed: !last || !known.has(b.id) || b.updatedAt.getTime() >= last.at,
      })),
    });
  });

  app.put("/backup", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { at?: unknown; ids?: unknown } | null;
    const { at, ids } = body ?? {};
    if (!Number.isSafeInteger(at) || (at as number) > Date.now() || !Array.isArray(ids) || !ids.every((id) => typeof id === "string" && isUuid(id))) {
      return c.json({ error: "invalid_body" }, 400);
    }
    const value: LastBackup = { at: at as number, ids };
    const updatedAt = new Date();
    await c
      .get("deps")
      .db.insert(settings)
      .values({ key: LAST_BACKUP_KEY, value, updatedAt })
      .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt } });
    return c.json({ ok: true });
  });

  // 某个版本的正文原文。读取期间切换了版本时返回 404，备份不会混入新旧版本。
  app.get("/books/:bookId/versions/:versionId/text", async (c) => {
    const { bookId, versionId } = c.req.param();
    const stream = isUuid(bookId) && isUuid(versionId) ? await c.get("deps").storage.get(versionTextKey(bookId, versionId)) : null;
    if (!stream) return c.json({ error: "text_missing" }, 404);
    return new Response(stream, { headers: { "content-type": "text/plain; charset=utf-8" } });
  });

  // 恢复一本书：先上传原稿、正文（与导入同样的地址）和封面，再提交书目信息，全部记录在一个批次中写入。
  app.put("/books/:bookId/covers/:uploadId", async (c) => {
    const { bookId, uploadId } = c.req.param();
    if (!isUuid(bookId) || !isUuid(uploadId)) return c.json({ error: "invalid_id" }, 400);
    if (await bookExists(c.get("deps").db, bookId)) return c.json({ error: "book_exists" }, 409);
    return storeUpload(c, coverKey(bookId, uploadId), MAX_COVER_BYTES);
  });

  app.post("/books/restore", async (c) => {
    const { db, storage, batch } = c.get("deps");
    const body = (await c.req.json().catch(() => null)) as { record?: unknown; coverUploadId?: unknown } | null;
    const parsed = parseRecord(body?.record);
    if (typeof parsed === "string") return c.json({ error: "invalid_backup", details: [parsed] }, 400);
    const { book, version, chapters: rawChapters, tags, scrapes } = parsed;
    const id = book.id;
    if (await bookExists(db, id)) return c.json({ error: "book_exists" }, 409);

    const keys = [originalKey(id), versionTextKey(id, version.id)];
    const [originalSize, textSize] = await Promise.all(keys.map((key) => storage.size(key)));
    if (originalSize == null) return c.json({ error: "original_missing" }, 400);
    if (textSize == null) return c.json({ error: "version_text_missing" }, 400);
    const errors = validateChapterIndex(rawChapters, textSize);
    if (errors.length > 0) return c.json({ error: "invalid_chapter_index", details: errors }, 400);
    const index = rawChapters as IndexEntry[];

    let cover: { coverKey: string; coverType: string } | null = null;
    if (body!.coverUploadId !== undefined) {
      const uploadId = body!.coverUploadId;
      if (typeof uploadId !== "string" || !isUuid(uploadId)) return c.json({ error: "invalid_id" }, 400);
      const key = coverKey(id, uploadId);
      const size = await storage.size(key);
      const head = size ? await storage.get(key, { offset: 0, length: Math.min(size, 12) }) : null;
      const coverType = head && sniffImageType(new Uint8Array(await new Response(head).arrayBuffer()));
      if (!coverType) return c.json({ error: "unsupported_image" }, 415);
      cover = { coverKey: key, coverType };
      keys.push(key);
    }

    const queries: [BatchQuery, ...BatchQuery[]] = [
      db.insert(versions).values({
        id: version.id,
        bookId: id,
        options: version.options,
        textSize,
        chapterCount: index.length,
        health: bookHealth(index, version.options),
        createdAt: version.createdAt,
      }),
      insertChapters(db, version.id, index),
      db.insert(books).values({ ...book, ...cover, originalSize, currentVersionId: version.id }),
      db.delete(pendingUploads).where(inArray(pendingUploads.key, keys)),
    ];
    if (tags.length > 0) queries.push(db.insert(bookTags).values(tags.map((tag) => ({ bookId: id, tag }))));
    if (scrapes.length > 0) queries.push(db.insert(bookScrapeSources).values(scrapes.map((s) => ({ ...s, bookId: id }))));
    await batch(queries);
    return c.json({ id }, 201);
  });

  return app;
}

class Invalid extends Error {}

/** 校验备份里的一本书（GET /books/:bookId 的返回）。无效时返回出错的字段名。 */
function parseRecord(value: unknown) {
  const obj = (v: unknown, name: string) => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Invalid(name);
    return v as Record<string, unknown>;
  };
  const check = <T>(ok: boolean, v: unknown, name: string): T => {
    if (!ok) throw new Invalid(name);
    return v as T;
  };
  const text = (o: Record<string, unknown>, name: string, max: number) => check<string>(typeof o[name] === "string" && (o[name] as string).length <= max, o[name], name);
  const optional = <T>(o: Record<string, unknown>, name: string, read: (o: Record<string, unknown>, name: string) => T): T | null =>
    o[name] === null || o[name] === undefined ? null : read(o, name);
  const date = (o: Record<string, unknown>, name: string) => {
    const d = new Date(typeof o[name] === "string" ? o[name] : NaN);
    return check<Date>(!Number.isNaN(d.getTime()), d, name);
  };
  // 这些地址会显示成链接，只接受 http(s)。
  const url = (o: Record<string, unknown>, name: string) => check<string>(/^https?:\/\//i.test(text(o, name, 2000)), o[name], name);
  const list = <T>(v: unknown, name: string, read: (o: Record<string, unknown>) => T): T[] => check<unknown[]>(Array.isArray(v) && v.length <= 100, v, name).map((e) => read(obj(e, name)));
  const id = (o: Record<string, unknown>, name: string) => check<string>(typeof o.id === "string" && isUuid(o.id), o.id, name);
  try {
    const record = obj(value, "record");
    const b = obj(record.book, "book");
    const v = obj(record.version, "version");
    const options = parseProcessOptions(v.options);
    if (!options.ok) throw new Invalid(`options: ${options.error}`);
    const tags = parseTags(b.tags);
    const aliases = parseAliases(b.aliases);
    if (!tags) throw new Invalid("tags");
    if (!aliases) throw new Invalid("aliases");
    const title = text(b, "title", MAX_TITLE_LENGTH);
    if (!title.trim()) throw new Invalid("title");
    const short = (o: Record<string, unknown>, name: string) => text(o, name, 200);
    const facet = (f: Record<string, unknown>) => ({ key: short(f, "key"), label: short(f, "label"), value: short(f, "value"), ...(f.raw !== undefined && { raw: short(f, "raw") }) });
    return {
      book: {
        id: id(b, "book.id"),
        title,
        author: text(b, "author", MAX_AUTHOR_LENGTH),
        originalName: text(b, "originalName", 255),
        intro: text(b, "intro", MAX_INTRO_LENGTH),
        scrapeSource: optional(b, "scrapeSource", short),
        scrapeRef: optional(b, "scrapeRef", short),
        scrapeUrl: optional(b, "scrapeUrl", url),
        scrapedAt: optional(b, "scrapedAt", date),
        genre: optional(b, "genre", (o, n) => text(o, n, MAX_GENRE_LENGTH)),
        subgenre: optional(b, "subgenre", (o, n) => text(o, n, MAX_GENRE_LENGTH)),
        serialStatus: optional(b, "serialStatus", (o, n) => check<string>((SERIAL_STATUSES as readonly unknown[]).includes(o[n]), o[n], n)),
        aliases,
        authorEn: optional(b, "authorEn", (o, n) => text(o, n, MAX_AUTHOR_LENGTH)),
        sourceWordCount: optional(b, "sourceWordCount", (o, n) => check<number>(Number.isSafeInteger(o[n]) && (o[n] as number) >= 0, o[n], n)),
        released: optional(b, "released", (o, n): Released => {
          const r = obj(o[n], n);
          return { date: short(r, "date"), precision: short(r, "precision"), estimated: check<boolean>(typeof r.estimated === "boolean", r.estimated, n) };
        }),
        sourceUpdatedAt: optional(b, "sourceUpdatedAt", date),
        facets: optional(b, "facets", (o, n) => list(o[n], n, facet)),
        mature: optional(b, "mature", (o, n) => check<boolean>(typeof o[n] === "boolean", o[n], n)),
        sourceUrl: optional(b, "sourceUrl", url),
        alsoOn: optional(b, "alsoOn", (o, n) => list(o[n], n, (e) => ({ platform: short(e, "platform"), url: url(e, "url") }))),
        // 快照现在不显示，只保存（#119），所以只确认是对象。
        snapshot: optional(b, "snapshot", (o, n) => obj(o[n], n) as unknown as ScrapeSnapshot),
        createdAt: date(b, "createdAt"),
        updatedAt: date(b, "updatedAt"),
      },
      version: { id: id(v, "version.id"), options: options.options, createdAt: date(v, "createdAt") },
      chapters: record.chapters,
      tags,
      scrapes: list(b.scrapes, "scrapes", (s) => ({
        source: check<ScrapeSourceId>((SOURCE_IDS as readonly unknown[]).includes(s.source), s.source, "source"),
        ref: short(s, "ref"),
        url: s.url === "" ? "" : url(s, "url"),
        scrapedAt: date(s, "scrapedAt"),
      })),
    };
  } catch (error) {
    if (error instanceof Invalid) return error.message;
    throw error;
  }
}
