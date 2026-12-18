import { DEFAULT_PROCESS_OPTIONS, lineOverrideKey, manualOverrideKey, processManuscript } from "@novarium/core";
import { describe, expect, it } from "vitest";
import {
  canReplaceHit,
  chapterOfLine,
  diffSnippet,
  editParagraph,
  manualEntries,
  manualStep,
  orphanEdits,
  removeOrphans,
  ownHit,
  redoStep,
  renameTitle,
  replaceAll,
  replaceHit,
  setSelectionKind,
  titleLineOf,
  undoStep,
} from "./manual-edits";
import { chapterText } from "./process";
import { searchChapters } from "./search";

const encoder = new TextEncoder();
const raw = encoder.encode(["第一章 甲", "好。", "第二章 乙", "好。", "又一段。"].join("\n"));

async function version(options = DEFAULT_PROCESS_OPTIONS) {
  const draft = await processManuscript(raw, options);
  return { ...draft, text: encoder.encode(draft.text) };
}

describe("undo, redo and the manual edits tab", () => {
  it("replaceAll records one-off edits that keep earlier manual edits valid, titles as renames (#254)", async () => {
    const v = await version();
    // 先手动改一段，再全部替换同一个字：手动修改不失效。
    const manual = editParagraph(DEFAULT_PROCESS_OPTIONS, v, v.chapters[1]!, "又一段。", 0, "又一好段。")!;
    const v1 = await version(manual);
    const next = replaceAll(manual, v1, "好", "妙")!;
    expect(next.replaceRules).toEqual([]);
    const v2 = await version(next);
    expect([v2.orphans.textEdits, new TextDecoder().decode(v2.text).includes("好")]).toEqual([[], false]);
    const body = (c: (typeof v2.chapters)[number]) => chapterText(v2.text, c).split("\n").map((l) => l.trim()).filter(Boolean);
    expect(v2.chapters.map(body)).toEqual([["妙。"], ["妙。", "又一妙段。"]]);

    // 已是替换词一部分的命中不能替换；替换词等于查找词时不算（#262）。
    const hits = searchChapters(v.chapters, (o) => chapterText(v.text, v.chapters[o]!), "好").hits;
    const grownV = await version(replaceAll(DEFAULT_PROCESS_OPTIONS, v, "好", "好好")!);
    const grownHits = searchChapters(grownV.chapters, (o) => chapterText(grownV.text, grownV.chapters[o]!), "好").hits;
    expect(grownHits.map((h) => ownHit(grownV, h, "好", "好好"))).toEqual(grownHits.map(() => true));
    expect(grownHits.some((h) => canReplaceHit(grownV, h, "好", "好好"))).toBe(false);
    expect(replaceHit(DEFAULT_PROCESS_OPTIONS, grownV, grownHits[0]!, "好", "好好")).toBeUndefined();
    expect(ownHit(v, hits[0]!, "好", "好")).toBe(false);
    // 替换词含查找词：再全部替换一次没有变化（#262）。
    const grown = replaceAll(DEFAULT_PROCESS_OPTIONS, v, "好", "好好")!;
    expect(replaceAll(grown, await version(grown), "好", "好好")).toBe(grown);

    const renamed = await version(replaceAll(DEFAULT_PROCESS_OPTIONS, v, "乙", "丙")!);
    expect(renamed.chapters.map((c) => c.title)).toEqual(["第一章 甲", "第二章 丙"]);
  });

  it("replaceAll scoped to one chapter leaves the others alone, titles included (#356)", async () => {
    const v = await version();
    // 两章都有同样的一行「好。」：只换第二章那一行（全书第 2 次出现）。
    const scoped = await version(replaceAll(DEFAULT_PROCESS_OPTIONS, v, "好", "妙", v.chapters[1]!.order)!);
    const body = (c: (typeof scoped.chapters)[number]) => chapterText(scoped.text, c).split("\n").map((l) => l.trim()).filter(Boolean);
    expect(scoped.chapters.map(body)).toEqual([["好。"], ["妙。", "又一段。"]]);
    const titles = await version(replaceAll(DEFAULT_PROCESS_OPTIONS, v, "章", "回", v.chapters[0]!.order)!);
    expect(titles.chapters.map((c) => c.title)).toEqual(["第一回 甲", "第二章 乙"]);
  });

  it("undo/redo a split-and-set pair as one step, keeping a later AI fix; entries list and jump", async () => {
    const v = await version();
    const step1 = setSelectionKind(DEFAULT_PROCESS_OPTIONS, v, v.chapters[1]!, "又一段。", 0, 1, 4, "chapter")!;
    expect(step1.textEdits).toHaveLength(1);
    const step = manualStep(DEFAULT_PROCESS_OPTIONS, step1);
    const ai = lineOverrideKey("notice", "好。", 0);
    const later = { ...step1, lineOverrides: [...step1.lineOverrides, ai] };
    const undone = undoStep(later, step);
    expect([undone.textEdits, undone.lineOverrides]).toEqual([[], [ai]]);
    const redone = redoStep(undone, step);
    expect(redone.textEdits).toEqual(step1.textEdits);
    expect(new Set(redone.lineOverrides)).toEqual(new Set(later.lineOverrides));

    const entries = manualEntries({ ...step1, replaceRules: [{ find: "好", replace: "" }] });
    // 拆行和设为章节是一次操作，合成一条（#243）。
    expect(entries.map((e) => [e.kind, e.text, e.line])).toEqual([
      ["结构修改", "从 「又一段。」 拆出 「一段。」 设为章节", { text: "一段。", occurrence: 0 }],
      ["替换规则", "全部 「好」 替换为 空（删除）", null],
    ]);
    const after = await version(step1);
    expect(chapterOfLine(after, "一段。")).toBe(2);
    expect(chapterOfLine(after, "又")).toBe(1);
    expect(chapterOfLine(after, "好。", 1)).toBe(1);
    // 只撤销拆行那条正文修改：指向拆出部分的结构修改一起撤销，不留下失效的修改。
    const split = manualEntries(step1)[0]!;
    expect(split.remove(step1)).toMatchObject({ textEdits: [], lineOverrides: [] });
  });

  it("lists a rename as one row, and a plain edit with the changed part", async () => {
    const v = await version();
    const at = titleLineOf(v, v.chapters[1]!, "chapter")!;
    const renamed = renameTitle(DEFAULT_PROCESS_OPTIONS, v, at, "chapter", "第二章 丙")!;
    const edited = editParagraph(renamed, v, v.chapters[1]!, "又一段。", 0, "又改了一段。")!;
    const entries = manualEntries(edited);
    // 最新的在前（#268）。
    expect(entries.map((e) => [e.kind, e.text])).toEqual([
      ["正文修改", "把 「又一段。」 改为 「又改了一段。」"],
      ["结构修改", "把 「第二章 乙」 改为 「第二章 丙」 并设为章节"],
    ]);
    expect(entries[0]!.diff).toEqual({ head: "又", removed: "", added: "改了", tail: "一段。" });
    expect(entries[1]!.remove(edited)).toMatchObject({ textEdits: [edited.textEdits[1]], lineOverrides: [] });
  });

  it("diffSnippet keeps only the changed part with short context", () => {
    expect(diffSnippet("一二三四五六七八九十", "一二三四X六七八九十", 2)).toEqual({ head: "…三四", removed: "五", added: "X", tail: "六七…" });
    expect(diffSnippet("删掉的一段", "", 2)).toEqual({ head: "", removed: "删掉的一段", added: "", tail: "" });
    // 代理对不被切开。
    expect(diffSnippet("𠀀𠀁甲", "𠀀𠀁乙", 1)).toEqual({ head: "…𠀁", removed: "甲", added: "乙", tail: "" });
  });

  it("restores a removed edit at its old position, so ordered edits still apply in order", () => {
    const a = { line: "好。", occurrence: 0, text: "很好。" };
    const b = { line: "很好。", occurrence: 0, text: "非常好。" };
    const both = { ...DEFAULT_PROCESS_OPTIONS, textEdits: [a, b] };
    const withoutA = { ...both, textEdits: [b] };
    const step = manualStep(both, withoutA);
    expect(undoStep(withoutA, step).textEdits).toEqual([a, b]);
    // 之后又加了一条，撤销仍插回原位。
    const c = { line: "又一段。", occurrence: 0, text: "" };
    expect(undoStep({ ...withoutA, textEdits: [b, c] }, step).textEdits).toEqual([a, b, c]);
  });

});

