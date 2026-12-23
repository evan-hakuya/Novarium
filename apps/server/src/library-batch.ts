import { Hono } from "hono";
import { sql, type SQL } from "drizzle-orm";
import type { AppDeps } from "./app";
import type { BatchQuery } from "./books";
import { guardedBatch } from "./db/guarded-batch";
import { books, bookTags, readingProgress, trashedBooks } from "./db/schema";
import { MAX_TAGS, parseTags } from "./metadata";
import { isUuid } from "./storage/keys";
import { moveToTrash, putBackFromTrash, trashCutoff } from "./trash";

type Env = { Variables: { deps: AppDeps } };

const MAX_BOOKS = 5000;

/** 书库页的批量操作：一个请求一个批次，要么全部生效，要么都不改。 */
export function createLibraryBatchRoutes() {
  const app = new Hono<Env>();

  app.post("/books/batch", async (c) => {
    const deps = c.get("deps");
    const { db } = deps;
    const body = (await c.req.json().catch(() => null)) as { ids?: unknown; action?: unknown; tags?: unknown; confirmed?: unknown } | null;
    if (!Array.isArray(body?.ids) || body.ids.length === 0 || body.ids.length > MAX_BOOKS || !body.ids.every((id) => typeof id === "string" && isUuid(id))) {
      return c.json({ error: "invalid_body" }, 400);
    }
    const ids = [...new Set(body.ids as string[])];
    // 整个列表只占一个参数，不受 D1 每条语句 100 个参数的限制。
    const list = sql`(select value from json_each(${JSON.stringify(ids)}))`;
    // 期间有书被删除或放回时整批不做。
    let expected: SQL = sql`(select count(*) from ${books} where ${books.id} in ${list}) = ${ids.length}`;
    let queries: BatchQuery[];

    switch (body.action) {
      case "tag": {
        const tags = parseTags(body.tags);
        if (!tags?.length) return c.json({ error: "invalid_tags" }, 400);
        const json = JSON.stringify(tags);
        const tooMany = sql`${books.id} in ${list} and ${tags.length} + (select count(*) from book_tags t
          where t.book_id = ${books.id} and t.tag not in (select value from json_each(${json}))) > ${MAX_TAGS}`;
        const full = await db.select({ title: books.title }).from(books).where(tooMany).limit(6);
        if (full.length > 0) {
          const details = full.slice(0, 5).map((b) => `《${b.title}》`);
          return c.json({ error: "too_many_tags", details: full.length > 5 ? [...details, "还有其他书"] : details }, 400);
        }
        expected = sql`${expected} and not exists (select 1 from ${books} where ${tooMany})`;
        queries = [
          db.insert(bookTags).select(sql`select b.id, j.value from books b, json_each(${json}) j where b.id in ${list}`).onConflictDoNothing(),
          db.update(books).set({ updatedAt: new Date() }).where(sql`${books.id} in ${list}`),
        ];
        break;
      }
      case "finished":
        // 与单本相同：没有进度的书记到最后一个正文章节，没有最近阅读时间；已有的只改状态。
        queries = [
          db
            .insert(readingProgress)
            .select(
              sql`select b.id, 'finished', c.ord, c.title, null from books b join chapters c on c.version_id = b.current_version_id
                and c.ord = (select l.ord from chapters l where l.version_id = b.current_version_id order by l.notice, l.ord desc limit 1)
                where b.id in ${list}`,
            )
            .onConflictDoUpdate({ target: readingProgress.bookId, set: { status: "finished" } }),
        ];
        break;
      case "unread": {
        // 清空进度不能撤销：confirmed 是所有者确认过会清空进度的书。页面打开后才有进度的书不在里面，先让所有者看到。
        const { confirmed } = body;
        if (!Array.isArray(confirmed) || !confirmed.every((id) => typeof id === "string")) return c.json({ error: "invalid_body" }, 400);
        const unconfirmed = sql`${readingProgress.bookId} in ${list} and ${readingProgress.bookId} not in (select value from json_each(${JSON.stringify(confirmed)}))`;
        if (await db.select({ id: readingProgress.bookId }).from(readingProgress).where(unconfirmed).limit(1).get()) return c.json({ error: "progress_changed" }, 409);
        expected = sql`${expected} and not exists (select 1 from ${readingProgress} where ${unconfirmed})`;
        queries = [db.delete(readingProgress).where(sql`${readingProgress.bookId} in ${list}`)];
        break;
      }
      case "trash":
        queries = moveToTrash(db, sql`${books.id} in ${list}`);
        break;
      case "restore":
        expected = sql`(select count(*) from ${trashedBooks} where ${trashedBooks.id} in ${list} and ${trashedBooks.deletedAt} > ${trashCutoff().getTime()}) = ${ids.length}`;
        queries = putBackFromTrash(db, sql`${trashedBooks.id} in ${list}`);
        break;
      default:
        return c.json({ error: "invalid_body" }, 400);
    }
    await guardedBatch(deps, expected, queries, "library_changed");
    return c.json({ ok: true });
  });

  return app;
}
