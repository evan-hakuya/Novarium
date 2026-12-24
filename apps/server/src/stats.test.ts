import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "./db/schema";
import { addBook, createTestApp, ownerCookieHeader } from "./test-app";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const CN = 8 * 60;
type Stats = {
  longestChapter: { bookId: string; bytes: number } | null;
  days: { day: string; bookId: string; chapters: number }[];
  mostDays: { bookId: string; days: number } | null;
  finishedThisMonth: number;
};

let app: ReturnType<typeof createTestApp>;
let header: Record<string, string>;
// 每次都用新的会话：测试会把时间拨过一个月。
const admin = async (path: string, method = "GET", body?: unknown) =>
  app.fetchApi(`/api/admin${path}`, { method, headers: { cookie: await ownerCookieHeader(), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const stats = async (offset = CN) => (await (await admin(`/stats?offset=${offset}`)).json()) as Stats;
/** 在某个时刻翻开一章；时间写成东八区。 */
const open = async (at: string, id: string, order: number, title = `第${order + 1}章`) => {
  vi.setSystemTime(new Date(`${at}+08:00`));
  const res = await app.fetchApi(`/api/source/books/${id}/progress`, { method: "POST", headers: { ...header, "content-type": "application/json" }, body: JSON.stringify({ order, title }) });
  expect(res.status).toBe(200);
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-03-01T00:00:00+08:00") });
  app = createTestApp();
  await addBook(app.deps, A, "甲", "", [["第1章", "一"], ["第2章", "二二二"], ["第3章", "三"], ["第4章", "四"]]);
  await addBook(app.deps, B, "乙", "", [["第1章", "一"], ["第2章", "二"]]);
  const created = (await (await admin("/tokens", "POST", { name: "手机" })).json()) as { bookSource: { header: string } };
  header = JSON.parse(created.bookSource.header) as Record<string, string>;
});
afterEach(() => void vi.useRealTimers());

describe("统计", () => {
  it("空书库与还没有阅读记录", async () => {
    expect(await stats()).toEqual({ longestChapter: { bookId: A, bytes: 9 }, days: [], mostDays: null, finishedThisMonth: 0 });
    await app.deps.db.delete(schema.books);
    expect((await stats()).longestChapter).toBeNull();
    expect((await admin("/stats?offset=abc")).status).toBe(400);
    expect((await app.fetchApi("/api/admin/stats")).status).toBe(401);
  });

  it("只算翻开过的章，同一章一天算一次，按所有者的时区分天", async () => {
    await open("2026-03-02T09:00:00", A, 0);
    await open("2026-03-02T09:00:20", A, 2); // 跳过第 2 章
    await open("2026-03-02T21:00:00", A, 0);
    await open("2026-03-03T00:30:00", A, 0); // UTC 还是 3 月 2 日
    await open("2026-03-03T01:00:00", B, 0);
    expect((await stats()).days).toEqual([
      { day: "2026-03-02", bookId: A, chapters: 2 },
      { day: "2026-03-03", bookId: A, chapters: 1 },
      { day: "2026-03-03", bookId: B, chapters: 1 },
    ]);
    expect((await stats(0)).days).toEqual([{ day: "2026-03-02", bookId: A, chapters: 2 }, { day: "2026-03-02", bookId: B, chapters: 1 }]);
    expect((await stats()).mostDays).toEqual({ bookId: A, days: 2 });
    // 非整点的时区（印度 +5:30）：UTC 18:45 是当地 0:15
    await app.deps.db.delete(schema.readingLog);
    await open("2026-03-03T02:45:00", A, 0);
    expect((await stats(5 * 60 + 30)).days).toEqual([{ day: "2026-03-03", bookId: A, chapters: 1 }]);
    expect((await stats(5 * 60 + 15)).days).toEqual([{ day: "2026-03-03", bookId: A, chapters: 1 }]);
    expect((await stats(5 * 60)).days).toEqual([{ day: "2026-03-02", bookId: A, chapters: 1 }]);
    // 天数最多的书只看最近 26 周
    vi.setSystemTime(new Date("2026-08-31T12:00:00+08:00"));
    expect((await stats()).mostDays).toEqual({ bookId: A, days: 1 });
    vi.setSystemTime(new Date("2026-09-01T12:00:00+08:00"));
    expect(await stats()).toMatchObject({ mostDays: null, days: [{ day: "2026-03-03" }] });
  });

  it("不知道翻开的是哪一章时不记；读完的书重读仍然记", async () => {
    await open("2026-03-02T09:00:00", A, 99, "没有这一章");
    expect((await stats()).days).toEqual([]);
    await open("2026-03-02T09:10:00", A, 3);
    await open("2026-03-02T09:10:10", A, 1);
    expect((await stats()).days).toEqual([{ day: "2026-03-02", bookId: A, chapters: 2 }]);
  });

  it("本月读完：只算第一次读到最后一章，手动标为读完不算", async () => {
    await open("2026-03-31T23:30:00", A, 3);
    await admin(`/books/${B}/reading`, "PUT", { status: "finished" });
    expect((await stats()).finishedThisMonth).toBe(1);
    await open("2026-04-01T00:30:00", A, 3);
    expect((await stats()).finishedThisMonth).toBe(0);
    // 先当作连载中，几分钟后改为完结再翻开：仍算读完
    await app.deps.db.update(schema.books).set({ serialStatus: "ongoing" }).where(eq(schema.books.id, B));
    await open("2026-04-01T00:46:00", B, 1);
    expect((await stats()).finishedThisMonth).toBe(0);
    await app.deps.db.update(schema.books).set({ serialStatus: null }).where(eq(schema.books.id, B));
    await admin(`/books/${B}/reading`, "PUT", { status: "unread" });
    await open("2026-04-01T00:48:00", B, 1);
    expect((await stats()).finishedThisMonth).toBe(1);
  });

  it("标为未读保留记录；回收站里的书不计入，放回后还在，彻底删除时一起删", async () => {
    await open("2026-03-02T09:00:00", A, 0);
    await admin(`/books/${A}/reading`, "PUT", { status: "unread" });
    expect((await stats()).days).toHaveLength(1);
    await admin(`/books/${A}`, "DELETE");
    expect(await stats()).toMatchObject({ days: [], mostDays: null, longestChapter: { bookId: B } });
    await admin(`/trash/${A}/restore`, "POST");
    expect((await stats()).days).toHaveLength(1);
    await admin(`/books/${A}`, "DELETE");
    await admin(`/trash/${A}`, "DELETE");
    expect(await app.deps.db.select().from(schema.readingLog)).toEqual([]);
  });

  it("迁移还没执行时，统计照常打开，进度照常记下，书照常能彻底删除", async () => {
    await app.deps.db.run(sql`drop table reading_log`);
    await open("2026-03-02T09:00:00", A, 1);
    expect(await app.deps.db.select().from(schema.readingProgress).where(eq(schema.readingProgress.bookId, A))).toHaveLength(1);
    expect((await stats()).days).toEqual([]);
    expect((await admin(`/books/${A}?log=1`)).status).toBe(200);
    await admin(`/books/${A}`, "DELETE");
    expect((await admin(`/trash/${A}`, "DELETE")).status).toBe(200);
    expect(await app.deps.db.select().from(schema.trashedBooks)).toEqual([]);
  });
});