describe("replaceHit", () => {
  it("只替换那一处：第二章的第一个「好。」，以及章节标题中的结果", async () => {
    const v = await version();
    const hits = searchChapters(v.chapters, (o) => chapterText(v.text, v.chapters[o]!), "好").hits;
    const second = hits.find((h) => h.order === 1 && h.kind === "body")!;
    const next = replaceHit(DEFAULT_PROCESS_OPTIONS, v, second, "好", "很好")!;
    expect(next.textEdits).toEqual([{ line: "好。", occurrence: 1, text: "很好。" }]);
    const title = searchChapters(v.chapters, (o) => chapterText(v.text, v.chapters[o]!), "乙").hits[0]!;
    const renamed = replaceHit(DEFAULT_PROCESS_OPTIONS, v, title, "乙", "丙")!;
    expect((await version(renamed)).chapters.map((c) => c.title)).toEqual(["第一章 甲", "第二章 丙"]);
  });

  it("前言没有标题行、替换后标题为空时不能替换；标题中的查找词全部换掉；整段替换为空时删除这一段", async () => {
    const book = encoder.encode(["开头的话说在前面。", "第一章 乙乙", "好。", "又一段。"].join("\n"));
    const load = async (options = DEFAULT_PROCESS_OPTIONS) => {
      const d = await processManuscript(book, options);
      return { ...d, text: encoder.encode(d.text) };
    };
    const v = await load();
    const search = (q: string) => searchChapters(v.chapters, (o) => chapterText(v.text, v.chapters[o]!), q).hits;
    const preface = search("前言")[0]!;
    expect(canReplaceHit(v, preface, "前言", "序")).toBe(false);
    expect(replaceHit(DEFAULT_PROCESS_OPTIONS, v, preface, "前言", "序")).toBeUndefined();
    const title = search("乙")[0]!;
    expect(canReplaceHit(v, title, "第一章 乙乙", "")).toBe(false);
    const renamed = replaceHit(DEFAULT_PROCESS_OPTIONS, v, title, "乙", "丙")!;
    expect((await load(renamed)).chapters.map((c) => c.title)).toEqual(["前言", "第一章 丙丙"]);
    const deleted = replaceHit(DEFAULT_PROCESS_OPTIONS, v, search("好。")[0]!, "好。", "")!;
    expect(deleted.textEdits).toEqual([{ line: "好。", occurrence: 0, text: "" }]);
  });
});

