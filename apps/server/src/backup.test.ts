import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { DEFAULT_PROCESS_OPTIONS } from "@novarium/core/validate";
import * as schema from "./db/schema";
import { versionTextKey } from "./storage/keys";
import { addBook, createTestApp, ownerCookieHeader } from "./test-app";

const ID = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const UPLOAD = "33333333-3333-4333-8333-333333333333";
const VERSION = "44444444-4444-4444-8444-444444444444";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5]);
const PEOPLE = { words: { 甲: "person" as const, 长安: "place" as const }, added: ["乙"], removed: [], merged: { 阿甲: "甲" }, apart: [["甲", "乙"] as [string, string]], labels: { 甲: "先生" } };
type App = ReturnType<typeof createTestApp>;

let cookie: string;
let app: App;
beforeEach(async () => {
  cookie = await ownerCookieHeader();
  app = createTestApp();
});

const call = (to: App, path: string, init: RequestInit & { json?: unknown; bytes?: Uint8Array } = {}) => {
  const { json, bytes, ...rest } = init;
  return to.fetchApi(`/api/admin${path}`, {
    ...rest,
    headers: { cookie, ...(json !== undefined && { "content-type": "application/json" }), ...(bytes && { "content-length": String(bytes.length) }) },
    body: bytes ? (bytes as Uint8Array<ArrayBuffer>) : json === undefined ? undefined : JSON.stringify(json),
  });
};
const bytesOf = async (res: Response) => new Uint8Array(await res.arrayBuffer());

/** 一本字段齐全的书：两卷、作者公告、标签、刮削记录、快照与封面。 */
async function fullBook() {
  await addBook(app.deps, ID, "长路", "旅人", [["第一章", "正文一。", "卷一"], ["请假", ""], ["第二章", "正文二。", "卷二"]]);
  await app.deps.db.update(schema.chapters).set({ notice: true }).where(eq(schema.chapters.ord, 1));
  const at = new Date("2026-01-02T03:04:05.678Z");
  await app.deps.db.update(schema.books).set({
    intro: "简介", scrapeSource: "daosearch", scrapeRef: "qidian/1", scrapeUrl: "https://example.org/1", scrapedAt: at, genre: "玄幻", subgenre: "异世",
    serialStatus: "completed", aliases: ["旧名"], authorEn: "Traveller", sourceWordCount: 123456, released: { date: "2020-01", precision: "month", estimated: true },
    sourceUpdatedAt: at, facets: [{ key: "signed", label: "Signed", value: "Signed", raw: "true" }], mature: false, sourceUrl: "https://example.org/s",
    alsoOn: [{ platform: "qq", url: "https://example.org/q" }], snapshot: { metrics: [], rankings: [] } as never, createdAt: at, updatedAt: at,
  });
  await app.deps.db.insert(schema.bookTags).values([{ bookId: ID, tag: "公路" }, { bookId: ID, tag: "治愈" }]);
  await app.deps.db.insert(schema.bookScrapeSources).values({ bookId: ID, source: "tuishujun", ref: "9", url: "", scrapedAt: at });
  await app.deps.db.insert(schema.readingProgress).values({ bookId: ID, status: "reading", ord: 2, title: "第二章", readAt: at });
  await app.deps.db.insert(schema.readingLog).values([{ bookId: ID, quarter: 1_900_000, ord: 0, title: "第一章" }, { bookId: ID, quarter: 1_900_001, ord: 2, title: "第二章", finished: true }]);
  await app.deps.db.insert(schema.bookPeople).values({ bookId: ID, data: PEOPLE });
  await app.deps.storage.put(`books/${ID}/original`, new TextEncoder().encode("原稿内容"));
  expect((await call(app, `/books/${ID}/cover`, { method: "PUT", bytes: PNG })).status).toBe(201);
  await app.deps.db.update(schema.books).set({ updatedAt: at });
}

