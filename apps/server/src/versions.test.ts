import { DEFAULT_PROCESS_OPTIONS } from "@novarium/core/validate";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { books, chapters, versions } from "./db/schema";
import { originalKey, replacementOriginalKey, versionTextKey } from "./storage/keys";
import { createTestApp, ownerCookieHeader } from "./test-app";

// 重新整理：上传新版本正文，提交章节索引，切换当前版本，换下的留作旧版本（ADR 0013）。

const encoder = new TextEncoder();

/** 由章节正文拼出版本正文与章节索引。 */
function draft(chapterTexts: [string, string][]) {
  let offset = 0;
  const chapters = chapterTexts.map(([title, body], order) => {
    const byteLength = encoder.encode(body).length;
    const entry = { order, title, number: order + 1, byteOffset: offset, byteLength };
    offset += byteLength;
    return entry;
  });
  return { text: encoder.encode(chapterTexts.map(([, body]) => body).join("")), chapters };
}

describe("重新整理", () => {
  let app: ReturnType<typeof createTestApp>;
  let cookie: string;
  const bookId = crypto.randomUUID();
  let oldVersionId: string;
  const original = encoder.encode("第一章 甲\n正文一。\n第二章 乙\n正文二。\n");

  const put = (path: string, body: Uint8Array) =>
    app.fetchApi(path, {
      method: "PUT",
      headers: { cookie, "content-length": String(body.byteLength) },
      body: body as Uint8Array<ArrayBuffer>,
    });
  const post = (path: string, body: unknown) =>
    app.fetchApi(path, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
  const detail = async () =>
    (await (await app.fetchApi(`/api/admin/books/${bookId}`, { headers: { cookie } })).json()) as {
      version: { id: string; options: unknown };
      chapters: { title: string; notice: boolean }[];
    };

  async function uploadVersion(chapterTexts: [string, string][]) {
    const versionId = crypto.randomUUID();
    const d = draft(chapterTexts);
    expect((await put(`/api/admin/books/${bookId}/versions/${versionId}/text`, d.text)).status).toBe(201);
    return { versionId, chapters: d.chapters };
  }

  const newOptions = { ...DEFAULT_PROCESS_OPTIONS, chapterPattern: "^卷.+$" };
  const newChapters: [string, string][] = [["卷一 全", "卷一 全\n正文一。正文二。\n"]];

  beforeEach(async () => {
    app = createTestApp();
    cookie = await ownerCookieHeader();
    expect((await put(`/api/admin/books/${bookId}/original`, original)).status).toBe(201);
    const v = await uploadVersion([
      ["第一章 甲", "第一章 甲\n正文一。\n"],
      ["第二章 乙", "第二章 乙\n正文二。\n"],
    ]);
    oldVersionId = v.versionId;
    const res = await post("/api/admin/books", {
      id: bookId,
      versionId: v.versionId,
      title: "测试",
      originalName: "测试.txt",
      options: DEFAULT_PROCESS_OPTIONS,
      chapters: v.chapters,
    });
    expect(res.status).toBe(201);
  });

  it("可以下载原稿", async () => {
    const res = await app.fetchApi(`/api/admin/books/${bookId}/original`, { headers: { cookie } });
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(original);
    expect((await app.fetchApi(`/api/admin/books/${bookId}/original`)).status).toBe(401);
  });

  it("书库列表带上每本书的整理健康度与最近整理时间", async () => {
    const res = await app.fetchApi("/api/admin/books", { headers: { cookie } });
    const { books } = (await res.json()) as { books: { id: string; health: unknown; processedAt: unknown }[] };
    const book = books.find((b) => b.id === bookId)!;
    expect(book.health).toEqual({ anomalies: {}, emptyChapters: 0 });
    expect(typeof book.processedAt).toBe("string");
    expect(book).not.toHaveProperty("options");
  });

  it("书库列表带上筛选用的刮削字段与标签", async () => {
    expect((await app.fetchApi(`/api/admin/books/${bookId}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ tags: ["系统", "穿越"], genre: "玄幻", serialStatus: "completed" }),
    })).status).toBe(200);
    const released = { date: "2018-04", precision: "month", estimated: true };
    await app.deps.db.update(books).set({ released });
    const res = await app.fetchApi("/api/admin/books", { headers: { cookie } });
    const book = ((await res.json()) as { books: Record<string, unknown>[] }).books[0]!;
    expect(book).toMatchObject({ released, genre: "玄幻", subgenre: null, serialStatus: "completed", scrapeRef: null, facets: null, tags: ["穿越", "系统"] });
  });

  it("整理健康度随版本保存；早于此的版本在书库列表第一次读到时补上并写回", async () => {
    const stored = async (id: string) => (await app.deps.db.select({ health: versions.health }).from(versions).where(eq(versions.id, id)).get())!.health;
    // 导入时已算好。
    expect(await stored(oldVersionId)).toEqual({ anomalies: {}, emptyChapters: 0 });
    // 模拟迁移前的版本。
    await app.deps.db.update(versions).set({ health: null }).where(eq(versions.id, oldVersionId));
    const list = async () =>
      ((await (await app.fetchApi("/api/admin/books", { headers: { cookie } })).json()) as { books: { health: unknown }[] }).books[0]!.health;
    expect(await list()).toEqual({ anomalies: {}, emptyChapters: 0 });
    expect(await stored(oldVersionId)).toEqual({ anomalies: {}, emptyChapters: 0 });
    // 新版本保存时同样算好。
    const v = await uploadVersion(newChapters);
    expect((await post(`/api/admin/books/${bookId}/versions`, { versionId: v.versionId, options: newOptions, chapters: v.chapters })).status).toBe(201);
    expect(await stored(v.versionId)).toEqual({ anomalies: {}, emptyChapters: 0 });
  });

  it("补算时只有标题的作者公告不算空章节", async () => {
    const chapter = and(eq(chapters.versionId, oldVersionId), eq(chapters.ord, 0));
    await app.deps.db.update(chapters).set({ byteLength: 0, notice: true }).where(chapter);
    await app.deps.db.update(versions).set({ health: null }).where(eq(versions.id, oldVersionId));
    const list = async () =>
      ((await (await app.fetchApi("/api/admin/books", { headers: { cookie } })).json()) as { books: { health: unknown }[] }).books[0]!.health;
    expect(await list()).toEqual({ anomalies: {}, emptyChapters: 0 });
    // 不是作者公告的空章节照常计入。
    await app.deps.db.update(chapters).set({ notice: false }).where(chapter);
    await app.deps.db.update(versions).set({ health: null }).where(eq(versions.id, oldVersionId));
    expect(await list()).toEqual({ anomalies: {}, emptyChapters: 1 });
  });

  it("补算时章节数与版本记录不符（刚切换了版本）时，这次不给健康度，也不写回", async () => {
    await app.deps.db.update(versions).set({ health: null, chapterCount: 99 }).where(eq(versions.id, oldVersionId));
    const res = await app.fetchApi("/api/admin/books", { headers: { cookie } });
    expect(((await res.json()) as { books: { health: unknown }[] }).books[0]!.health).toBeNull();
    const row = await app.deps.db.select({ health: versions.health }).from(versions).where(eq(versions.id, oldVersionId)).get();
    expect(row!.health).toBeNull();
  });

  it("书详情补齐早期版本整理选项中缺少的字段", async () => {
    // 早期版本没有序号修复、行级修正与本书正则模式的记录，还带着已废弃的 reorderByNumber。
    const old: Record<string, unknown> = { ...DEFAULT_PROCESS_OPTIONS, filterWords: ["加群"], reorderByNumber: true };
    for (const key of ["numberFixes", "numberIgnores", "lineOverrides", "lineIgnores", "chapterPatternMode", "chapterSource"]) delete old[key];
    await app.deps.db.update(versions).set({ options: old }).where(eq(versions.id, oldVersionId));
    expect((await detail()).version.options).toEqual({
      ...DEFAULT_PROCESS_OPTIONS,
      filterWords: ["加群"],
      // 那时本书正则会替换内置规则。
      chapterPatternMode: "replace",
    });
  });

  it("切换到新版本，换下的留作旧版本；超过 3 个时删除最早的正文与索引，原稿不变", async () => {
    // 早期客户端不提交作者公告，视为不是公告。
    expect((await detail()).chapters.map((c) => c.notice)).toEqual([false, false]);
    const v = await uploadVersion(newChapters);
    const chapters = [{ ...v.chapters[0]!, notice: true }];
    expect((await post(`/api/admin/books/${bookId}/versions`, { versionId: v.versionId, options: newOptions, chapters })).status).toBe(201);

    const d = await detail();
    expect(d.version).toMatchObject({ id: v.versionId, options: newOptions });
    expect(d.chapters.map((c) => [c.title, c.notice])).toEqual([["卷一 全", true]]);

    const { storage, db } = app.deps;
    expect(await storage.exists(versionTextKey(bookId, oldVersionId))).toBe(true);
    const chapter = await app.fetchApi(`/api/admin/books/${bookId}/chapters/0`, { headers: { cookie } });
    expect(((await chapter.json()) as { content: string }).content).toBe("卷一 全\n正文一。正文二。\n");

    for (const kept of [true, true, false]) {
      const next = await uploadVersion(newChapters);
      expect((await post(`/api/admin/books/${bookId}/versions`, { versionId: next.versionId, options: newOptions, chapters: next.chapters })).status).toBe(201);
      expect(await storage.exists(versionTextKey(bookId, oldVersionId))).toBe(kept);
    }
    expect(await storage.exists(versionTextKey(bookId, v.versionId))).toBe(true);
    expect(await storage.size(originalKey(bookId))).toBe(original.byteLength);
    const leftovers = await db.all<{ n: number }>(
      `select (select count(*) from versions where id = '${oldVersionId}')
            + (select count(*) from chapters where version_id = '${oldVersionId}')
            + (select count(*) from pending_uploads) as n`,
    );
    expect(leftovers[0]!.n).toBe(0);
  });

  it("新版本不完整时不切换", async () => {
    const missing = crypto.randomUUID();
    const v = await uploadVersion(newChapters);
    const bad = [{ ...v.chapters[0]!, byteLength: 9999 }];
    expect((await post(`/api/admin/books/${bookId}/versions`, { versionId: missing, options: newOptions, chapters: v.chapters })).status).toBe(400);
    expect((await post(`/api/admin/books/${bookId}/versions`, { versionId: v.versionId, options: newOptions, chapters: bad })).status).toBe(400);
    expect((await post(`/api/admin/books/${bookId}/versions`, { versionId: v.versionId, options: newOptions, chapters: [{ ...v.chapters[0]!, notice: "yes" }] })).status).toBe(400);
    expect((await post(`/api/admin/books/${bookId}/versions`, { versionId: v.versionId, options: { bad: 1 }, chapters: v.chapters })).status).toBe(400);
    expect((await post(`/api/admin/books/${crypto.randomUUID()}/versions`, { versionId: v.versionId, options: newOptions, chapters: v.chapters })).status).toBe(404);

    const d = await detail();
    expect(d.version.id).toBe(oldVersionId);
    expect(d.chapters).toHaveLength(2);
    expect(await app.deps.storage.exists(versionTextKey(bookId, oldVersionId))).toBe(true);
  });

  it("读章节时恰好切换版本、读到的旧正文已删除：改读新版本，不报错", async () => {
    const v = await uploadVersion(newChapters);
    const { storage } = app.deps;
    const realGet = storage.get.bind(storage);
    let switched = false;
    storage.get = async (key, range) => {
      if (!switched && key === versionTextKey(bookId, oldVersionId)) {
        switched = true;
        await post(`/api/admin/books/${bookId}/versions`, { versionId: v.versionId, options: newOptions, chapters: v.chapters });
        await storage.delete(key);
      }
      return realGet(key, range);
    };
    const res = await app.fetchApi(`/api/admin/books/${bookId}/chapters/0`, { headers: { cookie } });
    expect(switched).toBe(true);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { title: string }).title).toBe("卷一 全");
  });

  it("按书名与作者找出重复的书", async () => {
    const find = async (q: string) =>
      ((await (await app.fetchApi(`/api/admin/books/duplicates?${q}`, { headers: { cookie } })).json()) as { books: { id: string }[] }).books;
    expect((await find("title=%20测试%20&author=")).map((b) => b.id)).toEqual([bookId]);
    expect(await find("title=测试&author=某人")).toEqual([]);
    expect(await find("title=测&author=")).toEqual([]);
    expect((await app.fetchApi("/api/admin/books/duplicates?title=测试")).status).toBe(401);
  });

  it("作为新版本导入：替换原稿并切换版本，旧原稿与旧正文留给旧版本", async () => {
    const uploadId = crypto.randomUUID();
    const newOriginal = encoder.encode("卷一 全\n正文一。正文二。\n");
    expect((await put(`/api/admin/books/${bookId}/originals/${uploadId}`, newOriginal)).status).toBe(201);
    const v = await uploadVersion(newChapters);
    const res = await post(`/api/admin/books/${bookId}/versions`, {
      versionId: v.versionId,
      options: newOptions,
      chapters: v.chapters,
      original: { uploadId, name: "测试（修订）.txt" },
    });
    expect(res.status).toBe(201);

    const book = (await (await app.fetchApi(`/api/admin/books/${bookId}`, { headers: { cookie } })).json()) as {
      book: { originalName: string; originalSize: number };
    };
    expect(book.book).toMatchObject({ originalName: "测试（修订）.txt", originalSize: newOriginal.byteLength });
    const downloaded = await app.fetchApi(`/api/admin/books/${bookId}/original`, { headers: { cookie } });
    expect(new Uint8Array(await downloaded.arrayBuffer())).toEqual(newOriginal);

    const { storage, db } = app.deps;
    expect(await storage.exists(originalKey(bookId))).toBe(true);
    expect(await storage.exists(versionTextKey(bookId, oldVersionId))).toBe(true);
    // 用新原稿再整理几次：旧原稿不再有版本使用时，和它的正文一起删除。
    for (const kept of [true, true, false]) {
      const next = await uploadVersion(newChapters);
      expect((await post(`/api/admin/books/${bookId}/versions`, { versionId: next.versionId, options: newOptions, chapters: next.chapters })).status).toBe(201);
      expect(await storage.exists(originalKey(bookId))).toBe(kept);
    }
    expect(await storage.exists(versionTextKey(bookId, oldVersionId))).toBe(false);
    expect(await storage.exists(replacementOriginalKey(bookId, uploadId))).toBe(true);
    expect((await db.all<{ n: number }>("select count(*) as n from pending_uploads"))[0]!.n).toBe(0);
  });

  it("新原稿缺失时不切换，也不替换原稿", async () => {
    const v = await uploadVersion(newChapters);
    const res = await post(`/api/admin/books/${bookId}/versions`, {
      versionId: v.versionId,
      options: newOptions,
      chapters: v.chapters,
      original: { uploadId: crypto.randomUUID(), name: "x.txt" },
    });
    expect(res.status).toBe(400);
    expect((await detail()).version.id).toBe(oldVersionId);
    expect(await app.deps.storage.exists(originalKey(bookId))).toBe(true);
    expect((await put(`/api/admin/books/${crypto.randomUUID()}/originals/${crypto.randomUUID()}`, encoder.encode("x"))).status).toBe(404);
  });
});
