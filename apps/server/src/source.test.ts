import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { zip } from "../../../packages/core/src/test-helpers";
import { MAX_IMAGE_BYTES } from "./epub-image";
import * as schema from "./db/schema";
import { originalKey } from "./storage/keys";
import { addBook, createTestApp, ORIGIN, ownerCookieHeader } from "./test-app";

// 书源契约测试：按 Legado 的方式使用导出的书源 JSON——
// 每个请求都带上 `header` 中的请求头，相对链接按当前请求地址补全，规则是 `$.x` / `$.x[*]` 形式的 JsonPath，
// 正文规则可以带 `@js:`（用 eval 执行，`source.getLoginInfoMap()` 返回登录界面的选项）。

type BookSource = {
  bookSourceUrl: string;
  header: string;
  searchUrl: string;
  enabledExplore: boolean;
  exploreUrl: string;
  ruleSearch: Record<string, string>;
  ruleExplore: Record<string, string>;
  ruleBookInfo: Record<string, string>;
  ruleToc: Record<string, string>;
  ruleContent: Record<string, string>;
  loginUi: string;
};

function jsonPath(data: unknown, rule: string): any {
  const match = /^\$\.(\w+)(\[\*\])?$/.exec(rule);
  if (!match) throw new Error(`unsupported rule ${rule}`);
  return (data as Record<string, unknown>)[match[1]!];
}

function runRule(rule: string, data: unknown, loginInfo: Record<string, string> = {}, book: Record<string, unknown> = {}): string {
  const [path, js] = rule.split(/\s*@js:/);
  const result = jsonPath(data, path!);
  if (js === undefined) return result;
  const source = { getLoginInfoMap: () => new Map(Object.entries(loginInfo)) };
  const java = { getString: (r: string) => String(jsonPath(data, r) ?? "") };
  return new Function("source", "result", "java", "book", `return eval(${JSON.stringify(js)})`)(source, result, java, book);
}

/** 一个只懂 JSON 书源的极简 Legado。 */
function legadoClient(source: BookSource, fetchApi: (url: string, init?: RequestInit) => Promise<Response>, loginInfo: Record<string, string> = {}) {
  const headers = JSON.parse(source.header) as Record<string, string>;
  const requested: { url: string; authorization: string | undefined }[] = [];
  async function get(url: string) {
    requested.push({ url, authorization: headers.Authorization });
    const res = await fetchApi(url, { headers });
    expect(res.status, url).toBe(200);
    return { url, body: await res.json() };
  }
  return {
    requested,
    async search(key: string, page = 1) {
      const url = new URL(
        source.searchUrl.replace("{{key}}", encodeURIComponent(key)).replace("{{page}}", String(page)),
        source.bookSourceUrl,
      ).toString();
      const res = await get(url);
      return (jsonPath(res.body, source.ruleSearch.bookList!) as unknown[]).map((item) => ({
        name: jsonPath(item, source.ruleSearch.name!),
        author: jsonPath(item, source.ruleSearch.author!),
        lastChapter: jsonPath(item, source.ruleSearch.lastChapter!),
        intro: runRule(source.ruleSearch.intro!, item),
        bookUrl: new URL(jsonPath(item, source.ruleSearch.bookUrl!), url).toString(),
      }));
    },
    /** 发现页入口：执行 exploreUrl 里的 JS，java.ajax 返回 response（默认向服务端取）。空结果表示没有入口。 */
    async exploreEntries(response?: string) {
      expect(source.enabledExplore).toBe(true);
      const js = source.exploreUrl.replace(/^@js:/, "");
      const target = /java\.ajax\("([^"]+)"\)/.exec(js)![1]!;
      const text = response ?? JSON.stringify((await get(target)).body);
      const result = new Function("java", `return eval(${JSON.stringify(js)})`)({ ajax: () => text }) as string;
      return JSON.parse(result || "[]") as { title: string; url: string; type?: string; chars?: string[] }[];
    },
    /** 打开一个入口：执行地址里的 {{…}}。infoMap 是下拉框选中的值，原版阅读没有这个变量。 */
    async explore(entryUrl: string, page = 1, infoMap?: Record<string, string> | null) {
      const filled = entryUrl.replace(/\{\{(.*?)\}\}/g, (_, js: string) => String(new Function("page", "infoMap", `return ${js}`)(page, infoMap)));
      const url = new URL(filled, source.bookSourceUrl).toString();
      const res = await get(url);
      return (jsonPath(res.body, source.ruleExplore.bookList!) as unknown[]).map((item) => ({
        name: jsonPath(item, source.ruleExplore.name!) as string,
        kind: jsonPath(item, source.ruleExplore.kind!) as string,
        bookUrl: new URL(jsonPath(item, source.ruleExplore.bookUrl!), url).toString(),
      }));
    },
    /** book：客户端里的这本书，规则可以改它的阅读位置。 */
    async bookInfo(bookUrl: string, book: Record<string, unknown> = {}) {
      const res = await get(bookUrl);
      return {
        name: jsonPath(res.body, source.ruleBookInfo.name!),
        intro: runRule(source.ruleBookInfo.intro!, res.body, {}, book),
        kind: jsonPath(res.body, source.ruleBookInfo.kind!) as string,
        wordCount: jsonPath(res.body, source.ruleBookInfo.wordCount!) as string,
        tocUrl: new URL(jsonPath(res.body, source.ruleBookInfo.tocUrl!), bookUrl).toString(),
      };
    },
    async toc(tocUrl: string) {
      const res = await get(tocUrl);
      return (jsonPath(res.body, source.ruleToc.chapterList!) as unknown[]).map((item) => ({
        name: jsonPath(item, source.ruleToc.chapterName!),
        url: new URL(jsonPath(item, source.ruleToc.chapterUrl!), tocUrl).toString(),
        isVolume: jsonPath(item, source.ruleToc.isVolume!) === true,
      }));
    },
    async content(chapterUrl: string) {
      const res = await get(chapterUrl);
      return runRule(source.ruleContent.content!, res.body, loginInfo);
    },
  };
}

