import { describe, expect, it } from "vitest";
import { filterBooks, filterOptions, hasHealthIssues, healthTexts, matchesFilters, parseFilters, reachableValues, sortBooks, visibleTags } from "./library";

const book = (title: string, updatedAt: string, extra: Partial<Parameters<typeof healthTexts>[0]> & { author?: string; aliases?: string[] } = {}) => ({
  title,
  author: extra.author ?? "",
  aliases: extra.aliases ?? [],
  updatedAt,
  chapterCount: extra.chapterCount ?? 10,
  health: extra.health === undefined ? { anomalies: {}, emptyChapters: 0 } : extra.health,
});

describe("书库筛选与排序", () => {
  const books = [
    book("诡秘之主", "2026-12-01", { author: "爱潜水的乌贼", aliases: ["Lord of Mysteries"] }),
    book("剑来", "2026-12-03", { health: { anomalies: { missing: 1 }, emptyChapters: 0 } }),
    book("北宋穿越指南", "2026-12-02", { chapterCount: 4, health: { anomalies: {}, emptyChapters: 4 } }),
  ];

  it("按书名、作者、别名筛选，不区分大小写，空白关键词不筛选", () => {
    expect(filterBooks(books, "乌贼").map((b) => b.title)).toEqual(["诡秘之主"]);
    expect(filterBooks(books, " lord of ").map((b) => b.title)).toEqual(["诡秘之主"]);
    expect(filterBooks(books, "剑").map((b) => b.title)).toEqual(["剑来"]);
    expect(filterBooks(books, "  ")).toHaveLength(3);
    expect(filterBooks(books, "不存在")).toEqual([]);
  });

  it("最近更新、书名、健康度三种排序", () => {
    expect(sortBooks(books, "updated").map((b) => b.title)).toEqual(["剑来", "北宋穿越指南", "诡秘之主"]);
    expect(sortBooks(books, "title").map((b) => b.title)).toEqual(["北宋穿越指南", "诡秘之主", "剑来"]);
    // 分章失败（警告）在前，缺号（供参考）其次，正常在后。
    expect(sortBooks(books, "health").map((b) => b.title)).toEqual(["北宋穿越指南", "剑来", "诡秘之主"]);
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
  const scraped = (genre: string | null, extra: { subgenre?: string; status?: "ongoing" | "completed"; ref?: string; audience?: string; tags?: string[] } = {}) => ({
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
  const d = { ...scraped(null), health: { anomalies: { missing: 1 }, emptyChapters: 0 } };

  it("列出每组的值与书数，没有值的组不列出", () => {
    expect(filterOptions([a, b, c])).toEqual([
      { key: "health", label: "整理", values: [{ value: "正常", count: 3 }] },
      { key: "genre", label: "分类", values: [{ value: "玄幻", count: 1 }, { value: "言情", count: 1 }, { value: "异世大陆", count: 1 }] },
      { key: "status", label: "连载状态", values: [{ value: "连载", count: 1 }, { value: "完结", count: 1 }] },
      { key: "platform", label: "平台", values: expect.arrayContaining([{ value: "起点", count: 1 }, { value: "晋江", count: 1 }]) },
      { key: "audience", label: "读者", values: [{ value: "男频", count: 1 }] },
      { key: "tag", label: "标签", values: [{ value: "穿越", count: 2 }, { value: "系统", count: 1 }] },
    ]);
    expect(filterOptions([])).toEqual([]);
    // 整理组固定「有异常」在前，不按书数排。
    expect(filterOptions([c, c, d])).toEqual([{ key: "health", label: "整理", values: [{ value: "有异常", count: 1 }, { value: "正常", count: 2 }] }]);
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
