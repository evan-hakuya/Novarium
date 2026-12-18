// EPUB 原稿转成纯文本，再交给现有的整理流程（ADR 0010）。用标签扫描，不依赖 DOM。
import { openZip, ZipError } from "./zip";

export type EpubTitleLine = {
  text: string;
  /** 同样文字的行在全文中第几次出现（从 0 起） */
  occurrence: number;
  kind: "chapter" | "volume";
};

export type EpubManuscript = {
  /** 每段一行；插图行写成 `<img src="EPUB 内的路径">` */
  text: string;
  /** 按目录分章时的标题行，按出现顺序。为空表示按规则识别（没要目录，或目录不足 2 项）。 */
  titleLines: EpubTitleLine[];
  title: string | null;
  author: string | null;
  description: string | null;
  cover: { path: string; mediaType: string; bytes: Uint8Array } | null;
  /** 正文中插图行的个数 */
  images: number;
  /** 目录中能用来分章的项数（指向阅读顺序里的文件）；少于 2 项时按目录分章会改用规则识别 */
  tocSize: number;
};

export type EpubInfo = Pick<EpubManuscript, "title" | "author" | "description" | "cover">;

export class EpubError extends Error {
  readonly reason: "drm" | "broken";
  constructor(reason: "drm" | "broken", message: string) {
    super(message);
    this.reason = reason;
  }
}

// 只有字体混淆的 encryption.xml 不算 DRM。
const FONT_OBFUSCATION = new Set(["http://www.idpf.org/2008/embedding", "http://ns.adobe.com/pdf/enc#RC"]);

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", mdash: "—", ndash: "–",
  ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", middot: "·", bull: "•", emsp: "\u2003", ensp: "\u2002",
  thinsp: "\u2009", copy: "©", reg: "®", times: "×",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, name: string) => {
    if (name[0] !== "#") return NAMED_ENTITIES[name] ?? whole;
    const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

const ATTR = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(ATTR)) out[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3]);
  return out;
}

/** 同名元素（忽略命名空间前缀）的属性与内容。 */
function elements(xml: string, name: string): { attrs: Record<string, string>; inner: string }[] {
  const re = new RegExp(`<(?:[\\w-]+:)?${name}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</(?:[\\w-]+:)?${name}\\s*>)`, "g");
  return [...xml.matchAll(re)].map((m) => ({ attrs: attrs(m[1]), inner: m[2] ?? "" }));
}

const collapse = (s: string) => s.replace(/[ \t\r\n\f]+/g, " ").trim();
/** 比较标题时忽略全部空白。 */
const sameText = (a: string, b: string) => a.replace(/\s+/g, "") === b.replace(/\s+/g, "");

/** 按引用它的文件解析相对地址，得到解码后的 zip 条目名；外部地址返回 null。 */
function resolvePath(base: string, href: string): string | null {
  const path = href.split(/[?#]/)[0];
  if (!path) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(path)) return null;
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    // 不是合法的百分号编码时按原样用
  }
  const parts = decoded.startsWith("/") ? [] : base.split("/").slice(0, -1);
  for (const segment of decoded.split("/")) {
    if (segment === "..") parts.pop();
    else if (segment && segment !== ".") parts.push(segment);
  }
  return parts.join("/");
}

const fragmentOf = (href: string) => {
  const i = href.indexOf("#");
  if (i < 0) return "";
  try {
    return decodeURIComponent(href.slice(i + 1));
  } catch {
    return href.slice(i + 1);
  }
};

