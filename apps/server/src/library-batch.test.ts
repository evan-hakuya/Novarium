import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import * as schema from "./db/schema";
import { addBook, createTestApp, ownerCookieHeader } from "./test-app";
import { RETENTION_MS } from "./trash";

const [A, B, C] = ["1", "2", "3"].map((n) => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`) as [string, string, string];

let app: ReturnType<typeof createTestApp>;
let cookie: string;
const batch = async (body: unknown) => {
  const res = await app.fetchApi("/api/admin/books/batch", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as { error?: string; details?: string[] } };
};
type Book = { id: string; tags: string[]; updatedAt: string; reading: { status: string; order: number; title: string; readAt: string | null } | null };
const library = async () => {
  const { books } = (await (await app.fetchApi("/api/admin/books", { headers: { cookie } })).json()) as { books: Book[] };
  return Object.fromEntries(books.map((b) => [b.id, b]));
};

beforeEach(async () => {
  app = createTestApp();
  cookie = await ownerCookieHeader();
  for (const [id, title] of [[A, "甲"], [B, "乙"], [C, "丙"]] as const) await addBook(app.deps, id, title, "", [["第一章", "一"], ["第二章", "二"], ["完本感言", "谢"]]);
  await app.deps.db.update(schema.chapters).set({ notice: true }).where(eq(schema.chapters.ord, 2));
  await app.deps.db.update(schema.books).set({ updatedAt: new Date(1000) });
  await app.deps.db.insert(schema.bookTags).values([{ bookId: A, tag: "旧" }, { bookId: C, tag: "旧" }]);
  await app.deps.db.insert(schema.readingProgress).values({ bookId: A, status: "reading", ord: 0, title: "第一章", readAt: new Date(5) });
});

describe("书库批量操作", () => {
  it("添加标签：保留原有的，不重复，只改选中的书", async () => {
    expect((await batch({ ids: [A, B, A], action: "tag", tags: ["旧", " 新 "] })).status).toBe(200);
    const books = await library();
    expect(books[A]!.tags.sort()).toEqual(["新", "旧"].sort());
    expect(books[B]!.tags.sort()).toEqual(["新", "旧"].sort());
    expect(books[C]!.tags).toEqual(["旧"]);
    expect(Date.parse(books[A]!.updatedAt)).toBeGreaterThan(1000);
    expect(Date.parse(books[C]!.updatedAt)).toBe(1000);
  });

  it("有书会超过 20 个标签时整批不加，并写出是哪本", async () => {
    await app.deps.db.insert(schema.bookTags).values(Array.from({ length: 19 }, (_, i) => ({ bookId: B, tag: `t${i}` })));
    // 已有的标签不占新的名额
    expect((await batch({ ids: [A, B], action: "tag", tags: ["t0", "新"] })).status).toBe(200);
    const res = await batch({ ids: [A, B], action: "tag", tags: ["再加"] });
    expect(res).toMatchObject({ status: 400, body: { error: "too_many_tags", details: ["《乙》"] } });
    expect((await library())[A]!.tags).not.toContain("再加");
    expect((await batch({ ids: [A], action: "tag", tags: [] })).body.error).toBe("invalid_tags");
    const ids = Array.from({ length: 6 }, () => crypto.randomUUID());
    for (const id of ids) {
      await addBook(app.deps, id, id, "", [["第一章", "一"]]);
      await app.deps.db.insert(schema.bookTags).values(Array.from({ length: 20 }, (_, i) => ({ bookId: id, tag: `t${i}` })));
    }
    const many = await batch({ ids, action: "tag", tags: ["再加"] });
    expect(many.body.details).toHaveLength(6);
    expect(many.body.details!.at(-1)).toBe("还有其他书");
  });

  it("标为读完：没有进度的记到最后一个正文章节，已有的只改状态；标为未读清空进度", async () => {
    expect((await batch({ ids: [A, B], action: "finished" })).status).toBe(200);
    let books = await library();
    expect(books[A]!.reading).toMatchObject({ status: "finished", order: 0, title: "第一章", readAt: new Date(5).toISOString() });
    expect(books[B]!.reading).toEqual({ status: "finished", order: 1, title: "第二章", readAt: null });
    expect(books[C]!.reading).toBeNull();
    expect((await batch({ ids: [A, C], action: "unread", confirmed: [A] })).status).toBe(200);
    books = await library();
    expect(books[A]!.reading).toBeNull();
    expect(books[B]!.reading).not.toBeNull();
  });

  it("有书的进度没有经过确认时，整批都不标为未读", async () => {
    expect((await batch({ ids: [A], action: "unread" })).status).toBe(400);
    expect(await batch({ ids: [A, B], action: "unread", confirmed: [] })).toMatchObject({ status: 409, body: { error: "progress_changed" } });
    expect((await library())[A]!.reading).toMatchObject({ status: "reading" });
    expect((await batch({ ids: [B, C], action: "unread", confirmed: [] })).status).toBe(200);
  });

  it("移到回收站后可以整批放回，标签与进度还在", async () => {
    const before = await library();
    expect((await batch({ ids: [A, B], action: "trash" })).status).toBe(200);
    expect(Object.keys(await library())).toEqual([C]);
    expect((await batch({ ids: [A, B], action: "restore" })).status).toBe(200);
    expect(await library()).toEqual(before);
  });

  it("有一本不在书库里或已到期时，整批都不改", async () => {
    await batch({ ids: [C], action: "trash" });
    for (const action of ["finished", "unread", "trash", "tag"]) {
      expect(await batch({ ids: [A, C], action, tags: ["新"], confirmed: [A] })).toMatchObject({ status: 409, body: { error: "library_changed" } });
    }
    const books = await library();
    expect(books[A]).toMatchObject({ tags: ["旧"], reading: { status: "reading" } });
    await batch({ ids: [B], action: "trash" });
    await app.deps.db.update(schema.trashedBooks).set({ deletedAt: new Date(Date.now() - RETENTION_MS) }).where(eq(schema.trashedBooks.id, C));
    expect((await batch({ ids: [B, C], action: "restore" })).status).toBe(409);
    expect(Object.keys(await library())).toEqual([A]);
  });

  it("拒绝无效的请求和未登录的请求", async () => {
    for (const body of [null, { ids: [], action: "trash" }, { ids: ["x"], action: "trash" }, { ids: [A], action: "purge" }]) expect((await batch(body)).status).toBe(400);
    const res = await app.fetchApi("/api/admin/books/batch", { method: "POST", body: JSON.stringify({ ids: [A], action: "trash" }) });
    expect(res.status).toBe(401);
    expect(Object.keys(await library())).toHaveLength(3);
  });

  it("一次几百本也能处理", async () => {
    const ids = Array.from({ length: 300 }, () => crypto.randomUUID());
    for (const id of ids) await addBook(app.deps, id, id, "", [["第一章", "一"]]);
    for (const action of ["tag", "finished", "trash", "restore"]) expect((await batch({ ids, action, tags: ["多"] })).status).toBe(200);
    expect(Object.keys(await library())).toHaveLength(303);
  });
});
