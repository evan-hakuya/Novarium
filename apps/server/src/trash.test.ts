import { readdirSync, readFileSync } from "node:fs";
import Database from "better-sqlite3";
import { DEFAULT_PROCESS_OPTIONS } from "@novarium/core/validate";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { cleanupStaleUploads } from "./cleanup";
import * as schema from "./db/schema";
import { exploreOptions } from "./explore";
import { addBook, createTestApp, ownerCookieHeader } from "./test-app";
import { cleanupExpired, RETENTION_MS } from "./trash";

const ID = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5]);
const HOUR = 60 * 60 * 1000;
const enc = new TextEncoder();

let app: ReturnType<typeof createTestApp>;
let cookie: string;
const call = (path: string, method = "GET", body?: unknown) =>
  app.fetchApi(`/api/admin${path}`, {
    method,
    headers: { cookie, ...(body instanceof Uint8Array ? { "content-length": String(body.length) } : body !== undefined && { "content-type": "application/json" }) },
    body: body instanceof Uint8Array ? (body as Uint8Array<ArrayBuffer>) : body === undefined ? undefined : JSON.stringify(body),
  });
const json = async <T>(path: string) => (await (await call(path)).json()) as T;
const files = async () => {
  const keys: string[] = [];
  for await (const object of app.deps.storage.list("books/")) keys.push(object.key);
  return keys.sort();
};
/** 除书库设置外，各表剩下的行数。 */
const rowCounts = async () => {
  const { db } = app.deps;
  const tables = [schema.books, schema.trashedBooks, schema.versions, schema.chapters, schema.bookTags, schema.bookScrapeSources, schema.oldVersions, schema.pendingUploads, schema.readingProgress];
  return Promise.all(tables.map(async (t) => (await db.select().from(t)).length));
};
type Detail = { book: Record<string, unknown>; version: { id: string }; chapters: { title: string }[] };
type Trash = { books: { id: string; title: string; size: number; coverKey: string | null; chapterCount: number; expiresAt: string }[] };
type Previous = { versions: { versionId: string; chapterCount: number; volumeCount: number; originalName: string; expiresAt: string }[] };

/** 整理出一个新版本；带 original 时同时替换原稿。 */
async function save(titles: string[], original?: string, volume: string | null = null) {
  const versionId = crypto.randomUUID();
  const chapters = titles.map((title, order) => ({ order, title, number: order + 1, byteOffset: order * 3, byteLength: 3, volume }));
  expect((await call(`/books/${ID}/versions/${versionId}/text`, "PUT", enc.encode("文".repeat(titles.length)))).status).toBe(201);
  const uploadId = crypto.randomUUID();
  if (original) expect((await call(`/books/${ID}/originals/${uploadId}`, "PUT", enc.encode(original))).status).toBe(201);
  const body = { versionId, options: DEFAULT_PROCESS_OPTIONS, chapters, ...(original && { original: { uploadId, name: `${original}.txt` } }) };
  expect((await call(`/books/${ID}/versions`, "POST", body)).status).toBe(201);
  return versionId;
}

beforeEach(async () => {
  cookie = await ownerCookieHeader();
  app = createTestApp();
  await addBook(app.deps, ID, "长路", "旅人", [["第一章", "甲"], ["第二章", "乙"]]);
  await app.deps.storage.put(`books/${ID}/original`, enc.encode("旧原稿"));
});