function decodeXml(bytes: Uint8Array): string {
  const head = new TextDecoder().decode(bytes.subarray(0, 200));
  const label = /encoding\s*=\s*["']([\w.-]+)/i.exec(head)?.[1] ?? "utf-8";
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

type Item = string | { anchor: string };

/** 注脚：`path#id` → 注释文字。 */
type Notes = Map<string, string>;

const classes = (a: Record<string, string>) => (a.class ?? "").split(/\s+/);
const epubTypes = (a: Record<string, string>) => (a["epub:type"] ?? "").split(/\s+/);
/** 正文里指向注释的链接：多看 `a.duokan-footnote`，EPUB3 `epub:type="noteref"`。 */
const isNoteRef = (a: Record<string, string>) => classes(a).includes("duokan-footnote") || epubTypes(a).includes("noteref");
const NOTE_TYPES = ["footnote", "footnotes", "endnote", "endnotes", "rearnote", "rearnotes"];
/** 注释本身或注释列表：不当正文输出。 */
const isNoteBlock = (a: Record<string, string>) =>
  classes(a).some((c) => c === "duokan-footnote-content" || c === "duokan-footnote-item") ||
  epubTypes(a).some((t) => NOTE_TYPES.includes(t));
/** 一条注释（有 id，可被链接指向）。 */
const isNoteItem = (a: Record<string, string>) =>
  a.id !== undefined && (classes(a).includes("duokan-footnote-item") || epubTypes(a).some((t) => NOTE_TYPES.includes(t)));

const HEADING = /^h[1-6]$/;
const SKIPPED = new Set(["head", "script", "style"]);
const BLOCK = new Set([
  "p", "div", "li", "ul", "ol", "dl", "dt", "dd", "blockquote", "section", "article", "header", "footer", "aside",
  "nav", "main", "figure", "figcaption", "table", "tr", "td", "th", "pre", "hr", "center", "address", "body",
]);
const TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<[!?][^>]*>|<(\/?)([a-zA-Z][\w:.-]*)([^>]*)>|([^<]+)/g;

/**
 * 收集一个文件里的注释文字，键为 `path#id`：注释元素本身，以及注释列表里带 id 的元素（EPUB3 常把类型只写在外层）。
 * 注释里的尖括号换成全角，保证 `<note>` 标记不被截断。
 */
function collectNotes(html: string, path: string, notes: Notes) {
  const open: { name: string; id: string; start: number; depth: number; duokan: boolean }[] = [];
  const blocks: { name: string; depth: number }[] = [];
  for (const m of html.matchAll(TOKEN)) {
    const [, , closing, rawName, rest] = m;
    if (!rawName) continue;
    const name = rawName.slice(rawName.lastIndexOf(":") + 1).toLowerCase();
    if (rest.endsWith("/")) continue;
    for (const o of [...open, ...blocks]) if (o.name === name) o.depth += closing ? -1 : 1;
    for (let i = blocks.length - 1; i >= 0; i--) if (blocks[i]!.depth === 0) blocks.splice(i, 1);
    for (let i = open.length - 1; i >= 0; i--) {
      const o = open[i]!;
      if (o.depth !== 0) continue;
      open.splice(i, 1);
      let text = plainText(html.slice(o.start, m.index)).replace(/\s+/g, " ").replace(/</g, "＜").replace(/>/g, "＞").trim();
      // EPUB3 注释开头或结尾常有返回链接（序号、↩）；多看的注释文字本身就在返回链接里，不去掉。
      if (!o.duokan) text = text.replace(/^(?:\[?\d{1,3}\]?[.．、]?|↩\uFE0E?|↑)\s+/, "").replace(/\s*(?:↩\uFE0E?|↑)$/, "");
      if (text) notes.set(`${path}#${o.id}`, text);
    }
    if (closing) continue;
    const a = rest.includes("id") || rest.includes("class") || rest.includes("type") ? attrs(rest) : {};
    if (a.id !== undefined && (isNoteItem(a) || blocks.length > 0)) {
      open.push({ name, id: a.id, start: m.index! + m[0].length, depth: 1, duokan: classes(a).includes("duokan-footnote-item") });
    }
    if (isNoteBlock(a)) blocks.push({ name, depth: 1 });
  }
}

/**
 * XHTML 转成行：标题标签与段落元素各成一行，标题内的 <br> 合成空格，插图单独一行。
 * anchors 中的 id 在所在元素之前输出成 { anchor }。
 * 注脚链接在原位置写成 `<note>注释文字</note>`（标题里的去掉），注释列表本身不输出。
 */
function xhtmlItems(html: string, path: string, anchors: Set<string>, notes?: Notes): Item[] {
  const items: Item[] = [];
  let line = "";
  let heading = 0;
  let skipped = 0;
  // 正在跳过的注释列表（元素名与同名嵌套深度）与注脚链接（a 的嵌套深度）
  let hidden: { name: string; depth: number } | null = null;
  let inRef = 0;
  const flush = () => {
    const text = collapse(line);
    if (text) items.push(text);
    line = "";
  };
  for (const m of html.matchAll(TOKEN)) {
    const [, cdata, closing, rawName, rest, text] = m;
    if (text !== undefined || cdata !== undefined) {
      if (!skipped && !hidden && !inRef) line += cdata ?? decodeEntities(text);
      continue;
    }
    if (!rawName) continue;
    const name = rawName.slice(rawName.lastIndexOf(":") + 1).toLowerCase();
    const selfClosing = rest.endsWith("/");
    if (hidden) {
      if (name === hidden.name && !selfClosing) hidden.depth += closing ? -1 : 1;
      if (hidden.depth === 0) hidden = null;
      continue;
    }
    if (inRef) {
      if (name === "a" && !selfClosing) inRef += closing ? -1 : 1;
      continue;
    }
    if (SKIPPED.has(name)) {
      if (closing) skipped = Math.max(0, skipped - 1);
      else if (!selfClosing) skipped++;
      continue;
    }
    if (skipped) continue;
    if (notes && !closing && (name === "a" || rest.includes("class") || rest.includes("type"))) {
      const a = attrs(rest);
      if (isNoteBlock(a)) {
        if (!selfClosing) {
          // 行内的注释元素（span）不拆段，块级的注释列表才断行
          if (!heading && BLOCK.has(name)) flush();
          hidden = { name, depth: 1 };
        }
        continue;
      }
      if (name === "a" && isNoteRef(a)) {
        const href = a.href ?? "";
        const target = href.startsWith("#") ? path : resolvePath(path, href);
        const note = target !== null ? notes.get(`${target}#${fragmentOf(href)}`) : undefined;
        if (note && !heading) line += `<note>${note}</note>`;
        if (!selfClosing) inRef = 1;
        continue;
      }
    }
    if (!closing && anchors.size && rest.includes("id")) {
      const id = attrs(rest).id;
      if (id !== undefined && anchors.has(id)) {
        if (!heading) flush();
        items.push({ anchor: id });
      }
    }
    if (name === "img" || name === "image") {
      const a = attrs(rest);
      const src = resolvePath(path, a.src ?? a["xlink:href"] ?? a.href ?? "");
      if (src) {
        flush();
        items.push(`<img src="${src}">`);
      }
    } else if (name === "br") {
      if (heading) line += " ";
      else flush();
    } else if (HEADING.test(name)) {
      flush();
      if (closing) heading = Math.max(0, heading - 1);
      else if (!selfClosing) heading++;
    } else if (BLOCK.has(name) && !heading) {
      flush();
    }
  }
  flush();
  return items;
}

type TocEntry = { text: string; path: string; fragment: string; kind: "chapter" | "volume" };
type RawEntry = { depth: number; href: string | null; text: string };

/** 两层目录的上一层（顶层且带子项）是卷，其余都是章。 */
function tocEntries(raw: RawEntry[], tocPath: string): TocEntry[] {
  const top = Math.min(...raw.map((e) => e.depth));
  const out: TocEntry[] = [];
  raw.forEach((e, i) => {
    const text = collapse(decodeEntities(e.text));
    const path = e.href === null ? null : resolvePath(tocPath, e.href);
    if (!text || !path) return;
    const volume = e.depth === top && (raw[i + 1]?.depth ?? 0) > e.depth;
    out.push({ text, path, fragment: fragmentOf(e.href!), kind: volume ? "volume" : "chapter" });
  });
  return out;
}

function parseNcx(xml: string): RawEntry[] {
  const map = /<(?:[\w-]+:)?navMap\b[\s\S]*?<\/(?:[\w-]+:)?navMap\s*>/.exec(xml)?.[0] ?? "";
  const raw: RawEntry[] = [];
  let depth = 0;
  let label: RawEntry | null = null;
  for (const m of map.matchAll(TOKEN)) {
    const [, , closing, rawName, rest, text] = m;
    if (text !== undefined) {
      if (label) label.text += text;
      continue;
    }
    const name = rawName?.slice(rawName.lastIndexOf(":") + 1).toLowerCase();
    if (name === "navpoint") {
      if (closing) depth--;
      else raw.push({ depth: ++depth, href: null, text: "" });
    } else if (name === "text") {
      const current = raw.at(-1);
      label = !closing && current && !current.text ? current : null;
    } else if (name === "content" && !closing) {
      const current = raw.at(-1);
      if (current && current.href === null) current.href = attrs(rest).src ?? null;
    }
  }
  return raw;
}

function parseNav(html: string): RawEntry[] {
  const navs = [...html.matchAll(/<(?:[\w-]+:)?nav\b([^>]*)>([\s\S]*?)<\/(?:[\w-]+:)?nav\s*>/g)];
  const nav = navs.find((m) => /\btoc\b/.test(attrs(m[1])["epub:type"] ?? "")) ?? navs[0];
  const raw: RawEntry[] = [];
  let depth = 0;
  let link: RawEntry | null = null;
  for (const m of (nav?.[2] ?? "").matchAll(TOKEN)) {
    const [, , closing, rawName, rest, text] = m;
    if (text !== undefined) {
      if (link) link.text += text;
      continue;
    }
    const name = rawName?.slice(rawName.lastIndexOf(":") + 1).toLowerCase();
    if (name === "ol") depth += closing ? -1 : 1;
    else if (name === "li" && !closing) raw.push({ depth, href: null, text: "" });
    else if (name === "a") {
      const current = raw.at(-1);
      link = !closing && current && current.href === null ? current : null;
      if (link) link.href = attrs(rest).href ?? null;
    } else if (name === "br" && link) link.text += " ";
  }
  return raw;
}

function plainText(html: string): string {
  const raw = html.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  // 简介常是转义过的 HTML（&lt;p&gt;）：只在没有真标签时多解码一次。
  const markup = raw.includes("<") ? raw : raw.includes("&lt;") ? decodeEntities(raw) : null;
  const lines =
    markup !== null
      ? xhtmlItems(markup, "", new Set()).filter((i): i is string => typeof i === "string" && !i.startsWith("<img "))
      : decodeEntities(raw).split(/\r?\n/).map(collapse).filter(Boolean);
  return lines.join("\n");
}

/**
 * 把 EPUB 转成纯文本。toc 为 true（默认）时在每个目录项指向的位置放一行标题，
 * 那里已有同样文字的一行时不重复放，并返回这些标题行。
 */
export function convertEpub(bytes: Uint8Array, options: { toc?: boolean } = {}): Promise<EpubManuscript> {
  return wrapZipErrors(() => convert(bytes, options.toc ?? true));
}

/** 只读书名、作者、简介与封面，不转换正文（导入时填表用）。 */
export function readEpubInfo(bytes: Uint8Array): Promise<EpubInfo> {
  return wrapZipErrors(async () => {
    const { title, author, description, cover } = await openEpub(bytes);
    return { title, author, description, cover };
  });
}

/** zip 是 PK 开头的本地文件头：EPUB 原稿与 TXT 原稿靠这个区分。 */
export const isZipBytes = (bytes: Uint8Array) => bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4;

async function wrapZipErrors<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ZipError) throw new EpubError("broken", `EPUB 文件损坏：${error.message}`);
    throw error;
  }
}

