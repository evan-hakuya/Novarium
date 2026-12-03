import { describe, expect, it } from "vitest";
import { searchChapters } from "./search";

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
