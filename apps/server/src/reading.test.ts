import { DEFAULT_PROCESS_OPTIONS } from "@novarium/core/validate";
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import * as schema from "./db/schema";
import { NOTE_STYLE_TEXT } from "./notes";
import { addBook, createTestApp, ORIGIN, ownerCookieHeader } from "./test-app";

const ID = "11111111-1111-4111-8111-111111111111";
type Reading = { status: string; order: number; title: string; readAt: string | null } | null;

let app: ReturnType<typeof createTestApp>;
let cookie: string;
let source: { header: string; eventListener: boolean; ruleSearch: { intro: string }; ruleBookInfo: { intro: string }; ruleContent: { callBackJs: string } };
let importUrl: string;
const admin = (path: string, method = "GET", body?: unknown) =>
  app.fetchApi(`/api/admin${path}`, { method, headers: { cookie, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const reading = async () => ((await (await admin(`/books/${ID}`)).json()) as { reading: Reading }).reading;
const report = (body: unknown, id = ID) =>
  app.fetchApi(`/api/source/books/${id}/progress`, { method: "POST", headers: { ...JSON.parse(source.header), "content-type": "application/json" }, body: JSON.stringify(body) });

beforeEach(async () => {
  app = createTestApp();
  cookie = await ownerCookieHeader();
  // 目录：卷一、第一章、第二章、卷二、第一章、第三章、完本感言
  await addBook(app.deps, ID, "长路", "旅人", [
    ["第一章", "甲", "卷一"], ["第二章", "乙", "卷一"], ["第一章", "丙", "卷二"], ["第三章", "丁", "卷二"], ["完本感言", "谢", "卷二"],
  ]);
  await app.deps.db.update(schema.chapters).set({ notice: true }).where(eq(schema.chapters.ord, 4));
  const created = (await (await admin("/tokens", "POST", { name: "手机" })).json()) as { bookSource: typeof source; importUrl: string };
  source = created.bookSource;
  importUrl = created.importUrl;
});

/** 整理出一个新版本。 */
async function save(titles: string[]) {
  const versionId = crypto.randomUUID();
  const bytes = new TextEncoder().encode("文".repeat(titles.length));
  await app.fetchApi(`/api/admin/books/${ID}/versions/${versionId}/text`, { method: "PUT", headers: { cookie, "content-length": String(bytes.length) }, body: bytes });
  const chapters = titles.map((title, order) => ({ order, title, number: null, byteOffset: order * 3, byteLength: 3 }));
  expect((await admin(`/books/${ID}/versions`, "POST", { versionId, options: DEFAULT_PROCESS_OPTIONS, chapters })).status).toBe(201);
}

describe("阅读进度", () => {
  it("打开第一章就是在读，换章后更新到那一章，读到最后一个正文章节就是读完", async () => {
    const { updatedAt } = (await app.deps.db.select().from(schema.books).get())!;
    expect((await report({ order: 0, title: "第一章" })).status).toBe(200);
    expect(await reading()).toMatchObject({ status: "reading", order: 0, title: "第一章" });
    await report({ order: 1, title: "第二章" });
    expect(await reading()).toMatchObject({ status: "reading", order: 1, title: "第二章" });
    // 记最后一次读到的章，不记最远
    await report({ order: 0, title: "第一章" });
    expect(await reading()).toMatchObject({ status: "reading", order: 0 });
    await report({ order: 3, title: "第三章" });
    expect(await reading()).toMatchObject({ status: "finished", order: 3 });
    // 读完后再翻开仍是读完，只更新时间
    await app.deps.db.update(schema.readingProgress).set({ readAt: new Date(5) });
    await report({ order: 1, title: "第二章" });
    const after = await reading();
    expect(after).toMatchObject({ status: "finished", order: 3, title: "第三章" });
    expect(Date.parse(after!.readAt!)).toBeGreaterThan(5);
    const { books } = (await (await admin("/books")).json()) as { books: { reading: Reading }[] };
    expect(books[0]!.reading).toEqual(after);
    expect((await app.deps.db.select().from(schema.books).get())!.updatedAt).toEqual(updatedAt);
  });

  it("连载的书读到最后也是在读", async () => {
    await app.deps.db.update(schema.books).set({ serialStatus: "ongoing" });
    await report({ order: 4, title: "完本感言" });
    expect(await reading()).toMatchObject({ status: "reading", order: 4 });
  });

  it("客户端的目录过旧时按标题找，同名取最近的；超出目录又找不到时不算读完", async () => {
    await report({ order: 3, title: "第一章" });
    expect(await reading()).toMatchObject({ status: "reading", order: 2, title: "第一章" });
    await report({ order: 99, title: "没有这一章" });
    expect(await reading()).toMatchObject({ status: "reading", order: 3 });
    // 旧目录的序号恰好落在最后一章，标题对不上：也不算读完
    await report({ order: 3, title: "没有这一章" });
    expect(await reading()).toMatchObject({ status: "reading", order: 3 });
    await report({ order: 1, title: "客户端改过的标题" });
    expect(await reading()).toMatchObject({ status: "reading", order: 1, title: "第二章" });
  });

  it("只有一章的书打开就是读完，后面的作者公告不算", async () => {
    await save(["整本"]);
    await report({ order: 0, title: "整本" });
    expect(await reading()).toMatchObject({ status: "finished", order: 0 });
    await admin(`/books/${ID}/reading`, "PUT", { status: "unread" });
    await save(["整本", "完本感言"]);
    await app.deps.db.update(schema.chapters).set({ notice: true }).where(eq(schema.chapters.title, "完本感言"));
    await report({ order: 0, title: "整本" });
    expect(await reading()).toMatchObject({ status: "finished", order: 0 });
  });

  it("重叠的两次上报不会把读完改回在读", async () => {
    await report({ order: 1, title: "第二章" });
    // 前一次上报读完旧状态、还没写入时，后一次写入了读完
    const { batch } = app.deps;
    app.deps.batch = async (queries) => {
      app.deps.batch = batch;
      await report({ order: 3, title: "第三章" });
      await batch(queries);
    };
    await report({ order: 2, title: "第一章" });
    expect(await reading()).toMatchObject({ status: "finished", order: 3, title: "第三章" });
  });

  it("手动标为读完与未读；没在客户端读过的书没有阅读时间", async () => {
    expect((await admin(`/books/${ID}/reading`, "PUT", { status: "finished" })).status).toBe(200);
    expect(await reading()).toEqual({ status: "finished", order: 3, title: "第三章", readAt: null });
    await admin(`/books/${ID}/reading`, "PUT", { status: "unread" });
    expect(await reading()).toBeNull();
    await report({ order: 1, title: "第二章" });
    await admin(`/books/${ID}/reading`, "PUT", { status: "finished" });
    expect(await reading()).toMatchObject({ status: "finished", order: 1, title: "第二章" });
    expect((await admin(`/books/${ID}/reading`, "PUT", { status: "reading" })).status).toBe(400);
    expect((await admin(`/books/${crypto.randomUUID()}/reading`, "PUT", { status: "unread" })).status).toBe(404);
  });

  it("手动设到某一章：时间改为现在，不写阅读记录；最后一个正文章节算读完，连载的除外", async () => {
    const { versionId } = (await app.deps.db.select({ versionId: schema.books.currentVersionId }).from(schema.books).get())!;
    const set = (order: unknown, version: unknown = versionId) => admin(`/books/${ID}/reading`, "PUT", { status: "reading", versionId: version, order });
    expect((await set(2)).status).toBe(200);
    expect(await reading()).toMatchObject({ status: "reading", order: 2, title: "第一章" });
    expect(Date.now() - Date.parse((await reading())!.readAt!)).toBeLessThan(60_000);
    await set(3);
    expect(await reading()).toMatchObject({ status: "finished", order: 3 });
    // 读完的书选前面的章，变回在读。
    await set(1);
    expect(await reading()).toMatchObject({ status: "reading", order: 1, title: "第二章" });
    await app.deps.db.update(schema.books).set({ serialStatus: "ongoing" });
    await set(4);
    expect(await reading()).toMatchObject({ status: "reading", order: 4 });
    expect(await app.deps.db.select().from(schema.readingLog)).toEqual([]);

    for (const order of [5, -1, 1.5, "1", undefined]) expect((await set(order)).status).toBe(400);
    expect((await set(1, null)).status).toBe(400);
    await save(["前言", "第一章"]);
    expect((await set(0)).status).toBe(409);
    expect(await reading()).toMatchObject({ order: 1 });
  });

  it("手动设的位置，客户端打开旧位置时不覆盖，只提示", async () => {
    await report({ order: 0, title: "第一章", first: true });
    const { versionId } = (await app.deps.db.select({ versionId: schema.books.currentVersionId }).from(schema.books).get())!;
    await admin(`/books/${ID}/reading`, "PUT", { status: "reading", versionId, order: 2 });
    expect(await (await report({ order: 0, title: "第一章", resume: true })).json()).toMatchObject({ elsewhere: "第一章" });
    expect(await reading()).toMatchObject({ order: 2 });
  });

  it("重新整理与回退时按标题对应章节，找不到按比例估", async () => {
    await report({ order: 2, title: "第一章" });
    await save(["前言", "第一章", "第二章", "第二卷第一章", "第三章"]);
    expect(await reading()).toMatchObject({ status: "reading", order: 1, title: "第一章" });
    await report({ order: 3, title: "第二卷第一章" });
    const { versions } = (await (await admin(`/books/${ID}/previous`)).json()) as { versions: { versionId: string }[] };
    expect((await admin(`/books/${ID}/previous`, "POST", { versionId: versions[0]!.versionId })).status).toBe(200);
    // 旧版本没有「第二卷第一章」：原来是 5 章中的第 4 章，还是第 4 章
    expect(await reading()).toMatchObject({ status: "reading", order: 3, title: "第三章" });
    await save(["序", "一", "二", "三", "四", "五", "六", "七", "八"]);
    expect(await reading()).toMatchObject({ order: 6, title: "六" });
  });

  it("无效的上报被拒绝；没有令牌不能上报", async () => {
    for (const body of [null, {}, { order: -1 }, { order: "1" }, { index: 1.5 }]) expect((await report(body)).status).toBe(400);
    expect((await report({ order: 1 }, crypto.randomUUID())).status).toBe(404);
    expect((await report({ index: 1 }, crypto.randomUUID())).status).toBe(404);
    expect((await app.fetchApi(`/api/source/books/${ID}/progress`, { method: "POST", body: "{}" })).status).toBe(401);
    expect(await reading()).toBeNull();
  });

  it("打开书后没换章（resume）时不覆盖别处的进度，并告诉客户端；阅读记录照样记", async () => {
    // 没有进度时照常记下
    expect(await (await report({ order: 1, title: "第二章", resume: true })).json()).toEqual({ ok: true });
    expect(await (await report({ order: 0, title: "第一章", resume: true })).json()).toEqual({ ok: true, elsewhere: "第二章" });
    expect(await reading()).toMatchObject({ order: 1, title: "第二章" });
    expect(await app.deps.db.select().from(schema.readingLog)).toHaveLength(2);
    // 目录过旧时按标题对应，同一章不算别处
    expect(await (await report({ order: 9, title: "第二章", resume: true })).json()).toEqual({ ok: true });
    await report({ order: 0, title: "第一章" });
    expect(await reading()).toMatchObject({ order: 0 });
    // 停在最后一章的客户端打开书：别处正在重读，不改成读完
    expect(await (await report({ order: 3, title: "第三章", resume: true })).json()).toEqual({ ok: true, elsewhere: "第一章" });
    // 第一次报就是最后一章：连载中的书记到这一章，其他的算读完
    await app.deps.db.update(schema.books).set({ serialStatus: "ongoing" });
    await report({ order: 3, title: "第三章", resume: true, first: true });
    expect(await reading()).toMatchObject({ status: "reading", order: 3 });
    await app.deps.db.update(schema.books).set({ serialStatus: null });
    await report({ order: 0, title: "第一章" });
    await report({ order: 3, title: "第三章", resume: true, first: true });
    expect(await reading()).toMatchObject({ status: "finished", order: 3 });
    // 读完的书没有「上次读到」
    await admin(`/books/${ID}/reading`, "PUT", { status: "finished" });
    expect(await (await report({ order: 1, title: "第二章", resume: true })).json()).toEqual({ ok: true });
  });

  it("在读的书在简介前写「上次读到」，只给有进度权限的令牌；详情页把阅读位置设到那一章", async () => {
    const readAt = new Date(2026, 11, 24, 23, 30);
    const get = async (path: string) => (await app.fetchApi(`/api/source${path}`, { headers: JSON.parse(source.header) })).json() as Promise<Record<string, any>>;
    const run = (rule: string, data: Record<string, any>, book: Record<string, unknown> = {}) => {
      const js = rule.split("@js:")[1]!;
      expect(js).not.toMatch(/=>|\blet\b|\bconst\b|`/);
      const java = { getString: (r: string) => String(data[r.slice(2)] ?? "") };
      return new Function("result", "java", "book", "cache", `return eval(${JSON.stringify(js)})`)(data.intro, java, book, { get: () => null, put: () => {} }) as string;
    };
    const info = async (book: Record<string, unknown> = {}) => run(source.ruleBookInfo.intro, await get(`/books/${ID}`), book);
    expect(await info()).toBe("共 5 章");
    await report({ order: 2, title: "第一章" });
    await app.deps.db.update(schema.readingProgress).set({ readAt });
    expect(await info()).toBe("上次读到：第一章 · 12 月 24 日\n共 5 章");
    for (const path of ["/search?q=长路", "/explore?sort=最新"]) {
      expect(run(source.ruleSearch.intro, (await get(path)).books[0])).toBe("上次读到：第一章 · 12 月 24 日\n共 5 章");
    }
    // 目录：卷一、第一章、第二章、卷二、第一章
    const position = async (book: Record<string, unknown>) => (await info(book), book);
    const moved = { durChapterIndex: 4, durChapterPos: 0, durChapterTitle: "第一章" };
    expect(await position({ durChapterIndex: 0, durChapterPos: 0, durChapterTime: Date.now() })).toMatchObject(moved);
    expect(await position({ durChapterIndex: 1, durChapterPos: 7, durChapterTime: readAt.getTime() - 1 })).toMatchObject(moved);
    // 本机读得更晚，或本机就在这一章：不动
    for (const book of [{ durChapterIndex: 1, durChapterPos: 7, durChapterTime: readAt.getTime() + 1 }, { durChapterIndex: 4, durChapterPos: 7, durChapterTime: 0 }]) {
      expect(await position({ ...book })).toEqual(book);
    }
    // 简介是 HTML 时写在里面
    await app.deps.db.update(schema.books).set({ intro: "一段", scrapeUrl: "https://example.org/b" });
    expect(await info()).toMatch(/^<usehtml>上次读到：第一章 · 12 月 24 日<br>一段<br>/);
    await app.deps.db.update(schema.readingProgress).set({ title: "A&lt;b>" });
    expect(await info()).toMatch(/^<usehtml>上次读到：A&amp;lt;b＞ · /);
    // 只读的令牌看不到
    await app.deps.db.update(schema.accessTokens).set({ scopes: [] });
    expect(await get(`/books/${ID}`)).not.toHaveProperty("readAt");
    expect((await get("/search?q=长路")).books[0]).not.toHaveProperty("readTitle");
    await app.deps.db.update(schema.accessTokens).set({ scopes: ["progress"] });
    await admin(`/books/${ID}/reading`, "PUT", { status: "finished" });
    expect(await get(`/books/${ID}`)).not.toHaveProperty("readAt");
  });

  it("阅读：详情页刷新、打开、换章连起来，不丢别处的进度", async () => {
    const book = { durChapterIndex: 0, durChapterPos: 0, durChapterTime: 0, durChapterTitle: "" };
    const saved = new Map<string, unknown>();
    const cache = { get: (key: string) => saved.get(key) ?? null, put: (key: string, value: unknown) => void saved.set(key, value) };
    const toasts: string[] = [];
    const get = async (path: string) => (await app.fetchApi(`/api/source/books/${ID}${path}`, { headers: JSON.parse(source.header) })).json() as Promise<Record<string, any>>;
    const refresh = async () => {
      const data = await get("");
      const java = { getString: (r: string) => String(data[r.slice(2)] ?? "") };
      new Function("result", "java", "book", "cache", `return eval(${JSON.stringify(source.ruleBookInfo.intro.split("@js:")[1])})`)(data.intro, java, book, cache);
    };
    /** 打开书或翻到目录里的第 index 项。脚本里的请求是同步的，这里先算出请求，得到回应后再执行一遍。 */
    const open = async (index = book.durChapterIndex) => {
      const chapter = { ...(await get("/toc")).chapters[index], index };
      const run = (post: (...args: [string, string]) => { body: () => string }, c = cache, notes: string[] = toasts) =>
        new Function("event", "chapter", "java", "cache", `return eval(${JSON.stringify(source.ruleContent.callBackJs)})`)("saveRead", chapter, { post, log: () => {}, longToast: (t: string) => notes.push(t) }, c);
      let body = "";
      run((_, b) => ((body = b), { body: () => "{}" }), { get: cache.get, put: () => {} }, []);
      const reply = await (await report(JSON.parse(body))).text();
      run(() => ({ body: () => reply }));
      Object.assign(book, { durChapterIndex: index, durChapterTime: Date.now() + 1000 });
    };
    // 目录：0 卷一、1 第一章、2 第二章、3 卷二、4 第一章、5 第三章、6 完本感言
    await open(1);
    expect(await reading()).toMatchObject({ order: 0 });
    await report({ order: 1, title: "第二章" });
    await open();
    expect(await reading()).toMatchObject({ order: 1 });
    expect(toasts).toEqual(["上次读到「第二章」"]);
    // 看到提示后去详情页刷新：打开过书，本机的时间更晚，照样跳过去
    await refresh();
    expect(book).toMatchObject({ durChapterIndex: 2, durChapterTitle: "第二章" });
    // 还没打开，别处又往前读了：打开后不覆盖
    await report({ order: 2, title: "第一章" });
    await open();
    expect(await reading()).toMatchObject({ order: 2 });
    // 换章后照常记录
    await open(1);
    expect(await reading()).toMatchObject({ order: 0 });
  });

  it("迁移还没执行时，书库与书详情照常打开", async () => {
    await app.deps.db.run(sql`drop table reading_progress`);
    expect((await admin("/books")).status).toBe(200);
    expect(await reading()).toBeNull();
  });

  it("阅读的回调：只在保存进度时上报，卷条目算到这一卷第一章，网络出错不影响阅读", async () => {
    expect(source.eventListener).toBe(true);
    const js = source.ruleContent.callBackJs;
    // 阅读用 Rhino 执行规则：不能用箭头函数、let/const 与模板字符串
    expect(js).not.toMatch(/=>|\blet\b|\bconst\b|`/);
    const posts: [string, string, Record<string, string>][] = [];
    const saved = new Map<string, string>();
    const cache = { get: (key: string) => saved.get(key) ?? null, put: (key: string, value: string) => void saved.set(key, value) };
    const toasts: string[] = [];
    let reply = "{}";
    const record = (...args: [string, string, Record<string, string>]) => (posts.push(args), { body: () => reply });
    const run = (event: string, chapter: { url: string; title: string }, post: (...args: [string, string, Record<string, string>]) => unknown = record) =>
      new Function("event", "chapter", "java", "cache", `return eval(${JSON.stringify(js)})`)(event, chapter, { post, log: () => {}, longToast: (text: string) => toasts.push(text) }, cache);
    const at = (path: string, title: string) => ({ url: `/api/source/books/${ID}/${path}`, title });
    expect(run("clickBookName", at("chapters/1", "第二章"))).toBe(false);
    expect(run("endRead", at("chapters/1", "第二章"))).toBe(false);
    expect(posts).toEqual([]);
    expect(run("saveRead", at("chapters/1", "第二章"))).toBe(false);
    run("saveRead", at("volumes/2", "卷二"));
    expect(run("saveRead", at("chapters/1", "第二章"), () => { throw new Error("offline"); })).toBe(false);
    expect(posts.map(([url]) => url)).toEqual(Array(2).fill(`${ORIGIN}/api/source/books/${ID}/progress`));
    const seen: Reading[] = [];
    for (const [url, body, headers] of posts) {
      expect((await app.fetchApi(url, { method: "POST", body, headers })).status).toBe(200);
      seen.push(await reading());
    }
    expect(seen).toMatchObject([{ order: 1, title: "第二章" }, { order: 2, title: "第一章" }]);
    // 第一次报、以及还停在上次报的那一章时带 resume；没报成功的不算上次。
    reply = JSON.stringify({ ok: true, elsewhere: "第三章" });
    run("saveRead", at("volumes/2", "卷二"));
    run("saveRead", at("volumes/2", "卷二"));
    run("saveRead", at("chapters/3", "第三章"));
    // 同样的提示十分钟后再弹
    expect(toasts).toHaveLength(1);
    const told = `novarium:${ID}:told`;
    saved.set(told, saved.get(told)!.replace(/^\d+/, String(Date.now() - 11 * 60_000)));
    run("saveRead", at("chapters/3", "第三章"));
    expect(posts.map(([, body]) => (JSON.parse(body) as { resume: boolean }).resume)).toEqual([true, false, true, true, false, true]);
    expect(posts.map(([, body]) => (JSON.parse(body) as { first: boolean }).first)).toEqual([true, false, false, false, false, false]);
    expect(toasts).toEqual(["上次读到「第三章」", "上次读到「第三章」"]);
  });

  it("阅读的自定义按钮：带页首位置打开本章的编辑页；没有打开章节时只提示，不上报", async () => {
    const click = (chapter: { url: string; title: string } | null, pos = 0, style?: string) => {
      const opened: string[] = [], toasts: string[] = [];
      const result = new Function("event", "chapter", "book", "java", "source", "cache", `return eval(${JSON.stringify(source.ruleContent.callBackJs)})`)(
        "clickCustomButton", chapter, { durChapterPos: pos },
        { startBrowser: (url: string) => opened.push(url), toast: (t: string) => toasts.push(t), post: () => { throw new Error("不应上报"); } },
        { getLoginInfoMap: () => { if (!style) throw new Error("没有登录信息"); return { get: () => style }; } }, null,
      );
      expect(result).toBe(true);
      return { opened, toasts };
    };
    const chapter = { url: `${ORIGIN}/api/source/books/${ID}/chapters/1`, title: "第二章 & 三" };
    const { opened, toasts } = click(chapter, 1251);
    expect([opened.length, toasts]).toEqual([1, []]);
    const url = new URL(opened[0]!);
    expect(url.origin + url.pathname).toBe(chapter.url);
    expect(url.searchParams.get("at")).toBe("c1251-第二章 & 三");
    expect(new URL(click(chapter, 7, NOTE_STYLE_TEXT).opened[0]!).searchParams.get("at")).toBe("ct7-第二章 & 三");
    expect(new URL(click({ url: `/api/source/books/${ID}/volumes/2`, title: "卷二" }).opened[0]!).pathname).toBe(`/api/source/books/${ID}/volumes/2`);
    for (const none of [null, { url: "https://other.example/1", title: "" }]) expect(click(none)).toEqual({ opened: [], toasts: ["打开一章后再点，可以修改这一章"] });
  });

  it("轻悦时光：每次翻页报一次位置；不写 Cookie；报不成时照常上报进度", async () => {
    const [json] = (await (await app.fetchApi(`${importUrl}/qysg.json`)).json()) as { html: string }[];
    const html = await (await app.fetchApi(json!.html)).text();
    const spots: string[] = [];
    let posts = 0, broken = false;
    const window: Record<string, any> = {
      addEventListener: () => {},
      flutter_inappwebview: {
        callHandler: async (name: string, ...args: string[]) => {
          // App 会用自己存的 Cookie 盖掉网页的会话（ADR 0016）。
          expect(name).not.toMatch(/^cookie\./);
          if (name !== "http") return null;
          if (!args[1]!.endsWith("/spot")) return posts++, { statusCode: 200, data: "{}" };
          if (broken) return new Promise(() => {});
          expect(args[1]).toBe(`${ORIGIN}/api/source/books/${ID}/spot`);
          spots.push(JSON.parse(args[2]!).at);
        },
      },
    };
    new Function("window", /<script>([\s\S]*)<\/script>/.exec(html)![1]!)(window);
    const turn = (index: number, title: string, pos: number, origin = ORIGIN) =>
      window.callbackjs("saveRead", JSON.stringify({ bookUrl: `${origin}/api/source/books/${ID}`, durChapterIndex: index, durChapterTitle: title, durChapterPos: pos }));
    await turn(1, "第一章", 0.1);
    await turn(1, "第一章", 0.2);
    // 拖动进度条跳过几页后，一页还按最小的一步算；停在原页（退出时再触发）不改。
    await turn(1, "第一章", 0.6);
    await turn(1, "第一章", 0.6);
    await turn(2, "第二章", 0.5);
    expect(spots).toEqual(["r0.100000_0.000000-第一章", "r0.200000_0.100000-第一章", "r0.600000_0.100000-第一章", "r0.600000_0.100000-第一章", "r0.500000_0.000000-第二章"]);
    expect(posts).toBe(2);
    await turn(1, "第一章", 0.5, "https://other.example");
    expect(spots).toHaveLength(5);
    broken = true;
    expect(await turn(4, "第一章", 0.5)).toBe(false);
    expect(posts).toBe(3);
  });

  it("轻悦时光的回调：序号含卷条目，同一章只报一次，失败后再报", async () => {
    const [json] = (await (await app.fetchApi(`${importUrl}/qysg.json`)).json()) as { eventListener: boolean; html: string }[];
    expect(json!.eventListener).toBe(true);
    const html = await (await app.fetchApi(json!.html)).text();
    let online = true;
    let posts = 0;
    const firsts: boolean[] = [];
    const saved: Record<string, string> = {};
    const toasts: string[] = [];
    const window: Record<string, any> = {
      addEventListener: () => {},
      flutter_inappwebview: {
        callHandler: async (name: string, method: string, url: string, body: string, headers: string) => {
          if (name === "cache.get") return saved[method] ?? null;
          if (name === "cache.set") return void (saved[method] = url);
          if (name === "showLongToast") return void toasts.push(method);
          if (name !== "http" || url.endsWith("/spot")) return null;
          posts++;
          if (!online) throw new Error("offline");
          firsts.push(JSON.parse(body).first);
          const res = await app.fetchApi(url, { method: method.toUpperCase(), body, headers: JSON.parse(headers) });
          return { statusCode: res.status, data: await res.text() };
        },
      },
    };
    new Function("window", /<script>([\s\S]*)<\/script>/.exec(html)![1]!)(window);
    const turn = (event: string, durChapterIndex: number, durChapterTitle: string, id = ID) =>
      window.callbackjs(event, JSON.stringify({ bookUrl: `${ORIGIN}/api/source/books/${id}`, durChapterIndex, durChapterTitle }));
    expect(await turn("clickBookName", 4, "第一章")).toBe(false);
    expect(posts).toBe(0);
    // 目录第 4 项是卷二的第一章，order 是 2
    await turn("saveRead", 4, "第一章");
    await turn("saveRead", 4, "第一章");
    expect(posts).toBe(1);
    expect(await reading()).toMatchObject({ order: 2, title: "第一章" });
    await turn("saveRead", 3, "卷二");
    expect(await reading()).toMatchObject({ order: 2, title: "第一章" });
    online = false;
    await turn("saveRead", 2, "第二章");
    online = true;
    await turn("saveRead", 2, "第二章");
    expect(await reading()).toMatchObject({ order: 1, title: "第二章" });
    // 重新打开 App：还停在第二章，别处已经读到第三章。不覆盖，提示一次；换章后照常记录。
    new Function("window", /<script>([\s\S]*)<\/script>/.exec(html)![1]!)(window);
    await app.deps.db.update(schema.readingProgress).set({ ord: 2, title: "第一章" });
    await turn("saveRead", 2, "第二章");
    expect(await reading()).toMatchObject({ order: 2 });
    expect(toasts).toEqual(["上次读到「第一章」"]);
    await turn("saveRead", 1, "第一章");
    expect(await reading()).toMatchObject({ order: 0 });
    expect(toasts).toHaveLength(1);
    expect(firsts.indexOf(false)).toBe(1);
    expect(firsts.lastIndexOf(true)).toBe(0);
    const before = posts;
    await window.callbackjs("saveRead", JSON.stringify({ bookUrl: "https://other.example/api/source/books/1", durChapterIndex: 1 }));
    expect(posts).toBe(before);
  });
});