describe("回收站", () => {
  beforeEach(async () => {
    await call(`/books/${ID}`, "PATCH", { tags: ["公路", "治愈"], intro: "简介", aliases: ["旧名"] });
    await call(`/books/${ID}/cover`, "PUT", PNG);
    await app.deps.db.update(schema.books).set({ facets: [{ key: "a", label: "A", value: "v" }], mature: false, scrapedAt: new Date(5) });
    await app.deps.db.insert(schema.bookScrapeSources).values({ bookId: ID, source: "tuishujun", ref: "9", url: "", scrapedAt: new Date(5) });
  });

  it("删除后移到回收站，恢复后与原来完全一致，旧版本也还在", async () => {
    await save(["新第一章"]);
    const before = await json<Detail>(`/books/${ID}`);
    const previous = await json<Previous>(`/books/${ID}/previous`);
    const kept = await files();
    expect((await call(`/books/${ID}`, "DELETE")).status).toBe(200);
    expect((await call(`/books/${ID}`, "DELETE")).status).toBe(404);
    expect(await files()).toEqual(kept);
    const { books } = await json<Trash>("/trash");
    expect(books).toMatchObject([{ id: ID, title: "长路", chapterCount: 1, coverKey: before.book.coverKey }]);
    // 原稿 6 字节（addBook 记的大小），两个版本的正文 3 + 6 字节
    expect(books[0]!.size).toBe(15);
    expect((await call(`/trash/${ID}/cover`)).headers.get("content-type")).toBe("image/png");

    expect((await call(`/trash/${ID}/restore`, "POST")).status).toBe(200);
    expect(await json(`/books/${ID}`)).toEqual(before);
    expect(await json(`/books/${ID}/previous`)).toEqual(previous);
    expect(await json("/trash")).toEqual({ books: [] });
    expect((await call(`/trash/${ID}/restore`, "POST")).status).toBe(404);
  });

  it("回收站里的书不出现在书库、重名检查、备份、发现页和书的接口里", async () => {
    await addBook(app.deps, OTHER, "短路", "旅人", [["第一章", "甲"]]);
    const { version } = await json<Detail>(`/books/${ID}`);
    await call(`/books/${ID}`, "DELETE");
    expect((await json<{ books: { id: string }[] }>("/books")).books.map((b) => b.id)).toEqual([OTHER]);
    expect(await json("/books/duplicates?title=长路&author=旅人")).toEqual({ books: [] });
    expect(await json("/backup")).toMatchObject({ books: [{ id: OTHER }], trashed: [ID] });
    const explore = await exploreOptions(app.deps.db);
    expect(JSON.stringify(explore)).not.toContain("公路");
    for (const path of ["", "/original", "/cover", "/previous", "/chapters/0", `/versions/${version.id}/text`]) {
      const res = await call(`/books/${ID}${path}`);
      if (path === "/previous") expect(await res.json()).toEqual({ versions: [] });
      else expect(res.status).toBe(404);
    }
    // 从备份恢复不能覆盖它
    expect((await call(`/books/${ID}/restore/original/${OTHER}`, "PUT", PNG)).status).toBe(409);
  });

  it("彻底删除时删掉全部文件与记录，不影响其他书", async () => {
    await call(`/books/${ID}/reading`, "PUT", { status: "finished" });
    await save(["新第一章"], "新原稿");
    expect((await call(`/trash/${ID}`, "DELETE")).status).toBe(404); // 书库里的书不能直接彻底删除
    await call(`/books/${ID}`, "DELETE");
    await addBook(app.deps, OTHER, "短路", "旅人", [["第一章", "甲"]]);
    const others = (await files()).filter((k) => k.includes(OTHER));
    await app.deps.db.insert(schema.readingSpots).values([{ tokenId: "a", bookId: ID, at: "x" }, { tokenId: "b", bookId: OTHER, at: "x" }]);
    const data = { words: {}, added: [], removed: [], merged: {} };
    await app.deps.db.insert(schema.bookPeople).values([{ bookId: ID, data }, { bookId: OTHER, data }]);
    const counts = { versionId: ID, rows: {} };
    await app.deps.db.insert(schema.bookPeopleCounts).values([{ bookId: ID, data: counts }, { bookId: OTHER, data: counts }]);
    expect((await call(`/trash/${ID}`, "DELETE")).status).toBe(200);
    expect((await app.deps.db.select().from(schema.readingSpots)).map((s) => s.bookId)).toEqual([OTHER]);
    expect((await app.deps.db.select().from(schema.bookPeople)).map((s) => s.bookId)).toEqual([OTHER]);
    expect((await app.deps.db.select().from(schema.bookPeopleCounts)).map((s) => s.bookId)).toEqual([OTHER]);
    expect(await files()).toEqual(others);
    expect(await rowCounts()).toEqual([1, 0, 1, 1, 0, 0, 0, 0, 0]);
  });

  it("到期后不能恢复，清理时删掉全部文件与记录", async () => {
    await call(`/books/${ID}`, "DELETE");
    const { deletedAt } = (await app.deps.db.select().from(schema.trashedBooks).get())!;
    await cleanupExpired(app.deps, deletedAt.getTime() + RETENTION_MS - HOUR);
    expect((await json<Trash>("/trash")).books).toHaveLength(1);
    const expired = new Date(Date.now() - RETENTION_MS - 2 * HOUR);
    await app.deps.db.update(schema.trashedBooks).set({ deletedAt: expired });
    expect(await json("/trash")).toEqual({ books: [] });
    expect((await call(`/trash/${ID}/restore`, "POST")).status).toBe(404);
    await cleanupExpired(app.deps);
    await cleanupStaleUploads(app.deps);
    expect(await files()).toEqual([]);
    expect(await rowCounts()).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0]);
  });
});

