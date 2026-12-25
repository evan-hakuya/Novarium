import { Hono } from "hono";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { imageLinePath, sniffImageType } from "@novarium/core/image-line";
import { ZipError } from "@novarium/core/zip";
import { formatWordCount } from "@novarium/core/word-count";
import type { AppDeps } from "./app";
import { readChapter } from "./books";
import { bookTags, books, chapters, readingProgress, readingSpots, versions } from "./db/schema";
import { readEpubEntry } from "./epub-image";
import { exploreOptions, exploreQuery, legadoExploreKinds, legadoExploreUrl } from "./explore";
import { serveCover } from "./metadata";
import { NOTE_LOGIN_UI, noteContentRule, notesForQysg, notesForSource, NOTE_STYLE_TEXT } from "./notes";
import { recordReading } from "./reading";
import { currentOriginalKey, isUuid } from "./storage/keys";
import { publicOrigin } from "./tokens";
import type { SourceEnv } from "./tokens";

type Env = { Variables: { deps: AppDeps } };

/** 书源 API 的路径前缀。书源 JSON 与 API 返回的链接都用相对路径，由阅读客户端按书源地址补全。 */
export const SOURCE_BASE = "/api/source";

/**
 * 详情页简介：刮削过的书用 <usehtml> 把资料来源写成灰色小字。阅读（legado-E 系）按 HTML 显示，其他客户端去掉标签后
 * 就是列表里的纯文字，网址照样看得见。客户端取规则结果时会先反转义 HTML 实体，所以尖括号换成全角（同注脚，ADR 0010），
 * 网址里的引号写成 %22。
 */
function introHtml(row: { intro: string; chapterCount: number; scrapeUrl: string | null }, plain: string) {
  if (!row.scrapeUrl) return plain;
  const text = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "＜").replace(/>/g, "＞");
  const url = text(row.scrapeUrl);
  return `<usehtml>${text(row.intro || `共 ${row.chapterCount} 章`).replace(/\n/g, "<br>")}<br><br><small><font color="#8C8C8C">资料来源：DaoSearch <a href="${url.replace(/"/g, "%22")}">${url}</a></font></small></usehtml>`;
}
/** 书源网络导入地址的路径前缀，后接访问令牌。 */
export const IMPORT_BASE = "/api/book-sources";
/** 封面地址的路径前缀，后接书 ID 与封面上传 ID（见 ADR 0005）。 */
export const COVER_BASE = "/api/covers";
/** EPUB 插图地址的路径前缀，后接书 ID、版本 ID 与插图在 EPUB 内的路径（ADR 0010）。 */
export const IMAGE_BASE = "/api/images";
const SEARCH_PAGE_SIZE = 20;

const bookUrl = (id: string) => `${SOURCE_BASE}/books/${id}`;

/** 目录：每卷第一章前插入一个卷条目，它的 order 是这一章的。书不存在时为空。 */
async function tocEntries(db: AppDeps["db"], bookId: string) {
  // 一条语句按当前版本取目录，切换版本时不会读到新旧混合的目录。
  const list = await db
    .select({ order: chapters.ord, title: chapters.title, volume: chapters.volume })
    .from(chapters)
    .innerJoin(books, eq(books.currentVersionId, chapters.versionId))
    .where(eq(books.id, bookId))
    .orderBy(chapters.ord);
  const toc: { title: string; order: number; isVolume: boolean }[] = [];
  let currentVolume: string | null = null;
  for (const { order, title, volume } of list) {
    if (volume && volume !== currentVolume) toc.push({ title: volume, order, isVolume: true });
    currentVolume = volume;
    toc.push({ title, order, isVolume: false });
  }
  return toc;
}

/**
 * 简介规则：在读的书第一行写「上次读到」（ADR 0015）。日期在客户端里算，服务器不知道所有者的时区。
 * position 用于详情页：把阅读位置设到那一章。只在本机没读过、还停在上次报过的地方（服务端知道的更新）、或本机位置更旧时生效；
 * 本机就在那一章时不动，保留章内的位置。跳过去以后还没打开书，所以另记下 moved，打开时算没换章。
 */
