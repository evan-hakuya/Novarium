import { describe, expect, it } from "vitest";
import { addTextEdit, addTextEdits, setLineKind } from "./edits";
import { lineOverrideKey, manualOverrideKey } from "./line-review";
import {
  DEFAULT_PROCESS_OPTIONS,
  MAX_REPLACE_RULE_LENGTH,
  MAX_REPLACE_RULES,
  MAX_TEXT_EDIT_LENGTH,
  MAX_TEXT_EDITS,
  parseProcessOptions,
  type ProcessOptions,
} from "./options";
import { processManuscript } from "./process";
import { findCandidateLines } from "./split";
import { utf8 } from "./test-helpers";

const raw = ["第一章 开端", "他推开门。", "……", "第二章 继续", "……", "她笑了。", "请假条", "今天停更一天。", "第三章 结尾", "完。"].join("\n");
const process = (patch: Partial<ProcessOptions>) => processManuscript(utf8(raw), { ...DEFAULT_PROCESS_OPTIONS, ...patch });
const titles = (book: Awaited<ReturnType<typeof process>>) => book.chapters.map((c) => [c.title, c.number]);
const bodyLines = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean);

describe("手动修改的校验", () => {
  const parse = (patch: Record<string, unknown>) => parseProcessOptions({ ...DEFAULT_PROCESS_OPTIONS, ...patch });

  it("早期保存的整理选项没有这两项，视为没有手动修改", () => {
    const { textEdits: _t, replaceRules: _r, ...old } = DEFAULT_PROCESS_OPTIONS;
    const parsed = parseProcessOptions(old);
    expect(parsed.ok && [parsed.options.textEdits, parsed.options.replaceRules]).toEqual([[], []]);
  });

  it("接受上限以内的修改，只保留已知字段", () => {
    const parsed = parse({
      textEdits: [{ line: "他推开门。", occurrence: 0, text: "x".repeat(MAX_TEXT_EDIT_LENGTH), extra: 1 }],
      replaceRules: [{ find: "a".repeat(MAX_REPLACE_RULE_LENGTH), replace: "" }],
    });
    expect(parsed.ok && parsed.options.textEdits[0]).toEqual({ line: "他推开门。", occurrence: 0, text: "x".repeat(MAX_TEXT_EDIT_LENGTH) });
  });

  it.each([
    ["正文修改超过条数上限", { textEdits: Array.from({ length: MAX_TEXT_EDITS + 1 }, () => ({ line: "a", occurrence: 0, text: "" })) }],
    ["修改后的文字超长", { textEdits: [{ line: "a", occurrence: 0, text: "x".repeat(MAX_TEXT_EDIT_LENGTH + 1) }] }],
    ["定位的行带首尾空白", { textEdits: [{ line: " a", occurrence: 0, text: "" }] }],
    ["定位的行含换行", { textEdits: [{ line: "a\nb", occurrence: 0, text: "" }] }],
    ["出现次序为负数", { textEdits: [{ line: "a", occurrence: -1, text: "" }] }],
    ["替换规则超过条数上限", { replaceRules: Array.from({ length: MAX_REPLACE_RULES + 1 }, () => ({ find: "a", replace: "b" })) }],
    ["查找词超长", { replaceRules: [{ find: "a".repeat(MAX_REPLACE_RULE_LENGTH + 1), replace: "" }] }],
    ["查找词为空", { replaceRules: [{ find: "", replace: "b" }] }],
    ["替换词含换行", { replaceRules: [{ find: "a", replace: "b\nc" }] }],
    // 40 条 1 万汉字的修改约 1.2 MB，超过 D1 一行能放下的安全上限。
    ["合计超过字节上限", { textEdits: Array.from({ length: 40 }, () => ({ line: "a", occurrence: 0, text: "字".repeat(MAX_TEXT_EDIT_LENGTH) })) }],
  ])("拒绝：%s", (_name, patch) => {
    expect(parse(patch).ok).toBe(false);
  });
});

