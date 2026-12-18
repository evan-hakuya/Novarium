import { describe, expect, it } from "vitest";
import { convertEpub, EpubError } from "./epub";
import { utf8, zip } from "./test-helpers";
import { openZip, ZipError } from "./zip";

const CONTAINER = `<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
const page = (body: string) =>
  `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>不进正文</title><style>p{}</style></head><body>${body}</body></html>`;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

/** EPUB2：NCX 两层目录，标题里有 <br>，有插图，两个作者。 */
function epub2(extra: Record<string, string | undefined> = {}) {
  return zip({
    mimetype: "application/epub+zip",
    "META-INF/container.xml": CONTAINER,
    "OEBPS/content.opf": `<package version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:title>  虚构之书 </dc:title>
      <dc:creator opf:role="ill">画师甲</dc:creator>
      <dc:creator opf:role="aut">作者乙</dc:creator>
      <dc:description>&lt;p&gt;第一段&amp;amp;简介&lt;/p&gt;&lt;p&gt;第二段&lt;/p&gt;</dc:description>
      <meta name="cover" content="cover-img"/>
    </metadata><manifest>
      <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
      <item id="cover-img" href="Images/封面.jpg" media-type="image/jpeg"/>
      <item id="v1" href="Text/v1.xhtml" media-type="application/xhtml+xml"/>
      <item id="c1" href="Text/c1.xhtml" media-type="application/xhtml+xml"/>
      <item id="c1b" href="Text/c1b.xhtml" media-type="application/xhtml+xml"/>
      <item id="c2" href="Text/c2.xhtml" media-type="application/xhtml+xml"/>
    </manifest><spine toc="ncx"><itemref idref="v1"/><itemref idref="c1"/><itemref idref="c1b"/><itemref idref="c2"/></spine></package>`,
    "OEBPS/toc.ncx": `<ncx><docTitle><text>不是目录项</text></docTitle><navMap>
      <navPoint id="a"><navLabel><text>第一卷 起始</text></navLabel><content src="Text/v1.xhtml"/>
        <navPoint id="b"><navLabel><text>第1章 外乡人</text></navLabel><content src="Text/c1.xhtml"/></navPoint>
        <navPoint id="c"><navLabel><text>第2章 归来</text></navLabel><content src="Text/c2.xhtml"/></navPoint>
      </navPoint></navMap></ncx>`,
    "OEBPS/Images/封面.jpg": PNG,
    "OEBPS/Text/v1.xhtml": page(`<p>卷首语</p>`),
    "OEBPS/Text/c1.xhtml": page(`<h2><span>第1章</span><br/>
      外乡人</h2><p>　　他&nbsp;走进&#x5C71;门。</p><div><img src="../Images/%E6%8F%92%E5%9B%BE.png"/></div><p>第一行<br/>第二行</p>`),
    "OEBPS/Text/c1b.xhtml": page(`<p>不在目录里的续篇。</p>`),
    "OEBPS/Text/c2.xhtml": page(`<div><img src="../Images/logo.png"/></div><h2>第2章 归来</h2><p>第1章 外乡人</p>`),
    ...extra,
  });
}

