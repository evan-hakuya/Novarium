import { Hono, type Context } from "hono";
import { eq } from "drizzle-orm";
import type { AppDeps } from "./app";
import type { BatchQuery } from "./books";
import { createDaoSearchSource, DAOSEARCH_USER_AGENT } from "./daosearch";
import { books, bookScrapeSources, bookTags, settings } from "./db/schema";
import { createTuishujunSource, createYpshuoSource, FREE_SOURCE_TIMEOUT_MS } from "./free-sources";
import {
  deleteStaleFiles,
  getTags,
  MAX_AUTHOR_LENGTH,
  MAX_COVER_BYTES,
  MAX_ALIAS_LENGTH,
  MAX_ALIASES,
  MAX_GENRE_LENGTH,
  MAX_INTRO_LENGTH,
  MAX_TAG_LENGTH,
  MAX_TAGS,
  MAX_TITLE_LENGTH,
  sniffImageType,
  staleFileEntries,
} from "./metadata";
import { ScrapeError, type ScrapeCandidate, type ScrapedBook, type ScrapeSource, type ScrapeSourceId } from "./scrape";
import { createDbScrapeCache } from "./scrape-cache";
import { coverKey } from "./storage/keys";

type Env = { Variables: { deps: AppDeps } };

/** DaoSearch API 密钥在 settings 表中的键（ADR 0006）。 */
const DAOSEARCH_KEY = "daosearch_key";
/** 刮削源的启用与优先级在 settings 表中的键（#306）：[{ id, enabled }]，按优先级排列。 */
const SOURCES_KEY = "scrape_sources";
/** 默认顺序与启用状态（ADR 0009）。DaoSearch 填了密钥才生效。 */
export const DEFAULT_SCRAPE_SOURCES: { id: ScrapeSourceId; enabled: boolean }[] = [
  { id: "daosearch", enabled: true },
  { id: "ypshuo", enabled: true },
  { id: "tuishujun", enabled: true },
];
const SOURCE_IDS = DEFAULT_SCRAPE_SOURCES.map((s) => s.id);
/** 下载封面的超时。 */
const COVER_TIMEOUT_MS = 15_000;

export interface ScrapeStatus {
  /** 是否已填写 DaoSearch 密钥。 */
  configured: boolean;
  source: ScrapeSourceId;
  /** 密钥的前后几位，例如「ds_l…9f3a」。未填写时为 null。 */
  keyHint: string | null;
  /** 全部刮削源，按优先级排列。available：能否启用（DaoSearch 需要密钥）。 */
  sources: { id: ScrapeSourceId; enabled: boolean; available: boolean }[];
}

/** 只显示密钥的前后几位；太短的密钥全部隐藏。 */
export function maskKey(key: string): string {
  return key.length >= 12 ? `${key.slice(0, 4)}…${key.slice(-4)}` : "…";
}

async function readKey(db: AppDeps["db"]): Promise<string | null> {
  const row = await db.select().from(settings).where(eq(settings.key, DAOSEARCH_KEY)).get();
  return typeof row?.value === "string" && row.value ? row.value : null;
}

/** 所有者保存的顺序与启用状态；没保存过、或保存的不完整时用默认值补齐（以后新增刮削源排在最后）。 */
export function parseSourceOrder(value: unknown): { id: ScrapeSourceId; enabled: boolean }[] {
  const saved = Array.isArray(value)
    ? value.filter((s): s is { id: ScrapeSourceId; enabled: boolean } => SOURCE_IDS.includes(s?.id) && typeof s?.enabled === "boolean")
    : [];
  const seen = new Set<ScrapeSourceId>();
  const order: { id: ScrapeSourceId; enabled: boolean }[] = [];
  for (const { id, enabled } of saved) {
    if (seen.has(id)) continue;
    seen.add(id);
    order.push({ id, enabled });
  }
  return [...order, ...DEFAULT_SCRAPE_SOURCES.filter((s) => !seen.has(s.id))];
}

async function readSourceOrder(db: AppDeps["db"]) {
  const row = await db.select().from(settings).where(eq(settings.key, SOURCES_KEY)).get();
  return parseSourceOrder(row?.value);
}

async function getScrapeStatus(db: AppDeps["db"]): Promise<ScrapeStatus> {
  const key = await readKey(db);
  const sources = (await readSourceOrder(db)).map((s) => ({ ...s, available: s.id !== "daosearch" || !!key }));
  return { configured: !!key, source: "daosearch", keyHint: key ? maskKey(key) : null, sources };
}

