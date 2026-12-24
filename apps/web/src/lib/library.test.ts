import { describe, expect, it } from "vitest";
import type { Reading } from "@/api/books";
import { filterBooks, filterOptions, hasHealthIssues, healthTexts, matchesFilters, parseFilters, reachableValues, sortBooks, visibleTags } from "./library";

const book = (title: string, updatedAt: string, extra: Partial<Parameters<typeof healthTexts>[0]> & { author?: string; aliases?: string[]; reading?: Reading } = {}) => ({
  title,
  reading: extra.reading ?? null,
  author: extra.author ?? "",
  aliases: extra.aliases ?? [],
  updatedAt,
  chapterCount: extra.chapterCount ?? 10,
  health: extra.health === undefined ? { anomalies: {}, emptyChapters: 0 } : extra.health,
});

describe("书库筛选与排序", () => {
  const books = [
    book("孤灯集", "2026-12-01", { author: "钓鱼的海龟", aliases: ["Lamp of Solitude"] }),
    book("剑影录", "2026-12-03", { health: { anomalies: { missing: 1 }, emptyChapters: 0 } }),
    book("白塔纪事", "2026-12-02", { chapterCount: 4, health: { anomalies: {}, emptyChapters: 4 } }),
  ];

  it("按书名、作者、别名筛选，不区分大小写，空白关键词不筛选", () => {
    expect(filterBooks(books, "海龟").map((b) => b.title)).toEqual(["孤灯集"]);
    expect(filterBooks(books, " lamp of ").map((b) => b.title)).toEqual(["孤灯集"]);
    expect(filterBooks(books, "剑").map((b) => b.title)).toEqual(["剑影录"]);
    expect(filterBooks(books, "  ")).toHaveLength(3);
    expect(filterBooks(books, "不存在")).toEqual([]);
  });

  it("最近更新、书名、健康度三种排序", () => {
    expect(sortBooks(books, "updated").map((b) => b.title)).toEqual(["剑影录", "白塔纪事", "孤灯集"]);
    expect(sortBooks(books, "title").map((b) => b.title)).toEqual(["白塔纪事", "孤灯集", "剑影录"]);
    // 分章失败（警告）在前，缺号（供参考）其次，正常在后。
    expect(sortBooks(books, "health").map((b) => b.title)).toEqual(["白塔纪事", "剑影录", "孤灯集"]);
  });

  it("最近阅读排序：没有阅读时间的（未读、只手动标过读完）排最后，按最近更新", () => {
    const read = (readAt: string | null): Reading => ({ status: "finished", order: 1, title: "第二章", readAt });
    const list = [
      book("未读旧", "2026-12-01"),
      book("昨天读", "2026-11-01", { reading: read("2026-12-22T10:00:00.000Z") }),
      book("手动读完", "2026-12-05", { reading: read(null) }),
      book("今天读", "2026-10-01", { reading: read("2026-12-23T01:00:00.000Z") }),
    ];
    expect(sortBooks(list, "read").map((b) => b.title)).toEqual(["今天读", "昨天读", "手动读完", "未读旧"]);
  });

  it("健康度文字分警告与供参考两组", () => {
    expect(healthTexts(books[2]!)).toEqual({ warnings: ["分章可能失败：4 章中 4 章没有正文"], notes: [] });
    expect(healthTexts(books[1]!)).toEqual({ warnings: [], notes: ["1 处缺号"] });
    expect(healthTexts({ chapterCount: 3, health: null })).toEqual({ warnings: [], notes: [] });
  });

  it("判断书籍是否存在整理异常", () => {
    expect(hasHealthIssues(books[0]!)).toBe(false);
    expect(hasHealthIssues(books[1]!)).toBe(true);
    expect(hasHealthIssues(books[2]!)).toBe(true);
    expect(hasHealthIssues({ chapterCount: 3, health: null })).toBe(false);
  });
});