describe("套用手动修改", () => {
  it("重命名标题行后重新读取章节号；改正文、拆成多段、删除一行", async () => {
    const book = await process({
      textEdits: [
        { line: "第三章 结尾", occurrence: 0, text: "第九章 新名" },
        { line: "他推开门。", occurrence: 0, text: "他推开门，\n走了进来。" },
        { line: "她笑了。", occurrence: 0, text: "  " },
      ],
    });
    expect(titles(book)).toEqual([
      ["第一章 开端", 1],
      ["第二章 继续", 2],
      ["第九章 新名", 9],
    ]);
    // 拆出的段沿用原行的缩进，段之间与原文一样隔一个空行。
    expect(book.text).toContain("　　他推开门，\n\n　　走了进来。\n\n　　……");
    expect(book.text).not.toContain("她笑了");
    expect(book.text).not.toMatch(/\n\n\n/);
    expect(book.orphans).toEqual({ textEdits: [], lineOverrides: [] });
  });

  it("只改第 N 次出现的那一行；同一行可以改了再改", async () => {
    const book = await process({
      textEdits: [
        { line: "……", occurrence: 1, text: "第二处" },
        { line: "第二处", occurrence: 0, text: "第二处，再改" },
      ],
    });
    expect(bodyLines(book.text)).toEqual(expect.arrayContaining(["……", "第二处，再改"]));
    expect(bodyLines(book.text).indexOf("……")).toBeLessThan(bodyLines(book.text).indexOf("第二处，再改"));
  });

  it("替换规则在正文修改之前执行，替换词按原样写入；新增的替换规则可以让正文修改失效", async () => {
    const book = await process({ replaceRules: [{ find: "笑", replace: "$&哭" }], textEdits: [{ line: "她笑了。", occurrence: 0, text: "改" }] });
    expect(book.text).toContain("她$&哭了。");
    expect(book.orphans.textEdits).toEqual([0]);
  });

  it("找不到那一行的正文修改与手动修正是失效的手动修改，AI 修正不算", async () => {
    const book = await process({
      textEdits: [{ line: "不存在的一行", occurrence: 0, text: "x" }, { line: "完。", occurrence: 0, text: "完了。" }],
      lineOverrides: [manualOverrideKey("chapter", "没有这行", 0), lineOverrideKey("chapter", "也没有这行", 0), manualOverrideKey("notice", "请假条", 0)],
    });
    expect(book.orphans).toEqual({ textEdits: [0], lineOverrides: [manualOverrideKey("chapter", "没有这行", 0)] });
    expect(book.text).toContain("完了。");
  });

  it("同一行上手动修正优先于 AI 修正，与记录的先后无关", async () => {
    for (const lineOverrides of [
      [lineOverrideKey("body", "第二章 继续", 0), manualOverrideKey("chapter", "第二章 继续", 0)],
      [manualOverrideKey("chapter", "第二章 继续", 0), lineOverrideKey("body", "第二章 继续", 0)],
    ]) {
      expect(titles(await process({ lineOverrides }))).toContainEqual(["第二章 继续", 2]);
    }
    // 反例：只有 AI 修正时照常生效。
    expect(titles(await process({ lineOverrides: [lineOverrideKey("body", "第二章 继续", 0)] }))).not.toContainEqual(["第二章 继续", 2]);
  });

  it("手动修正过、手动改过的行不交给 AI 复核", async () => {
    const base = await process({});
    expect(findCandidateLines(base.text, DEFAULT_PROCESS_OPTIONS).map((c) => c.text)).toContain("请假条");
    const options = { ...DEFAULT_PROCESS_OPTIONS, lineOverrides: [manualOverrideKey("notice", "请假条", 0)], textEdits: [{ line: "第三章 结尾", occurrence: 0, text: "第三章 终" }] };
    const book = await processManuscript(utf8(raw), options);
    const texts = findCandidateLines(book.text, options).map((c) => c.text);
    expect(texts).not.toContain("请假条");
    expect(texts).not.toContain("第三章 终");
    expect(texts).toContain("第一章 开端");
  });
});

describe("addTextEdit", () => {
  it("先设为章节再重命名，结构修改跟着新标题走", async () => {
    let options: ProcessOptions = { ...DEFAULT_PROCESS_OPTIONS, lineOverrides: [manualOverrideKey("chapter", "请假条", 0)] };
    const { text } = await processManuscript(utf8(raw), options);
    options = addTextEdit(options, text, { line: "请假条", occurrence: 0, text: "第二章半 请假" })!;
    expect(options.lineOverrides).toEqual([manualOverrideKey("chapter", "第二章半 请假", 0)]);
    const book = await processManuscript(utf8(raw), options);
    expect(book.chapters.map((c) => c.title)).toContain("第二章半 请假");
    expect(book.orphans).toEqual({ textEdits: [], lineOverrides: [] });
  });

  it("智能分段会合并的短行，设为章节再重命名后，下次整理仍然有效", async () => {
    // 「门外」不是标题、也不含公告用词，智能分段时会并进下一行；行级修正让它单独成行。
    const manuscript = utf8(["第一章 开端", "他走到", "门外", "看见了她。", "第二章 继续", "完。"].join("\n"));
    let options: ProcessOptions = { ...DEFAULT_PROCESS_OPTIONS, smartLineBreak: true, lineOverrides: [manualOverrideKey("chapter", "门外", 0)] };
    const { text, chapters } = await processManuscript(manuscript, options);
    expect(chapters.map((c) => c.title)).toContain("门外");
    options = addTextEdit(options, text, { line: "门外", occurrence: 0, text: "第一章半 门外" })!;
    const book = await processManuscript(manuscript, options);
    expect(book.chapters.map((c) => c.title)).toContain("第一章半 门外");
    expect(book.orphans).toEqual({ textEdits: [], lineOverrides: [] });
  });

  it("改掉两个同文字行中的第一个，指向第二个的记录改用新的出现次序；删除的行去掉它的记录", async () => {
    let options: ProcessOptions = {
      ...DEFAULT_PROCESS_OPTIONS,
      lineOverrides: [lineOverrideKey("notice", "……", 1), manualOverrideKey("notice", "她笑了。", 0)],
      lineIgnores: [lineOverrideKey("chapter", "……", 1)],
    };
    const { text } = await processManuscript(utf8(raw), options);
    options = addTextEdit(options, text, { line: "……", occurrence: 0, text: "省略" })!;
    expect(options.lineOverrides).toEqual([lineOverrideKey("notice", "……", 0), manualOverrideKey("notice", "她笑了。", 0)]);
    expect(options.lineIgnores).toEqual([lineOverrideKey("chapter", "……", 0)]);
    const after = (await processManuscript(utf8(raw), options)).text;
    options = addTextEdit(options, after, { line: "她笑了。", occurrence: 0, text: "" })!;
    expect(options.lineOverrides).toEqual([lineOverrideKey("notice", "……", 0)]);
  });

  it("改成与后面某行相同的文字时，那一行的记录改用新的出现次序；无关的记录不变", () => {
    const text = ["第一章 开端", "甲", "乙", "……"].join("\n");
    const options: ProcessOptions = {
      ...DEFAULT_PROCESS_OPTIONS,
      lineOverrides: [lineOverrideKey("notice", "……", 0), lineOverrideKey("chapter", "乙", 0)],
    };
    expect(addTextEdit(options, text, { line: "甲", occurrence: 0, text: "……" })!.lineOverrides).toEqual([
      lineOverrideKey("notice", "……", 1),
      lineOverrideKey("chapter", "乙", 0),
    ]);
    expect(addTextEdit(options, text, { line: "甲", occurrence: 0, text: "丙" })!.lineOverrides).toBe(options.lineOverrides);
  });

  it("达到条数上限时不记录；指向不存在的行时抛出", async () => {
    const full = { ...DEFAULT_PROCESS_OPTIONS, textEdits: Array.from({ length: MAX_TEXT_EDITS }, () => ({ line: "a", occurrence: 0, text: "" })) };
    expect(addTextEdit(full, "a", { line: "a", occurrence: 0, text: "b" })).toBeNull();
    expect(() => addTextEdit(DEFAULT_PROCESS_OPTIONS, "a\nb", { line: "a", occurrence: 1, text: "c" })).toThrow();
  });
});