describe("convertEpub", () => {
  it("按 NCX 放标题行：上层是卷，已有同样文字的标题不重复放", async () => {
    const book = await convertEpub(await epub2());
    expect(book.text.split("\n")).toEqual([
      "第一卷 起始",
      "卷首语",
      "第1章 外乡人",
      "他 走进山门。",
      '<img src="OEBPS/Images/插图.png">',
      "第一行",
      "第二行",
      "不在目录里的续篇。",
      "第2章 归来",
      '<img src="OEBPS/Images/logo.png">',
      "第1章 外乡人",
    ]);
    expect(book.titleLines).toEqual([
      { text: "第一卷 起始", occurrence: 0, kind: "volume" },
      { text: "第1章 外乡人", occurrence: 0, kind: "chapter" },
      { text: "第2章 归来", occurrence: 0, kind: "chapter" },
    ]);
    expect(book.images).toBe(2);
  });

  it("读出书名、作者（role=aut）、去掉 HTML 的简介与封面", async () => {
    const book = await convertEpub(await epub2());
    expect(book.title).toBe("虚构之书");
    expect(book.author).toBe("作者乙");
    expect(book.description).toBe("第一段&简介\n第二段");
    expect(book.cover).toEqual({ path: "OEBPS/Images/封面.jpg", mediaType: "image/jpeg", bytes: PNG });
  });

  it("不按目录时不放标题行", async () => {
    const book = await convertEpub(await epub2(), { toc: false });
    expect(book.titleLines).toEqual([]);
    expect(book.text.split("\n")[0]).toBe("卷首语");
  });

  it("EPUB3 nav：锚点目标放在锚点元素之前，标题行的 occurrence 数到它之前的同文字行", async () => {
    const book = await convertEpub(
      await zip({
        "META-INF/container.xml": CONTAINER,
        "OEBPS/content.opf": `<package version="3.0"><metadata>
          <dc:title>新书</dc:title><dc:creator id="c0">某人</dc:creator><dc:creator id="c1">另一人</dc:creator>
          <meta refines="#c1" property="role" scheme="marc:relators">aut</meta>
        </metadata><manifest>
          <item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>
          <item id="img" href="c.png" properties="cover-image" media-type="image/png"/>
          <item id="t" href="t.xhtml" media-type="application/xhtml+xml"/>
        </manifest><spine><itemref idref="t"/></spine></package>`,
        "OEBPS/nav.xhtml": page(`<nav epub:type="landmarks"><ol><li><a href="t.xhtml">不是目录</a></li></ol></nav>
          <nav epub:type="toc"><h1>目录</h1><ol><li><a href="t.xhtml">序章</a></li><li><a href="t.xhtml#s2">尾声</a></li></ol></nav>`),
        "OEBPS/c.png": PNG,
        "OEBPS/t.xhtml": page(`<p>开头</p><p>尾声</p><p id="s2">后来的事。</p>`),
      }),
    );
    expect(book.author).toBe("另一人");
    expect(book.cover?.path).toBe("OEBPS/c.png");
    expect(book.text.split("\n")).toEqual(["序章", "开头", "尾声", "尾声", "后来的事。"]);
    expect(book.titleLines).toEqual([
      { text: "序章", occurrence: 0, kind: "chapter" },
      { text: "尾声", occurrence: 1, kind: "chapter" },
    ]);
  });

  it("目录不足 2 项时不放标题行，交给规则识别", async () => {
    const book = await convertEpub(
      await epub2({
        "OEBPS/toc.ncx": `<ncx><navMap><navPoint><navLabel><text>唯一</text></navLabel><content src="Text/c1.xhtml"/></navPoint></navMap></ncx>`,
      }),
    );
    expect(book.titleLines).toEqual([]);
    expect(book.text).not.toContain("唯一");
  });

  const encryption = (algorithm: string) =>
    `<encryption><EncryptedData><EncryptionMethod Algorithm="${algorithm}"/><CipherData><CipherReference URI="OEBPS/f.ttf"/></CipherData></EncryptedData></encryption>`;

  it("拒绝 DRM 加密", async () => {
    const bytes = await epub2({ "META-INF/encryption.xml": encryption("http://www.w3.org/2001/04/xmlenc#aes128-cbc") });
    await expect(convertEpub(bytes)).rejects.toMatchObject({ reason: "drm" });
  });

  it("只做了字体混淆的照常导入", async () => {
    const bytes = await epub2({ "META-INF/encryption.xml": encryption("http://www.idpf.org/2008/embedding") });
    await expect(convertEpub(bytes)).resolves.toMatchObject({ title: "虚构之书" });
  });

  it("不是 zip 时报文件损坏", async () => {
    const error = await convertEpub(utf8("第一章 这是 TXT")).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EpubError);
    expect((error as EpubError).reason).toBe("broken");
  });

  it("阅读顺序里的文件缺失时报文件损坏，不静默丢章", async () => {
    const bytes = await epub2({ "OEBPS/Text/c1b.xhtml": undefined });
    await expect(convertEpub(bytes)).rejects.toMatchObject({ reason: "broken" });
  });

  it("两层 nav：<ol> 深度分卷与章；没有链接的分组跳过；锚点编码、重复 id、标题内锚点、找不到的锚点", async () => {
    const book = await convertEpub(
      await zip({
        "META-INF/container.xml": CONTAINER,
        "OEBPS/content.opf": `<package version="3.0"><metadata><dc:title>两层</dc:title></metadata><manifest>
          <item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>
          <item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>
        </manifest><spine><itemref idref="a"/></spine></package>`,
        "OEBPS/nav.xhtml": page(`<nav epub:type="toc"><ol>
          <li><a href="a.xhtml">上卷</a><ol>
            <li><a href="a.xhtml#%E4%B8%80">一</a></li>
            <li><a href="a.xhtml#two">二</a></li>
          </ol></li>
          <li><span>分组</span><ol><li><a href="a.xhtml#nope">三</a></li></ol></li>
        </ol></nav>`),
        "OEBPS/a.xhtml": page(`<p>引子</p><h2><a id="一"/>一</h2><p>甲</p><p id="two">乙</p><p id="two">丙</p>`),
      }),
    );
    expect(book.text.split("\n")).toEqual(["上卷", "三", "引子", "一", "甲", "二", "乙", "丙"]);
    expect(book.titleLines.map((t) => `${t.kind}:${t.text}`)).toEqual([
      "volume:上卷",
      "chapter:三",
      "chapter:一",
      "chapter:二",
    ]);
  });

  it("注脚：多看与 EPUB3 写成段内 <note>，注释列表不进正文；找不到注释、标题里的注脚去掉", async () => {
    const ref = (href: string) => `<sup><a class="duokan-footnote" href="${href}"><img src="../Images/note.png"/></a></sup>`;
    const book = await convertEpub(
      await epub2({
        "OEBPS/Text/c1b.xhtml": page(
          `<p>石桥${ref("#n1")}在雾里。</p><p>段末注脚${ref("#n2")}</p><p>没有注释${ref("#nx")}。</p>` +
            `<p>跨文件<a epub:type="noteref" href="c2.xhtml#e1">1</a>。</p>` +
            `<ol class="duokan-footnote-content"><li class="duokan-footnote-item" id="n1"><a href="#r1">旧时的<b>拱桥</b>。</a></li>` +
            `<li class="duokan-footnote-item" id="n2"><a href="#r2">a&lt;b&gt;</a></li></ol>`,
        ),
        "OEBPS/Text/c2.xhtml": page(
          `<h2>第2章 归来${ref("c1b.xhtml#n1")}</h2><p>正文</p><aside epub:type="footnote" id="e1"><p>尾注<br/>两行</p></aside>`,
        ),
      }),
    );
    expect(book.text.split("\n").slice(7)).toEqual([
      "石桥<note>旧时的拱桥。</note>在雾里。",
      "段末注脚<note>a＜b＞</note>",
      "没有注释。",
      "跨文件<note>尾注 两行</note>。",
      "第2章 归来",
      "正文",
    ]);
    expect(book.images).toBe(1);
  });

  it("注脚：类型只写在外层的注释列表、行内注释元素、嵌套同名元素、返回链接", async () => {
    const noteref = (id: string) => `<a epub:type="noteref" href="#${id}">*</a>`;
    const book = await convertEpub(
      await epub2({
        "OEBPS/Text/c1b.xhtml": page(
          `<p>甲${noteref("a1")}乙${noteref("a2")}丙${noteref("a3")}。</p>` +
            `<p>行内<span epub:type="footnote" id="s1">不进正文</span>不拆段${noteref("s1")}。</p>` +
            `<section epub:type="endnotes"><ol><li id="a1"><p><a href="#b1">1.</a> 外层带类型</p></li>` +
            `<li id="a2"><aside><aside>嵌套</aside>之后</aside> ↩</li><li id="a3"><a href="#b3">↩</a></li></ol></section>`,
        ),
      }),
    );
    expect(book.text.split("\n").slice(7, 9)).toEqual([
      "甲<note>外层带类型</note>乙<note>嵌套 之后</note>丙。",
      "行内不拆段<note>不进正文</note>。",
    ]);
  });

  it("nav 没有可用目录时改用 NCX", async () => {
    const book = await convertEpub(
      await epub2({
        "OEBPS/content.opf": `<package version="3.0"><metadata><dc:title>兼容</dc:title></metadata><manifest>
          <item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>
          <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
          <item id="c1" href="Text/c1.xhtml" media-type="application/xhtml+xml"/>
          <item id="c2" href="Text/c2.xhtml" media-type="application/xhtml+xml"/>
        </manifest><spine toc="ncx"><itemref idref="c1"/><itemref idref="c2"/></spine></package>`,
        "OEBPS/nav.xhtml": page(`<p>没有 nav 元素</p>`),
      }),
    );
    expect(book.titleLines.map((t) => t.text)).toEqual(["第1章 外乡人", "第2章 归来"]);
  });
});

describe("openZip", () => {
  it("读出不压缩与 deflate 的条目，没有的条目返回 null", async () => {
    const z = openZip(await zip({ mimetype: "application/epub+zip", "a/b.txt": "你好".repeat(100) }));
    expect(new TextDecoder().decode((await z.read("mimetype"))!)).toBe("application/epub+zip");
    expect(new TextDecoder().decode((await z.read("a/b.txt"))!)).toBe("你好".repeat(100));
    expect(await z.read("nope")).toBeNull();
  });

  it("文件目录被截断、解压后大小不符时报错", async () => {
    const bytes = await zip({ "a.txt": "正文".repeat(50), "b.txt": "第二个" });
    const cut = new Uint8Array(bytes);
    const eocd = cut.length - 22;
    new DataView(cut.buffer).setUint16(eocd + 10, 3, true); // 声明 3 项，实际 2 项
    expect(() => openZip(cut)).toThrow(ZipError);

    const sized = new Uint8Array(bytes);
    const central = new DataView(sized.buffer).getUint32(eocd + 16, true);
    new DataView(sized.buffer).setUint32(central + 24, 99, true); // a.txt 的原始大小改错
    await expect(openZip(sized).read("a.txt")).rejects.toThrow(ZipError);
  });
});