async function openEpub(bytes: Uint8Array) {
  const zip = openZip(bytes);
  const readText = async (path: string) => {
    const data = await zip.read(path);
    return data && decodeXml(data);
  };

  const encryption = await readText("META-INF/encryption.xml");
  if (encryption) {
    const methods = elements(encryption, "EncryptionMethod").map((e) => e.attrs.algorithm);
    if (methods.some((m) => !FONT_OBFUSCATION.has(m))) {
      throw new EpubError("drm", "这本 EPUB 带 DRM 加密，无法导入");
    }
  }

  const container = await readText("META-INF/container.xml");
  const opfPath = container && elements(container, "rootfile")[0]?.attrs["full-path"];
  const opf = opfPath && (await readText(opfPath));
  if (!opfPath || !opf) throw new EpubError("broken", "EPUB 文件损坏：找不到 OPF");

  const items = elements(opf, "item").map((e) => ({
    id: e.attrs.id ?? "",
    path: resolvePath(opfPath, e.attrs.href ?? "") ?? "",
    mediaType: e.attrs["media-type"] ?? "",
    properties: (e.attrs.properties ?? "").split(/\s+/),
  }));
  const byId = new Map(items.map((i) => [i.id, i]));
  const spineTag = elements(opf, "spine")[0];
  const spine = elements(opf, "itemref")
    .map((r) => byId.get(r.attrs.idref ?? ""))
    .filter((i) => i !== undefined && /html/.test(i.mediaType))
    .map((i) => i!.path);

  // 元数据
  const metadata = /<(?:[\w-]+:)?metadata\b[\s\S]*?<\/(?:[\w-]+:)?metadata\s*>/.exec(opf)?.[0] ?? "";
  const textOf = (inner: string) => collapse(decodeEntities(inner.replace(/<[^>]*>/g, ""))) || null;
  const roles = new Map(
    elements(metadata, "meta")
      .filter((m) => m.attrs.property === "role" && m.attrs.refines)
      .map((m) => [m.attrs.refines.replace(/^#/, ""), collapse(m.inner)]),
  );
  const creators = elements(metadata, "creator").map((c) => ({
    name: textOf(c.inner),
    role: c.attrs["opf:role"] ?? c.attrs.role ?? roles.get(c.attrs.id ?? ""),
  }));
  const author = (creators.find((c) => c.role === "aut" && c.name) ?? creators.find((c) => c.name))?.name ?? null;
  const title = elements(metadata, "title").map((t) => textOf(t.inner)).find(Boolean) ?? null;
  const rawDescription = elements(metadata, "description")[0]?.inner;
  const description = rawDescription ? plainText(rawDescription) || null : null;

  // 封面：EPUB3 的 cover-image，其次 EPUB2 的 <meta name="cover">，最后 id 带 cover 的图片
  const coverId = elements(metadata, "meta").find((m) => m.attrs.name === "cover")?.attrs.content;
  const images = items.filter((i) => i.mediaType.startsWith("image/"));
  const coverItem =
    images.find((i) => i.properties.includes("cover-image")) ??
    images.find((i) => coverId !== undefined && (i.id === coverId || i.path === resolvePath(opfPath, coverId))) ??
    images.find((i) => /cover/i.test(i.id));
  const coverBytes = coverItem && (await zip.read(coverItem.path));
  const cover = coverItem && coverBytes ? { path: coverItem.path, mediaType: coverItem.mediaType, bytes: coverBytes } : null;
  return { readText, items, byId, spineTag, spine, title, author, description, cover };
}

async function convert(bytes: Uint8Array, useToc: boolean): Promise<EpubManuscript> {
  const { readText, items, byId, spineTag, spine, title, author, description, cover } = await openEpub(bytes);
  // 目录：EPUB3 的 nav 优先，其次 NCX
  const inSpine = new Set(spine);
  let toc: TocEntry[] = [];
  {
    const navItem = items.find((i) => i.properties.includes("nav"));
    const ncxItem = byId.get(spineTag?.attrs.toc ?? "") ?? items.find((i) => i.mediaType === "application/x-dtbncx+xml");
    const usable = (raw: RawEntry[], tocPath: string) =>
      raw.length ? tocEntries(raw, tocPath).filter((e) => inSpine.has(e.path)) : [];
    const navHtml = navItem ? await readText(navItem.path) : null;
    if (navItem && navHtml) toc = usable(parseNav(navHtml), navItem.path);
    // nav 没有可用目录时再看 NCX
    const ncxXml = toc.length < 2 && ncxItem ? await readText(ncxItem.path) : null;
    if (ncxItem && ncxXml) toc = usable(parseNcx(ncxXml), ncxItem.path);
  }
  const tocSize = toc.length;
  if (!useToc || tocSize < 2) toc = [];

  const lines: string[] = [];
  const titleAt = new Map<number, "chapter" | "volume">();
  let imageCount = 0;
  // 注释可能在章末，也可能在单独的注释文件里：先收集全部注释，再转换正文。
  const htmls = new Map<string, string>();
  const notes: Notes = new Map();
  for (const path of spine) {
    const html = await readText(path);
    if (html === null) throw new EpubError("broken", `EPUB 文件损坏：缺少正文文件 ${path}`);
    htmls.set(path, html);
    if (html.includes("footnote") || html.includes("endnote") || html.includes("rearnote")) collectNotes(html, path, notes);
  }
  for (const path of spine) {
    const html = htmls.get(path)!;
    const entries = toc.filter((e) => e.path === path);
    const anchors = new Set(entries.map((e) => e.fragment).filter(Boolean));
    const fileItems = xhtmlItems(html, path, anchors, notes);
    const found = new Set(fileItems.flatMap((i) => (typeof i === "string" ? [] : [i.anchor])));
    let i = 0;
    const placed = new Set<string>();
    // 在第 i 项之前放标题行。跳过插图后的第一行正好是同样文字时，把它提到插图之前认作标题（常见章首装饰图）。
    const place = (list: TocEntry[]) => {
      for (const entry of list) {
        let j = i;
        while (typeof fileItems[j] === "string" && (fileItems[j] as string).startsWith("<img ")) j++;
        const next = fileItems[j];
        titleAt.set(lines.length, entry.kind);
        if (typeof next === "string" && sameText(next, entry.text)) {
          lines.push(next);
          fileItems.splice(j, 1);
        } else lines.push(entry.text);
      }
    };
    place(entries.filter((e) => !found.has(e.fragment)));
    while (i < fileItems.length) {
      const item = fileItems[i++];
      if (typeof item !== "string") {
        // 同一个 id 重复出现时只放一次
        if (!placed.has(item.anchor)) place(entries.filter((e) => e.fragment === item.anchor));
        placed.add(item.anchor);
      }
      else {
        if (item.startsWith("<img ")) imageCount++;
        lines.push(item);
      }
    }
  }

  const seen = new Map<string, number>();
  const titleLines: EpubTitleLine[] = [];
  lines.forEach((line, index) => {
    const occurrence = seen.get(line) ?? 0;
    seen.set(line, occurrence + 1);
    const kind = titleAt.get(index);
    if (kind) titleLines.push({ text: line, occurrence, kind });
  });

  return { text: lines.join("\n"), titleLines, title, author, description, cover, images: imageCount, tocSize };
}