const introRule = (position = "") => `$.intro
@js:
try {
  var at = Number(java.getString('$.readAt'));
  if (at) {
    var day = new Date(at), title = String(java.getString('$.readTitle')).replace(/</g, '＜').replace(/>/g, '＞');
    result = String(result).replace(/^(<usehtml>)?/, function (tag) {
      return tag + '上次读到：' + (tag ? title.replace(/&/g, '&amp;') : title) + ' · ' + (day.getMonth() + 1) + ' 月 ' + day.getDate() + ' 日' + (tag ? '<br>' : '\\n');
    });${position}
  }
} catch (e) {}
result`;
const SET_POSITION = `
    var index = Number(java.getString('$.readIndex')), key = 'novarium:' + java.getString('$.id'), here = book.durChapterIndex;
    if (index >= 0 && index != here && ((!here && !book.durChapterPos) || String(cache.get(key)).split('@')[1] === String(here) || at > book.durChapterTime)) {
      book.durChapterIndex = index;
      book.durChapterPos = 0;
      book.durChapterTitle = title;
      cache.put(key + ':moved', 'chapters' + java.getString('$.readOrder'));
    }`;

/**
 * 阅读保存阅读位置时上报章节（ADR 0015）。只有支持书源回调的版本会执行；返回 false 表示不接管客户端自己的行为。
 * 打开书就会触发一次，所以用 cache 记下本机上次报的章（和它的目录序号）：还是那一章（或第一次报）时带上 resume，不覆盖别处的进度。
 * 退出时还会再触发，十分钟内同样的提示只弹一次。
 * 章节地址形如 …/books/{书 ID}/chapters/{order}，卷条目是 …/volumes/{order}。
 *
 * 点自定义按钮时打开本章的编辑页，带上页首在本章的位置（ADR 0016）：阅读只在这时给出章内位置，翻页不触发回调。
 * at 的格式见 apps/web/src/lib/landing.ts。
 */
const progressCallback = (origin: string, token: string) => `(function () {
  if (String(event) === 'clickCustomButton') {
    var u = chapter && /\\/books\\/[\\w-]+\\/(chapters|volumes)\\/\\d+/.exec(String(chapter.url)), words = false;
    if (!u) return java.toast('打开一章后再点，可以修改这一章'), true;
    try { words = String(source.getLoginInfoMap().get('注脚样式')) === '${NOTE_STYLE_TEXT}'; } catch (e) {}
    var at = 'c' + (words ? 't' : '') + Number(book.durChapterPos) + '-' + chapter.title;
    java.startBrowser(${JSON.stringify(origin + SOURCE_BASE)} + u[0] + '?at=' + encodeURIComponent(at), '修改本章');
    return true;
  }
  if (String(event) !== 'saveRead') return false;
  try {
    var m = /\\/books\\/([\\w-]+)\\/(chapters|volumes)\\/(\\d+)/.exec(String(chapter.url));
    if (m) {
      var key = 'novarium:' + m[1], here = m[2] + m[3], seen = cache.get(key);
      var resume = !seen || String(seen).split('@')[0] === here || String(cache.get(key + ':moved')) === here;
      var reply = JSON.parse(String(java.post(${JSON.stringify(origin + SOURCE_BASE)} + '/books/' + m[1] + '/progress',
        JSON.stringify({ order: Number(m[3]), title: m[2] === 'chapters' ? String(chapter.title) : '', resume: resume, first: !seen }),
        { 'Content-Type': 'application/json', 'Authorization': ${JSON.stringify(`Bearer ${token}`)} }).body()));
      cache.put(key, here + '@' + chapter.index);
      cache.put(key + ':moved', '');
      var told = String(cache.get(key + ':told')), now = Date.now();
      if (reply.elsewhere && (told.slice(14) !== reply.elsewhere || now - Number(told.slice(0, 13)) > 600000)) {
        cache.put(key + ':told', now + '@' + reply.elsewhere);
        java.longToast('上次读到「' + reply.elsewhere + '」');
      }
    }
  } catch (e) { java.log('归藏阅读进度没有上报：' + e); }
  return false;
})()`;

/**
 * 为一个访问令牌生成 Legado 书源。访问令牌放在 `header` 中，
 * Legado 会把它附加到这个书源发出的每个请求（搜索、详情、目录、正文）。
 */