/** DaoSearch 刮削源（测试连接、用量页查点数用）；没有密钥时为 null。不论是否启用。 */
export async function getDaoSearchSource(deps: AppDeps) {
  const key = await readKey(deps.db);
  return key ? createDaoSearchSource(key, deps.fetch, { cache: createDbScrapeCache(deps.db) }) : null;
}

/** 启用且可用的刮削源，按优先级排列。各源超时一样（8 秒），聚合搜索最多等这么久（ADR 0009）。 */
export async function getScrapeSources(deps: AppDeps): Promise<ScrapeSource[]> {
  const key = await readKey(deps.db);
  const cache = createDbScrapeCache(deps.db);
  const list: ScrapeSource[] = [];
  for (const { id, enabled } of await readSourceOrder(deps.db)) {
    if (!enabled) continue;
    if (id === "daosearch") {
      if (key) list.push(createDaoSearchSource(key, deps.fetch, { cache, timeoutMs: FREE_SOURCE_TIMEOUT_MS }));
    } else if (id === "ypshuo") list.push(createYpshuoSource(deps.fetch, { cache }));
    else list.push(createTuishujunSource(deps.fetch, { cache }));
  }
  return list;
}


/** 把 ScrapeError 转成统一的响应：502 scrape_unavailable，带 kind 与 retryAfterSeconds。 */
export function scrapeErrorResponse(c: Context<Env>, error: unknown) {
  if (!(error instanceof ScrapeError)) throw error;
  // 只记录类型与状态，不记录密钥。
  console.warn(JSON.stringify({ message: "scrape request failed", kind: error.kind, detail: error.message.slice(0, 200) }));
  if (error.retryAfterSeconds !== undefined) c.header("retry-after", String(error.retryAfterSeconds));
  return c.json({ error: "scrape_unavailable", kind: error.kind, retryAfterSeconds: error.retryAfterSeconds }, 502);
}

/** 比较书名与作者用：全角半角视为相同，去掉空白与括号，不分大小写。 */
export const normalizeName = (s: string | null) =>
  (s ?? "").normalize("NFKC").replace(/[\s【】\[\]《》<>()「」『』〈〉〔〕]/g, "").toLowerCase();

/** 搜索结果中的一条：某个刮削源的候选。 */
export type ScrapeHit = ScrapeCandidate & { source: ScrapeSourceId };

/**
 * 把各刮削源的结果合成一组组（ADR 0009）。lists 按刮削源优先级排列。
 * 规范化后书名与作者都相同的候选合为一组，组内按优先级；没有作者的候选单独一组；同一刮削源在一组里只留第一个。
 * 排序：书名等于搜索词、包含搜索词、其余；同档时作者与本书作者一致的在前；再按组内最高的优先级；再按刮削源给出的顺序。
 */
export function groupHits(lists: ScrapeHit[][], query: string, author: string): ScrapeHit[][] {
  const groups = new Map<string, ScrapeHit[]>();
  const rank = new Map<ScrapeHit[], number>();
  lists.forEach((list, priority) => {
    list.forEach((hit, i) => {
      const a = normalizeName(hit.author);
      const key = a ? `${normalizeName(hit.title)}\u0000${a}` : `${hit.source}\u0000${hit.ref}`;
      const group = groups.get(key);
      if (!group) {
        const fresh = [hit];
        groups.set(key, fresh);
        rank.set(fresh, priority * 1000 + i);
      } else if (!group.some((h) => h.source === hit.source)) group.push(hit);
    });
  });
  const q = normalizeName(query);
  const own = normalizeName(author);
  const titleTier = (t: string) => (t === q ? 0 : q && t.includes(q) ? 1 : 2);
  const score = (g: ScrapeHit[]) => [titleTier(normalizeName(g[0]!.title)), own && normalizeName(g[0]!.author) === own ? 0 : 1, rank.get(g)!];
  return [...groups.values()]
    .map((g) => ({ g, s: score(g) }))
    .sort((x, y) => x.s[0]! - y.s[0]! || x.s[1]! - y.s[1]! || x.s[2]! - y.s[2]!)
    .map(({ g }) => g);
}

/** 把刮削到的值合并进现有列表：现有值全部保留，跳过重复与过长的值，总数不超过上限。 */
function mergeList(existing: string[], scraped: string[], max: number, tooLong: (value: string) => boolean): string[] {
  const merged = [...existing];
  for (const raw of scraped) {
    const value = raw.trim();
    if (merged.length >= max) break;
    if (!value || tooLong(value) || merged.includes(value)) continue;
    merged.push(value);
  }
  return merged;
}