describe("回退版本", () => {
  const rollback = (versionId: string) => call(`/books/${ID}/previous`, "POST", { versionId });
  const read = async () => {
    const { book, chapters } = await json<Detail>(`/books/${ID}`);
    return { titles: chapters.map((c) => c.title), name: book.originalName, original: await (await call(`/books/${ID}/original`)).text() };
  };

  it("与当前版本互换，原稿一起换，可以再换回来", async () => {
    expect(await json(`/books/${ID}/previous`)).toEqual({ versions: [] });
    const old = { titles: ["第一章", "第二章"], name: "长路.txt", original: "旧原稿" };
    const next = { titles: ["新第一章"], name: "新原稿.txt", original: "新原稿" };
    const oldVersion = (await json<Detail>(`/books/${ID}`)).version.id;
    const newVersion = await save(["新第一章"], "新原稿", "卷一");
    expect(await read()).toEqual(next);
    expect(await json(`/books/${ID}/previous`)).toMatchObject({ versions: [{ versionId: oldVersion, chapterCount: 2, volumeCount: 0, originalName: "长路.txt" }] });

    expect((await rollback(oldVersion)).status).toBe(200);
    expect(await read()).toEqual(old);
    expect(await (await call(`/books/${ID}/chapters/0`)).json()).toMatchObject({ content: "甲" });
    expect(await json(`/books/${ID}/previous`)).toMatchObject({ versions: [{ versionId: newVersion, volumeCount: 1 }] });
    // 重复提交同一次回退不会换回去
    expect((await rollback(oldVersion)).status).toBe(409);
    expect((await rollback(newVersion)).status).toBe(200);
    expect(await read()).toEqual(next);
  });

  it("最多留 3 个旧版本：先删最先被换下的，还有版本使用的原稿不删（#434）", async () => {
    const v1 = (await json<Detail>(`/books/${ID}`)).version.id;
    const v2 = await save(["二"], "新原稿");
    const v3 = await save(["三"]);
    const v4 = await save(["四"]);
    const kept = async () => new Set((await json<Previous>(`/books/${ID}/previous`)).versions.map((v) => v.versionId));
    expect(await kept()).toEqual(new Set([v1, v2, v3]));
    // 回退不会挤掉别的旧版本
    expect((await rollback(v1)).status).toBe(200);
    expect(await kept()).toEqual(new Set([v2, v3, v4]));
    // 刚换下的 v1 整理时间最早，但要留下；删掉的 v2 的原稿还有 v3、v4 在用
    const v5 = await save(["五"]);
    expect(await kept()).toEqual(new Set([v1, v3, v4]));
    expect((await files()).filter((k) => k.includes("/versions/"))).toEqual([v1, v3, v4, v5].map((v) => `books/${ID}/versions/${v}.txt`).sort());
    expect(await read()).toEqual({ titles: ["五"], name: "长路.txt", original: "旧原稿" });
    expect((await rollback(v2)).status).toBe(409);
    // 最后一个使用新原稿的版本被删时，新原稿才删
    expect((await files()).some((k) => k.includes("/originals/"))).toBe(true);
    await save(["六"]);
    expect((await files()).some((k) => k.includes("/originals/"))).toBe(true);
    await save(["七"]);
    expect((await files()).some((k) => k.includes("/originals/"))).toBe(false);
    expect(await read()).toEqual({ titles: ["七"], name: "长路.txt", original: "旧原稿" });
    expect(await rowCounts()).toEqual([1, 0, 4, 5, 0, 0, 3, 0, 0]);
  });

  it("最近整理的排在前面；回收站的占用里，共用的原稿只算一次", async () => {
    const v1 = (await json<Detail>(`/books/${ID}`)).version.id;
    const v2 = await save(["二"], "新原稿");
    const v3 = await save(["三"]);
    await save(["四"], "另一份");
    for (const [i, id] of [v1, v2, v3].entries()) await app.deps.db.update(schema.versions).set({ createdAt: new Date(i) }).where(eq(schema.versions.id, id));
    expect((await json<Previous>(`/books/${ID}/previous`)).versions.map((v) => v.versionId)).toEqual([v3, v2, v1]);
    await call(`/books/${ID}`, "DELETE");
    // 原稿 9 + 9（v2、v3 共用）+ 6（addBook 记的大小），正文 6 + 3 × 3
    expect((await json<Trash>("/trash")).books[0]!.size).toBe(39);
  });

  it("旧版本的原稿不能再当作新原稿提交：保存时它可能被删除（#424）", async () => {
    const oldVersion = (await json<Detail>(`/books/${ID}`)).version.id;
    await save(["新第一章"], "新原稿");
    const uploadId = String((await json<Detail>(`/books/${ID}`)).book.originalKey).split("/").pop()!;
    await rollback(oldVersion);
    const versionId = crypto.randomUUID();
    await call(`/books/${ID}/versions/${versionId}/text`, "PUT", enc.encode("文"));
    const chapters = [{ order: 0, title: "一", number: 1, byteOffset: 0, byteLength: 3 }];
    const res = await call(`/books/${ID}/versions`, "POST", { versionId, options: DEFAULT_PROCESS_OPTIONS, chapters, original: { uploadId, name: "a.txt" } });
    expect([res.status, await res.json()]).toEqual([400, { error: "invalid_id" }]);
    expect((await read()).original).toBe("旧原稿");
  });

  it("到期后不能回退，清理时只删旧版本和共用的旧原稿", async () => {
    const oldVersion = (await json<Detail>(`/books/${ID}`)).version.id;
    await save(["中间一版"]);
    const latest = await save(["新第一章"], "新原稿");
    await app.deps.db.update(schema.oldVersions).set({ savedAt: new Date(Date.now() - RETENTION_MS - 2 * HOUR) }).where(eq(schema.oldVersions.bookId, ID));
    expect(await json(`/books/${ID}/previous`)).toEqual({ versions: [] });
    expect((await rollback(oldVersion)).status).toBe(409);
    await cleanupExpired(app.deps);
    await cleanupStaleUploads(app.deps);
    expect((await files()).filter((k) => !k.includes("/originals/"))).toEqual([`books/${ID}/versions/${latest}.txt`]);
    expect(await read()).toEqual({ titles: ["新第一章"], name: "新原稿.txt", original: "新原稿" });
    expect(await rowCounts()).toEqual([1, 0, 1, 1, 0, 0, 0, 0, 0]);
  });

  it("旧版本的正文文件丢失时不切换；所有接口都要登录", async () => {
    const oldVersion = (await json<Detail>(`/books/${ID}`)).version.id;
    await save(["新第一章"]);
    await app.deps.storage.delete(`books/${ID}/versions/${oldVersion}.txt`);
    expect((await rollback(oldVersion)).status).toBe(500);
    expect((await read()).titles).toEqual(["新第一章"]);
    for (const [method, path] of [["GET", "/trash"], ["DELETE", `/trash/${ID}`], ["POST", `/trash/${ID}/restore`], ["GET", `/trash/${ID}/cover`], ["GET", `/books/${ID}/previous`], ["POST", `/books/${ID}/previous`], ["DELETE", `/books/${ID}`]]) {
      expect((await app.fetchApi(`/api/admin${path}`, { method })).status).toBe(401);
    }
  });
});