describe("按刮削字段筛选", () => {
  const scraped = (genre: string | null, extra: { subgenre?: string; status?: "ongoing" | "completed"; ref?: string; audience?: string; tags?: string[]; reading?: Reading; author?: string; released?: string } = {}) => ({
    author: extra.author ?? "",
    released: extra.released ? { date: extra.released, precision: "day", estimated: false } : null,
    reading: extra.reading ?? null,
    chapterCount: 10,
    health: { anomalies: {}, emptyChapters: 0 },
    genre,
    subgenre: extra.subgenre ?? null,
    serialStatus: extra.status ?? null,
    scrapeRef: extra.ref ?? null,
    facets: extra.audience ? [{ key: "audience", label: "Audience", value: extra.audience, raw: extra.audience.toLowerCase() }, { key: "signed", label: "Signed", value: "Signed", raw: "true" }] : null,
    tags: extra.tags ?? [],
  });
  const a = scraped("玄幻", { subgenre: "异世大陆", status: "completed", ref: "qidian/1", audience: "Male", tags: ["系统", "穿越"] });
  const b = scraped("言情", { status: "ongoing", ref: "jjwxc/2", tags: ["穿越"] });
  const c = scraped(null);
  it("读者：英文与官方中文的平台标记归到同一个取值", () => {
    const official = { ...scraped(null), facets: [{ key: "audience", label: "男女频", value: "男频", raw: "male" }] };
    expect(filterOptions([a, official]).find((g) => g.key === "audience")!.values).toEqual([{ value: "男频", count: 2 }]);
  });
  const d = { ...scraped(null), health: { anomalies: { missing: 1 }, emptyChapters: 0 } };

  it("阅读状态：按未读、在读、读完的顺序列出，可以筛选", () => {
    const at = { order: 1, title: "第二章", readAt: null };
    const reading = scraped(null, { reading: { status: "reading", ...at } });
    const finished = scraped(null, { reading: { status: "finished", ...at } });
    expect(filterOptions([finished, finished, reading, c])[0]).toEqual({
      key: "reading", label: "阅读", values: [{ value: "未读", count: 1 }, { value: "在读", count: 1 }, { value: "读完", count: 2 }],
    });
    expect([finished, reading, c].filter((x) => matchesFilters(x, { reading: ["未读", "在读"] }))).toEqual([reading, c]);
  });

  it("列出每组的值与书数，没有值的组不列出", () => {
    expect(filterOptions([a, b, c])).toEqual([
      { key: "reading", label: "阅读", values: [{ value: "未读", count: 3 }] },
      { key: "health", label: "整理", values: [{ value: "正常", count: 3 }] },
      { key: "genre", label: "分类", values: [{ value: "玄幻", count: 1 }, { value: "言情", count: 1 }, { value: "异世大陆", count: 1 }] },
      { key: "status", label: "连载状态", values: [{ value: "连载", count: 1 }, { value: "完结", count: 1 }] },
      { key: "platform", label: "平台", values: expect.arrayContaining([{ value: "起点", count: 1 }, { value: "晋江", count: 1 }]) },
      { key: "audience", label: "读者", values: [{ value: "男频", count: 1 }] },
      { key: "tag", label: "标签", values: [{ value: "穿越", count: 2 }, { value: "系统", count: 1 }] },
    ]);
    expect(filterOptions([])).toEqual([]);
    // 整理组固定「有异常」在前，不按书数排。
    expect(filterOptions([c, c, d])).toEqual([{ key: "reading", label: "阅读", values: [{ value: "未读", count: 3 }] }, { key: "health", label: "整理", values: [{ value: "有异常", count: 1 }, { value: "正常", count: 2 }] }]);
  });

  it("同组任一满足，不同组都要满足；子分类也算分类", () => {
    const pick = (filters: Parameters<typeof matchesFilters>[1]) => [a, b, c].filter((x) => matchesFilters(x, filters));
    expect(pick({})).toHaveLength(3);
    expect(pick({ tag: ["穿越"] })).toEqual([a, b]);
    expect(pick({ genre: ["异世大陆"] })).toEqual([a]);
    expect(pick({ genre: ["玄幻", "言情"], status: ["连载"] })).toEqual([b]);
    expect(pick({ audience: ["男频"], platform: ["晋江"] })).toEqual([]);
    expect(pick({ tag: [] })).toHaveLength(3);
    expect([a, b, c, d].filter((x) => matchesFilters(x, { health: ["有异常"] }))).toEqual([d]);
    expect([a, b, c, d].filter((x) => matchesFilters(x, { health: ["正常"] }))).toEqual([a, b, c]);
    expect([a, b, c, d].filter((x) => matchesFilters(x, { health: ["有异常", "正常"] }))).toHaveLength(4);
  });

  it("首发年份从新到旧；作者只列有两本以上的，只有一本的仍可以按链接筛选", () => {
    const list = [scraped(null, { author: "甲", released: "2019-05" }), scraped(null, { author: "甲", released: "2021" }), scraped(null, { author: "乙", released: "2021-03-04" }), scraped(null, { released: "未知" })];
    const values = (key: string) => filterOptions(list).find((g) => g.key === key)!.values;
    expect(values("year")).toEqual([{ value: "2021 年", count: 2 }, { value: "2019 年", count: 1 }]);
    expect(values("author")).toEqual([{ value: "甲", count: 2 }]);
    expect(list.filter((x) => matchesFilters(x, { year: ["2021 年"], author: ["乙"] }))).toEqual([list[2]]);
  });

  it("可达的值只按其他组算：同组多选不变暗，跨组组合为空的变暗", () => {
    const r = reachableValues([a, b, c], { platform: ["晋江"] });
    expect([...r.platform].sort()).toEqual(["晋江", "起点"].sort());
    expect(r.audience.has("男频")).toBe(false);
    expect(r.tag).toEqual(new Set(["穿越"]));
  });

  it("标签收起时列出前几个，再加上排在后面但已选的", () => {
    const tags = ["甲", "乙", "丙", "丁"].map((value) => ({ value }));
    expect(visibleTags(tags, [], 2).map((t) => t.value)).toEqual(["甲", "乙"]);
    expect(visibleTags(tags, ["丁"], 2).map((t) => t.value)).toEqual(["甲", "乙", "丁"]);
  });

  it("读回的筛选只留已知分组里的字符串", () => {
    expect(parseFilters(null)).toEqual({});
    expect(parseFilters("坏")).toEqual({});
    expect(parseFilters("[1]")).toEqual({});
    expect(parseFilters(JSON.stringify({ tag: ["穿越", 3], nope: ["x"], status: "完结" }))).toEqual({ tag: ["穿越"] });
  });
});