/** 标签合并，规则见 mergeList。 */
export const mergeTags = (existing: string[], scraped: string[]) =>
  mergeList(existing, scraped, MAX_TAGS, (tag) => [...tag].length > MAX_TAG_LENGTH);

/** 别名合并，规则见 mergeList。 */
export const mergeAliases = (existing: string[], scraped: string[]) =>
  mergeList(existing, scraped, MAX_ALIASES, (alias) => alias.length > MAX_ALIAS_LENGTH);

/** 平台标记与其他平台的书最多保存的条数。 */
const MAX_LIST_ITEMS = 20;

/** 截到最多 max 个 UTF-16 单位，不切断代理对。与元数据接口的 length 校验一致。 */
function clip(text: string, max: number): string {
  let out = "";
  for (const ch of text) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out;
}

/** 读取响应体，超过 max 字节时停止并返回 null。 */
async function readCapped(res: Response, max: number): Promise<Uint8Array | null> {
  if (!res.body) return null;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** 下载刮削源的封面。不带刮削源密钥：封面可能在其他站点上。沿用封面上传的大小与格式校验。 */
async function downloadCover(doFetch: typeof fetch, url: string): Promise<{ bytes: Uint8Array; type: string } | null> {
  if (!/^https:\/\//.test(url)) return null;
  try {
    const res = await doFetch(url, { headers: { "user-agent": DAOSEARCH_USER_AGENT }, signal: AbortSignal.timeout(COVER_TIMEOUT_MS) });
    if (!res.ok || Number(res.headers.get("content-length")) > MAX_COVER_BYTES) return null;
    const bytes = await readCapped(res, MAX_COVER_BYTES);
    if (!bytes || bytes.byteLength === 0) return null;
    const type = sniffImageType(bytes);
    return type ? { bytes, type } : null;
  } catch {
    return null;
  }
}

const FIELDS = [
  "title",
  "author",
  "intro",
  "tags",
  "cover",
  "genre",
  "subgenre",
  "status",
  "aliases",
  "authorEn",
  "wordCount",
  "released",
  "sourceUpdatedAt",
  "facets",
  "mature",
  "sourceUrl",
  "alsoOn",
] as const;
type Field = (typeof FIELDS)[number];

// 刮削设置。挂在 /api/admin 下，受 session 保护。
export function createScrapeRoutes() {
  const app = new Hono<Env>();

  app.get("/settings/scrape", async (c) => c.json(await getScrapeStatus(c.get("deps").db)));

  app.put("/settings/scrape", async (c) => {
    const { db } = c.get("deps");
    const body = await c.req.json().catch(() => null);
    const key = typeof body?.key === "string" ? body.key.trim() : "";
    if (!key || /\s/.test(key) || key.length > 200) return c.json({ error: "invalid_key" }, 400);
    const now = new Date();
    await db
      .insert(settings)
      .values({ key: DAOSEARCH_KEY, value: key, updatedAt: now })
      .onConflictDoUpdate({ target: settings.key, set: { value: key, updatedAt: now } });
    return c.json(await getScrapeStatus(db));
  });

  // 启用与排序：必须列出全部刮削源，每个一次。
  app.put("/settings/scrape/sources", async (c) => {
    const { db } = c.get("deps");
    const body = (await c.req.json().catch(() => null)) as { sources?: unknown } | null;
    const list = Array.isArray(body?.sources) ? body.sources : [];
    const order = parseSourceOrder(list);
    // 合法的列表原样通过 parseSourceOrder，长度不变且一一对应。
    const valid = list.length === SOURCE_IDS.length && order.every((s, i) => s.id === list[i]?.id && s.enabled === list[i]?.enabled);
    if (!valid) return c.json({ error: "invalid_sources" }, 400);
    const now = new Date();
    await db
      .insert(settings)
      .values({ key: SOURCES_KEY, value: order, updatedAt: now })
      .onConflictDoUpdate({ target: settings.key, set: { value: order, updatedAt: now } });
    return c.json(await getScrapeStatus(db));
  });

  app.delete("/settings/scrape", async (c) => {
    const { db } = c.get("deps");
    await db.delete(settings).where(eq(settings.key, DAOSEARCH_KEY));
    return c.json(await getScrapeStatus(db));
  });

  // 测试连接：DaoSearch 的 /limits/me 不消耗点数。
  app.post("/settings/scrape/check", async (c) => {
    const source = await getDaoSearchSource(c.get("deps"));
    if (!source) return c.json({ error: "scrape_not_configured" }, 409);
    try {
      return c.json({ ok: true, quota: await source.check() });
    } catch (error) {
      return scrapeErrorResponse(c, error);
    }
  });

  // 刮削对话框的候选列表（ADR 0009）：同时搜索所有启用的刮削源，合成一组组（groupHits）。不绑定某本书，导入时刮削（#74）也用它。
  // q 可以是书名、作者，或书页链接；author 用于把作者一致的候选排在前面。某个源失败时记在 failures，其余照常返回。
  // 每个候选带上详情的缓存状态（cached），对话框据此标出查看详情不消耗点数的候选。
  app.get("/scrape/search", async (c) => {
    const q = (c.req.query("q") ?? "").trim();
    const author = (c.req.query("author") ?? "").slice(0, MAX_AUTHOR_LENGTH);
    if (!q || q.length > 200) return c.json({ error: "invalid_query" }, 400);
    const sources = await getScrapeSources(c.get("deps"));
    if (sources.length === 0) return c.json({ error: "scrape_not_configured" }, 409);
    const failures: { source: ScrapeSourceId; kind: string }[] = [];
    const lists = await Promise.all(
      sources.map(async (source): Promise<ScrapeHit[]> => {
        try {
          const results = await source.search(q);
          // 搜索已经完成（可能已扣点），读缓存状态出错时只当作没有缓存，不让整个响应失败。
          return await Promise.all(
            results.map(async (r) => ({ ...r, source: source.id, cached: await source.bookStatus(r.ref).catch(() => "none" as const) })),
          );
        } catch (error) {
          // 意外的异常（例如解析出错）也只算这个源失败，不拖垮整次搜索。
          if (error instanceof ScrapeError) {
            console.warn(JSON.stringify({ message: "scrape search failed", source: source.id, kind: error.kind, detail: error.message.slice(0, 200) }));
          } else console.error("scrape search crashed", source.id, error);
          failures.push({ source: source.id, kind: error instanceof ScrapeError ? error.kind : "unavailable" });
          return [];
        }
      }),
    );
    return c.json({ groups: groupHits(lists, q, author), failures });
  });

  // 搜索前提示这次搜索是否消耗点数：只查本地缓存，不请求刮削源。只有 DaoSearch 消耗点数；没有启用 DaoSearch 时 status 为 null。
  app.get("/scrape/search/status", async (c) => {
    const q = (c.req.query("q") ?? "").trim();
    if (!q || q.length > 200) return c.json({ error: "invalid_query" }, 400);
    const sources = await getScrapeSources(c.get("deps"));
    if (sources.length === 0) return c.json({ error: "scrape_not_configured" }, 409);
    const dao = sources.find((s) => s.id === "daosearch");
    return c.json({ status: dao ? await dao.searchStatus(q) : null });
  });

  // 所有者点击某个候选后才读取它的详情。
  app.get("/scrape/books", async (c) => {
    const ref = (c.req.query("ref") ?? "").trim();
    if (!ref || ref.length > 200) return c.json({ error: "invalid_ref" }, 400);
    const sources = await getScrapeSources(c.get("deps"));
    if (sources.length === 0) return c.json({ error: "scrape_not_configured" }, 409);
    const source = sources.find((s) => s.id === c.req.query("source"));
    if (!source) return c.json({ error: "invalid_source" }, 400);
    try {
      return c.json({ book: { ...(await source.getBook(ref)), source: source.id } });
    } catch (error) {
      return scrapeErrorResponse(c, error);
    }
  });

  // 写入所有者勾选的字段，并记下刮削来源。服务端按作品 ID 重新读取，不信任浏览器传来的值。
  app.post("/books/:bookId/scrape", async (c) => {
    const deps = c.get("deps");
    const { db, batch } = deps;
    const bookId = c.req.param("bookId");
    const body = (await c.req.json().catch(() => null)) as { source?: unknown; ref?: unknown; fields?: unknown } | null;
    const fields = Array.isArray(body?.fields) ? body.fields : null;
    if (typeof body?.ref !== "string" || !fields || !fields.every((f) => FIELDS.includes(f as Field))) {
      return c.json({ error: "invalid_body" }, 400);
    }
    const chosen = new Set(fields as Field[]);
    const current = await db
      .select({ title: books.title, coverKey: books.coverKey, aliases: books.aliases })
      .from(books)
      .where(eq(books.id, bookId))
      .get();
    if (!current) return c.json({ error: "not_found" }, 404);
    const sources = await getScrapeSources(deps);
    if (sources.length === 0) return c.json({ error: "scrape_not_configured" }, 409);
    const source = sources.find((s) => s.id === body.source);
    if (!source) return c.json({ error: "invalid_source" }, 400);

    let scraped: ScrapedBook;
    try {
      scraped = await source.getBook(body.ref);
    } catch (error) {
      return scrapeErrorResponse(c, error);
    }

    const now = new Date();
    // books 的 scrape_* 列与快照只记 DaoSearch（ADR 0009）：书源简介的 DaoSearch 署名、书库的平台筛选都靠它们。
    // 快照不逐项对比，每次从 DaoSearch 刮削都整体替换（#43）。
    const set: Partial<typeof books.$inferInsert> =
      source.id === "daosearch"
        ? { scrapeSource: source.id, scrapeRef: scraped.ref, scrapeUrl: scraped.url, scrapedAt: now, updatedAt: now, snapshot: scraped.snapshot }
        : { updatedAt: now };
    const title = scraped.title?.trim();
    if (chosen.has("title") && title) set.title = clip(title, MAX_TITLE_LENGTH);
    if (chosen.has("author") && scraped.author?.trim()) set.author = clip(scraped.author.trim(), MAX_AUTHOR_LENGTH);
    if (chosen.has("intro") && scraped.intro?.trim()) set.intro = clip(scraped.intro.trim(), MAX_INTRO_LENGTH);
    if (chosen.has("genre") && scraped.genre?.trim()) set.genre = clip(scraped.genre.trim(), MAX_GENRE_LENGTH);
    if (chosen.has("subgenre") && scraped.subgenre?.trim()) set.subgenre = clip(scraped.subgenre.trim(), MAX_GENRE_LENGTH);
    if (chosen.has("status") && scraped.status) set.serialStatus = scraped.status;
    if (chosen.has("aliases") && scraped.aliases.length > 0) {
      // 别名不含书名：既排除现在的书名，也排除这次写入的书名。
      const titles = new Set([current.title, set.title]);
      set.aliases = mergeAliases(current.aliases, scraped.aliases.filter((alias) => !titles.has(alias.trim())));
    }
    // 以下是只读字段：所有者不能编辑，勾选后按刮削结果整体替换；刮削结果为空时清空，避免留下源站已删除的旧值。
    if (chosen.has("authorEn")) set.authorEn = scraped.authorEn?.trim() ? clip(scraped.authorEn.trim(), MAX_AUTHOR_LENGTH) : null;
    if (chosen.has("wordCount")) set.sourceWordCount = scraped.wordCount;
    if (chosen.has("released")) set.released = scraped.released;
    if (chosen.has("sourceUpdatedAt")) {
      const updatedAt = scraped.sourceUpdatedAt ? new Date(scraped.sourceUpdatedAt) : null;
      set.sourceUpdatedAt = updatedAt && !Number.isNaN(updatedAt.getTime()) ? updatedAt : null;
    }
    if (chosen.has("facets")) set.facets = scraped.facets.length > 0 ? scraped.facets.slice(0, MAX_LIST_ITEMS) : null;
    if (chosen.has("mature")) set.mature = scraped.mature;
    if (chosen.has("sourceUrl")) set.sourceUrl = scraped.sourceUrl;
    if (chosen.has("alsoOn")) set.alsoOn = scraped.alsoOn.length > 0 ? scraped.alsoOn.slice(0, MAX_LIST_ITEMS) : null;

    const queries: BatchQuery[] = [];
    let stale: string[] = [];
    if (chosen.has("cover") && scraped.coverUrl) {
      const cover = await downloadCover(deps.fetch ?? fetch, scraped.coverUrl);
      if (!cover) return c.json({ error: "cover_download_failed" }, 502);
      const key = coverKey(bookId, crypto.randomUUID());
      await deps.storage.put(key, cover.bytes);
      set.coverKey = key;
      set.coverType = cover.type;
      stale = current.coverKey ? [current.coverKey] : [];
      queries.push(...staleFileEntries(db, stale));
    }
    if (chosen.has("tags") && scraped.tags.length > 0) {
      const existing = await getTags(db, bookId);
      const added = mergeTags(existing, scraped.tags).slice(existing.length);
      if (added.length > 0) queries.push(db.insert(bookTags).values(added.map((tag) => ({ bookId, tag }))));
    }
    const record = { ref: scraped.ref, url: scraped.url, scrapedAt: now };
    queries.push(
      db
        .insert(bookScrapeSources)
        .values({ bookId, source: source.id, ...record })
        .onConflictDoUpdate({ target: [bookScrapeSources.bookId, bookScrapeSources.source], set: record }),
    );
    await batch([db.update(books).set(set).where(eq(books.id, bookId)), ...queries]);
    await deleteStaleFiles(deps, stale);
    return c.json({ ok: true });
  });

  return app;
}
