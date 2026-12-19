import { deflateRawSync } from "node:zlib";

/** 最小的 zip 写入器（e2e 用）：CRC 写 0，Novarium 的读取器不校验。mimetype 不压缩，其余 deflate。 */
function zip(files: Record<string, string | Buffer>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = typeof content === "string" ? Buffer.from(content) : content;
    const method = name === "mimetype" ? 0 : 8;
    const data = method ? deflateRawSync(raw) : raw;
    const nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(method, 10);
    dir.writeUInt32LE(data.length, 20);
    dir.writeUInt32LE(raw.length, 24);
    dir.writeUInt16LE(nameBytes.length, 28);
    dir.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    central.push(dir, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** 1×1 的 PNG。 */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

const page = (body: string) => `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title></head><body>${body}</body></html>`;

/**
 * 测试用 EPUB：两层 NCX 目录（一卷两章），带封面、简介和第 1 章里的一张插图与两条多看注脚。第 2 章正文里有一行像标题的「第九章 这不是标题」：
 * 按目录分章时它是正文，按规则识别时它成为一章。
 */
export function testEpub({ oneTocEntry = false, title = "EPUB 测试书" } = {}): Buffer {
  // oneTocEntry：目录只有 1 项，按目录分章时改用规则识别。
  const toc = oneTocEntry
    ? `<navPoint><navLabel><text>第1章 起点</text></navLabel><content src="a.xhtml"/></navPoint>`
    : `<navPoint><navLabel><text>第一卷 序幕</text></navLabel><content src="v.xhtml"/>
      <navPoint><navLabel><text>第1章 起点</text></navLabel><content src="a.xhtml"/></navPoint>
      <navPoint><navLabel><text>第2章 旅途</text></navLabel><content src="b.xhtml"/></navPoint>
    </navPoint>`;
  return zip({
    mimetype: "application/epub+zip",
    "META-INF/container.xml": `<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`,
    "OEBPS/content.opf": `<package version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:title>${title}</dc:title><dc:creator opf:role="aut">测试作者</dc:creator>
      <dc:description>&lt;p&gt;一段测试简介。&lt;/p&gt;</dc:description><meta name="cover" content="cover"/>
    </metadata><manifest>
      <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
      <item id="cover" href="cover.png" media-type="image/png"/>
      <item id="v" href="v.xhtml" media-type="application/xhtml+xml"/>
      <item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>
      <item id="b" href="b.xhtml" media-type="application/xhtml+xml"/>
    </manifest><spine toc="ncx"><itemref idref="v"/><itemref idref="a"/><itemref idref="b"/></spine></package>`,
    "OEBPS/toc.ncx": `<ncx><navMap>${toc}</navMap></ncx>`,
    "OEBPS/cover.png": PNG,
    "OEBPS/v.xhtml": page(`<h1>第一卷 序幕</h1>`),
    "OEBPS/Images/pic.png": PNG,
    "OEBPS/a.xhtml": page(
      `<h2>第1章 起点</h2><p>风吹过山岗<sup><a class="duokan-footnote" href="#n1"><img src="Images/pic.png"/></a></sup>。</p><p><img src="Images/pic.png" alt=""/></p>` +
        `<p>坡下长满灌木<sup><a class="duokan-footnote" href="#n2"><img src="Images/pic.png"/></a></sup>。</p>` +
        `<ol class="duokan-footnote-content"><li class="duokan-footnote-item" id="n1"><a href="#r1">山岗：低矮的山。</a></li>` +
        `<li class="duokan-footnote-item" id="n2"><a href="#r2">灌木：植株低矮的木本植物。</a></li></ol>`,
    ),
    "OEBPS/b.xhtml": page(`<h2>第2章 旅途</h2><p>雨落在城里。</p><p>第九章 这不是标题</p><p>天终于亮了。</p>`),
  });
}