describe("两个请求交错", () => {
  /** 下一次提交批次之前，先让另一个请求完整执行：被打断的请求手里是过时的状态。 */
  function interrupt(other: () => Promise<unknown>) {
    const { batch } = app.deps;
    app.deps.batch = async (queries) => {
      app.deps.batch = batch;
      await other();
      return batch(queries);
    };
  }
  const current = async () => (await json<Detail>(`/books/${ID}`)).version.id;
  const rollback = (versionId: string) => call(`/books/${ID}/previous`, "POST", { versionId });
  /** 上传好正文，返回提交新版本的请求体。 */
  async function draft(extra: object = {}) {
    const versionId = crypto.randomUUID();
    await call(`/books/${ID}/versions/${versionId}/text`, "PUT", enc.encode("丙"));
    return { versionId, options: DEFAULT_PROCESS_OPTIONS, chapters: [{ order: 0, title: "交错", number: 1, byteOffset: 0, byteLength: 3 }], ...extra };
  }
  const commit = (body: object) => call(`/books/${ID}/versions`, "POST", body);
  /** 当前版本的原稿与每一章都读得到。 */
  async function expectReadable() {
    const { chapters } = await json<Detail>(`/books/${ID}`);
    expect((await call(`/books/${ID}/original`)).status).toBe(200);
    for (const [i] of chapters.entries()) expect((await call(`/books/${ID}/chapters/${i}`)).status).toBe(200);
  }

  it("整理期间换过版本：不保存，两份原稿都还在", async () => {
    const v1 = await current();
    const v2 = await save(["二"], "新原稿");
    expect((await call(`/books/${ID}/original`)).headers.get("x-version-id")).toBe(v2);
    await rollback(v1);
    const res = await commit(await draft({ baseVersionId: v2 }));
    expect([res.status, await res.json()]).toEqual([409, { error: "book_changed" }]);
    expect((await rollback(v2)).status).toBe(200);
    expect(await (await call(`/books/${ID}/original`)).text()).toBe("新原稿");
    expect((await commit(await draft({ baseVersionId: v2 }))).status).toBe(201);
  });

  it("保存与回退", async () => {
    const v1 = await current();
    const v2 = await save(["二"], "新原稿");
    const saving = await draft();
    interrupt(() => rollback(v1));
    expect((await commit(saving)).status).toBe(409);
    expect(await current()).toBe(v1);
    await expectReadable();
    const other = await draft();
    interrupt(() => commit(other));
    expect((await rollback(v2)).status).toBe(409);
    expect(await current()).toBe(other.versionId);
    await expectReadable();
  });

  it("保存与删除：书在回收站里保持原样", async () => {
    const v1 = await current();
    const saving = await draft();
    interrupt(() => call(`/books/${ID}`, "DELETE"));
    expect((await commit(saving)).status).toBe(409);
    await call(`/trash/${ID}/restore`, "POST");
    expect(await current()).toBe(v1);
    expect(await json(`/books/${ID}/previous`)).toEqual({ versions: [] });
    await expectReadable();
  });

  it("彻底删除与恢复：先完成的有效", async () => {
    await call(`/books/${ID}`, "DELETE");
    interrupt(() => call(`/trash/${ID}/restore`, "POST"));
    expect((await call(`/trash/${ID}`, "DELETE")).status).toBe(409);
    await expectReadable();
    await call(`/books/${ID}`, "DELETE");
    interrupt(() => call(`/trash/${ID}`, "DELETE"));
    expect((await call(`/trash/${ID}/restore`, "POST")).status).toBe(409);
    expect(await files()).toEqual([]);
  });

  it("换封面与删除：旧封面保留，新封面不留下", async () => {
    await call(`/books/${ID}/cover`, "PUT", PNG);
    const before = await files();
    interrupt(() => call(`/books/${ID}`, "DELETE"));
    expect((await call(`/books/${ID}/cover`, "PUT", PNG)).status).toBe(409);
    expect(await files()).toEqual(before);
  });

  it("换封面已经提交、只是没收到回应：新封面不删", async () => {
    const { batch } = app.deps;
    app.deps.batch = async (queries) => {
      app.deps.batch = batch;
      await batch(queries);
      throw new Error("Network connection lost");
    };
    expect((await call(`/books/${ID}/cover`, "PUT", PNG)).status).toBe(500);
    expect((await call(`/books/${ID}/cover`)).status).toBe(200);
  });

  it("到期清理与保存：刚换下的版本仍可回退", async () => {
    await save(["二"]);
    await app.deps.db.update(schema.oldVersions).set({ savedAt: new Date(Date.now() - RETENTION_MS - 2 * HOUR) });
    const v2 = await current();
    const saving = await draft();
    interrupt(() => commit(saving));
    await cleanupExpired(app.deps);
    expect(await json(`/books/${ID}/previous`)).toMatchObject({ versions: [{ versionId: v2 }] });
    expect((await rollback(v2)).status).toBe(200);
    await expectReadable();
  });

  it("到期清理期间回退到共用原稿的旧版本：原稿不删（#434）", async () => {
    const v1 = await current();
    const v2 = await save(["二"]);
    const v3 = await save(["三"], "新原稿");
    await save(["四"]);
    const expire = (id: string, hours: number) =>
      app.deps.db.update(schema.oldVersions).set({ savedAt: new Date(Date.now() - RETENTION_MS - hours * HOUR) }).where(eq(schema.oldVersions.versionId, id));
    await expire(v3, 3);
    await expire(v1, 2);
    // 清理先删 v3；这时回退到 v2，它和接着要删的 v1 共用原稿
    interrupt(() => rollback(v2));
    for (let i = 0; i < 2; i++) {
      await cleanupExpired(app.deps);
      await cleanupStaleUploads(app.deps);
      expect(await current()).toBe(v2);
      expect(await (await call(`/books/${ID}/original`)).text()).toBe("旧原稿");
      await expectReadable();
    }
    expect((await files()).some((k) => k.includes(v1))).toBe(false);
  });

  it("保存期间换走又换回：旧版本的先后变了，不保存", async () => {
    const v1 = await current();
    for (const title of ["二", "三"]) await save([title]);
    const v4 = await save(["四"]);
    const saving = await draft();
    interrupt(async () => {
      expect((await rollback(v1)).status).toBe(200);
      expect((await rollback(v4)).status).toBe(200);
    });
    expect((await commit(saving)).status).toBe(409);
    expect((await rollback(v1)).status).toBe(200);
    await expectReadable();
  });

  it("迁移把已有的旧版本带到新表", () => {
    const dir = new URL("../migrations/", import.meta.url);
    const db = new Database(":memory:");
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
      if (file.startsWith("0021")) db.exec("insert into previous_versions values ('b', 'v', 'k', 'n.txt', 6, 123)");
      db.exec(readFileSync(new URL(file, dir), "utf8"));
    }
    expect(db.prepare("select * from old_versions").all()).toEqual([
      { book_id: "b", version_id: "v", original_key: "k", original_name: "n.txt", original_size: 6, saved_at: 123 },
    ]);
  });

  it("回收站里的 ID 不能用来新建书；到期后备份不再提示它在回收站，恢复时先彻底删除旧的", async () => {
    await call(`/books/${ID}`, "DELETE");
    expect((await call(`/books/${ID}/original`, "PUT", PNG)).status).toBe(409);
    expect((await commitNew()).status).toBe(409);
    await app.deps.db.update(schema.trashedBooks).set({ deletedAt: new Date(Date.now() - RETENTION_MS - 1) });
    expect(await json("/backup")).toMatchObject({ trashed: [] });
    expect((await call(`/books/${ID}/restore/original/${OTHER}`, "PUT", PNG)).status).toBe(201);
    expect(await rowCounts()).toMatchObject([0, 0, 0, 0, 0, 0, 0, expect.any(Number), 0]);
  });
  const commitNew = () => call("/books", "POST", { id: ID, versionId: OTHER, title: "x", originalName: "x.txt", options: DEFAULT_PROCESS_OPTIONS, chapters: [] });

  it("迁移还没执行时提示正在升级，不改动书", async () => {
    app.deps.db.run("drop table old_versions");
    const res = await commit(await draft());
    expect([res.status, await res.json()]).toEqual([503, { error: "upgrading" }]);
    await expectReadable();
  });
});
