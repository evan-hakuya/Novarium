import { DEFAULT_PROCESS_OPTIONS, manualOverrideKey, processManuscript } from "@novarium/core";
import { describe, expect, it } from "vitest";
import { editParagraph, orphanEdits } from "./manual-edits";

const encoder = new TextEncoder();
const raw = encoder.encode(["第一章 甲", "好。", "第二章 乙", "好。", "又一段。"].join("\n"));

async function version(options = DEFAULT_PROCESS_OPTIONS) {
  const draft = await processManuscript(raw, options);
  return { ...draft, text: encoder.encode(draft.text) };
}

describe("editParagraph", () => {
  it("按全书定位：第二章的第一个「好。」是全书第二次出现", async () => {
    const v = await version();
    const next = editParagraph(DEFAULT_PROCESS_OPTIONS, v, v.chapters[1]!, "好。", 0, "不好。")!;
    expect(next.textEdits).toEqual([{ line: "好。", occurrence: 1, text: "不好。" }]);
    const after = await processManuscript(raw, next);
    expect(after.text).toMatch(/好。[\s\S]*不好。/);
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
    const cleaned = list.reduce((o, item) => item.remove(o), options);
    expect((await version(cleaned)).orphans).toEqual({ textEdits: [], lineOverrides: [] });
    expect(cleaned.textEdits).toEqual([{ line: "又一段。", occurrence: 0, text: "再一段。" }]);
  });
});