const readRecord = async (from: App, id = ID) => (await (await call(from, `/books/${id}?log=1`)).json()) as { readingLog: unknown[]; people: unknown; book: Record<string, unknown>; version: { id: string }; chapters: unknown[] };
/** 把一本书的文件传到另一个书库，返回可以提交的内容。 */
async function upload(from: App, to: App) {
  const record = await readRecord(from);
  const base = `/books/${ID}`;
  await call(to, `${base}/restore/original/${UPLOAD}`, { method: "PUT", bytes: await bytesOf(await call(from, `${base}/original`)) });
  await call(to, `${base}/versions/${VERSION}/text`, { method: "PUT", bytes: await bytesOf(await call(from, `${base}/versions/${record.version.id}/text`)) });
  await call(to, `${base}/restore/cover/${UPLOAD}`, { method: "PUT", bytes: await bytesOf(await call(from, `${base}/cover`)) });
  return { record, versionId: VERSION, originalUploadId: UPLOAD, coverUploadId: UPLOAD };
}

describe("备份与恢复", () => {
  it("恢复到空书库后，书目信息、章节与文件都和原来一致", async () => {
    await fullBook();
    const target = createTestApp();
    const body = await upload(app, target);
    expect(JSON.stringify(body.record)).not.toContain("nvr_");
    expect((await call(target, "/books/restore", { method: "POST", json: body })).status).toBe(201);

    const comparable = ({ book, ...rest }: Awaited<ReturnType<typeof readRecord>>) => ({ ...rest, version: { ...rest.version, id: "" }, book: { ...book, coverKey: null, originalKey: null, currentVersionId: "" } });
    const restored = await readRecord(target);
    expect(comparable(restored)).toEqual({ ...comparable(body.record), book: { ...comparable(body.record).book, originalSize: 12 } });
    expect(restored.book.coverType).toBe("image/png");
    expect(restored.version.id).toBe(VERSION);
    expect(restored.people).toEqual(PEOPLE);
    expect(restored.readingLog).toEqual([{ quarter: 1_900_000, order: 0, title: "第一章", finished: false }, { quarter: 1_900_001, order: 2, title: "第二章", finished: true }]);
    const read = async (from: App, path: string) => {
      const res = await call(from, `/books/${ID}${path}`);
      expect(res.status).toBe(200);
      return bytesOf(res);
    };
    for (const path of ["/original", "/cover"]) expect(await read(target, path)).toEqual(await read(app, path));
    expect(await read(target, `/versions/${VERSION}/text`)).toEqual(await read(app, `/versions/${body.record.version.id}/text`));
    // 文件都已被书引用，定时清理不会删掉它们。
    expect(await target.deps.db.select().from(schema.pendingUploads)).toEqual([]);
  });

  it("备份里无效的阅读记录丢弃，不挡住这本书", async () => {
    await fullBook();
    const target = createTestApp();
    const body = await upload(app, target);
    const good = { quarter: 5, order: 1, title: "请假", finished: false };
    const readingLog = [good, good, null, { ...good, quarter: -1 }, { ...good, quarter: 9e12 }, { ...good, order: "1" }, { ...good, title: 3 }];
    expect((await call(target, "/books/restore", { method: "POST", json: { ...body, record: { ...body.record, readingLog } } })).status).toBe(201);
    expect((await readRecord(target)).readingLog).toEqual([good]);
  });

  it.each([[["reading_log"], 0, PEOPLE], [["book_people"], 2, null], [["reading_log", "book_people"], 0, null]] as const)("%s 的迁移还没执行时，照常恢复其余内容", async (tables, log, people) => {
    await fullBook();
    const target = createTestApp();
    const body = await upload(app, target);
    for (const table of tables) await target.deps.db.run(sql.raw(`drop table ${table}`));
    expect((await call(target, "/books/restore", { method: "POST", json: body })).status).toBe(201);
    const restored = await readRecord(target);
    expect(restored.chapters).toHaveLength(3);
    expect(restored.readingLog).toHaveLength(log);
    expect(restored.people).toEqual(people);
  });

  it("已在书库中的书不能覆盖", async () => {
    await fullBook();
    const before = await readRecord(app);
    for (const path of [`/books/${ID}/restore/original/${UPLOAD}`, `/books/${ID}/restore/cover/${UPLOAD}`]) {
      expect((await call(app, path, { method: "PUT", bytes: PNG })).status).toBe(409);
    }
    const res = await call(app, "/books/restore", { method: "POST", json: { versionId: VERSION, originalUploadId: UPLOAD, record: { ...before, book: { ...before.book, title: "改名" } } } });
    expect(res.status).toBe(409);
    expect(await readRecord(app)).toEqual(before);
  });

  it("书目信息无效或文件没有传齐时不写入", async () => {
    await fullBook();
    const target = createTestApp();
    const record = await readRecord(app);
    const restore = (json: unknown) => call(target, "/books/restore", { method: "POST", json });
    expect(await (await restore({ record, versionId: VERSION, originalUploadId: UPLOAD })).json()).toEqual({ error: "original_missing" });
    expect(await (await restore({ record })).json()).toEqual({ error: "invalid_id" });
    const body = await upload(app, target);
    const bad = async (patch: Record<string, unknown>) => (await (await restore({ ...body, record: { ...record, book: { ...record.book, ...patch } } })).json()) as { details: string[] };
    expect(await bad({ title: " " })).toEqual({ error: "invalid_backup", details: ["title"] });
    expect((await bad({ createdAt: "昨天" })).details).toEqual(["createdAt"]);
    expect((await bad({ id: "../x" })).details).toEqual(["book.id"]);
    for (const json of [null, {}, { record: [] }, { ...body, record: { ...record, chapters: [] } }]) expect((await restore(json)).status).toBe(400);
    for (const table of [schema.books, schema.versions, schema.chapters]) expect(await target.deps.db.select().from(table)).toEqual([]);
  });

  it("只供显示的字段与整理选项无效时丢弃、裁剪或用默认值，不挡住整本书；危险链接不写入", async () => {
    await fullBook();
    const target = createTestApp();
    const body = await upload(app, target);
    const link = "javascript:alert(1)";
    const facet = { key: "a", label: "x".repeat(300), value: "v" };
    const book = {
      ...body.record.book, scrapeUrl: link, sourceUrl: link, alsoOn: [{ platform: "x", url: "data:text/html,x" }, { platform: "y", url: "https://example.org/y" }],
      sourceWordCount: 12.6, released: "2020", facets: [facet, 3], serialStatus: "?", authorEn: "a".repeat(300), snapshot: [], sourceUpdatedAt: "昨天",
      scrapes: [{ source: "unknown", ref: "1", url: "", scrapedAt: "2026-01-01" }, { source: "tuishujun", ref: "9", url: link, scrapedAt: "2026-01-01" }],
    };
    const record = { ...body.record, book, version: { ...body.record.version, options: { chapterPattern: 1 } } };
    expect((await call(target, "/books/restore", { method: "POST", json: { ...body, record } })).status).toBe(201);
    const restored = await readRecord(target);
    expect(restored.book).toMatchObject({
      title: "长路", scrapeUrl: null, sourceUrl: null, alsoOn: [{ platform: "y", url: "https://example.org/y" }], sourceWordCount: 13, released: null,
      facets: [{ ...facet, label: "x".repeat(200) }], serialStatus: null, authorEn: "a".repeat(100), snapshot: null, sourceUpdatedAt: null,
      scrapes: [{ source: "tuishujun", ref: "9", url: "" }],
    });
    expect(restored.version).toMatchObject({ options: DEFAULT_PROCESS_OPTIONS });
  });

  it("封面无法识别时不带封面恢复，封面文件留给定时清理", async () => {
    await fullBook();
    const target = createTestApp();
    const body = await upload(app, target);
    await call(target, `/books/${ID}/restore/cover/${OTHER}`, { method: "PUT", bytes: new TextEncoder().encode("<html></html>") });
    expect((await call(target, "/books/restore", { method: "POST", json: { ...body, coverUploadId: OTHER } })).status).toBe(201);
    expect((await readRecord(target)).book).toMatchObject({ title: "长路", coverKey: null, coverType: null });
    expect((await target.deps.db.select().from(schema.pendingUploads)).map((p) => p.key)).toContain(`books/${ID}/covers/${OTHER}`);
  });

  it("删除后从备份恢复的书算有变化，其他书不受影响", async () => {
    await fullBook();
    await addBook(app.deps, OTHER, "乙", "", [["第一章", "正文。"]]);
    const target = createTestApp();
    await addBook(target.deps, OTHER, "乙", "", [["第一章", "正文。"]]);
    const at = Date.now();
    await target.deps.db.update(schema.books).set({ updatedAt: new Date(at - 1000) });
    await call(target, "/backup", { method: "PUT", json: { at, ids: [ID, OTHER] } });
    expect((await call(target, "/books/restore", { method: "POST", json: await upload(app, target) })).status).toBe(201);
    const { books, lastAt } = (await (await call(target, "/backup")).json()) as { lastAt: number; books: { id: string; changed: boolean }[] };
    expect(lastAt).toBe(at);
    expect(Object.fromEntries(books.map((b) => [b.id, b.changed]))).toEqual({ [ID]: true, [OTHER]: false });
  });

  it("上次备份后新增、修改和重新恢复进来的书算有变化", async () => {
    await addBook(app.deps, ID, "甲", "", [["第一章", "正文。"]]);
    const list = async () => (await (await call(app, "/backup")).json()) as { now: number; lastAt: number | null; books: { id: string; size: number; changed: boolean }[] };
    const first = await list();
    expect(first).toMatchObject({ lastAt: null, books: [{ id: ID, changed: true }] });
    expect((await call(app, "/backup", { method: "PUT", json: { at: first.now, ids: [ID] } })).status).toBe(200);
    await app.deps.db.update(schema.books).set({ updatedAt: new Date(first.now - 1000) });
    // 不在上次备份里的书，即使修改时间更早也算有变化
    await addBook(app.deps, OTHER, "乙", "", [["第一章", "正文。"]]);
    await app.deps.db.update(schema.books).set({ updatedAt: new Date(first.now - 2000) }).where(eq(schema.books.id, OTHER));
    const changed = async () => Object.fromEntries((await list()).books.map((b) => [b.id, b.changed]));
    expect(await changed()).toEqual({ [ID]: false, [OTHER]: true });
    await call(app, `/books/${ID}`, { method: "PATCH", json: { title: "甲二" } });
    expect(await changed()).toEqual({ [ID]: true, [OTHER]: true });
    for (const json of [{ at: Date.now() + 60_000, ids: [] }, { at: first.now, ids: ["x"] }, {}]) expect((await call(app, "/backup", { method: "PUT", json })).status).toBe(400);
  });

  it("版本已切换时读不到旧正文；所有接口都要登录", async () => {
    await addBook(app.deps, ID, "甲", "", [["第一章", "正文。"]]);
    const { version } = await readRecord(app);
    expect((await call(app, `/books/${ID}/versions/${version.id}/text`)).status).toBe(200);
    // 旧正文文件还没删掉时也读不到
    const text = new TextEncoder().encode("正文。");
    await app.deps.storage.put(versionTextKey(ID, VERSION), text);
    expect((await call(app, `/books/${ID}/versions/${VERSION}/text`)).status).toBe(404);
    for (const [method, path] of [["GET", "/backup"], ["PUT", "/backup"], ["GET", `/books/${ID}/versions/${version.id}/text`], ["PUT", `/books/${OTHER}/restore/cover/${UPLOAD}`], ["POST", "/books/restore"]]) {
      expect((await app.fetchApi(`/api/admin${path}`, { method })).status).toBe(401);
    }
  });
});
