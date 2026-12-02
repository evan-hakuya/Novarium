import { describe, expect, it } from "vitest";
import { filterBooks, hasHealthIssues, healthTexts, sortBooks } from "./library";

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