export function buildBookSource({
  origin,
  token,
  name,
  editable,
}: {
  origin: string;
  token: string;
  name: string;
  /** 令牌能编辑正文：阅读菜单里多一个按钮，打开正在读的那一段（#436）。 */
  editable: boolean;
}) {
  const bookListRule = {
    bookList: "$.books[*]",
    name: "$.title",
    author: "$.author",
    kind: "$.kind",
    intro: introRule(),
    wordCount: "$.wordCount",
    lastChapter: "$.lastChapter",
    coverUrl: "$.coverUrl",
    bookUrl: "$.url",
  };
  return {
    bookSourceUrl: origin,
    bookSourceName: `Novarium 归藏（${name}）`,
    bookSourceGroup: "Novarium",
    bookSourceType: 0,
    bookSourceComment: "Novarium 归藏书库。访问令牌在请求头中，请勿分享这份书源。",
    enabled: true,
    enabledExplore: true,
    enabledCookieJar: false,
    header: JSON.stringify({ Authorization: `Bearer ${token}` }),
    lastUpdateTime: Date.now(),
    weight: 0,
    customOrder: 0,
    searchUrl: `${SOURCE_BASE}/search?q={{key}}&page={{page}}`,
    ruleSearch: bookListRule,
    exploreUrl: legadoExploreUrl(origin),
    ruleExplore: bookListRule,
    ruleBookInfo: {
      name: "$.title",
      author: "$.author",
      kind: "$.kind",
      intro: introRule(SET_POSITION),
      wordCount: "$.wordCount",
      lastChapter: "$.lastChapter",
      coverUrl: "$.coverUrl",
      tocUrl: "$.tocUrl",
    },
    ruleToc: {
      chapterList: "$.chapters[*]",
      chapterName: "$.title",
      chapterUrl: "$.url",
      isVolume: "$.isVolume",
    },
    ruleContent: {
      content: noteContentRule(origin),
      callBackJs: progressCallback(origin, token),
    },
    eventListener: true,
    customButton: editable,
    // 「登录」界面只用来选注脚样式（#366）
    loginUi: NOTE_LOGIN_UI,
    loginUrl: "function login() { java.toast('已保存注脚样式，刷新本章后生效') }",
  };
}

/** 插图地址：路径逐段编码，保留斜杠。 */
export const imageUrl = (bookId: string, versionId: string, path: string) =>
  `${IMAGE_BASE}/${bookId}/${versionId}/${path.split("/").map(encodeURIComponent).join("/")}`;

/** 把正文里的 EPUB 插图行改写成带完整地址的 <img>。 */
export function rewriteImageLines(content: string, origin: string, bookId: string, versionId: string, qysg = false): string {
  if (qysg ? !/<img/i.test(content) : !content.includes("<img ")) return content;
  return content
    .split("\n")
    .map((line) => {
      const path = imageLinePath(line);
      // 轻悦时光允许图片附带可执行脚本，只输出由原稿内路径生成的图片标签。
      if (path === null) return qysg ? line.replace(/<(?=img[\s/>])/gi, "＜") : line;
      return `<img src="${origin}${imageUrl(bookId, versionId, path)}"${qysg ? " /" : ""}>`;
    })
    .join("\n");
}

/** Legado 的分类字段：多个值用英文逗号分隔。值里的英文逗号换成中文逗号，避免被拆开；重复的值只保留一次。 */
export function sourceKind(values: (string | null)[]): string {
  const kinds = values.filter((v): v is string => !!v).map((v) => v.replaceAll(",", "，"));
  return [...new Set(kinds)].join(",");
}

