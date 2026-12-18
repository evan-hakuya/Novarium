import { describe, expect, it } from "vitest";
import { cleanText } from "./clean";
import { DEFAULT_PROCESS_OPTIONS } from "./options";

describe("cleanText", () => {
  it("保留段内注脚；段落以注脚结尾时按注脚前的文字判断结尾，不与下一段合并", async () => {
    const text = ["第1章 开始", "卡哇伊<note>日语，好可爱。</note>！他说。", "他看见了阿尼玛。<note>心理学名词</note>", "下一段", "没写完<note>注</note>", "接着写。"].join("\n");
    const out = await cleanText(text, { ...DEFAULT_PROCESS_OPTIONS, smartLineBreak: true, indent: false });
    expect(out.split("\n").filter(Boolean)).toEqual([
      "第1章 开始",
      "卡哇伊<note>日语，好可爱。</note>！他说。",
      "他看见了阿尼玛。<note>心理学名词</note>",
      "下一段没写完<note>注</note>接着写。",
    ]);
  });
});
