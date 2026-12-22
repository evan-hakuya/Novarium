import { createZipWriter, imageLinePath, isZipBytes, notePattern, openZip, sniffImageType } from "@novarium/core";
import type { BookFiles } from "@/api/backup";

// 整理稿（EPUB）（ADR 0014）：EPUB 3，另带 EPUB 2 的 ncx 目录，照顾老阅读器。

const utf8 = new TextEncoder();
/** 转义成 XML 文字或属性值；XML 不允许的控制字符去掉。 */
const esc = (s: string) =>
  s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const page = (title: string, body: string, type: string) => `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN" lang="zh-CN">
<head><title>${esc(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body epub:type="${type}">
${body}
</body>
</html>`;

// 不指定字体与正文颜色，换字体和夜间模式由阅读器决定；注脚的红色在白底上对比度够 4.5:1，深色底上也看得清。
const CSS = `body{margin:0;line-height:1.8;text-align:justify}
p{margin:0;text-indent:2em}
h1,h2{font-weight:bold;text-align:center;line-height:1.4;text-indent:0}
h2{font-size:1.35em;margin:2.5em 0 2em}
h2 .no{display:block;font-size:.65em;font-weight:normal;letter-spacing:.2em;margin-bottom:.6em;opacity:.65}
h1.volume{font-size:1.8em;margin:35% 0 0}
.fig{margin:1em 0;text-indent:0;text-align:center}
.fig img{max-width:100%;max-height:95vh}
.cover{margin:0;text-align:center}
.cover img{max-width:100%;height:auto}
.info h1{font-size:1.7em;margin:18% 0 .4em}
.info .by,.info .meta{text-align:center;text-indent:0}
.info .meta{font-size:.85em;opacity:.65;margin:.6em 0 2em}
a.note{font-size:.7em;vertical-align:super;line-height:0}
a.note,.notes a{text-decoration:none;color:#C2503A}
.notes{margin-top:2.5em;border-top:1px solid;padding-top:.8em;font-size:.85em}
.notes p{text-indent:0;margin:.4em 0}
`;

const EXTENSIONS: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg" };
/** 「第一章 某某」拆成序号与名称；序号后没有分隔的（「第三回合结束」）不拆。 */
const HEADING = /^(第\S{1,12}?[章回节话幕])[\s、:：.]+(\S.*)$/;

interface TocItem {
  title: string;
  href: string;
  children: TocItem[];
}

