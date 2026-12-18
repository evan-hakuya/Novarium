import { describe, expect, it } from "vitest";
import { cleanText } from "./clean";
import { DEFAULT_PROCESS_OPTIONS } from "./options";

describe("cleanText", () => {
  it("保留段内注脚；段落以注脚结尾时按注脚前的文字判断结尾，不与下一段合并", async () => {
    const text = ["第1章 开始", "石桥<note>旧时的拱桥。</note>在雾里。", "他走过了石桥。<note>桥名</note>", "下一段", "没写完<note>注</note>", "接着写。"].join("\n");
    const out = await cleanText(text, { ...DEFAULT_PROCESS_OPTIONS, smartLineBreak: true, indent: false });
    expect(out.split("\n").filter(Boolean)).toEqual([
      "第1章 开始",
      "石桥<note>旧时的拱桥。</note>在雾里。",
      "他走过了石桥。<note>桥名</note>",
      "下一段没写完<note>注</note>接着写。",
    ]);
  });

  it("长段拆分不把注脚拆开，过滤词不看注释文字", async () => {
    const long = "雨下了很久。".repeat(40);
    const text = ["第1章 开始", `${long}他停下<note>这里的停下是说他在桥上站了一会儿。随后他又往前走。</note>，${long}`].join("\n");
    const out = await cleanText(text, { ...DEFAULT_PROCESS_OPTIONS, paragraphSplit: true, filterWords: ["随后"] });
    expect(out).toContain("<note>这里的停下是说他在桥上站了一会儿。随后他又往前走。</note>");
  });
});