describe("setLineKind", () => {
  it("记成手动行级修正，同一行再设一次时替换原来的手动修正，AI 修正保留", async () => {
    const ai = lineOverrideKey("notice", "请假条", 0);
    let options: ProcessOptions = setLineKind({ ...DEFAULT_PROCESS_OPTIONS, lineOverrides: [ai] }, "请假条", 0, "chapter")!;
    expect(options.lineOverrides).toEqual([ai, manualOverrideKey("chapter", "请假条", 0)]);
    expect(titles(await process(options))).toContainEqual(["请假条", null]);
    options = setLineKind(options, "请假条", 0, "volume")!;
    expect(options.lineOverrides).toEqual([ai, manualOverrideKey("volume", "请假条", 0)]);
    // 取消分章：标题行变回正文，这一章并入上一章。
    const cancelled = await process(setLineKind(DEFAULT_PROCESS_OPTIONS, "第二章 继续", 0, "body")!);
    expect(cancelled.chapters.map((c) => c.title)).toEqual(["第一章 开端", "第三章 结尾"]);
    expect(bodyLines(cancelled.text)).toContain("第二章 继续");
  });

  it("行级修正条数或 key 长度到上限时返回 null", () => {
    const full = { ...DEFAULT_PROCESS_OPTIONS, lineOverrides: Array.from({ length: 20_000 }, (_, i) => lineOverrideKey("body", `行${i}`, 0)) };
    expect(setLineKind(full, "请假条", 0, "chapter")).toBeNull();
    expect(setLineKind(DEFAULT_PROCESS_OPTIONS, "长".repeat(300), 0, "chapter")).toBeNull();
  });
});

describe("addTextEdits", () => {
  it("一次记多条等同于逐条 addTextEdit：重新指向的记录、删行、改标题都一样；超上限时整批不记", async () => {
    const options: ProcessOptions = {
      ...DEFAULT_PROCESS_OPTIONS,
      lineOverrides: [lineOverrideKey("notice", "……", 1), manualOverrideKey("notice", "她笑了。", 0)],
      lineIgnores: [lineOverrideKey("chapter", "……", 1)],
    };
    const { text } = await processManuscript(utf8(raw), options);
    const edits = [
      { line: "今天停更一天。", occurrence: 0, text: "" },
      { line: "她笑了。", occurrence: 0, text: "她哭了。" },
      { line: "……", occurrence: 0, text: "省略" },
      { line: "第一章 开端", occurrence: 0, text: "第一章 起点" },
    ];
    let one: ProcessOptions = options;
    let current = text;
    for (const e of edits) {
      one = addTextEdit(one, current, e)!;
      current = (await processManuscript(utf8(raw), one)).text;
    }
    expect(addTextEdits(options, text, edits)).toEqual(one);
    const nearlyFull = { ...options, textEdits: Array.from({ length: MAX_TEXT_EDITS - 1 }, () => ({ line: "a", occurrence: 0, text: "" })) };
    expect(addTextEdits(nearlyFull, text, edits)).toBeNull();
  });
});