/** 把当前版本打包成 EPUB。插图从 EPUB 原稿里取，取不到的跳过。 */
export async function createEpub({ record: { book, chapters }, original, text, cover }: BookFiles): Promise<Blob> {
  const zip = createZipWriter();
  const parts: Uint8Array[] = [];
  const manifest: string[] = [];
  const spine: string[] = [];
  const add = async (name: string, data: string | Uint8Array) => {
    parts.push(...(await zip.add(name, typeof data === "string" ? utf8.encode(data) : data)));
  };
  const item = async (id: string, file: string, type: string, data: string | Uint8Array, properties = "") => {
    await add(`OEBPS/${file}`, data);
    manifest.push(`<item id="${id}" href="${file}" media-type="${type}"${properties && ` properties="${properties}"`}/>`);
  };
  const doc = async (id: string, title: string, body: string, type = "bodymatter") => {
    await item(id, `${id}.xhtml`, "application/xhtml+xml", page(title, body, type));
    spine.push(`<itemref idref="${id}"/>`);
  };

  // 规范要求它是第一项且不压缩；内容太短，写入器压缩后更大，会原样存放。
  await add("mimetype", "application/epub+zip");
  await add(
    "META-INF/container.xml",
    `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
  );
  await item("css", "style.css", "text/css", CSS);

  const coverType = cover && sniffImageType(cover);
  if (coverType) {
    const file = `cover.${EXTENSIONS[coverType]}`;
    await item("cover-image", file, coverType, cover, "cover-image");
    // 原稿自带「封面」章时不再多一页封面。
    if (chapters[0]?.title !== "封面") await doc("cover", "封面", `<div class="cover"><img src="${file}" alt="封面"/></div>`, "cover");
  }

  const genre = [book.genre, book.subgenre].filter(Boolean).join(" / ");
  const meta = [genre, ...book.tags].filter(Boolean).join(" · ");
  const intro = book.intro.split("\n").flatMap((l) => (l.trim() ? [`<p>${esc(l.trim())}</p>`] : []));
  await doc(
    "info",
    book.title,
    `<section class="info"><h1>${esc(book.title)}</h1><p class="by">${esc(book.author || "佚名")}</p>
<p class="meta">${esc(meta)}</p>
${intro.join("\n")}</section>`,
    "titlepage",
  );

  const source = isZipBytes(original) ? openZip(original) : null;
  const images = new Map<string, string | null>();
  const imageFile = async (path: string) => {
    let file = images.get(path);
    if (file === undefined) {
      // 单张插图损坏时跳过它，不挡住整本书。
      const bytes = (await source?.read(path).catch(() => null)) ?? null;
      // 原书的扩展名可能是错的，按文件头判断；svg 没有文件头，看扩展名。
      const type = bytes && (sniffImageType(bytes) ?? (/\.svg$/i.test(path) ? "image/svg+xml" : null));
      file = type ? `images/${images.size}.${EXTENSIONS[type]}` : null;
      if (file) await item(`img${images.size}`, file, type!, bytes!);
      images.set(path, file);
    }
    return file;
  };

  const toc: TocItem[] = [];
  const decoder = new TextDecoder();
  let volume: string | null = null;
  let volumes = 0;
  let siblings = toc;
  for (const [i, c] of chapters.entries()) {
    const id = `c${i}`;
    const entry: TocItem = { title: c.title, href: `${id}.xhtml`, children: [] };
    let opensVolume = false;
    if (c.volume !== volume) {
      volume = c.volume;
      siblings = toc;
      // 卷首正文以卷名为标题，它就是卷名页，不再另做一页。
      opensVolume = volume === c.title;
      if (volume !== null && !opensVolume) {
        const vid = `v${volumes++}`;
        const group: TocItem = { title: volume, href: `${vid}.xhtml`, children: [] };
        toc.push(group);
        siblings = group.children;
        await doc(vid, volume, `<h1 class="volume">${esc(volume)}</h1>`, "part");
      }
    }
    siblings.push(entry);
    if (opensVolume) siblings = entry.children;

    const body: string[] = [];
    const notes: string[] = [];
    let imagesOnly = true;
    for (const raw of decoder.decode(text.subarray(c.byteOffset, c.byteOffset + c.byteLength)).split("\n")) {
      const line = raw.trim();
      if (!line) continue;
      const path = imageLinePath(line);
      if (path !== null) {
        const file = await imageFile(path);
        if (file) body.push(`<p class="fig"><img src="${file}" alt="插图"/></p>`);
        continue;
      }
      imagesOnly = false;
      let at = 0;
      let html = "";
      for (const m of line.matchAll(notePattern())) {
        const n = notes.push(m[1]!);
        html += `${esc(line.slice(at, m.index))}<a class="note" epub:type="noteref" id="r${n}" href="#n${n}">[${n}]</a>`;
        at = m.index + m[0].length;
      }
      body.push(`<p>${html}${esc(line.slice(at))}</p>`);
    }
    // 只有图片的章不显示标题，免得标题独占一页；目录里仍有。
    if (!imagesOnly || !body.length) {
      const h = HEADING.exec(c.title);
      body.unshift(h ? `<h2><span class="no">${esc(h[1]!)}</span> ${esc(h[2]!)}</h2>` : `<h2>${esc(c.title)}</h2>`);
    }
    if (notes.length) {
      const list = notes.map((note, k) => `<aside epub:type="footnote" id="n${k + 1}"><p><a href="#r${k + 1}">[${k + 1}]</a> ${esc(note)}</p></aside>`);
      body.push(`<div class="notes">${list.join("\n")}</div>`);
    }
    await doc(id, c.title, body.join("\n"));
  }

  const li = (t: TocItem): string => `<li><a href="${t.href}">${esc(t.title)}</a>${t.children.length ? `<ol>${t.children.map(li).join("")}</ol>` : ""}</li>`;
  await item("nav", "nav.xhtml", "application/xhtml+xml", page("目录", `<nav epub:type="toc"><h1>目录</h1><ol>${toc.map(li).join("\n")}</ol></nav>`, "frontmatter"), "nav");
  const uid = `urn:uuid:${book.id}`;
  let order = 0;
  const point = (t: TocItem): string =>
    `<navPoint id="p${++order}" playOrder="${order}"><navLabel><text>${esc(t.title)}</text></navLabel><content src="${t.href}"/>${t.children.map(point).join("")}</navPoint>`;
  await item(
    "ncx",
    "toc.ncx",
    "application/x-dtbncx+xml",
    `<?xml version="1.0" encoding="utf-8"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="${uid}"/></head><docTitle><text>${esc(book.title)}</text></docTitle><navMap>${toc.map(point).join("\n")}</navMap></ncx>`,
  );

  // 修改时间用导出的时间：只改书名或封面时版本不变，阅读器要靠它发现文件更新了。
  const subjects = new Set([book.genre, book.subgenre, ...book.tags].filter((s) => s !== null && s !== ""));
  await add(
    "OEBPS/content.opf",
    `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id" xml:lang="zh-CN">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">${uid}</dc:identifier><dc:title>${esc(book.title)}</dc:title><dc:language>zh-CN</dc:language>
${book.author && `<dc:creator>${esc(book.author)}</dc:creator>`}${intro.length ? `<dc:description>${esc(book.intro.trim())}</dc:description>` : ""}${[...subjects].map((s) => `<dc:subject>${esc(s!)}</dc:subject>`).join("")}
<meta property="dcterms:modified">${new Date().toISOString().slice(0, 19)}Z</meta>${coverType ? `<meta name="cover" content="cover-image"/>` : ""}</metadata>
<manifest>${manifest.join("\n")}</manifest>
<spine toc="ncx">${spine.join("\n")}</spine>
</package>`,
  );
  return new Blob([...parts, ...zip.finish()] as Uint8Array<ArrayBuffer>[], { type: "application/epub+zip" });
}
