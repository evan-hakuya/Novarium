import { Hono } from "hono";
import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { sniffImageType } from "@novarium/core/image-line";
import { DEFAULT_PROCESS_OPTIONS, parseProcessOptions, validateChapterIndex } from "@novarium/core/validate";
import type { AppDeps } from "./app";
import { bookExists, bookHealth, insertChapters, storeUpload, type BatchQuery, type IndexEntry } from "./books";
import { bookGroups, bookPeople, books, bookScrapeSources, bookTags, libraryGroups, pendingUploads, readingLog, readingProgress, settings, trashedBooks, versions } from "./db/schema";
import {
  MAX_AUTHOR_LENGTH,
  MAX_COVER_BYTES,
  MAX_GENRE_LENGTH,
  MAX_INTRO_LENGTH,
  MAX_TITLE_LENGTH,
  parseAliases,
  parseTags,
  SERIAL_STATUSES,
} from "./metadata";
import { parseGroupName } from "./groups";
import type { Released, ScrapeSnapshot, ScrapeSourceId } from "./scrape";
import { SOURCE_IDS } from "./scrape-routes";
import { parsePeople } from "./people";
import { batchBeforeMigration, QUARTER_MS } from "./reading";
import { blockedByTrash, trashCutoff } from "./trash";
import { coverKey, isUuid, replacementOriginalKey, versionTextKey } from "./storage/keys";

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
    // 恢复时跳过仍在回收站里的书：它们从回收站放回来，内容可能比备份新。
    const trashed = (await db.select({ id: trashedBooks.id }).from(trashedBooks).where(gt(trashedBooks.deletedAt, trashCutoff()))).map((b) => b.id);
    return c.json({
      now,
      trashed,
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

  // 当前版本的正文原文。读取期间切换了版本时返回 404，备份不会混入新旧版本；旧文件可能还没删掉，所以查记录而不是只看文件。
  app.get("/books/:bookId/versions/:versionId/text", async (c) => {
    const { bookId, versionId } = c.req.param();
    const { db, storage } = c.get("deps");
    const current = await db.select({ id: books.id }).from(books).where(and(eq(books.id, bookId), eq(books.currentVersionId, versionId))).get();
    const stream = current ? await storage.get(versionTextKey(bookId, versionId)) : null;
    if (!stream) return c.json({ error: "text_missing" }, 404);
    return new Response(stream, { headers: { "content-type": "text/plain; charset=utf-8" } });
  });

  // 恢复一本书：先上传原稿、封面和正文（正文与导入同样的地址），再提交书目信息，全部记录在一个批次中写入。
  // 每次恢复都用新的上传 ID 与版本 ID：两个页面同时恢复同一本书时，不会改写对方已经提交的文件。
  app.put("/books/:bookId/restore/:kind{original|cover}/:uploadId", async (c) => {
    const { bookId, kind, uploadId } = c.req.param();
    if (!isUuid(bookId) || !isUuid(uploadId)) return c.json({ error: "invalid_id" }, 400);
    if (await bookExists(c.get("deps").db, bookId)) return c.json({ error: "book_exists" }, 409);
    if (await blockedByTrash(c.get("deps"), bookId)) return c.json({ error: "book_in_trash" }, 409);
    return kind === "cover" ? storeUpload(c, coverKey(bookId, uploadId), MAX_COVER_BYTES) : storeUpload(c, replacementOriginalKey(bookId, uploadId));
  });

  app.post("/books/restore", async (c) => {
    const { db, storage, batch } = c.get("deps");
    const body = (await c.req.json().catch(() => null)) as { record?: unknown; versionId?: unknown; originalUploadId?: unknown; coverUploadId?: unknown } | null;
    const parsed = parseRecord(body?.record);
    if (typeof parsed === "string") return c.json({ error: "invalid_backup", details: [parsed] }, 400);
    const { book, version, chapters: rawChapters, tags, scrapes, reading, log, people, group } = parsed;
    const id = book.id;
    const { versionId, originalUploadId, coverUploadId } = body!;
    const validId = (v: unknown): v is string => typeof v === "string" && isUuid(v);
    if (!validId(versionId) || !validId(originalUploadId) || (coverUploadId !== undefined && !validId(coverUploadId))) return c.json({ error: "invalid_id" }, 400);
    if (await bookExists(db, id)) return c.json({ error: "book_exists" }, 409);
    if (await blockedByTrash(c.get("deps"), id)) return c.json({ error: "book_in_trash" }, 409);

    const newOriginalKey = replacementOriginalKey(id, originalUploadId);
    const keys = [newOriginalKey, versionTextKey(id, versionId)];
    const [originalSize, textSize] = await Promise.all(keys.map((key) => storage.size(key)));
    if (originalSize == null) return c.json({ error: "original_missing" }, 400);
    if (textSize == null) return c.json({ error: "version_text_missing" }, 400);
    const errors = validateChapterIndex(rawChapters, textSize);
    if (errors.length > 0) return c.json({ error: "invalid_chapter_index", details: errors }, 400);
    const index = rawChapters as IndexEntry[];

    let cover: { coverKey: string; coverType: string } | null = null;
    if (coverUploadId !== undefined) {
      const key = coverKey(id, coverUploadId);
      const size = await storage.size(key);
      const head = size ? await storage.get(key, { offset: 0, length: Math.min(size, 12) }) : null;
      const coverType = head && sniffImageType(new Uint8Array(await new Response(head).arrayBuffer()));
      // 封面无法识别时不带封面恢复，不挡住原稿与正文；没有引用的文件由定时清理删除。
      if (coverType) {
        cover = { coverKey: key, coverType };
        keys.push(key);
      }
    }

    const queries: [BatchQuery, ...BatchQuery[]] = [
      db.insert(versions).values({
        id: versionId,
        bookId: id,
        options: version.options,
        textSize,
        chapterCount: index.length,
        health: bookHealth(index, version.options),
        createdAt: version.createdAt,
      }),
      insertChapters(db, versionId, index),
      db.insert(books).values({ ...book, ...cover, originalKey: newOriginalKey, originalSize, currentVersionId: versionId }),
      db.delete(pendingUploads).where(inArray(pendingUploads.key, keys)),
      // 恢复进来的是旧内容：从「上次备份」中去掉这本书，它才会显示为有变化。
      db
        .update(settings)
        .set({ value: sql`json_set(${settings.value}, '$.ids', json((select json_group_array(j.value) from json_each(${settings.value}, '$.ids') j where j.value <> ${id})))` })
        .where(eq(settings.key, LAST_BACKUP_KEY)),
    ];
    if (tags.length > 0) queries.push(db.insert(bookTags).values(tags.map((tag) => ({ bookId: id, tag }))));
    if (scrapes.length > 0) queries.push(db.insert(bookScrapeSources).values(scrapes.map((s) => ({ ...s, bookId: id }))));
    const readTo = reading && index[reading.ord];
    if (readTo) queries.push(db.insert(readingProgress).values({ ...reading, bookId: id, title: readTo.title }));
    // 用 json_each 一条语句写入，不受 D1 每条语句 100 个参数的限制。
    const addLog = db
      .insert(readingLog)
      .select(sql`select ${id}, j.value ->> 0, j.value ->> 1, j.value ->> 2, j.value ->> 3 from json_each(${JSON.stringify(log)}) j where true`)
      .onConflictDoNothing();
    await batchBeforeMigration((all) => batch(all as typeof queries), queries, {
      reading_log: log.length > 0 ? addLog : undefined,
      // 按名字放回原来的分组，没有就新建。恢复不受分组数上限限制。
      library_groups: group ? db.insert(libraryGroups).values({ id: crypto.randomUUID(), ...group }).onConflictDoNothing({ target: libraryGroups.name }) : undefined,
      book_groups: group ? db.insert(bookGroups).select(sql`select ${id}, g.id from library_groups g where g.name = ${group.name}`) : undefined,
      book_people: people ? db.insert(bookPeople).values({ bookId: id, data: people }) : undefined,
    });
    return c.json({ id }, 201);
  });

  return app;
}

class Invalid extends Error {}

/**
 * 校验备份里的一本书（GET /books/:bookId 的返回）。书名、作者、简介、标签、日期等无效时返回出错的字段名。
 * 只供显示的刮削信息无效时丢弃或裁剪，整理选项无效时用默认值，不因此挡住整本书。
 */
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
  const date = (o: Record<string, unknown>, name: string) => {
    const d = new Date(typeof o[name] === "string" ? o[name] : NaN);
    return check<Date>(!Number.isNaN(d.getTime()), d, name);
  };
  const id = (o: Record<string, unknown>, name: string) => check<string>(typeof o.id === "string" && isUuid(o.id), o.id, name);
  // 以下用于只供显示的字段。
  const soft = <T>(read: () => T): T | null => {
    try {
      return read();
    } catch (error) {
      if (error instanceof Invalid) return null;
      throw error;
    }
  };
  const clip = (o: Record<string, unknown>, name: string, max = 200) => check<string>(typeof o[name] === "string", o[name], name).slice(0, max);
  // 这些地址会显示成链接，只接受 http(s)。
  const url = (o: Record<string, unknown>, name: string) => check<string>(/^https?:\/\//i.test(text(o, name, 2000)), o[name], name);
  const list = <T>(v: unknown, read: (o: Record<string, unknown>) => T): T[] | null =>
    Array.isArray(v) ? v.slice(0, 100).flatMap((e) => soft(() => [read(obj(e, "item"))]) ?? []) : null;
  try {
    const record = obj(value, "record");
    const b = obj(record.book, "book");
    const v = obj(record.version, "version");
    const options = parseProcessOptions(v.options);
    const tags = parseTags(b.tags);
    const aliases = parseAliases(b.aliases);
    if (!tags) throw new Invalid("tags");
    if (!aliases) throw new Invalid("aliases");
    const title = text(b, "title", MAX_TITLE_LENGTH);
    if (!title.trim()) throw new Invalid("title");
    return {
      book: {
        id: id(b, "book.id"),
        title,
        author: text(b, "author", MAX_AUTHOR_LENGTH),
        originalName: text(b, "originalName", 255),
        intro: text(b, "intro", MAX_INTRO_LENGTH),
        scrapeSource: soft(() => text(b, "scrapeSource", 200)),
        scrapeRef: soft(() => text(b, "scrapeRef", 200)),
        scrapeUrl: soft(() => url(b, "scrapeUrl")),
        scrapedAt: soft(() => date(b, "scrapedAt")),
        genre: soft(() => clip(b, "genre", MAX_GENRE_LENGTH)),
        subgenre: soft(() => clip(b, "subgenre", MAX_GENRE_LENGTH)),
        serialStatus: SERIAL_STATUSES.find((s) => s === b.serialStatus) ?? null,
        aliases,
        authorEn: soft(() => clip(b, "authorEn", MAX_AUTHOR_LENGTH)),
        sourceWordCount: typeof b.sourceWordCount === "number" && b.sourceWordCount >= 0 ? Math.round(b.sourceWordCount) : null,
        released: soft((): Released => {
          const r = obj(b.released, "released");
          return { date: clip(r, "date"), precision: clip(r, "precision"), estimated: r.estimated === true };
        }),
        sourceUpdatedAt: soft(() => date(b, "sourceUpdatedAt")),
        facets: list(b.facets, (f) => ({ key: clip(f, "key"), label: clip(f, "label"), value: clip(f, "value"), ...(f.raw !== undefined && { raw: clip(f, "raw") }) })),
        mature: typeof b.mature === "boolean" ? b.mature : null,
        sourceUrl: soft(() => url(b, "sourceUrl")),
        alsoOn: list(b.alsoOn, (e) => ({ platform: clip(e, "platform"), url: url(e, "url") })),
        // 快照现在不显示，只保存（#119），所以只确认是对象。
        snapshot: soft(() => obj(b.snapshot, "snapshot") as unknown as ScrapeSnapshot),
        createdAt: date(b, "createdAt"),
        updatedAt: date(b, "updatedAt"),
      },
      version: { options: options.ok ? options.options : DEFAULT_PROCESS_OPTIONS, createdAt: date(v, "createdAt") },
      chapters: record.chapters,
      tags,
      scrapes:
        list(b.scrapes, (s) => ({
          source: check<ScrapeSourceId>((SOURCE_IDS as readonly unknown[]).includes(s.source), s.source, "source"),
          ref: text(s, "ref", 200),
          url: soft(() => url(s, "url")) ?? "",
          scrapedAt: date(s, "scrapedAt"),
        })) ?? [],
      // 早期的备份没有阅读进度。
      reading: soft(() => {
        const r = obj(record.reading, "reading");
        return {
          status: check<"reading" | "finished">(r.status === "reading" || r.status === "finished", r.status, "status"),
          ord: check<number>(Number.isSafeInteger(r.order), r.order, "order"),
          readAt: r.readAt === null ? null : date(r, "readAt"),
        };
      }),
      // 分组：早期的备份没有。
      group: soft(() => {
        const g = obj(record.group, "group");
        const name = parseGroupName(g.name);
        return { name: check<string>(!!name, name, "name"), ord: check<number>(Number.isSafeInteger(g.ord), g.ord, "ord") };
      }),
      // 角色名单：无效时丢弃，可以重新识别；早期的备份没有。
      people: parsePeople(record.people),
      // 阅读记录：无效的行丢弃；早期的备份没有。
      log: (Array.isArray(record.readingLog) ? record.readingLog : []).flatMap((e) =>
        soft(() => {
          const r = obj(e, "log");
          const whole = (name: string, max: number) => check<number>(Number.isSafeInteger(r[name]) && (r[name] as number) >= 0 && (r[name] as number) <= max, r[name], name);
          return [[whole("quarter", Math.floor(Date.now() / QUARTER_MS)), whole("order", 1_000_000), clip(r, "title", 500), r.finished === true ? 1 : 0]];
        }) ?? [],
      ),
    };
  } catch (error) {
    if (error instanceof Invalid) return error.message;
    throw error;
  }
}