describe("editParagraph", () => {
  it("按全书定位：第二章的第一个「好。」是全书第二次出现", async () => {
    const v = await version();
    const next = editParagraph(DEFAULT_PROCESS_OPTIONS, v, v.chapters[1]!, "好。", 0, "不好。")!;
    expect(next.textEdits).toEqual([{ line: "好。", occurrence: 1, text: "不好。" }]);
    const after = await processManuscript(raw, next);
    expect(after.text).toMatch(/好。[\s\S]*不好。/);
  });
});

describe("manualStep other options", () => {
  it("records changed non-edit options and puts them back on undo and redo (#276)", () => {
    const before = { ...DEFAULT_PROCESS_OPTIONS, smartLineBreak: false };
    const after = { ...before, smartLineBreak: true };
    const step = manualStep(before, after);
    expect(step.other).toEqual({ before: { smartLineBreak: false }, after: { smartLineBreak: true } });
    expect(undoStep(after, step).smartLineBreak).toBe(false);
    expect(redoStep(before, step).smartLineBreak).toBe(true);
    expect(manualStep(before, { ...before, textEdits: [] }).other).toBeUndefined();
  });
});

describe("orphanEdits", () => {
  it("列出失效的正文修改与手动修正，删除后不再失效", async () => {
    const options = {
      ...DEFAULT_PROCESS_OPTIONS,
      textEdits: [{ line: "没有这一段", occurrence: 0, text: "" }, { line: "又一段。", occurrence: 0, text: "再一段。" }],
      lineOverrides: [manualOverrideKey("chapter", "没有这一行", 0)],
    };
    const v = await version(options);
    const list = orphanEdits(options, v.orphans);
    expect(list.map((o) => o.text)).toEqual(["删除 「没有这一段」", "把 「没有这一行」 设为章节"]);
    const cleaned = removeOrphans(options, list);
    expect((await version(cleaned)).orphans).toEqual({ textEdits: [], lineOverrides: [] });
    expect(cleaned.textEdits).toEqual([{ line: "又一段。", occurrence: 0, text: "再一段。" }]);
  });

  it("merges edits chained on one line into one orphan and removes them together (#263)", async () => {
    const options = {
      ...DEFAULT_PROCESS_OPTIONS,
      textEdits: [
        { line: "没有这一段", occurrence: 0, text: "改一次" },
        { line: "改一次", occurrence: 0, text: "改两次" },
        { line: "又一段。", occurrence: 0, text: "再一段。" },
      ],
    };
    const v = await version(options);
    const list = orphanEdits(options, v.orphans);
    expect(list.map((o) => [o.text, o.keys])).toEqual([["把 「没有这一段」 改为 「改两次」（连续修改 2 次）", ["text:0", "text:1"]]]);
    expect(list[0]!.remove(options).textEdits).toEqual([{ line: "又一段。", occurrence: 0, text: "再一段。" }]);
  });
});