describe("书源", () => {
  let app: ReturnType<typeof createTestApp>;
  let ownerCookie: string;

  async function createToken(name: string) {
    const res = await app.fetchApi("/api/admin/tokens", {
      method: "POST",
      headers: { cookie: ownerCookie, "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ name }),
    });
    expect(res.status).toBe(201);
    return (await res.json()) as { token: { id: string }; bookSource: BookSource; importUrl: string };
  }

  beforeEach(async () => {
    app = createTestApp();
    ownerCookie = await ownerCookieHeader();
    await addBook(app.deps, "11111111-1111-4111-8111-111111111111", "归藏试读", "无名氏", [
      ["第一章 开端", "第一章 开端\n正文一。\n"],
      ["第二章 归来", "第二章 归来\n正文二，含中文与 emoji 🌙。\n"],
    ]);
    await addBook(app.deps, "22222222-2222-4222-8222-222222222222", "100%_纯净", "张三", [["序", "序\n内容\n"]]);
  });

  it("按 Legado 的方式完成搜索、详情、目录与正文，每个请求都带访问令牌", async () => {
    const { bookSource } = await createToken("我的手机");
    expect(bookSource.bookSourceUrl).toBe(ORIGIN);
    expect(JSON.stringify(bookSource)).not.toMatch(/[?&]token=/);
    const client = legadoClient(bookSource, app.fetchApi);

    const results = await client.search("归藏");
    expect(results).toEqual([
      {
        name: "归藏试读",
        author: "无名氏",
        lastChapter: "第二章 归来",
        intro: "共 2 章",
        bookUrl: `${ORIGIN}/api/source/books/11111111-1111-4111-8111-111111111111`,
      },
    ]);
    const info = await client.bookInfo(results[0]!.bookUrl);
    expect(info.name).toBe("归藏试读");
    const toc = await client.toc(info.tocUrl);
    expect(toc.map((ch) => ch.name)).toEqual(["第一章 开端", "第二章 归来"]);
    expect(toc.some((ch) => ch.isVolume)).toBe(false);
    expect(await client.content(toc[1]!.url)).toBe("第二章 归来\n正文二，含中文与 emoji 🌙。\n");

    expect(client.requested).toHaveLength(4);
    for (const req of client.requested) {
      expect(req.url.startsWith(ORIGIN)).toBe(true);
      expect(req.url).not.toContain("nvr_");
    }
  });

  it("刮削过的书，简介末尾附 DaoSearch 署名链接；没有刮削过的书不变", async () => {
    const client = legadoClient((await createToken("我的手机")).bookSource, app.fetchApi);
    const [book] = await client.search("归藏");
    expect((await client.bookInfo(book!.bookUrl)).intro).toBe("共 2 章");

    const url = "https://daosearch.io/qidian/book/1/x";
    await app.deps.db
      .update(schema.books)
      .set({ intro: "所有者写的简介\n<b>甲&乙</b>", scrapeSource: "daosearch", scrapeRef: "qidian/1", scrapeUrl: url, scrapedAt: new Date() })
      .where(eq(schema.books.id, "11111111-1111-4111-8111-111111111111"));
    expect((await client.bookInfo(book!.bookUrl)).intro).toBe(
      `<usehtml>所有者写的简介<br>＜b＞甲&amp;乙＜/b＞<br><br><small><font color="#8C8C8C">资料来源：DaoSearch <a href="${url}">${url}</a></font></small></usehtml>`,
    );
    // 搜索、发现列表保留纯文字。
    expect((await client.search("归藏"))[0]!.intro).toBe(`所有者写的简介\n<b>甲&乙</b>\n\n资料来源：DaoSearch ${url}`);
    // 网址里的引号写成 %22，不会提前结束 href。
    const odd = 'https://daosearch.io/x?a=1&b="2"';
    await app.deps.db.update(schema.books).set({ scrapeUrl: odd }).where(eq(schema.books.id, "11111111-1111-4111-8111-111111111111"));
    expect((await client.bookInfo(book!.bookUrl)).intro).toContain('<a href="https://daosearch.io/x?a=1&amp;b=%222%22">https://daosearch.io/x?a=1&amp;b="2"</a>');
    const [other] = await client.search("纯净");
    expect((await client.bookInfo(other!.bookUrl)).intro).toBe("共 1 章");
  });

  it("描述字段：分类为「分类,子分类,标签」，提供源站字数，搜索匹配别名；没有刮削过的书不变", async () => {
    const client = legadoClient((await createToken("我的手机")).bookSource, app.fetchApi);
    const id = "11111111-1111-4111-8111-111111111111";
    await app.deps.db.insert(schema.bookTags).values({ bookId: id, tag: "悬疑" });
    const [book] = await client.search("归藏");
    expect(await client.bookInfo(book!.bookUrl)).toMatchObject({ kind: "悬疑", wordCount: "" });
    expect(await client.search("别名")).toEqual([]);

    await app.deps.db
      .update(schema.books)
      .set({ genre: "玄幻", subgenre: "异世大陆", sourceWordCount: 4467719, aliases: ["旧的别名", 'LOTM"'] })
      .where(eq(schema.books.id, id));
    expect(await client.bookInfo(book!.bookUrl)).toMatchObject({ kind: "玄幻,异世大陆,悬疑", wordCount: "446.8万字" });
    expect((await client.search("别名")).map((b) => b.name)).toEqual(["归藏试读"]);
    expect((await client.search("lotm")).map((b) => b.name)).toEqual(["归藏试读"]);
    // 别名以 JSON 存储；不匹配 JSON 的引号与逗号。
    expect(await client.search('","')).toEqual([]);
  });

  describe("发现页", () => {
    const tag = (bookId: string, ...tags: string[]) =>
      app.deps.db.insert(schema.bookTags).values(tags.map((t) => ({ bookId, tag: t })));

    const A = "11111111-1111-4111-8111-111111111111";
    const B = "22222222-2222-4222-8222-222222222222";
    const C = "33333333-3333-4333-8333-333333333333";
    const set = (id: string, values: Partial<typeof schema.books.$inferInsert>) => app.deps.db.update(schema.books).set(values).where(eq(schema.books.id, id));

    /** 三本书：归藏试读（最早）、100%_纯净、长路（最新）。 */
    async function library() {
      await addBook(app.deps, C, "长路", "旅人", [["第一章", "正文\n"]]);
      await set(A, { genre: "都市", serialStatus: "completed", sourceWordCount: 2_500_000, createdAt: new Date(1) });
      await set(B, { genre: "玄幻", serialStatus: "completed", sourceWordCount: 900_000, createdAt: new Date(2) });
      await set(C, { genre: "都市", serialStatus: "completed", sourceWordCount: 1_000_000, createdAt: new Date(3) });
      await tag(A, "短篇", "试读 & 样章");
      await tag(B, "短篇");
      await tag(C, "公路");
      const client = legadoClient((await createToken("平板")).bookSource, app.fetchApi);
      const entries = await client.exploreEntries();
      const open = async (title: string, page = 1, infoMap?: Record<string, string> | null) =>
        (await client.explore(entries.find((e) => e.title === title && e.url)!.url, page, infoMap)).map((b) => b.name);
      return { client, entries, open };
    }

    it("入口是快捷入口、筛选下拉框与常用标签；固定选项没有书时是空列表", async () => {
      const { client, entries, open } = await library();
      expect(entries.map((e) => [e.title, e.chars])).toEqual([
        ["最近导入", undefined],
        ["字数最多", undefined],
        ["随便看看", undefined],
        ["阅读", ["全部", "未读", "在读", "读完"]],
        ["分组", ["全部", "未分组"]],
        ["分类", ["全部", "都市", "玄幻"]],
        ["标签", ["全部", "短篇", "公路", "试读 & 样章"]],
        ["字数", ["全部", "100 万以下", "100–200 万", "200 万以上"]],
        ["连载状态", ["全部", "连载", "完结"]],
        ["排序", ["最新", "字数", "书名"]],
        ["查看筛选结果", undefined],
        ["短篇", undefined],
      ]);
      expect(client.requested[0]!.authorization).toMatch(/^Bearer nvr_/);
      expect(await open("最近导入")).toEqual(["长路", "100%_纯净", "归藏试读"]);
      expect(await open("字数最多")).toEqual(["归藏试读", "长路", "100%_纯净"]);
      expect((await open("随便看看")).sort()).toEqual(["100%_纯净", "归藏试读", "长路"]);
      expect(await open("随便看看", 2)).toEqual([]);
      expect(await open("短篇")).toEqual(["100%_纯净", "归藏试读"]);

      const filter = async (infoMap: Record<string, string>) => (await client.explore(entries.find((e) => e.title === "查看筛选结果")!.url, 1, infoMap)).map((b) => b.name);
      expect(await filter({ 连载状态: "连载" })).toEqual([]);
      await set(C, { serialStatus: "ongoing" });
      expect(await filter({ 连载状态: "连载" })).toEqual(["长路"]);
      expect(await filter({ 连载状态: "完结" })).toEqual(["100%_纯净", "归藏试读"]);
      await set(B, { sourceWordCount: null });
      expect(await filter({ 字数: "100 万以下" })).toEqual([]);
    });

    it("筛选条件同时满足；书库里没有的值被忽略；没有 infoMap 的客户端列出全部", async () => {
      const { open } = await library();
      const filter = (infoMap?: Record<string, string> | null, page = 1) => open("查看筛选结果", page, infoMap);
      expect(await filter({ 分类: "都市", 标签: "全部", 字数: "全部", 排序: "最新" })).toEqual(["长路", "归藏试读"]);
      expect(await filter({ 分类: "都市", 标签: "试读 & 样章" })).toEqual(["归藏试读"]);
      expect(await filter({ 分类: "都市", 字数: "100–200 万" })).toEqual(["长路"]);
      expect(await filter({ 分类: "玄幻", 标签: "公路" })).toEqual([]);
      expect(await filter({ 排序: "书名" })).toEqual(["100%_纯净", "归藏试读", "长路"]);
      expect(await filter({ 分类: "都市", 标签: "已删除的标签" })).toEqual(["长路", "归藏试读"]);
      expect(await filter()).toHaveLength(3);
      expect(await filter(null)).toHaveLength(3);
    });

    it("按阅读状态筛选：能与其他条件组合；三种状态总是列出，没有书就是空列表", async () => {
      const { client, entries } = await library();
      const chars = ["全部", "未读", "在读", "读完"];
      expect(entries.find((e) => e.chars)).toMatchObject({ title: "阅读", chars });
      await app.deps.db.insert(schema.readingProgress).values({ bookId: A, status: "reading", ord: 0, title: "第一章 开端", readAt: new Date() });
      const updated = await client.exploreEntries();
      expect(updated.find((e) => e.chars)).toMatchObject({ title: "阅读", chars });
      const filter = async (infoMap: Record<string, string>) => (await client.explore(updated.find((e) => e.title === "查看筛选结果")!.url, 1, infoMap)).map((b) => b.name);
      expect(await filter({ 阅读: "在读" })).toEqual(["归藏试读"]);
      expect(await filter({ 阅读: "未读" })).toEqual(["长路", "100%_纯净"]);
      expect(await filter({ 阅读: "未读", 分类: "都市" })).toEqual(["长路"]);
      expect(await filter({ 阅读: "未读", 排序: "书名" })).toEqual(["100%_纯净", "长路"]);
      expect(await filter({ 阅读: "读完" })).toEqual([]);
      await app.deps.db.update(schema.readingProgress).set({ status: "finished" });
      expect(await filter({ 阅读: "读完" })).toEqual(["归藏试读"]);
    });

    it("按分组筛选：按所有者的顺序列出，能与其他条件组合；分组删除后存着的值按不筛选处理", async () => {
      const { client } = await library();
      await app.deps.db.insert(schema.libraryGroups).values([{ id: "g2", name: "搁置, 以后", ord: 1 }, { id: "g1", name: "准备看", ord: 0 }, { id: "g3", name: "空的", ord: 2 }]);
      await app.deps.db.insert(schema.bookGroups).values([{ bookId: A, groupId: "g1" }, { bookId: B, groupId: "g2" }]);
      const entries = await client.exploreEntries();
      expect(entries.find((e) => e.title === "分组")!.chars).toEqual(["全部", "准备看", "搁置, 以后", "空的", "未分组"]);
      const filter = async (infoMap: Record<string, string>) => (await client.explore(entries.find((e) => e.title === "查看筛选结果")!.url, 1, infoMap)).map((b) => b.name);
      expect(await filter({ 分组: "准备看" })).toEqual(["归藏试读"]);
      expect(await filter({ 分组: "搁置, 以后" })).toEqual(["100%_纯净"]);
      expect(await filter({ 分组: "未分组" })).toEqual(["长路"]);
      expect(await filter({ 分组: "空的" })).toEqual([]);
      expect(await filter({ 分组: "准备看", 分类: "玄幻" })).toEqual([]);
      expect(await filter({ 分组: "准备看", 分类: "都市" })).toEqual(["归藏试读"]);
      await app.deps.db.delete(schema.bookGroups).where(eq(schema.bookGroups.groupId, "g1"));
      await app.deps.db.delete(schema.libraryGroups).where(eq(schema.libraryGroups.id, "g1"));
      expect(await filter({ 分组: "准备看" })).toHaveLength(3);
      expect(await filter({ 分组: "未分组" })).toEqual(["长路", "归藏试读"]);
    });

    it("取入口失败时没有入口，不把报错当成入口；空书库也列出全部下拉框；旧书源的标签地址照样可用", async () => {
      const { client } = await library();
      expect(await client.exploreEntries("java.net.ConnectException: failed")).toEqual([]);
      expect(await client.exploreEntries('{"error":"unauthorized"}')).toEqual([]);
      expect((await client.explore(`/api/source/explore?tag=${encodeURIComponent("试读 & 样章")}&page={{page}}`)).map((b) => b.name)).toEqual(["归藏试读"]);
      expect(await client.explore("/api/source/explore?tag=&page={{page}}")).toHaveLength(3);
      expect(await client.explore("/api/source/explore?words=constructor&status=constructor&page={{page}}")).toHaveLength(3);

      app = createTestApp();
      const empty = legadoClient((await createToken("空")).bookSource, app.fetchApi);
      expect((await empty.exploreEntries()).map((e) => e.title)).toEqual(["最近导入", "字数最多", "随便看看", "阅读", "分组", "分类", "标签", "字数", "连载状态", "排序", "查看筛选结果"]);
    });

    it("搜索和发现每页 20 本，创建时间相同时按书 ID 排序", async () => {
      for (let i = 20; i >= 0; i--) {
        const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
        await addBook(app.deps, id, `长篇${i}`, "某人", [["第一章", "正文\n"]]);
        await tag(id, "长篇");
      }
      await app.deps.db.update(schema.books).set({ createdAt: new Date(0) });
      const client = legadoClient((await createToken("平板")).bookSource, app.fetchApi);
      const entry = (await client.exploreEntries()).find((e) => e.title === "长篇")!;
      const first = await client.explore(entry.url, 1);
      const second = await client.explore(entry.url, 2);
      expect(first).toHaveLength(20);
      expect(second).toHaveLength(1);
      expect(new Set([...first, ...second].map((b) => b.name)).size).toBe(21);
      expect(await client.explore(entry.url, 3)).toEqual([]);
      const byTitle = await Promise.all([1, 2].map((page) => client.explore(`${entry.url}&sort=${encodeURIComponent("书名")}`, page)));
      expect(byTitle.map((books) => books.length)).toEqual([20, 1]);
      expect(new Set(byTitle.flat().map((b) => b.name)).size).toBe(21);
      const results = [...await client.search("长篇", 1), ...await client.search("长篇", 2)];
      expect(results.map((book) => book.name)).toEqual(Array.from({ length: 21 }, (_, i) => `长篇${i}`));
    });
  });

  it("目录在每卷第一章前插入卷条目", async () => {
    await addBook(app.deps, "33333333-3333-4333-8333-333333333333", "分卷之书", "某人", [
      ["第一章 起", "第一章 起\n甲\n", "第一卷 春"],
      ["第二章 承", "第二章 承\n乙\n", "第一卷 春"],
      ["第一章 转", "第一章 转\n丙\n", "第二卷 秋"],
    ]);
    const client = legadoClient((await createToken("平板")).bookSource, app.fetchApi);
    const [book] = await client.search("分卷之书");
    const toc = await client.toc((await client.bookInfo(book!.bookUrl)).tocUrl);
    expect(toc.map((ch) => [ch.name, ch.isVolume])).toEqual([
      ["第一卷 春", true],
      ["第一章 起", false],
      ["第二章 承", false],
      ["第二卷 秋", true],
      ["第一章 转", false],
    ]);
    expect(await client.content(toc[4]!.url)).toBe("第一章 转\n丙\n");
    expect(new Set(toc.map((ch) => ch.url)).size).toBe(toc.length);
    expect(await client.content(toc[0]!.url)).toBe("");
  });

  it("按作者搜索，并把 % 与 _ 当作普通字符", async () => {
    const client = legadoClient((await createToken("平板")).bookSource, app.fetchApi);
    expect((await client.search("张三")).map((b) => b.name)).toEqual(["100%_纯净"]);
    expect((await client.search("%_")).map((b) => b.name)).toEqual(["100%_纯净"]);
    expect(await client.search("%")).toHaveLength(1);
    expect(await client.search("不存在")).toEqual([]);
    expect(await client.search("归藏", 2)).toEqual([]);
  });

  it("拒绝缺少、错误和已撤销的访问令牌", async () => {
    const { token, bookSource } = await createToken("旧手机");
    const headers = JSON.parse(bookSource.header) as Record<string, string>;
    const searchPath = "/api/source/search?q=%E5%BD%92";

    expect((await app.fetchApi(searchPath)).status).toBe(401);
    expect((await app.fetchApi(searchPath, { headers: { Authorization: "Bearer nvr_wrong" } })).status).toBe(401);
    expect((await app.fetchApi(searchPath, { headers })).status).toBe(200);

    const revoke = await app.fetchApi(`/api/admin/tokens/${token.id}/revoke`, {
      method: "POST",
      headers: { cookie: ownerCookie },
    });
    expect(revoke.status).toBe(200);
    expect((await app.fetchApi(searchPath, { headers })).status).toBe(401);
    expect((await app.fetchApi("/api/source/books/11111111-1111-4111-8111-111111111111/chapters/0", { headers })).status).toBe(401);
  });

  it("所有者列出访问令牌，列表不含明文与哈希", async () => {
    await createToken("我的手机");
    const { token } = await createToken("平板");
    await app.fetchApi(`/api/admin/tokens/${token.id}/revoke`, { method: "POST", headers: { cookie: ownerCookie } });
    const res = await app.fetchApi("/api/admin/tokens", { headers: { cookie: ownerCookie } });
    const body = (await res.json()) as { tokens: Record<string, unknown>[] };
    expect(body.tokens.map((t) => [t.name, t.revokedAt !== null])).toEqual([
      ["平板", true],
      ["我的手机", false],
    ]);
    expect(JSON.stringify(body)).not.toMatch(/nvr_|tokenHash/);
  });

  it("管理访问令牌需要所有者登录", async () => {
    expect((await app.fetchApi("/api/admin/tokens")).status).toBe(401);
    expect((await app.fetchApi("/api/admin/tokens", { method: "POST", body: "{}" })).status).toBe(401);
  });

  it("不存在的书与章节返回 404", async () => {
    const headers = JSON.parse((await createToken("手机")).bookSource.header) as Record<string, string>;
    const id = "11111111-1111-4111-8111-111111111111";
    expect((await app.fetchApi(`/api/source/books/${crypto.randomUUID()}`, { headers })).status).toBe(404);
    expect((await app.fetchApi(`/api/source/books/${id}/chapters/9`, { headers })).status).toBe(404);
    expect((await app.fetchApi(`/api/source/books/${id}/chapters/-1`, { headers })).status).toBe(404);
  });

  it("所有者可以再次查看书源；撤销后不能再查看", async () => {
    const created = await createToken("我的手机");
    const view = () => app.fetchApi(`/api/admin/tokens/${created.token.id}/book-source`, { headers: { cookie: ownerCookie } });
    const res = await view();
    expect(res.status).toBe(200);
    const again = (await res.json()) as { bookSource: BookSource; importUrl: string };
    expect(again.bookSource.header).toBe(created.bookSource.header);
    expect(again.importUrl).toBe(created.importUrl);

    await app.fetchApi(`/api/admin/tokens/${created.token.id}/revoke`, { method: "POST", headers: { cookie: ownerCookie } });
    expect((await view()).status).toBe(409);
  });

  it("删除访问令牌记录后，令牌立即失效并从列表消失", async () => {
    const { token, bookSource } = await createToken("我的手机");
    const headers = JSON.parse(bookSource.header) as Record<string, string>;
    const del = () => app.fetchApi(`/api/admin/tokens/${token.id}`, { method: "DELETE", headers: { cookie: ownerCookie } });
    expect((await del()).status).toBe(200);
    expect((await del()).status).toBe(404);
    expect((await app.fetchApi("/api/source/search?q=x", { headers })).status).toBe(401);
    const list = (await (await app.fetchApi("/api/admin/tokens", { headers: { cookie: ownerCookie } })).json()) as { tokens: unknown[] };
    expect(list.tokens).toEqual([]);
    expect((await app.fetchApi(`/api/admin/tokens/${token.id}`, { method: "DELETE" })).status).toBe(401);
  });

  it("轻悦时光通过原生桥搜索、发现、读分卷和正文，撤销后导入和阅读都失效", async () => {
    const id = crypto.randomUUID();
    const odd = `走'吧"了\\ & a&lt;b%25\n末`;
    const tag = "山&海</script>";
    await addBook(app.deps, id, "长路", "旅人", [
      ["第一章", `正文中的 <imgage>。\n到达<note>抵达</note>。他说<note>${odd}</note>\n<img src="图 1.png">`, "卷一"],
    ]);
    await app.deps.db.insert(schema.bookTags).values({ bookId: id, tag });
    await app.deps.db.update(schema.books).set({
      aliases: ["旧名"], genre: "旅行", sourceWordCount: 123456, intro: "一段简介", scrapeUrl: "https://example.org/book",
      coverKey: `books/${id}/covers/cover.jpg`,
    }).where(eq(schema.books.id, id));
    const { token, importUrl } = await createToken("轻悦测试");
    const url = `${importUrl}/qysg.json`;
    const manifest = await app.fetchApi(url);
    expect(manifest.headers.get("cache-control")).toBe("no-store");
    const proxied = await app.fetchApi(url, { headers: { "x-forwarded-proto": "https", "x-forwarded-host": "Books.Example:443" } });
    expect(await proxied.json()).toMatchObject([{ bookSourceUrl: "https://books.example/qysg" }]);
    const [source] = await manifest.json() as { html: string; enabledExplore: boolean }[];
    expect(source!.enabledExplore).toBe(true);
    expect(source).toMatchObject({ login: true });
    const page = await app.fetchApi(source!.html);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(page.headers.get("cache-control")).toBe("no-store");
    const html = await page.text();
    expect(html.match(/<\/script>/g)).toHaveLength(1);

    // 用真实书源脚本调用测试应用，模拟轻悦时光的原生 HTTP 桥。
    const requests: string[] = [];
    const panels: string[] = [];
    let loginInfo: string | null = null;
    let offline = false;
    const saved: Record<string, string> = {};
    const bridge = {
      async callHandler(handler: string, method: string, target: string, body: string, headers: string, redirects: boolean) {
        if (handler === "CookieJar") return;
        if (handler === "cache.get") return method === "LoginInfo" ? loginInfo : (saved[method] ?? null);
        if (handler === "startBrowserDpwithHtml") return void panels.push(target);
        requests.push(target);
        expect([handler, method, body, redirects]).toEqual(["http", "get", "", false]);
        expect(target).not.toContain("nvr_");
        if (offline) return { statusCode: 0, data: "" }; // 连不上时 App 的桥不抛错，状态码是 0
        const res = await app.fetchApi(target, { headers: JSON.parse(headers) });
        return { statusCode: res.status, data: await res.text() };
      },
    };
    const script = html.split("<script>")[1]!.split("</script>")[0]!;
    const client = new Function("window", script + "\nreturn window;")({ flutter_inappwebview: bridge });
    const [book] = JSON.parse(await client.search("旧名", 1));
    expect(book).toMatchObject({ name: "长路", author: "旅人", kind: `旅行,${tag}`, wordCount: "123456", latestChapterTitle: "第一章" });
    expect(JSON.parse(await client.search("旅人", 1))).toEqual([book]);
    expect(JSON.parse(await client.search("长路", 1))).toEqual([book]);
    expect(JSON.parse(await client.search("长路", 2))).toEqual([]);
    // 发现页：整行条目是分组；下拉框的值存在 App 的 cache 里
    type Find = { title: string; url: string; type: number; width: number; chars?: string[]; default?: string };
    const finds = async () => JSON.parse(await client.getfinds()) as Find[];
    const entries = await finds();
    const open = async (title: string) => JSON.parse(await client.find(entries.find((e) => e.title === title && e.url)!.url, 1)).map((b: { name: string }) => b.name);
    expect(entries.filter((e) => e.width === 3).map((e) => e.title)).toEqual(["书库", "筛选结果"]);
    expect(await open("最近导入")).toHaveLength(3);
    await app.deps.db.insert(schema.bookTags).values([{ bookId: "11111111-1111-4111-8111-111111111111", tag }, { bookId: "11111111-1111-4111-8111-111111111111", tag: "短篇" }]);
    expect((await finds()).slice(4, 6)).toMatchObject([{ title: "常用标签", url: "", width: 3 }, { title: tag, type: 0 }]);
    saved["标签"] = "短篇";
    saved["排序"] = "书名";
    expect((await finds()).filter((e) => e.type === 2).map((e) => [e.title, e.default])).toEqual([
      ["阅读", "全部"], ["分组", "全部"], ["分类", "全部"], ["标签", "短篇"], ["字数", "全部"], ["连载状态", "全部"], ["排序", "书名"],
    ]);
    expect(await open("筛选结果")).toEqual(["归藏试读"]);
    saved["标签"] = "没有这个标签";
    expect((await finds()).find((e) => e.title === "标签")!.default).toBe("全部");
    expect(await open("筛选结果")).toHaveLength(3);
    await app.deps.db.insert(schema.readingProgress).values({ bookId: id, status: "reading", ord: 0, title: "第一章", readAt: new Date() });
    saved["阅读"] = "在读";
    expect((await finds()).find((e) => e.title === "阅读")).toMatchObject({ default: "在读", chars: ["全部", "未读", "在读", "读完"] });
    expect(await open("筛选结果")).toEqual(["长路"]);
    await app.deps.db.insert(schema.libraryGroups).values({ id: "g", name: "准备看", ord: 0 });
    await app.deps.db.insert(schema.bookGroups).values({ bookId: "11111111-1111-4111-8111-111111111111", groupId: "g" });
    saved["阅读"] = "全部";
    saved["分组"] = "准备看";
    expect((await finds()).find((e) => e.title === "分组")).toMatchObject({ default: "准备看", chars: ["全部", "准备看", "未分组"] });
    expect(await open("筛选结果")).toEqual(["归藏试读"]);
    saved["分组"] = "全部";
    saved["阅读"] = "在读";
    const resultUrl = async () => (await finds()).find((e) => e.title === "筛选结果")!.url;
    const urlBefore = await resultUrl();
    saved["阅读"] = "读完";
    expect(await open("筛选结果")).toEqual([]);
    // App 按地址缓存列表，换了条件地址必须跟着变
    expect(await resultUrl()).not.toBe(urlBefore);
    // 取入口失败：提示放在第一组，书库的快捷入口还在；恢复后回到正常入口
    offline = true;
    const failed = await finds();
    expect(failed.map((e) => e.title)).toEqual(["连接失败", "请点右上角刷新", "书库", "最近导入", "字数最多", "随便看看"]);
    expect(failed[1]).toEqual({ ...failed[3], title: "请点右上角刷新" });
    offline = false;
    expect((await finds())[0]!.title).toBe("书库");
    const info = JSON.parse(await client.info(book.bookUrl));
    expect(info.intro.replace(/^上次读到：第一章 · \d+ 月 \d+ 日\n/, "")).toBe("一段简介\n\n资料来源：DaoSearch https://example.org/book");
    expect(info.coverUrl).toBe(`${ORIGIN}/api/covers/${id}/cover.jpg`);
    const chapters = JSON.parse(await client.chapter(info.tocUrl));
    expect(chapters).toMatchObject([{ name: "卷一", isVolume: true, index: 0 }, { name: "第一章", isVolume: false, index: 1 }]);
    const content = await client.content(chapters[1].chapterId);
    expect(content).toContain("正文中的 <imgage>。");
    expect(content).toContain(`<img src="${ORIGIN}/api/images/${id}/`);
    expect(content).toMatch(/%E5%9B%BE%201\.png" \/>$/);

    // 注脚：默认原生气泡；点击参数是双引号 JSON，注释文字编码后直接写进 js
    const marks = [...content.matchAll(/<img src="dp:注,\{"js":"showFootnote\('([^'"<\n]*)'\)"\}" \/>/g)];
    expect(marks).toHaveLength(2);
    expect(content).toContain(`到达${marks[0]![0]}。他说${marks[1]![0]}\n`);
    const login = JSON.parse(await client.getloginurl());
    expect(login).toEqual([
      { name: "注脚样式", type: "select", chars: ["原生气泡", "朱印注", "朱圈注", "朱印※", "上标圆点", "纯文字"], default: "原生气泡" },
      { name: "App 气泡形状", type: "button", action: "window.flutter_inappwebview.callHandler('showsvg')" },
    ]);
    // 按 App 的做法点击：解析 src 里 `,{…}` 的 JSON，再执行其中的 js
    const tap = (img: string) => new Function("showFootnote", JSON.parse(img.slice(img.indexOf(",{") + 1, img.lastIndexOf('}"') + 1)).js)(client.showFootnote);
    const panelEnd = `<div>${odd.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</div>`;
    await tap(marks[1]![0]);
    expect(panels[0]).toContain("background:#34312D");
    expect(panels[0]!.endsWith(panelEnd)).toBe(true);
    loginInfo = JSON.stringify({ 注脚样式: "上标圆点" });
    expect(JSON.parse(await client.getloginurl())[0].default).toBe("上标圆点");
    const icons = (await client.content(chapters[1].chapterId)).match(/<img src="[^"]*\/note-icons\/Ds\.svg,\{"js":"[^\n]*?"\}" \/>/g)!;
    expect(icons).toHaveLength(2);
    await tap(icons[1]!);
    expect(panels[1]!.endsWith(panelEnd)).toBe(true);
    loginInfo = JSON.stringify({ 注脚样式: "constructor" });
    expect(await client.content(chapters[1].chapterId)).toContain('<img src="dp:注,');
    loginInfo = JSON.stringify({ 注脚样式: "纯文字" });
    expect(await client.content(chapters[1].chapterId)).toContain(`到达〔注：抵达〕。他说〔注：${odd}〕\n`);
    const before = requests.length;
    await expect(client.info("https://other.example/api/source/books/1")).rejects.toThrow("书源地址无效");
    await expect(client.content(`${ORIGIN}/api/source/../admin/tokens`)).rejects.toThrow("书源地址无效");
    expect(requests).toHaveLength(before);
    await app.fetchApi(`/api/admin/tokens/${token.id}/revoke`, { method: "POST", headers: { cookie: ownerCookie } });
    for (const path of [url, source!.html]) expect((await app.fetchApi(path)).status).toBe(404);
    await expect(client.search("长路", 1)).rejects.toThrow("访问令牌已失效");
    expect((await finds()).slice(0, 3).map((e) => e.title)).toEqual(["令牌已失效", "请重新导入书源", "书库"]);
  });

  it("网络导入：不带请求头下载书源，导入后可以读书", async () => {
    const { token, importUrl } = await createToken("我的手机");
    expect(importUrl).toMatch(new RegExp(`^${ORIGIN}/api/book-sources/nvr_`));

    // 阅读客户端从另一个地址访问时，书源地址跟随导入请求。
    const res = await app.fetchApi(importUrl.replace(ORIGIN, "http://host.docker.internal:8787"));
    expect(res.status).toBe(200);
    const imported = (await res.json()) as BookSource[];
    expect(imported).toHaveLength(1);
    expect(imported[0]!.bookSourceUrl).toBe("http://host.docker.internal:8787");

    const client = legadoClient({ ...imported[0]!, bookSourceUrl: ORIGIN }, app.fetchApi);
    const [book] = await client.search("无名氏");
    expect(book!.name).toBe("归藏试读");

    const proxied = await app.fetchApi(importUrl, { headers: { "x-forwarded-proto": "https", "x-forwarded-host": "books.example" } });
    expect(((await proxied.json()) as BookSource[])[0]!.bookSourceUrl).toBe("https://books.example");

    await app.fetchApi(`/api/admin/tokens/${token.id}/revoke`, { method: "POST", headers: { cookie: ownerCookie } });
    expect((await app.fetchApi(importUrl)).status).toBe(404);
    expect((await app.fetchApi("/api/book-sources/nvr_wrong")).status).toBe(404);
  });

  describe("注脚", () => {
    const id = "44444444-4444-4444-8444-444444444444";
    // 注释里带引号、反斜杠、& 与 HTML 样的文字，不能截断 <img> 或 click 里的 JS
    const tricky = `他说"走'吧\\了 & a&lt;b〕x\n%25〕`;

    beforeEach(async () => {
      await addBook(app.deps, id, "注脚书", "某人", [["第1章 桥", `第1章 桥\n　　石桥<note>旧时的拱桥。</note>在雾里<note>${tricky}</note>。\n`]]);
    });

    async function chapter(loginInfo: Record<string, string> = {}) {
      const client = legadoClient((await createToken("手机")).bookSource, app.fetchApi, loginInfo);
      const [book] = await client.search("注脚书");
      const toc = await client.toc((await client.bookInfo(book!.bookUrl)).tocUrl);
      return client.content(toc[0]!.url);
    }

    /** 模拟点击：执行 img 里的 click，取 java.showBrowser 收到的参数。 */
    function click(img: string) {
      const js = /"click":"(.*)"\}">$/.exec(img)![1]!;
      const calls: unknown[][] = [];
      new Function("java", js)({ showBrowser: (...args: unknown[]) => calls.push(args) });
      expect(calls).toHaveLength(1);
      const [url, html, preload, config] = calls[0] as [string, string, null, string];
      return { url, html, preload, config: JSON.parse(config) as Record<string, unknown> };
    }

    it("默认朱印注：注脚换成可点的图标，点开是砚灰面板；章末保留注释列表", async () => {
      const content = await chapter();
      const imgs = content.match(/<img src="[^\n]*?"click"[^\n]*?\}">/g)!;
      expect(imgs).toHaveLength(2);
      expect(imgs[0]).toMatch(new RegExp(`^<img src="${ORIGIN}/api/note-icons/A\\.svg,\\{"style":"text","click":`));
      expect(content).not.toContain("<note>");
      expect(content).toContain(`<usehtml><p><font color="#8C8C8C">1. 旧时的拱桥。</font></p><p><font color="#8C8C8C">2. 他说"走'吧\\了 &amp; a&amp;lt;b〕x\n%25〕</font></p></usehtml>`);

      const first = click(imgs[0]!);
      expect(first.url).toBe(ORIGIN);
      expect(first.html).toContain("background:#34312D");
      expect(first.html.endsWith("<div>旧时的拱桥。</div>")).toBe(true);
      expect(first.config).toMatchObject({ backgroundDimAmount: 0.4, dismissOnTouchOutside: true });
      expect(click(imgs[1]!).html.endsWith(`<div>他说"走'吧\\了 &amp; a&amp;lt;b〕x\n%25〕</div>`)).toBe(true);
    });

    it("按书源选项换图标；选「文字」时写成「〔注：…〕」，章末列表照样保留", async () => {
      expect(await chapter({ 注脚样式: "上标圆点" })).toContain("/api/note-icons/D.svg,");
      const text = await chapter({ 注脚样式: "文字" });
      expect(text).toContain("　　石桥〔注：旧时的拱桥。〕在雾里");
      expect(text).toContain(`〔注：${tricky}〕。`);
      expect(text).toContain("<usehtml>");
    });

    it("书源带注脚样式下拉框；图标不需要访问令牌，样式参数被忽略", async () => {
      const { bookSource } = await createToken("手机");
      expect(JSON.parse(bookSource.loginUi)).toEqual([
        { name: "注脚样式", type: "select", chars: ["朱印注", "朱圈注", "朱印※", "上标圆点", "文字"], default: "朱印注" },
      ]);
      for (const k of ["As", "Bs", "Cs", "Ds"]) expect(await (await app.fetchApi(`/api/note-icons/${k}.svg`)).text(), k).toContain('viewBox="-5.333 -5.333 42.667 42.667"');
      for (const name of ["A.svg", "D.svg", "Ds.svg", "divider.svg", `B.svg,{"style":"text","click":"x"}`]) {
        const res = await app.fetchApi(`/api/note-icons/${encodeURIComponent(name)}`);
        expect(res.status, name).toBe(200);
        expect(res.headers.get("content-type")).toBe("image/svg+xml");
        expect(await res.text()).not.toContain("<text");
      }
      for (const name of ["x.svg", "__proto__.svg", "toString.svg"]) expect((await app.fetchApi(`/api/note-icons/${name}`)).status, name).toBe(404);
      // 阅读用 Rhino 执行规则：不能用箭头函数、let/const 与模板字符串
      expect(bookSource.ruleContent.content!.split("@js:")[1]).not.toMatch(/=>|\blet\b|\bconst\b|`/);
    });
  });

  describe("EPUB 插图", () => {
    const id = "33333333-3333-4333-8333-333333333333";
    const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (ch) => ch.charCodeAt(0));
    let versionId: string;

    beforeEach(async () => {
      await addBook(app.deps, id, "插图书", "某人", [
        ["第1章 起点", '第1章 起点\n　　风。\n<img src="OEBPS/Images/图 1.png">\n\n<img src="https://x.test/b.jpg">\n　　雨<note>细雨</note>。\n'],
      ]);
      versionId = (await app.deps.db.select().from(schema.books).where(eq(schema.books.id, id)).get())!.currentVersionId;
      const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
      await app.deps.storage.put(originalKey(id), await zip({ mimetype: "application/epub+zip", "OEBPS/Images/图 1.png": PNG, "OEBPS/x.svg": svg }));
    });

    const image = (path: string, version = versionId) => app.fetchApi(`/api/images/${id}/${version}/${path}`);

    it("书源正文把相对路径的插图行改写成完整地址，https 插图行不变；地址不需要访问令牌", async () => {
      const headers = JSON.parse((await createToken("手机")).bookSource.header) as Record<string, string>;
      const res = await app.fetchApi(`/api/source/books/${id}/chapters/0`, { headers });
      const { content } = (await res.json()) as { content: string };
      const url = `${ORIGIN}/api/images/${id}/${versionId}/OEBPS/Images/%E5%9B%BE%201.png`;
      expect(content).toBe(
        `第1章 起点\n　　风。\n<img src="${url}">\n\n<img src="https://x.test/b.jpg">\n　　雨<note>〔注：细雨〕</note>。\n` +
          `<img src="${ORIGIN}/api/note-icons/divider.svg,{'style':'full'}">\n<usehtml><p><font color="#8C8C8C">1. 细雨</font></p></usehtml>\n`,
      );

      const img = await app.fetchApi(url);
      expect(img.status).toBe(200);
      expect(img.headers.get("content-type")).toBe("image/png");
      expect(img.headers.get("x-content-type-options")).toBe("nosniff");
      expect(new Uint8Array(await img.arrayBuffer())).toEqual(PNG);
    });

    it("轻悦时光只渲染原稿内的图片，外部图片标记按文字显示", async () => {
      const headers = JSON.parse((await createToken("轻悦")).bookSource.header);
      const res = await app.fetchApi(`/api/source/books/${id}/chapters/0?format=qysg`, { headers });
      const { content } = await res.json() as { content: string };
      expect(content).toContain(`<img src="${ORIGIN}/api/images/${id}/${versionId}/OEBPS/Images/%E5%9B%BE%201.png" />`);
      expect(content).toContain('＜img src="https://x.test/b.jpg">');
      expect(content).toMatch(/雨<note>%E7%BB%86%E9%9B%A8<\/note>。\n$/);
    });

    it("不存在的条目、非图片（svg）、旧版本、坏编码和 TXT 原稿都返回 404", async () => {
      expect((await image("OEBPS/none.png")).status).toBe(404);
      expect((await image("OEBPS/x.svg")).status).toBe(404);
      expect((await image("OEBPS/Images/%E5%9B%BE%201.png", crypto.randomUUID())).status).toBe(404);
      expect((await image("OEBPS/%E0%A4%A.png")).status).toBe(404);
      expect((await image("OEBPS/Images/%E5%9B%BE%201.png", "not-a-uuid")).status).toBe(404);
      await app.deps.storage.put(originalKey(id), new TextEncoder().encode("第1章\n纯文本原稿"));
      expect((await image("OEBPS/Images/%E5%9B%BE%201.png")).status).toBe(404);
    });

    it("拒绝解压后超过上限的条目", async () => {
      const big = new Uint8Array(MAX_IMAGE_BYTES + 1);
      big.set(PNG);
      await app.deps.storage.put(originalKey(id), await zip({ "big.png": big, "ok.png": PNG }));
      expect((await image("big.png")).status).toBe(404);
      expect((await image("ok.png")).status).toBe(200);
    });

    it("下载整理稿时去掉相对路径的插图行，注脚写成文字", async () => {
      const res = await app.fetchApi(`/api/admin/books/${id}/text`, { headers: { cookie: ownerCookie } });
      const text = await res.text();
      expect(text).not.toContain("OEBPS");
      expect(text).toContain('　　风。\n\n<img src="https://x.test/b.jpg">\n　　雨〔注：细雨〕。');
    });
  });
});
