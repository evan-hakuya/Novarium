import { describe, expect, it } from "vitest";
import { noteAt, noteCount } from "@/components/note";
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

describe("footnotes in search (#367)", () => {
  const text = "风吹过山岗<note>山岗：低矮的山。note</note>。后来<note>又一条</note>";
  const one = (query: string) => searchChapters([{ order: 0, title: "第一章" }], () => text, query);

  it("finds note text but never the tag markup", () => {
    expect(one("低矮").hits).toMatchObject([{ kind: "body", start: text.indexOf("低矮") }]);
    // 注释里的「note」算，标签里的不算。
    expect(one("note").hits).toMatchObject([{ start: text.indexOf("。note") + 1 }]);
    expect(one("<note>").total).toBe(0);
    expect(replaceOutside(text, "note", "注")).toBe(text.replace("。note", "。注"));
  });

  it("writes notes in snippets as 〔注：…〕 and drops cut-off tags", () => {
    expect(one("山岗：").hits[0]).toMatchObject({ before: "风吹过山岗〔注：", after: "低矮的山。note〕。后来" });
    const long = `${"字".repeat(30)}<note>注释</note>${"字".repeat(30)}`;
    const [hit] = searchChapters([{ order: 0, title: "" }], () => long, "注释").hits;
    expect(hit).toMatchObject({ before: "字".repeat(14) + "〔注：", after: "〕" + "字".repeat(13) });
    const cut = searchChapters([{ order: 0, title: "" }], () => `甲<note>乙</note>${"丙".repeat(17)}丁`, "丁").hits[0]!;
    expect(cut.kind === "body" && cut.before).toBe("丙".repeat(17));
  });

  it("locates the note around a position and counts notes", () => {
    expect(noteCount(text)).toBe(2);
    expect(noteCount("没有注")).toBe(0);
    const at = noteAt(text, text.indexOf("低矮"))!;
    expect(text.slice(at.start, at.end)).toBe("<note>山岗：低矮的山。note</note>");
    expect(at.inner).toBe(text.indexOf("山岗："));
    expect(noteAt(text, 0)).toBeNull();
    expect(noteAt(text, text.indexOf("<note>"))).toBeNull();
  });
});