describe("titleLineOf / renameTitle / setSelectionKind", () => {
  const book = encoder.encode(
    ["开头的话说在前面。", "第一卷 风起", "卷首语写在这里。", "第一章 甲", "他推开门走了进去。", "第二章 乙", "她在窗边看书。", "第二卷 云涌", "第三章 丙", "他们沿着河岸往前走。", "第四章 丁", "他说，好的，我们走吧。"].join("\n"),
  );
  async function load(options = DEFAULT_PROCESS_OPTIONS) {
    const draft = await processManuscript(book, options);
    return { ...draft, text: encoder.encode(draft.text) };
  }
  const titles = async (options: typeof DEFAULT_PROCESS_OPTIONS) => (await load(options)).chapters.map((c) => [c.title, c.volume, c.notice]);

  it("finds chapter and volume title lines, and has none for the preface and the volume head chapter", async () => {
    const v = await load();
    const [preface, volumeHead, first, , third] = v.chapters;
    expect(v.chapters.map((c) => c.title)).toEqual(["前言", "第一卷 风起", "第一章 甲", "第二章 乙", "第三章 丙", "第四章 丁"]);
    expect(titleLineOf(v, preface!, "chapter")).toBeNull();
    expect(titleLineOf(v, volumeHead!, "chapter")).toBeNull();
    expect(titleLineOf(v, volumeHead!, "volume")).toEqual({ line: "第一卷 风起", occurrence: 0 });
    expect(titleLineOf(v, first!, "chapter")).toEqual({ line: "第一章 甲", occurrence: 0 });
    expect(titleLineOf(v, third!, "volume")).toEqual({ line: "第二卷 云涌", occurrence: 0 });
  });

  it("renames a chapter or volume to a title the rules would not detect, and it keeps its kind", async () => {
    const v = await load();
    const chapter = renameTitle(DEFAULT_PROCESS_OPTIONS, v, titleLineOf(v, v.chapters[3]!, "chapter")!, "chapter", "插曲")!;
    expect((await titles(chapter))[3]).toEqual(["插曲", "第一卷 风起", false]);
    const volume = renameTitle(DEFAULT_PROCESS_OPTIONS, v, titleLineOf(v, v.chapters[4]!, "volume")!, "volume", "下篇")!;
    expect((await titles(volume)).slice(4)).toEqual([
      ["第三章 丙", "下篇", false],
      ["第四章 丁", "下篇", false],
    ]);
  });

  it("splits a line to set the selected part, or sets a whole line", async () => {
    const v = await load();
    const raw = "　　他说，好的，我们走吧。";
    const part = setSelectionKind(DEFAULT_PROCESS_OPTIONS, v, v.chapters[5]!, raw, 0, 5, raw.length, "chapter")!;
    expect((await titles(part)).slice(-2)).toEqual([
      ["第四章 丁", "第二卷 云涌", false],
      ["好的，我们走吧。", "第二卷 云涌", false],
    ]);
    expect(new TextDecoder().decode((await load(part)).text)).toContain("他说，");
    const whole = setSelectionKind(DEFAULT_PROCESS_OPTIONS, v, v.chapters[3]!, "　　她在窗边看书。", 0, 0, 9, "notice")!;
    expect(whole.textEdits).toEqual([]);
    expect((await titles(whole))[4]).toEqual(["她在窗边看书。", "第一卷 风起", true]);
  });
});
