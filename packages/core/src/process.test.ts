import { describe, expect, it } from "vitest";
import { DEFAULT_PROCESS_OPTIONS } from "./options";
import { cleaningKey } from "./clean";
import { createProcessor, processManuscript } from "./process";
import { encodeAs, readChapter, SAMPLE_PROSE } from "./test-helpers";

describe("processManuscript", () => {
  it("reads circled digits in chapter numbers, and leaves them in body text", async () => {
    const raw = ["第7⑧章 甲", "　　正文①。", "第7⑨章 乙", "第①集团军开了过来，第②部分人马随后。", "第⑧十章 丙", "　　正文。", "第八十一章 丁", "　　正文。", "第八十②章 戊", "　　正文。"].join("\n");
    const { text, chapters } = await processManuscript(new TextEncoder().encode(raw), DEFAULT_PROCESS_OPTIONS);
    expect(chapters.map((c) => [c.title, c.number])).toEqual([
      ["第78章 甲", 78],
      ["第79章 乙", 79],
      ["第八十章 丙", 80],
      ["第八十一章 丁", 81],
      ["第八十二章 戊", 82],
    ]);
    expect(text).toContain("正文①。");
    // 行首像标题、但不是标题的正文行，带圈数字不变。
    expect(text).toContain("第①集团军开了过来，第②部分人马随后。");
  });

  it("reads other number symbols in chapter numbers", async () => {
    const raw = ["第❶❷章 甲", "　　正文。", "第⑬章 乙", "　　正文。", "第二十➃章 丙", "　　正文。"].join("\n");
    const { chapters } = await processManuscript(new TextEncoder().encode(raw), DEFAULT_PROCESS_OPTIONS);
    expect(chapters.map((c) => [c.title, c.number])).toEqual([
      ["第12章 甲", 12],
      ["第13章 乙", 13],
      ["第二十四章 丙", 24],
    ]);
    // 上标、分数读不出序号，原样保留。
    const odd = await processManuscript(new TextEncoder().encode("第一章 甲\n　　正文。\n第²章 乙\n　　正文。\n第½章 丙"), DEFAULT_PROCESS_OPTIONS);
    expect(odd.text).toContain("第²章 乙");
    expect(odd.text).toContain("第½章 丙");
  });

  it("keeps a loose 第N title on its own line after an unfinished note", async () => {
    const glued = ["第一章 甲", "　　正文。", "　　ps.求关注，微博：某某", "　　第二掌 乙", "", "　　正文。", "第三章 丙", "　　正文。"].join("\n");
    const { chapters } = await processManuscript(new TextEncoder().encode(glued), DEFAULT_PROCESS_OPTIONS);
    expect(chapters.map((c) => [c.title, c.number])).toEqual([
      ["第一章 甲", 1],
      ["第二掌 乙", 2],
      ["第三章 丙", 3],
    ]);
  });

  it("keeps a symbol-numbered heading on its own line after an unfinished note", async () => {
    const raw = [
      "第一章 甲", "　　正文。", "　　ps.明天再更，今天有点累了", "　　〇② 新的一卷", "",
      "第二章 乙", "　　正文。", "　　ps.这卷写完了，下一卷见", "　　〇③ 又一卷", "",
      "第三章 丙", "　　正文。", "第四章 丁", "　　正文。",
    ].join("\n");
    const { chapters } = await processManuscript(new TextEncoder().encode(raw), DEFAULT_PROCESS_OPTIONS);
    expect(chapters.map((c) => c.volume)).toEqual([null, "〇② 新的一卷", "〇③ 又一卷", "〇③ 又一卷"]);
  });

  it("decodes GBK, cleans the text and splits chapters", async () => {
    const raw = [
      "第一章：出发 他推开门，外面下着雨。",
      "请牢记收藏,网址 www.example-novel.com 最新最快无防盗",
      SAMPLE_PROSE,
      "",
      "",
      "",
      "第二章 到达",
      "第二章 到达",
      SAMPLE_PROSE,
    ].join("\r\n");

    const { text, chapters } = await processManuscript(encodeAs(raw.repeat(1), "gbk"), {
      ...DEFAULT_PROCESS_OPTIONS,
      splitInlineChapterTitles: true,
    });

    expect(text).not.toContain("\r");
    expect(text).not.toContain("请牢记收藏");
    // 行内连写的标题被拆开，冒号统一为空格；重复的标题被合并。
    expect(chapters.map((c) => c.title)).toEqual(["第一章 出发", "第二章 到达"]);
    expect(readChapter(text, chapters[0]!)).toContain("他推开门，外面下着雨。");
    expect(readChapter(text, chapters[1]!).startsWith("　　")).toBe(true);
  });

  it("applies the filter word list only to lines within the length limit", async () => {
    const raw = `第一章 开始\n加群领福利\n${SAMPLE_PROSE}加群的人很多。`;
    const { text } = await processManuscript(new TextEncoder().encode(raw), {
      ...DEFAULT_PROCESS_OPTIONS,
      filterWords: ["加群"],
      filterMaxLineLength: 20,
    });
    expect(text).not.toContain("加群领福利");
    expect(text).toContain("加群的人很多。");
  });

  it("does not split inline chapter-looking prose by default", async () => {
    const raw = "第一章 开始\n第三章节的通关目标已经确定。\n正文。";
    const { text, chapters } = await processManuscript(new TextEncoder().encode(raw), DEFAULT_PROCESS_OPTIONS);
    expect(text).toContain("第三章节的通关目标已经确定。");
    expect(chapters.map((c) => c.title)).toEqual(["第一章 开始"]);
  });

  it("keeps lines matched by the book's chapter pattern apart from the following prose", async () => {
    const raw = "第一章 开始\n正文。\n个人番外篇 : 甲：与你相配\n甲最近突然对蛋糕产生了兴趣\n于是去了商店。";
    const { chapters } = await processManuscript(new TextEncoder().encode(raw), {
      ...DEFAULT_PROCESS_OPTIONS,
      chapterPattern: "^个人番外",
    });
    expect(chapters.map((c) => c.title)).toEqual(["第一章 开始", "个人番外篇 : 甲：与你相配"]);
  });

  it("整理后识别卷，卷首语不与卷标题合并", async () => {
    const raw = "卷一 风起\n本卷讲的是风起\n第一章 甲\n甲正文。\n卷二 云涌\n第一章 乙\n乙正文。";
    const { chapters } = await processManuscript(new TextEncoder().encode(raw), DEFAULT_PROCESS_OPTIONS);
    expect(chapters.map((c) => [c.title, c.number, c.volume])).toEqual([
      ["卷一 风起", null, "卷一 风起"],
      ["第一章 甲", 1, "卷一 风起"],
      ["第一章 乙", 1, "卷二 云涌"],
    ]);
  });
});

