import { describe, expect, it } from "vitest";
import { convertEpub, createZipWriter, openZip } from "@novarium/core";
import type { BookFiles } from "@/api/backup";
import { createEpub } from "./epub-export";

const enc = new TextEncoder();
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
type Draft = { title: string; volume?: string; text: string };

function files(drafts: Draft[], over: Partial<BookFiles> = {}, book: object = {}): BookFiles {
  let at = 0;
  const chapters = drafts.map(({ title, volume = null, text }, order) => {
    const byteLength = enc.encode(text).length;
    at += byteLength;
    return { order, title, volume, number: null, notice: false, byteOffset: at - byteLength, byteLength };
  });
  return {
    record: {
      book: { id: "00000000-0000-4000-8000-000000000000", title: "测试 <书>", author: "甲 & 乙", intro: "一。\n\n二。", tags: ["奇幻"], genre: "玄幻", subgenre: null, ...book },
      version: { id: "v", createdAt: "2026-01-02T03:04:05.678Z" },
      chapters,
    } as unknown as BookFiles["record"],
    original: enc.encode("TXT 原稿"),
    text: enc.encode(drafts.map((d) => d.text).join("")),
    cover: null,
    ...over,
  };
}

async function open(input: BookFiles) {
  const bytes = new Uint8Array(await (await createEpub(input)).arrayBuffer());
  const zip = openZip(bytes);
  const read = async (name: string) => {
    const data = await zip.read(`OEBPS/${name}`);
    return data && new TextDecoder().decode(data);
  };
  return { bytes, zip, read };
}

async function epubWith(entries: Record<string, Uint8Array>) {
  const zip = createZipWriter();
  const parts: Uint8Array[] = [];
  for (const [name, data] of Object.entries(entries)) parts.push(...(await zip.add(name, data)));
  return new Uint8Array(await new Blob([...parts, ...zip.finish()] as Uint8Array<ArrayBuffer>[]).arrayBuffer());
}

describe("createEpub", () => {
  it("第一项是不压缩的 mimetype", async () => {
    const { bytes } = await open(files([{ title: "第一章", text: "正文" }]));
    expect(bytes[8]).toBe(0);
    expect(new TextDecoder().decode(bytes.subarray(30, 58))).toBe("mimetypeapplication/epub+zip");
  });

  it("目录按卷分两级，卷外的章在第一级；以卷名为标题的章就是卷名页", async () => {
    const { read } = await open(
      files([
        { title: "前言", text: "序" },
        { title: "第一章 甲", volume: "卷一", text: "1" },
        { title: "卷二", volume: "卷二", text: "卷首" },
        { title: "第二章 乙", volume: "卷二", text: "2" },
        { title: "后记", text: "3" },
      ]),
    );
    const nav = (await read("nav.xhtml"))!.replace(/<a href="([^"]+)">([^<]+)<\/a>/g, "$2=$1").replace(/\n/g, "");
    expect(nav).toContain(
      "<ol><li>前言=c0.xhtml</li><li>卷一=v0.xhtml<ol><li>第一章 甲=c1.xhtml</li></ol></li><li>卷二=c2.xhtml<ol><li>第二章 乙=c3.xhtml</li></ol></li><li>后记=c4.xhtml</li></ol>",
    );
    const opf = (await read("content.opf"))!;
    expect([...opf.matchAll(/idref="([^"]+)"/g)].map((m) => m[1])).toEqual(["info", "c0", "v0", "c1", "c2", "c3", "c4"]);
    expect(opf).toContain('<meta property="dcterms:modified">2026-01-02T03:04:05Z</meta>');
  });

  it("文字转义，去掉 XML 不允许的字符", async () => {
    const { read } = await open(files([{ title: "A<B", text: '　　1 < 2 & "三"\u0001\n\n　　末' }]));
    expect(await read("c0.xhtml")).toContain("<h2>A&lt;B</h2>\n<p>1 &lt; 2 &amp; &quot;三&quot;</p>\n<p>末</p>");
    expect(await read("content.opf")).toContain("<dc:title>测试 &lt;书&gt;</dc:title>");
    expect(await read("info.xhtml")).toContain("甲 &amp; 乙");
  });

  it("只有序号后有分隔的标题才拆成两行", async () => {
    const { read } = await open(files([{ title: "第十二章 起点", text: "a" }, { title: "第三回合结束", text: "b" }, { title: "第三章", text: "c" }]));
    expect(await read("c0.xhtml")).toContain('<h2><span class="no">第十二章</span> 起点</h2>');
    expect(await read("c1.xhtml")).toContain("<h2>第三回合结束</h2>");
    expect(await read("c2.xhtml")).toContain("<h2>第三章</h2>");
  });

  it("插图按文件头定类型，同一张只存一份；取不到的跳过；只有图片的章不显示标题", async () => {
    const original = await epubWith({ "a/wrong.jpg": PNG, "a/pic.svg": enc.encode("<svg/>"), "a/text.png": enc.encode("不是图片") });
    const img = (path: string) => `<img src="${path}">`;
    const { read, zip } = await open(
      files(
        [
          { title: "图", text: `${img("a/wrong.jpg")}\n${img("a/pic.svg")}\n` },
          { title: "文", text: `正文\n${img("a/wrong.jpg")}\n${img("a/missing.png")}\n${img("a/text.png")}\n` },
          { title: "缺", text: img("a/missing.png") },
        ],
        { original },
      ),
    );
    expect(await read("c0.xhtml")).not.toContain("<h2>");
    expect((await read("c1.xhtml"))!.match(/<img[^>]+>/g)).toEqual(['<img src="images/0.png" alt="插图"/>']);
    expect(await read("c2.xhtml")).toContain("<h2>缺</h2>");
    expect(await zip.read("OEBPS/images/0.png")).toEqual(PNG);
    expect((await read("content.opf"))!.match(/href="images[^>]+/g)).toEqual(['href="images/0.png" media-type="image/png"/', 'href="images/1.svg" media-type="image/svg+xml"/']);
  });

  it("封面写进封面页；原稿自带「封面」章时不重复，但仍标为封面图", async () => {
    const own = await open(files([{ title: "第一章", text: "a" }], { cover: PNG }));
    expect(await own.read("cover.xhtml")).toContain('src="cover.png"');
    const dup = await open(files([{ title: "封面", text: "a" }], { cover: PNG }));
    expect(await dup.read("cover.xhtml")).toBeNull();
    expect(await dup.read("content.opf")).toContain('href="cover.png" media-type="image/png" properties="cover-image"');
  });

  it("导出的文件能被归藏重新导入，注脚回到原位置", async () => {
    const { bytes } = await open(files([{ title: "第一章 甲", volume: "卷一", text: "　　山岗<note>低矮的山。</note>。\n　　灌木<note>植物 < 树</note>。" }], {}, { author: "" }));
    const back = await convertEpub(bytes);
    expect(back.text).toContain("山岗<note>低矮的山。</note>。");
    expect(back.text).toContain("灌木<note>植物");
    expect(back.text).not.toContain("[1]");
  });
});
