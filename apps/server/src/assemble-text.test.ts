import { describe, expect, it } from "vitest";
import { assembleText, toDownloadText, type AssembleChapter } from "./assemble-text";

const encoder = new TextEncoder();

/** 按给定的字节大小切块，模拟存储返回的数据流。 */
function streamOf(text: string, size: number) {
  const bytes = encoder.encode(text);
  return new ReadableStream<Uint8Array>({
    start(ctl) {
      for (let at = 0; at < bytes.byteLength; at += size) ctl.enqueue(bytes.slice(at, at + size));
      ctl.close();
    },
  });
}

/** 按原文里的正文片段算出章节的字节区间。 */
function at(text: string, body: string, title: string, volume: string | null = null): AssembleChapter {
  const start = encoder.encode(text.slice(0, text.indexOf(body))).byteLength;
  return { title, volume, byteOffset: start, byteLength: body ? encoder.encode(body).byteLength : 0 };
}

describe("assembleText", () => {
  const text = "第一卷 起\n第1张 开端\n　　正文一。\n第2章 继续\n　　正文二，\n　　还有一行。\n第二卷 承\n第3章 结尾\n　　正文三。";
  const chapters = [
    at(text, "　　正文一。\n", "第1章 开端", "第一卷 起"),
    at(text, "　　正文二，\n　　还有一行。\n", "第2章 继续", "第一卷 起"),
    at(text, "　　正文三。", "第3章 结尾", "第二卷 承"),
  ];
  const expected =
    "书名\n作者：某人\n\n第一卷 起\n\n第1章 开端\n\n　　正文一。\n\n第2章 继续\n\n　　正文二，\n　　还有一行。\n\n第二卷 承\n\n第3章 结尾\n\n　　正文三。";

  it("用索引里的标题，卷名只在卷开始处写一次，不论数据怎么切块", async () => {
    for (const size of [1, 2, 3, 7, 1000]) {
      const out = await new Response(assembleText(streamOf(text, size), "书名\n作者：某人\n", chapters)).text();
      expect(out, `size ${size}`).toBe(expected);
    }
  });

  it("空章节在结尾也写出标题", async () => {
    const withEmpty = [...chapters, { title: "后记", volume: "第二卷 承", byteOffset: encoder.encode(text).byteLength, byteLength: 0 }];
    const out = await new Response(assembleText(streamOf(text, 5), "书名\n", withEmpty)).text();
    expect(out.endsWith("　　正文三。\n\n后记\n\n")).toBe(true);
  });

  it("以卷名为标题的卷首章节不重复写卷名", async () => {
    const src = "第一卷 起\n　　卷首语。\n第1章 开端\n　　正文一。";
    const list = [at(src, "　　卷首语。\n", "第一卷 起", "第一卷 起"), at(src, "　　正文一。", "第1章 开端", "第一卷 起")];
    const out = await new Response(assembleText(streamOf(src, 4), "书名\n", list)).text();
    expect(out).toBe("书名\n\n第一卷 起\n\n　　卷首语。\n\n第1章 开端\n\n　　正文一。");
  });
});

describe("toDownloadText", () => {
  it("章末插图去掉后，下一章标题前仍有空行", async () => {
    const src = '　　正文一。\n<img src="a.jpg">\n第2章 继续\n　　正文二。';
    const list = [at(src, '　　正文一。\n<img src="a.jpg">\n', "第1章 开端"), at(src, "　　正文二。", "第2章 继续")];
    const out = await new Response(toDownloadText(assembleText(streamOf(src, 3), "书名\n", list))).text();
    expect(out).toBe("书名\n\n第1章 开端\n\n　　正文一。\n\n第2章 继续\n\n　　正文二。");
  });

  it("去掉相对路径的插图行，https 插图行和章间空行保留，不论怎么切块", async () => {
    const src = '甲\n<img src="OEBPS/a.jpg">\n\n乙\n<img src="https://x.test/b.jpg">\n丙\n　　<img src="c.png">';
    for (const size of [1, 3, 7, 1000]) {
      const out = await new Response(toDownloadText(streamOf(src, size))).text();
      expect(out, `size ${size}`).toBe('甲\n\n乙\n<img src="https://x.test/b.jpg">\n丙\n');
    }
  });

  it("注脚写成「〔注：…〕」，不论怎么切块，最后一行也改写", async () => {
    const src = "甲<note>注一</note>。\n乙<note>注二</note>";
    for (const size of [1, 4, 1000]) {
      const out = await new Response(toDownloadText(streamOf(src, size))).text();
      expect(out, `size ${size}`).toBe("甲〔注：注一〕。\n乙〔注：注二〕");
    }
  });
});