describe("createProcessor", () => {
  const raw = ["第一章 开端", "　　他推开门。", "请假一天", "第二章 继续", "　　广告词。"].join("\n");
  const base = DEFAULT_PROCESS_OPTIONS;

  it("keeps the cleaning key for body edits, and changes it for cleaning inputs", () => {
    const key = cleaningKey(base);
    expect(cleaningKey({ ...base, textEdits: [{ line: "　　他推开门。", occurrence: 0, text: "他关上门。" }] })).toBe(key);
    expect(cleaningKey({ ...base, replaceRules: [{ find: "门", replace: "窗" }], lineIgnores: ["x"] })).toBe(key);
    expect(cleaningKey({ ...base, filterWords: ["广告词"] })).not.toBe(key);
    expect(cleaningKey({ ...base, lineOverrides: ["chapter|0|请假一天"] })).not.toBe(key);
  });

  it("gives the same result as processManuscript across repeated runs", async () => {
    const bytes = new TextEncoder().encode(raw);
    const run = createProcessor(bytes);
    const runs = [
      base,
      { ...base, textEdits: [{ line: "他推开门。", occurrence: 0, text: "他关上门。" }] },
      { ...base, filterWords: ["广告词"] },
      { ...base, lineOverrides: ["chapter|0|请假一天"] },
      base,
    ];
    for (const options of runs) expect(await run(options)).toEqual(await processManuscript(bytes, options));
  });
});
