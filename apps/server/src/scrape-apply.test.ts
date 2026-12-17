import { describe, expect, it, beforeEach, vi } from "vitest";
import { groupHits, mergeTags, normalizeName, type ScrapeHit } from "./scrape-routes";
import type { ScrapedBook } from "./scrape";
import { addBook, createTestApp, ownerCookieHeader } from "./test-app";

// 刮削对话框的搜索与写入。DaoSearch 用假的 fetch 模拟。

const BOOK_ID = "11111111-1111-4111-8111-111111111111";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

const daoBook = (id: string, author: string) => ({
  source: "qidian",
  source_book_id: id,
  url: `https://daosearch.io/qidian/book/${id}/x`,
  title: { en: null, zh: `书${id}` },
  author: { en: null, zh: author },
  cover_url: `https://img.example/${id}.png`,
  synopsis_zh: `简介${id}`,
  tags: [{ en: null, zh: "悬疑" }, { en: null, zh: "新标签" }],
  word_count: 1000,
  status: "ongoing",
  released: { date: "2019-05", precision: "month", estimated: true },
  genre: { en: null, zh: "玄幻" },
  subgenre: { en: null, zh: "异世大陆" },
  other_names: [{ name: "旧名", name_translated: null }, { name: "自己加的别名", name_translated: null }],
  updated_at: "2025-08-14T01:00:00Z",
  facets: [{ key: "signed", label: "Signed", value: "true", value_label: "Signed" }],
  mature: true,
  source_url: `https://www.qidian.com/book/${id}/`,
  also_on: [{ source: "zongheng", source_book_id: "9", url: "https://daosearch.io/zongheng/book/9/x" }],
  metrics: [{ key: "monthly_votes", label: "Monthly votes", value: Number(id) * 100, period: "month" }],
  rankings: [],
  source_comment_count: 12,
  booklist_count: null,
  pace: null,
  availability: { state: "available", since: null },
  refreshed_at: "2026-11-24T10:25:11Z",
});

/** 写入接口的请求体：单值字段 fields 全部取自同一个刮削源；列表字段在 lists 中给出最终列表（#331）。 */
// extra 不限类型：拒绝无效请求体的用例也用它。
const pick = (source: string, ref: string, fields: string[], extra: Record<string, unknown> = {}) => ({
  refs: { [source]: ref },
  fields: Object.fromEntries(fields.map((f) => [f, source])),
  ...extra,
});
const from = (source: string, ...ids: string[]) => ids.map((id) => ({ source, id }));
const hit = (source: ScrapeHit["source"], ref: string, title: string, author: string | null) => ({ source, ref, title, author }) as ScrapeHit;
const refs = (groups: ScrapeHit[][]) => groups.map((g) => g.map((h) => `${h.source}:${h.ref}`).join("+"));

describe("刮削写入的纯函数", () => {
  it("书名与作者规范化：全角半角、空白、括号、大小写", () => {
    expect(normalizeName(" 【孤灯】集 ")).toBe(normalizeName("孤灯集"));
    expect(normalizeName("ＡＢＣ 书")).toBe("abc书");
    expect(normalizeName(null)).toBe("");
  });

  it("书名与作者都相同的合为一组，组内按优先级；没有作者的单独一组；同一刮削源只留第一个", () => {
    const groups = groupHits(
      [
        [hit("daosearch", "d1", "孤灯集", "海龟"), hit("daosearch", "d2", "孤灯集", "海龟")],
        [hit("ypshuo", "y1", "【孤灯集】", "海 龟"), hit("ypshuo", "y2", "孤灯集", null)],
        [hit("tuishujun", "t1", "孤灯集", "海龟")],
      ],
      "孤灯集",
      "",
    );
    expect(refs(groups)).toEqual(["daosearch:d1+ypshuo:y1+tuishujun:t1", "ypshuo:y2"]);
  });

  it("排序：书名等于、包含、其余；同档作者一致在前；再按优先级与刮削源的顺序", () => {
    const groups = groupHits(
      [
        [hit("daosearch", "a", "孤灯集外传", "甲"), hit("daosearch", "b", "别的书", "甲"), hit("daosearch", "c", "孤灯集", "甲")],
        [hit("ypshuo", "d", "孤灯集", "乙"), hit("ypshuo", "e", "孤灯集", "丙")],
      ],
      "孤灯集",
      "乙",
    );
    expect(refs(groups)).toEqual(["ypshuo:d", "daosearch:c", "ypshuo:e", "daosearch:a", "daosearch:b"]);
  });

  it("标签合并：保留现有标签，去重，跳过过长的，最多 20 个", () => {
    expect(mergeTags(["悬疑", "自己加的"], [" 悬疑 ", "克苏鲁", "", "很".repeat(21)])).toEqual(["悬疑", "自己加的", "克苏鲁"]);
    const full = Array.from({ length: 19 }, (_, i) => `t${i}`);
    expect(mergeTags(full, ["x", "y"])).toEqual([...full, "x"]);
  });
});

