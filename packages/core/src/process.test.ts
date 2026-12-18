import { describe, expect, it } from "vitest";
import { DEFAULT_PROCESS_OPTIONS } from "./options";
import { cleaningKey } from "./clean";
import { lineOverrideKey, manualOverrideKey } from "./line-review";
import { findNumberAnomalies } from "./numbering";
import { createProcessor, processManuscript } from "./process";
import { encodeAs, readChapter, SAMPLE_PROSE, zip } from "./test-helpers";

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

describe("EPUB 原稿（ADR 0010）", () => {
  const page = (body: string) => `<html><head><title>x</title></head><body>${body}</body></html>`;
  const epub = () =>
    zip({
      "META-INF/container.xml": `<container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>`,
      "content.opf": `<package><metadata><dc:title>虚构</dc:title></metadata><manifest>
        <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
        <item id="v" href="v.xhtml" media-type="application/xhtml+xml"/>
        <item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>
        <item id="x" href="x.xhtml" media-type="application/xhtml+xml"/>
        <item id="b" href="b.xhtml" media-type="application/xhtml+xml"/>
      </manifest><spine toc="ncx"><itemref idref="v"/><itemref idref="a"/><itemref idref="x"/><itemref idref="b"/></spine></package>`,
      "toc.ncx": `<ncx><navMap><navPoint><navLabel><text>第一卷 起始</text></navLabel><content src="v.xhtml"/>
        <navPoint><navLabel><text>第4章、不止一个</text></navLabel><content src="a.xhtml"/></navPoint>
        <navPoint><navLabel><text>第5章 归来</text></navLabel><content src="b.xhtml"/></navPoint>
      </navPoint></navMap></ncx>`,
      "v.xhtml": page(`<p>卷首语。</p>`),
      "a.xhtml": page(`<h2>第4章、不止一个</h2><p>他走进山门</p><p>没有标点的一行</p><img src="img/a.png"/><p>结尾。</p>`),
      "x.xhtml": page(`<p>不在目录里的续篇。</p>`),
      // 两个同章标题夹着插图：合并重复标题时不能删掉插图（ADR 0010）。
      "b.xhtml": page(`<p>第5章 归来</p><img src="img/b.png"/><p>第五章</p><p>第三章 这一行像标题但不是</p><p>正文。</p>`),
    });

  it("按目录分章：目录的上一层是卷，标题行清洗后仍认得，插图单独一行，规则不参与", async () => {
    const draft = await processManuscript(await epub(), DEFAULT_PROCESS_OPTIONS);
    expect(draft.chapters.map((c) => [c.title, c.volume])).toEqual([
      ["第一卷 起始", "第一卷 起始"],
      ["第4章 不止一个", "第一卷 起始"],
      ["第5章 归来", "第一卷 起始"],
    ]);
    const lines = readChapter(draft.text, draft.chapters[1]!).split("\n").map((l) => l.trim());
    expect(lines).toContain('<img src="img/a.png">');
    expect(lines.at(-1)).toBe("不在目录里的续篇。");
    expect(readChapter(draft.text, draft.chapters[2]!)).toContain("第三章 这一行像标题但不是");
    expect(readChapter(draft.text, draft.chapters[2]!)).toContain('<img src="img/b.png">');
    expect(draft.epub).toEqual({ tocSize: 3, byToc: true });
  });

  it("改为规则识别时按规则分章", async () => {
    const draft = await processManuscript(await epub(), { ...DEFAULT_PROCESS_OPTIONS, chapterSource: "rules" });
    expect(draft.chapters.map((c) => c.title)).toContain("第三章 这一行像标题但不是");
    expect(draft.epub).toEqual({ tocSize: 3, byToc: false });
  });

  it("手动修改优先于目录", async () => {
    const lineOverrides = [manualOverrideKey("body", "第5章 归来", 0)];
    const draft = await processManuscript(await epub(), { ...DEFAULT_PROCESS_OPTIONS, lineOverrides });
    expect(draft.chapters.map((c) => c.title)).toEqual(["第一卷 起始", "第4章 不止一个"]);
  });

  it("同一个处理器切换分章依据", async () => {
    const run = createProcessor(await epub());
    expect((await run(DEFAULT_PROCESS_OPTIONS)).epub?.byToc).toBe(true);
    expect((await run({ ...DEFAULT_PROCESS_OPTIONS, chapterSource: "rules" })).epub?.byToc).toBe(false);
    expect((await run(DEFAULT_PROCESS_OPTIONS)).chapters).toHaveLength(3);
  });

  it("TXT 原稿没有 EPUB 信息", async () => {
    expect((await processManuscript(new TextEncoder().encode("第一章 甲\n正文。"), DEFAULT_PROCESS_OPTIONS)).epub).toBeNull();
  });

  /** 一层 NCX 目录的 EPUB：chapters 是 [目录文字, 正文 XHTML]，toc 页列在阅读顺序最前面时 tocPage 为 true。 */
  const book = (chapters: [string, string][], tocPage = false) => {
    const files = chapters.map((_, i) => `c${i}.xhtml`);
    const spine = [...(tocPage ? ["toc.xhtml"] : []), ...files];
    return zip({
      "META-INF/container.xml": `<container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>`,
      "content.opf": `<package><metadata><dc:title>虚构</dc:title></metadata><manifest>
        <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
        ${spine.map((f) => `<item id="${f}" href="${f}" media-type="application/xhtml+xml"/>`).join("")}
      </manifest><spine toc="ncx">${spine.map((f) => `<itemref idref="${f}"/>`).join("")}</spine></package>`,
      "toc.ncx": `<ncx><navMap>${chapters.map(([t], i) => `<navPoint><navLabel><text>${t}</text></navLabel><content src="c${i}.xhtml"/></navPoint>`).join("")}</navMap></ncx>`,
      "toc.xhtml": page(`<h1>目录</h1>${chapters.map(([t]) => `<p>${t}</p>`).join("")}`),
      ...Object.fromEntries(chapters.map(([, body], i) => [`c${i}.xhtml`, page(body)])),
    });
  };
  const three: [string, string][] = [
    ["第1章 甲", "<h2>第1章 甲</h2><p>甲的正文。</p>"],
    ["第5章 乙", "<h2>第5章 乙</h2><p>乙的正文。</p>"],
    ["第3章 丙", "<h2>第3章 丙</h2><p>丙的正文。</p>"],
  ];

  it("阅读顺序里有逐行列出章名的目录页时，章节从章首的标题开始", async () => {
    const draft = await processManuscript(await book(three, true), DEFAULT_PROCESS_OPTIONS);
    expect(draft.chapters.map((c) => c.title)).toEqual(["前言", "第1章 甲", "第5章 乙", "第3章 丙"]);
    expect(readChapter(draft.text, draft.chapters[1]!).trim()).toBe("甲的正文。");
  });

  it("按目录分章时修复序号笔误，章数不变、标题改写", async () => {
    const bytes = await book(three);
    const first = await processManuscript(bytes, DEFAULT_PROCESS_OPTIONS);
    const typo = findNumberAnomalies(first.chapters).find((a) => a.kind === "numberTypo")!;
    const fixed = await processManuscript(bytes, { ...DEFAULT_PROCESS_OPTIONS, numberFixes: [typo.key] });
    expect(fixed.chapters.map((c) => c.title)).toEqual(["第1章 甲", "第2章 乙", "第3章 丙"]);
  });

  it("按目录分章时不用规则识别时留下的 AI 修正", async () => {
    const lineOverrides = [lineOverrideKey("chapter", "第三章 这一行像标题但不是", 0)];
    const toc = await processManuscript(await epub(), { ...DEFAULT_PROCESS_OPTIONS, lineOverrides });
    expect(toc.chapters.map((c) => c.title)).not.toContain("第三章 这一行像标题但不是");
  });

  it("清洗后找回的标题不足 2 个时改用规则识别", async () => {
    const draft = await processManuscript(await book(three), { ...DEFAULT_PROCESS_OPTIONS, filterWords: ["章"] });
    expect(draft.epub).toEqual({ tocSize: 0, byToc: false });
  });

  it("只有符号的目录项照样成章", async () => {
    const draft = await processManuscript(await book([["序", "<p>序的正文。</p>"], ["※", "<p>※</p><p>番外正文。</p>"]]), DEFAULT_PROCESS_OPTIONS);
    expect(draft.chapters.map((c) => c.title)).toEqual(["序", "※"]);
  });
});