// 阅读客户端用的只读 API。挂在 /api/source 下，受访问令牌保护。
export function createSourceRoutes() {
  const app = new Hono<SourceEnv>();

  const lastChapter = sql<string | null>`(
    select ${chapters.title} from ${chapters}
    where ${chapters.versionId} = ${books.currentVersionId}
    order by ${chapters.ord} desc limit 1)`;

  const tags = sql<string>`(
    select json_group_array(tag) from (
      select ${bookTags.tag} as tag from ${bookTags} where ${bookTags.bookId} = ${books.id} order by tag))`;

  const summaryFields = {
    id: books.id,
    title: books.title,
    author: books.author,
    intro: books.intro,
    coverKey: books.coverKey,
    scrapeUrl: books.scrapeUrl,
    genre: books.genre,
    subgenre: books.subgenre,
    sourceWordCount: books.sourceWordCount,
    tags,
    chapterCount: versions.chapterCount,
    lastChapter,
    readTitle: readingProgress.title,
    readOrder: readingProgress.ord,
    readAt: readingProgress.readAt,
  };
  /** 只取在读的：读完的书不提示上次读到哪里。 */
  const isReading = and(eq(readingProgress.bookId, books.id), eq(readingProgress.status, "reading"));
  /** 上次读到的章。令牌没有「记录阅读进度」权限时不给：只读的书源可能分享给了别人。 */
  const lastRead = (row: { readTitle: string | null; readAt: Date | null }, scopes: readonly string[]) =>
    row.readTitle !== null && row.readAt && scopes.includes("progress") ? { readTitle: row.readTitle, readAt: row.readAt.getTime() } : {};

  const toSummary = (row: {
    id: string;
    title: string;
    author: string;
    intro: string;
    coverKey: string | null;
    scrapeUrl: string | null;
    genre: string | null;
    subgenre: string | null;
    sourceWordCount: number | null;
    tags: string;
    chapterCount: number;
    lastChapter: string | null;
  }, qysg: boolean) => ({
    title: row.title,
    author: row.author,
    // 刮削过的书附上资料来源（DaoSearch 条款要求可见链接），所有者改过简介后依然附带。详情页另换成 HTML（introHtml）。
    intro: (row.intro || `共 ${row.chapterCount} 章`) + (row.scrapeUrl ? `\n\n资料来源：DaoSearch ${row.scrapeUrl}` : ""),
    // Legado 的分类字段，多个值用逗号分隔：分类、子分类、标签。
    kind: sourceKind([row.genre, row.subgenre, ...(JSON.parse(row.tags) as string[])]),
    // 轻悦时光自行换算万字，阅读直接显示格式化后的字数。
    wordCount: qysg ? String(row.sourceWordCount ?? "") : formatWordCount(row.sourceWordCount, { compact: true }) ?? "",
    lastChapter: row.lastChapter ?? "",
    // 地址含封面的上传 ID：换封面后地址随之改变，阅读客户端不会用缓存的旧图。
    coverUrl: row.coverKey ? `${COVER_BASE}/${row.id}/${row.coverKey.split("/").pop()}` : "",
    url: bookUrl(row.id),
  });

  // 按书名、作者或别名做包含匹配，不区分大小写。
  app.get("/search", async (c) => {
    const { db } = c.get("deps");
    const q = (c.req.query("q") ?? "").trim();
    const page = Math.max(1, Math.floor(Number(c.req.query("page")) || 1));
    if (!q) return c.json({ books: [] });
    const pattern = `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    const rows = await db
      .select(summaryFields)
      .from(books)
      .innerJoin(versions, eq(versions.id, books.currentVersionId))
      .leftJoin(readingProgress, isReading)
      .where(
        or(
          sql`${books.title} like ${pattern} escape '\\'`,
          sql`${books.author} like ${pattern} escape '\\'`,
          // aliases 是 JSON 数组；按其中每个值匹配，不匹配引号与逗号。
          sql`exists (select 1 from json_each(${books.aliases}) where json_each.value like ${pattern} escape '\\')`,
        ),
      )
      .orderBy(desc(books.createdAt), books.id)
      .limit(SEARCH_PAGE_SIZE)
      .offset((page - 1) * SEARCH_PAGE_SIZE);
    const qysg = c.req.query("format") === "qysg";
    return c.json({ books: rows.map((row) => ({ ...toSummary(row, qysg), ...lastRead(row, c.get("scopes")) })) });
  });

  // 发现页入口（ADR 0011）：阅读直接用；轻悦时光自己拼界面，只取筛选项与常用标签。
  app.get("/explore-entries", async (c) => {
    const options = await exploreOptions(c.get("deps").db);
    return c.json(c.req.query("format") === "qysg" ? options : legadoExploreKinds(options));
  });

  // 发现页：按条件列出书，条件都为空时列出全部。默认新导入的书在前。
  app.get("/explore", async (c) => {
    const { db } = c.get("deps");
    const page = Math.max(1, Math.floor(Number(c.req.query("page")) || 1));
    const offset = (page - 1) * SEARCH_PAGE_SIZE;
    const { where, sort } = await exploreQuery(db, c.req.query());
    // 每次请求的随机顺序都不同，翻页会重复，所以只给一页。
    if (sort === "随机" && page > 1) return c.json({ books: [] });
    const select = db.select(summaryFields).from(books).innerJoin(versions, eq(versions.id, books.currentVersionId)).leftJoin(readingProgress, isReading);
    let rows;
    if (sort === "书名") {
      // SQLite 不会按拼音排序：先在内存里排好，再取这一页的书。
      const titles = await db.select({ id: books.id, title: books.title }).from(books).where(where);
      const ids = titles.sort((a, b) => a.title.localeCompare(b.title, "zh-CN") || a.id.localeCompare(b.id)).slice(offset, offset + SEARCH_PAGE_SIZE).map((b) => b.id);
      rows = (await select.where(inArray(books.id, ids))).sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
    } else {
      const first = sort === "随机" ? sql`random()` : sort === "字数" ? desc(books.sourceWordCount) : desc(books.createdAt);
      rows = await select.where(where).orderBy(first, desc(books.createdAt), books.id).limit(SEARCH_PAGE_SIZE).offset(offset);
    }
    const qysg = c.req.query("format") === "qysg";
    return c.json({ books: rows.map((row) => ({ ...toSummary(row, qysg), ...lastRead(row, c.get("scopes")) })) });
  });

  app.get("/books/:bookId", async (c) => {
    const { db } = c.get("deps");
    const row = await db
      .select(summaryFields)
      .from(books)
      .innerJoin(versions, eq(versions.id, books.currentVersionId))
      .leftJoin(readingProgress, isReading)
      .where(eq(books.id, c.req.param("bookId")))
      .get();
    if (!row) return c.json({ error: "not_found" }, 404);
    const qysg = c.req.query("format") === "qysg";
    const summary = toSummary(row, qysg);
    const read = lastRead(row, c.get("scopes"));
    // 客户端用目录里的序号定位，卷条目也算。
    const readIndex = read.readAt ? (await tocEntries(db, row.id)).findIndex((e) => !e.isVolume && e.order === row.readOrder) : -1;
    return c.json({ ...summary, intro: qysg ? summary.intro : introHtml(row, summary.intro), tocUrl: `${bookUrl(row.id)}/toc`, ...read, ...(read.readAt && { id: row.id, readIndex, readOrder: row.readOrder }) });
  });

  app.get("/books/:bookId/toc", async (c) => {
    const { db } = c.get("deps");
    const bookId = c.req.param("bookId");
    const entries = await tocEntries(db, bookId);
    if (entries.length === 0) return c.json({ error: "not_found" }, 404);
    // Legado 把卷条目显示为卷标题。卷条目也给出各不相同的链接：客户端按链接去重，不支持 isVolume 的客户端（如 reader）会把卷当作空章节显示。
    const toc = entries.map(({ title, order, isVolume }) => ({ title, url: `${bookUrl(bookId)}/${isVolume ? "volumes" : "chapters"}/${order}`, isVolume }));
    return c.json({ chapters: toc });
  });

  // 阅读进度（ADR 0015）。阅读给出章节的 order；轻悦时光没有章节地址，只给目录里的序号 index（卷条目也算）。
  app.post("/books/:bookId/progress", async (c) => {
    const { db } = c.get("deps");
    const bookId = c.req.param("bookId");
    const body = (await c.req.json().catch(() => null)) as { order?: unknown; index?: unknown; title?: unknown; resume?: unknown; first?: unknown } | null;
    const position = body?.order ?? body?.index;
    if (!Number.isSafeInteger(position) || (position as number) < 0) return c.json({ error: "invalid_body" }, 400);
    // 没有「记录阅读进度」权限时照常回应：客户端报不成功会反复重报。
    if (!c.get("scopes").includes("progress")) return c.json({ ok: true });
    let order = position as number;
    let title = typeof body!.title === "string" ? body!.title.trim() : "";
    if (body!.order === undefined) {
      const toc = await tocEntries(db, bookId);
      const entry = toc[order];
      // 超出目录时用一个不存在的 order，由 recordReading 按标题找。
      order = entry?.order ?? toc.length;
      if (entry?.isVolume && entry.title === title) title = "";
    }
    const recorded = await recordReading(c.get("deps"), bookId, { order, title, resume: body!.resume === true, first: body!.first === true });
    return recorded ? c.json({ ok: true, ...recorded }) : c.json({ error: "not_found" }, 404);
  });

  // 正在读的位置（ADR 0016）：轻悦时光每翻一页报一次。只有能编辑正文的令牌用得上，其他的照常回应但不写。
  app.post("/books/:bookId/spot", async (c) => {
    const at = ((await c.req.json().catch(() => null)) as { at?: unknown } | null)?.at;
    const bookId = c.req.param("bookId");
    if (typeof at !== "string" || at.length > 500 || !isUuid(bookId)) return c.json({ error: "invalid_body" }, 400);
    if (!c.get("scopes").includes("edit")) return c.json({ ok: true });
    await c.get("deps").db.insert(readingSpots).values({ tokenId: c.get("tokenId"), bookId, at }).onConflictDoUpdate({ target: readingSpots.tokenId, set: { bookId, at } });
    return c.json({ ok: true });
  });

  // 卷条目没有正文。只有不支持 isVolume 的客户端会请求这里。
  app.get("/books/:bookId/volumes/:order", (c) => c.json({ title: "", content: "" }));

  app.get("/books/:bookId/chapters/:order", async (c) => {
    const result = await readChapter(c.get("deps"), c.req.param("bookId"), c.req.param("order"));
    if (result === "not_found") return c.json({ error: "not_found" }, 404);
    if (result === "text_missing") return c.json({ error: "version_text_missing" }, 500);
    const origin = publicOrigin(c);
    const qysg = c.req.query("format") === "qysg";
    const illustrated = rewriteImageLines(result.content, origin, c.req.param("bookId"), result.versionId, qysg);
    const content = qysg ? notesForQysg(illustrated) : notesForSource(illustrated, origin);
    return c.json({ title: result.title, content });
  });

  return app;
}

/**
 * 封面图片，不需要访问令牌。阅读客户端加载图片时不一定带书源的请求头（例如 reader 的图片代理），
 * 所以封面地址本身就是凭证：上传 ID 是随机 UUID，只有它与当前封面一致时才返回图片。
 */
export function createCoverRoutes() {
  const app = new Hono<Env>();
  app.get("/:bookId/:uploadId", async (c) => {
    const { bookId, uploadId } = c.req.param();
    const { db } = c.get("deps");
    const book = await db.select({ coverKey: books.coverKey }).from(books).where(eq(books.id, bookId)).get();
    if (!book?.coverKey || book.coverKey.split("/").pop() !== uploadId) return c.json({ error: "not_found" }, 404);
    return serveCover(c.get("deps"), bookId);
  });
  return app;
}

/**
 * EPUB 插图，不需要访问令牌，理由同封面：地址里的版本 ID 是随机 UUID，只有它是书的当前版本时才返回图片。
 * 只返回 jpeg/png/gif/webp；svg 能带脚本，不返回。
 */
export function createImageRoutes() {
  const app = new Hono<Env>();
  app.get("/:bookId/:versionId/*", async (c) => {
    const { bookId, versionId } = c.req.param();
    const notFound = () => c.json({ error: "not_found" }, 404);
    if (!isUuid(bookId) || !isUuid(versionId)) return notFound();
    const prefix = `${IMAGE_BASE}/${bookId}/${versionId}/`;
    const raw = new URL(c.req.url).pathname;
    if (!raw.startsWith(prefix)) return notFound();
    let path: string;
    try {
      path = raw.slice(prefix.length).split("/").map(decodeURIComponent).join("/");
    } catch {
      return notFound();
    }
    const { db, storage } = c.get("deps");
    const book = await db
      .select({ id: books.id, originalKey: books.originalKey, currentVersionId: books.currentVersionId })
      .from(books)
      .where(eq(books.id, bookId))
      .get();
    if (!book || book.currentVersionId !== versionId) return notFound();
    let bytes: Uint8Array | null;
    try {
      bytes = await readEpubEntry(storage, currentOriginalKey(book), path);
    } catch (error) {
      if (error instanceof ZipError) return notFound();
      throw error;
    }
    const type = bytes && sniffImageType(bytes);
    if (!bytes || !type) return notFound();
    return new Response(bytes as Uint8Array<ArrayBuffer>, {
      headers: {
        "content-type": type,
        "cache-control": "private, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
      },
    });
  });
  return app;
}
