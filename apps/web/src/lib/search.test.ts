import { describe, expect, it } from "vitest";
import { insideReplacement, replaceOutside, searchChapters } from "./search";

const chapters = [
  { order: 0, title: "第一章 灯塔" },
  { order: 1, title: "第二章 海边" },
];
const texts = ["他走向灯塔。\n灯塔很亮，灯塔很高。", "海边没有灯"];
const textOf = (order: number) => texts[order]!;

describe("searchChapters", () => {
  it("finds titles and every body match with line-bound snippets", () => {
    const { hits, total } = searchChapters(chapters, textOf, "灯塔");
    expect(total).toBe(4);
    expect(hits[0]).toEqual({ order: 0, kind: "title" });
    expect(hits[1]).toMatchObject({ order: 0, kind: "body", start: 3, end: 5, before: "他走向", after: "。" });
    // 第二行的摘要不带上一行的文字。
    expect(hits[2]).toMatchObject({ start: 7, before: "", after: "很亮，灯塔很高。" });
    expect(hits[3]).toMatchObject({ start: 12, before: "灯塔很亮，", after: "很高。" });
  });

  it("caps the list but counts every match", () => {
    const { hits, total } = searchChapters(chapters, textOf, "灯", 2);
    expect(hits).toHaveLength(2);
    expect(total).toBe(5);
  });

  it("returns nothing for an empty query", () => {
    expect(searchChapters(chapters, textOf, "").total).toBe(0);
  });
});

describe("replacing when the replacement contains the query (#262)", () => {
  it("skips hits that are already part of the replacement", () => {
    expect(insideReplacement("他们走了，他来了", 0, "他", "他们")).toBe(true);
    expect(insideReplacement("他们走了，他来了", 5, "他", "他们")).toBe(false);
    // 查找词在替换词中间：「门」→「大门口」。
    expect(insideReplacement("大门口有门", 1, "门", "大门口")).toBe(true);
    expect(insideReplacement("门口", 0, "门", "大门口")).toBe(false);
    expect(replaceOutside("他们走了，他来了", "他", "他们")).toBe("他们走了，他们来了");
    // 再换一次没有变化，不会叠成「他们们」。
    expect(replaceOutside("他们走了，他们来了", "他", "他们")).toBe("他们走了，他们来了");
    expect(replaceOutside("门门", "门", "窗")).toBe("窗窗");
  });
});