describe("刮削接口", () => {
  let app: ReturnType<typeof createTestApp>;
  let cookie: string;
  let requests: { url: string; authorization: string | null }[];
  let coverResponse: () => Response;
  /** 前几次封面请求一直不回（直到被取消），模拟建连接卡住。 */
  let coverStalls: number;
  /** 设置后接管阅评说与推书君的搜索：参数是刮削源与搜索词，返回 null 表示出错。 */
  let freeSearch: ((source: "ypshuo" | "tuishujun", keyword: string) => object[] | null) | null;

  const fakeFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, authorization: new Headers(init?.headers).get("authorization") });
    // 阅评说：搜到与 DaoSearch 同一本书；推书君出错。
    const novel = { id: 47, novel_name: "书2", author_name: "无名氏", novel_img: null, synopsis: "阅评说的简介", tags: "西幻", word_number: 10, update_status: 1 };
    const params = new URL(url).searchParams;
    if (freeSearch && url.startsWith("https://m.ypshuo.com/api/novel/search?")) {
      const hits = freeSearch("ypshuo", params.get("keyword")!);
      return hits ? Response.json({ code: "00", data: { page: "1", pageAll: 1, data: hits } }) : new Response("down", { status: 500 });
    }
    if (freeSearch && url.startsWith("https://pre-api.tuishujun.com/api/searchBook?")) {
      const hits = freeSearch("tuishujun", params.get("search_value")!);
      return hits ? Response.json({ code: 200, data: { data: hits, total: hits.length } }) : new Response("down", { status: 500 });
    }
    if (url.startsWith("https://m.ypshuo.com/api/novel/search?")) return Response.json({ code: "00", data: { page: "1", pageAll: 1, data: [novel] } });
    if (url.startsWith("https://m.ypshuo.com/api/novel/getInfo?")) return Response.json({ code: "00", data: novel });
    if (url.startsWith("https://pre-api.tuishujun.com/")) return new Response("down", { status: 500 });
    if (url.includes("/search?")) return Response.json({ data: params.get("q") === "查无此书" ? [] : [daoBook("1", "别人"), daoBook("2", "无名氏")] });
    if (url.endsWith("/sources")) return Response.json({ data: [{ source: "qidian", score_scale: null, metrics: [{ key: "monthly_votes", zh: "月票" }] }] });
    if (url.includes("/books/qidian/2")) return Response.json({ data: daoBook("2", "无名氏") });
    // 封面链接是 http 的作品。
    if (url.includes("/books/qidian/plain")) return Response.json({ data: { ...daoBook("plain", "无名氏"), cover_url: "http://img.example/plain.png" } });
    // 作品 ID 被合并：fetch 跟随 301 后拿到新 ID 的作品。
    if (url.includes("/books/qidian/old2")) return Response.json({ data: daoBook("2", "无名氏") });
    // 源站资料被删掉的作品：只读字段都为空；别名里有书名。
    if (url.includes("/books/qidian/3")) {
      return Response.json({
        data: {
          ...daoBook("3", "无名氏"),
          other_names: [{ name: "书2", name_translated: null }, { name: "别名3", name_translated: null }],
          word_count: null,
          released: null,
          updated_at: null,
          facets: [],
          mature: null,
          source_url: null,
          also_on: [],
        },
      });
    }
    if (url.startsWith("https://img.example/") && coverStalls > 0) {
      coverStalls--;
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
    }
    if (url.startsWith("https://img.example/")) return coverResponse();
    return Response.json({ error: { code: "not_found", status: 404 } }, { status: 404 });
  }) as typeof fetch;

  const call = (method: string, path: string, body?: unknown) =>
    app.fetchApi(path, {
      method,
      headers: { cookie, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const detail = async () =>
    ((await (await call("GET", `/api/admin/books/${BOOK_ID}`)).json()) as { book: Record<string, unknown> & { tags: string[] } }).book;

  beforeEach(async () => {
    requests = [];
    coverResponse = () => new Response(PNG);
    coverStalls = 0;
    freeSearch = null;
    app = createTestApp({ fetch: fakeFetch });
    cookie = await ownerCookieHeader();
    await addBook(app.deps, BOOK_ID, "归藏试读", "无名氏", [["第一章", "正文\n"]]);
    await call("PATCH", `/api/admin/books/${BOOK_ID}`, { tags: ["悬疑", "自己加的"] });
    // 下面的用例只测 DaoSearch；多个刮削源的用例自己再启用其他源。
    await call("PUT", "/api/admin/settings/scrape/sources", {
      sources: [
        { id: "daosearch", enabled: true },
        { id: "ypshuo", enabled: false },
        { id: "tuishujun", enabled: false },
      ],
    });
  });

  it("没有密钥时搜索、详情与写入返回 409，不请求 DaoSearch", async () => {
    expect((await call("GET", "/api/admin/scrape/search?q=x")).status).toBe(409);
    expect((await call("GET", "/api/admin/scrape/search/status?q=x")).status).toBe(409);
    expect((await call("GET", "/api/admin/scrape/books?source=daosearch&ref=qidian/2")).status).toBe(409);
    expect((await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/2", []))).status).toBe(409);
    expect(requests).toHaveLength(0);
  });

  describe("已填写密钥", () => {
    beforeEach(async () => {
      await call("PUT", "/api/admin/settings/scrape", { key: "ds_test_0123456789abcdef" });
    });

    it("搜索：作者一致的候选在前，只返回候选字段，只请求一次 DaoSearch", async () => {
      const res = await call("GET", `/api/admin/scrape/search?q=${encodeURIComponent("归藏")}&author=${encodeURIComponent("无名氏")}`);
      expect(res.status).toBe(200);
      const { groups, failures } = (await res.json()) as { groups: ScrapeHit[][]; failures: unknown[] };
      expect(groups.map((g) => [g[0]!.ref, g[0]!.author, g[0]!.source])).toEqual([["qidian/2", "无名氏", "daosearch"], ["qidian/1", "别人", "daosearch"]]);
      expect(groups[0]![0]).not.toHaveProperty("wordCount");
      expect(failures).toEqual([]);
      expect(requests).toHaveLength(1);
    });

    describe("用 DaoSearch 的书名补搜阅评说与推书君 (#344)", () => {
      const novel = { id: 47, novel_name: "书2", author_name: "无名氏", novel_img: null, synopsis: null, tags: "", word_number: 10, update_status: 1 };
      const keywords = (host: string) => requests.filter((r) => r.url.startsWith(host) && r.url.includes("search")).map((r) => {
        const p = new URL(r.url).searchParams;
        return p.get("keyword") ?? p.get("search_value");
      });
      const search = async (q: string) =>
        (await (await call("GET", `/api/admin/scrape/search?q=${encodeURIComponent(q)}`)).json()) as { groups: ScrapeHit[][]; failures: unknown[] };
      const ypshuo = "https://m.ypshuo.com/";
      const tuishujun = "https://pre-api.tuishujun.com/";

      beforeEach(async () => {
        await call("PUT", "/api/admin/settings/scrape/sources", {
          sources: [
            { id: "daosearch", enabled: true },
            { id: "ypshuo", enabled: true },
            { id: "tuishujun", enabled: true },
          ],
        });
      });

      it("结果为空的源按 DaoSearch 前两个书名依次补搜，搜到即停；再搜一次走缓存", async () => {
        freeSearch = (source, keyword) => (source === "ypshuo" && keyword === "书2" ? [novel] : []);
        const { groups, failures } = await search("书2补全");
        expect(groups.map((g) => g.map((h) => `${h.source}:${h.ref}`))).toContainEqual(["daosearch:qidian/2", "ypshuo:47"]);
        expect(failures).toEqual([]);
        expect(keywords(ypshuo)).toEqual(["书2补全", "书1", "书2"]);
        expect(keywords(tuishujun)).toEqual(["书2补全", "书1", "书2"]);
        const before = requests.length;
        await search("书2补全");
        expect(requests).toHaveLength(before);
      });

      it("补搜出错时保留第一次的空结果，不记为失败", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        freeSearch = (_, keyword) => (keyword === "书1" ? null : []);
        const { failures } = await search("书补全");
        expect(failures).toEqual([]);
        expect(keywords(ypshuo)).toEqual(["书补全", "书1"]);
      });

      it("第一个书名就搜到时不再补搜第二个", async () => {
        freeSearch = (_, keyword) => (keyword === "书1" ? [{ ...novel, id: 1, novel_name: "书1" }] : []);
        await search("书补全");
        expect(keywords(ypshuo)).toEqual(["书补全", "书1"]);
      });

      it("已有结果、出错、或 DaoSearch 没搜到时不补搜；与搜索词相同的书名不再搜", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        freeSearch = (source, keyword) => (source === "tuishujun" ? null : keyword === "书2" ? [novel] : []);
        const { failures } = await search("书2");
        expect(keywords(ypshuo)).toEqual(["书2"]);
        expect(keywords(tuishujun)).toEqual(["书2"]);
        expect(failures).toEqual([{ source: "tuishujun", kind: "unavailable" }]);

        requests = [];
        freeSearch = () => [];
        // 上次推书君出错没有缓存，这次为空：只补搜「书1」，与搜索词相同的「书2」不再搜。
        await search("书2");
        expect(keywords(tuishujun)).toEqual(["书2", "书1"]);

        requests = [];
        await search("查无此书");
        expect(keywords(ypshuo)).toEqual(["查无此书"]);
        expect(keywords(tuishujun)).toEqual(["查无此书"]);
      });
    });

    it("同时搜索启用的刮削源：同一本书合为一组，失败的源记在 failures；写入记下各源的来源，scrape_* 只记 DaoSearch", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      await call("PUT", "/api/admin/settings/scrape/sources", {
        sources: [
          { id: "daosearch", enabled: true },
          { id: "ypshuo", enabled: true },
          { id: "tuishujun", enabled: true },
        ],
      });
      const res = await call("GET", `/api/admin/scrape/search?q=${encodeURIComponent("书2")}`);
      const { groups, failures } = (await res.json()) as { groups: ScrapeHit[][]; failures: unknown[] };
      expect(groups.map((g) => g.map((h) => `${h.source}:${h.ref}`))).toEqual([["daosearch:qidian/2", "ypshuo:47"], ["daosearch:qidian/1"]]);
      expect(failures).toEqual([{ source: "tuishujun", kind: "unavailable" }]);
      expect(((await (await call("GET", "/api/admin/scrape/search/status?q=x")).json()) as { status: unknown }).status).toBe("none");

      const book = await (await call("GET", "/api/admin/scrape/books?source=ypshuo&ref=47")).json();
      expect(book).toMatchObject({ book: { source: "ypshuo", ref: "47", intro: "阅评说的简介" } });
      expect((await call("GET", "/api/admin/scrape/books?source=nope&ref=47")).status).toBe(400);

      await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("ypshuo", "47", ["intro"]));
      expect(await detail()).toMatchObject({ intro: "阅评说的简介", scrapeSource: null, scrapeRef: null, snapshot: null });
      // 混选：书名取 DaoSearch，字数取阅评说；标签是书上的加上两个源各选的，不在该源标签里的丢掉。
      const mixed = await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, {
        refs: { daosearch: "qidian/2", ypshuo: "47" },
        fields: { title: "daosearch", wordCount: "ypshuo" },
        lists: { tags: [...from("book", "悬疑", "自己加的"), ...from("daosearch", "新标签", "编造的"), ...from("ypshuo", "西幻", "悬疑")] },
      });
      expect(mixed.status).toBe(200);
      const after = await detail();
      expect(after).toMatchObject({ title: "书2", sourceWordCount: 10, scrapeSource: "daosearch", scrapeRef: "qidian/2" });
      expect([...after.tags].sort()).toEqual(["悬疑", "新标签", "自己加的", "西幻"].sort());
      // 没给 lists.facets 时平台标记不变：从阅评说刮削不会清掉 DaoSearch 写入的值。
      await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/2", [], { lists: { facets: from("daosearch", "signed:true") } }));
      await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("ypshuo", "47", ["intro"]));
      expect((await detail()).facets).toHaveLength(1);
      // 来源要明确给出作品 ID：原型链上的键不算。
      const proto = await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, { refs: { ypshuo: "47" }, fields: { title: "constructor" } });
      expect(proto.status).toBe(400);
      expect((after.scrapes as { source: string; ref: string }[]).map((s) => [s.source, s.ref]).sort()).toEqual([
        ["daosearch", "qidian/2"],
        ["ypshuo", "47"],
      ]);
      vi.restoreAllMocks();
    });

    it("没有启用 DaoSearch 时搜索前的点数提示为 null", async () => {
      await call("PUT", "/api/admin/settings/scrape/sources", {
        sources: [
          { id: "daosearch", enabled: false },
          { id: "ypshuo", enabled: true },
          { id: "tuishujun", enabled: false },
        ],
      });
      expect(await (await call("GET", "/api/admin/scrape/search/status?q=x")).json()).toEqual({ status: null });
    });

    it("搜索与详情：空参数返回 400", async () => {
      expect((await call("GET", "/api/admin/scrape/search?q=%20")).status).toBe(400);
      expect((await call("GET", "/api/admin/scrape/search/status?q=%20")).status).toBe(400);
      expect((await call("GET", "/api/admin/scrape/books?ref=")).status).toBe(400);
    });

    it("搜索前的点数提示与候选的详情缓存状态只查缓存，不请求 DaoSearch", async () => {
      const status = async () => ((await (await call("GET", `/api/admin/scrape/search/status?q=${encodeURIComponent("归藏")}`)).json()) as { status: string }).status;
      expect(await status()).toBe("none");
      expect(requests).toHaveLength(0);
      const search = async () => ((await (await call("GET", `/api/admin/scrape/search?q=${encodeURIComponent("归藏")}`)).json()) as { groups: { ref: string; cached: string }[][] }).groups.flat();
      expect((await search()).map((r) => r.cached)).toEqual(["none", "none"]);
      expect(await status()).toBe("fresh");
      await call("GET", "/api/admin/scrape/books?source=daosearch&ref=qidian/2");
      expect((await search()).find((r) => r.ref === "qidian/2")?.cached).toBe("fresh");
      expect(requests.map((r) => new URL(r.url).pathname)).toEqual(["/api/v1/search", "/api/v1/books/qidian/2", "/api/v1/sources"]);
    });

    it("相同的搜索与详情命中缓存；写入时读取详情也命中缓存", async () => {
      const q = `/api/admin/scrape/search?q=${encodeURIComponent("归藏")}`;
      await call("GET", q);
      await call("GET", q);
      const res = await call("GET", "/api/admin/scrape/books?source=daosearch&ref=qidian/2");
      expect(res.status).toBe(200);
      const { book } = (await res.json()) as { book: ScrapedBook };
      expect(book).toMatchObject({ source: "daosearch", ref: "qidian/2", intro: "简介2", wordCount: 1000, status: "ongoing" });
      await call("GET", "/api/admin/scrape/books?source=daosearch&ref=qidian/2");
      await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/2", ["title"]));
      expect(requests.map((r) => new URL(r.url).pathname)).toEqual(["/api/v1/search", "/api/v1/books/qidian/2", "/api/v1/sources"]);
    });

    it("每次刮削都整体替换快照，不论勾选了哪些项", async () => {
      await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/2", []));
      expect((await detail()).snapshot).toMatchObject({
        metrics: [{ key: "monthly_votes", label: "月票", value: 200, period: "month" }],
        commentCount: 12,
        availability: { state: "available", since: null },
      });
      await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/3", []));
      expect((await detail()).snapshot).toMatchObject({ metrics: [{ value: 300 }] });
    });

    it("作品 ID 被合并时，记下新的作品 ID", async () => {
      expect((await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/old2", []))).status).toBe(200);
      expect(await detail()).toMatchObject({ scrapeRef: "qidian/2" });
    });

    it("作品不存在时提示 not_found，保留现有数据与快照", async () => {
      await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/2", ["title"]));
      const before = await detail();
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const res = await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/404", ["title"]));
      vi.restoreAllMocks();
      expect(await res.json()).toEqual({ error: "scrape_unavailable", kind: "not_found" });
      const after = await detail();
      expect(after).toMatchObject({ title: "书2", scrapeRef: "qidian/2", snapshot: before.snapshot, scrapedAt: before.scrapedAt });
    });

    it("封面请求卡住时补发一个，仍然写入封面", async () => {
      coverStalls = 1;
      const res = await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/2", ["cover"]));
      expect(res.status).toBe(200);
      expect(await detail()).toMatchObject({ coverType: "image/png" });
      expect(requests.filter((r) => r.url.startsWith("https://img.example/"))).toHaveLength(2);
    });

    it("写入勾选的字段：标签合并、下载封面、记下刮削来源；封面请求不带密钥", async () => {
      const res = await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/2", ["intro", "cover"], { lists: { tags: [...from("book", "悬疑", "自己加的"), ...from("daosearch", "新标签")] } }));
      expect(res.status).toBe(200);
      const book = await detail();
      expect(book).toMatchObject({
        title: "归藏试读",
        author: "无名氏",
        intro: "简介2",
        coverType: "image/png",
        scrapeSource: "daosearch",
        scrapeRef: "qidian/2",
        scrapeUrl: "https://daosearch.io/qidian/book/2/x",
      });
      expect(book.scrapedAt).toBeTruthy();
      expect([...book.tags].sort()).toEqual(["悬疑", "新标签", "自己加的"].sort());
      const cover = await app.fetchApi(`/api/admin/books/${BOOK_ID}/cover`, { headers: { cookie } });
      expect(new Uint8Array(await cover.arrayBuffer())).toEqual(PNG);
      const coverRequest = requests.find((r) => r.url.startsWith("https://img.example/"));
      expect(coverRequest?.authorization).toBeNull();
    });

    it("只勾选书名时只改书名，仍记下刮削来源", async () => {
      await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/2", ["title"]));
      const book = await detail();
      expect(book).toMatchObject({ title: "书2", intro: "", coverKey: null, scrapeRef: "qidian/2" });
      expect([...book.tags].sort()).toEqual(["悬疑", "自己加的"].sort());
      expect(book).toMatchObject({ genre: null, sourceWordCount: null, aliases: [], mature: null });
    });

    it("写入描述字段：别名合并进现有别名，只读字段取刮削结果", async () => {
      await call("PATCH", `/api/admin/books/${BOOK_ID}`, { aliases: ["自己加的别名"] });
      const fields = ["genre", "subgenre", "status", "authorEn", "wordCount", "released", "sourceUpdatedAt", "mature", "sourceUrl"];
      const lists = {
        aliases: [...from("book", "自己加的别名"), ...from("daosearch", "旧名")],
        facets: from("daosearch", "signed:true"),
        alsoOn: from("daosearch", "https://daosearch.io/zongheng/book/9/x"),
      };
      expect((await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/2", fields, { lists }))).status).toBe(200);
      expect(await detail()).toMatchObject({
        genre: "玄幻",
        subgenre: "异世大陆",
        serialStatus: "ongoing",
        aliases: ["自己加的别名", "旧名"],
        authorEn: null,
        sourceWordCount: 1000,
        released: { date: "2019-05", precision: "month", estimated: true },
        sourceUpdatedAt: "2025-08-14T01:00:00.000Z",
        facets: [{ key: "signed", label: "Signed", value: "Signed" }],
        mature: true,
        sourceUrl: "https://www.qidian.com/book/2/",
        alsoOn: [{ platform: "zongheng", url: "https://daosearch.io/zongheng/book/9/x" }],
      });
    });

    it("再次刮削时，刮削结果为空的只读字段被清空；列表整体替换；别名不含现在与新写入的书名", async () => {
      const fields = ["title", "wordCount", "released", "sourceUpdatedAt", "mature", "sourceUrl"];
      const first = { aliases: from("daosearch", "旧名", "自己加的别名"), facets: from("daosearch", "signed:true"), alsoOn: from("daosearch", "https://daosearch.io/zongheng/book/9/x") };
      await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/2", fields, { lists: first }));
      expect(await detail()).toMatchObject({ sourceWordCount: 1000, mature: true, facets: [{ key: "signed" }] });
      // 第二次：别名保留书上的两个、加上源的「别名3」与现在的书名「书2」（会被排除）；平台标记与其他平台清空。
      const second = { aliases: [...from("book", "旧名", "自己加的别名"), ...from("daosearch", "别名3", "书2")], facets: [], alsoOn: [] };
      expect((await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/3", fields, { lists: second }))).status).toBe(200);
      expect(await detail()).toMatchObject({
        title: "书3",
        aliases: ["旧名", "自己加的别名", "别名3"],
        sourceWordCount: null,
        released: null,
        sourceUpdatedAt: null,
        facets: null,
        mature: null,
        sourceUrl: null,
        alsoOn: null,
      });
    });

    it("预览中清空的字段写成空，清空封面会删掉封面文件（#331）", async () => {
      const all = ["intro", "cover", "genre", "status", "authorEn", "wordCount", "released", "mature", "sourceUrl"];
      await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/2", all));
      expect(await detail()).toMatchObject({ intro: "简介2", coverType: "image/png", genre: "玄幻", sourceWordCount: 1000, mature: true });
      const clear = [...all, "subgenre", "sourceUpdatedAt"];
      expect((await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/2", [], { clear }))).status).toBe(200);
      expect(await detail()).toMatchObject({
        intro: "",
        coverKey: null,
        coverType: null,
        genre: null,
        subgenre: null,
        serialStatus: null,
        authorEn: null,
        sourceWordCount: null,
        released: null,
        sourceUpdatedAt: null,
        mature: null,
        sourceUrl: null,
      });
      expect((await app.fetchApi(`/api/admin/books/${BOOK_ID}/cover`, { headers: { cookie } })).status).toBe(404);
    });

    it("标签按给出的列表整体替换：可以删掉书上的，混用书上与源的；来路不明的条目丢掉（#331）", async () => {
      const tags = [...from("book", "自己加的", "并不存在"), ...from("daosearch", "新标签", "源里没有")];
      expect((await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/2", [], { lists: { tags } }))).status).toBe(200);
      expect([...(await detail()).tags].sort()).toEqual(["新标签", "自己加的"].sort());
      // 没给 lists.tags 时标签不变。
      await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/2", ["title"]));
      expect([...(await detail()).tags].sort()).toEqual(["新标签", "自己加的"].sort());
      expect((await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/2", [], { lists: { tags: [] } }))).status).toBe(200);
      expect((await detail()).tags).toEqual([]);
    });

    it("所有者编辑分类、子分类、连载状态与别名；拒绝无效值", async () => {
      const ok = await call("PATCH", `/api/admin/books/${BOOK_ID}`, { genre: " 都市 ", subgenre: "", serialStatus: "completed", aliases: [" 甲 ", "甲", "乙"] });
      expect(ok.status).toBe(200);
      expect(await detail()).toMatchObject({ genre: "都市", subgenre: null, serialStatus: "completed", aliases: ["甲", "乙"] });
      expect((await call("PATCH", `/api/admin/books/${BOOK_ID}`, { serialStatus: null })).status).toBe(200);
      expect(await detail()).toMatchObject({ serialStatus: null });
      for (const body of [{ genre: 1 }, { genre: "长".repeat(51) }, { serialStatus: "paused" }, { aliases: "甲" }, { aliases: Array(21).fill(0).map((_, i) => `a${i}`) }]) {
        expect((await call("PATCH", `/api/admin/books/${BOOK_ID}`, body)).status).toBe(400);
      }
    });

    it.each([
      ["不是图片", "not_image", () => new Response("<html>")],
      ["404", "http_404", () => new Response(PNG, { status: 404 })],
      ["声明超过 5 MB", "too_large", () => new Response(PNG, { headers: { "content-length": String(6 * 1024 * 1024) } })],
      ["实际超过 5 MB", "too_large", () => new Response(new Uint8Array(5 * 1024 * 1024 + 1).fill(0x89))],
      ["为空", "empty", () => new Response(new Uint8Array(0))],
      ["网络错误", "network", (): Response => {
        throw new TypeError("fetch failed");
      }],
      // 总时限到时 hedgedFetch 拒绝的错误。
      ["超时", "timeout", (): Response => {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      }],
    ])("封面%s时只跳过封面：其余照常写入，原封面保留，日志写明原因 (#346)", async (name, reason, response) => {
      expect((await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/2", ["cover"]))).status).toBe(200);
      const { coverKey } = await detail();
      expect(coverKey).not.toBeNull();
      requests = [];
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      coverResponse = response;
      const res = await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/2", ["title", "cover"]));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, coverFailed: true });
      expect(await detail()).toMatchObject({ title: "书2", coverKey, coverType: "image/png", scrapeRef: "qidian/2" });
      expect(warn).toHaveBeenCalledWith(JSON.stringify({ message: "scrape cover download failed", host: "img.example", reason }));
      // 抛错时立即补发，共 4 次（1 次加 3 次对冲）；有回应的只请求一次。
      expect(requests.filter((r) => r.url.startsWith("https://img.example/"))).toHaveLength(name === "网络错误" || name === "超时" ? 4 : 1);
      warn.mockRestore();
    });

    it("封面链接不是 https 时不下载，只跳过封面 (#346)", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const res = await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/plain", ["title", "cover"]));
      expect(await res.json()).toEqual({ ok: true, coverFailed: true });
      expect(await detail()).toMatchObject({ title: "书plain", coverKey: null });
      expect(warn).toHaveBeenCalledWith(JSON.stringify({ message: "scrape cover download failed", host: "img.example", reason: "not_https" }));
      expect(requests.some((r) => r.url.startsWith("http://img.example/"))).toBe(false);
      warn.mockRestore();
    });

    it("拒绝无效的请求体；DaoSearch 找不到作品时返回 not_found", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      expect((await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/2", ["bogus"]))).status).toBe(400);
      expect((await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, { fields: [] })).status).toBe(400);
      // 字段选了没有给出作品 ID 的刮削源。
      expect((await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, { refs: { daosearch: "qidian/2" }, fields: { title: "ypshuo" } })).status).toBe(400);
      // 书名、作者不能清空；同一字段不能既选源又清空；列表项的来源必须是书或给出的刮削源；列表名必须已知。
      for (const extra of [
        { clear: ["title"] },
        { clear: ["author"] },
        { clear: ["bogus"] },
        { clear: "intro" },
        { lists: { tags: from("ypshuo", "悬疑") } },
        { lists: { bogus: [] } },
        { lists: { tags: "悬疑" } },
      ]) {
        expect((await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/2", [], extra))).status).toBe(400);
      }
      expect((await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/2", ["intro"], { clear: ["intro"] }))).status).toBe(400);
      const res = await call("POST", `/api/admin/books/${BOOK_ID}/scrape`, pick("daosearch", "qidian/404", ["title"]));
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ error: "scrape_unavailable", kind: "not_found" });
      vi.restoreAllMocks();
    });
  });
});
