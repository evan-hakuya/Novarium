import { describe, expect, it } from "vitest";
import { notePattern, notesAsText, shelveNotes } from "./note";

describe("注脚", () => {
  it("中途开始另一次匹配时，两次匹配的位置互不影响", () => {
    const text = "甲<note>一</note><note></note>乙<note>残缺";
    const first = notePattern();
    expect(first.exec(text)?.[1]).toBe("一");
    expect([...text.matchAll(notePattern())].map((match) => match[1])).toEqual(["一", ""]);
    expect(first.exec(text)?.[1]).toBe("");
  });

  it("notesAsText 改写每一条注脚", () => {
    expect(notesAsText("甲<note>一</note>乙<note>二</note>")).toBe("甲〔注：一〕乙〔注：二〕");
    expect(notesAsText("没有注脚")).toBe("没有注脚");
  });

  it("shelveNotes 换成编号后能换回原文，注释本身是数字也不混淆", () => {
    const { text, restore } = shelveNotes("甲<note>12</note>乙<note>说明。</note>");
    expect(text).toBe("甲<note>0</note>乙<note>1</note>");
    expect(restore(`　　${text}\n`)).toBe("　　甲<note>12</note>乙<note>说明。</note>\n");
  });
});
