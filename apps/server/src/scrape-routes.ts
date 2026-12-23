import { Hono, type Context } from "hono";
import { eq } from "drizzle-orm";
import { sniffImageType } from "@novarium/core/image-line";
import type { AppDeps } from "./app";
import type { BatchQuery } from "./books";
import { createDaoSearchSource, DAOSEARCH_USER_AGENT } from "./daosearch";
import { books, bookScrapeSources, bookTags, settings } from "./db/schema";
import { createTuishujunSource, createYpshuoSource, FREE_SOURCE_TIMEOUT_MS, hedgedFetch } from "./free-sources";
import { guardedBatch, StateChangedError } from "./db/guarded-batch";
import {
  deleteStaleFiles,
  getTags,
  hasCover,
  MAX_AUTHOR_LENGTH,
  MAX_COVER_BYTES,
  MAX_ALIAS_LENGTH,
  MAX_ALIASES,
  MAX_GENRE_LENGTH,
  MAX_INTRO_LENGTH,
  MAX_TAG_LENGTH,
  MAX_TAGS,
  MAX_TITLE_LENGTH,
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
export const SOURCE_IDS = DEFAULT_SCRAPE_SOURCES.map((s) => s.id);
/** 下载封面的超时。 */
const COVER_TIMEOUT_MS = 15_000;
/** 封面下载的对冲时间点（#315）：从 Workers 边缘连封面图床偶尔建连接卡住，不扣点，所以多补几次。 */
const COVER_HEDGE_MS = [1_500, 4_000, 8_000];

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

/** 下载刮削源的封面。不带刮削源密钥：封面可能在其他站点上。沿用封面上传的大小与格式校验。失败时返回原因，供日志使用。 */
async function downloadCover(doFetch: typeof fetch, url: string): Promise<{ bytes: Uint8Array; type: string } | { failure: string }> {
  if (!/^https:\/\//.test(url)) return { failure: "not_https" };
  try {
    const res = await hedgedFetch(doFetch, url, { headers: { "user-agent": DAOSEARCH_USER_AGENT } }, COVER_TIMEOUT_MS, COVER_HEDGE_MS);
    const tooLarge = Number(res.headers.get("content-length")) > MAX_COVER_BYTES;
    if (!res.ok || tooLarge) {
      // 不读的响应体要取消，否则占着连接。
      void res.body?.cancel();
      return { failure: tooLarge ? "too_large" : `http_${res.status}` };
    }
    const bytes = await readCapped(res, MAX_COVER_BYTES);
    if (!bytes) return { failure: "too_large" };
    if (bytes.byteLength === 0) return { failure: "empty" };
    const type = sniffImageType(bytes);
    return type ? { bytes, type } : { failure: "not_image" };
  } catch (error) {
    // 总时限到时拒绝的是 AbortSignal.timeout 的 DOMException；只看 name，不依赖运行时里它是不是 Error 的实例。
    return { failure: (error as { name?: unknown } | null)?.name === "TimeoutError" ? "timeout" : "network" };
  }
}

const FIELDS = [
  "title",
  "author",
  "intro",
  "cover",
  "genre",
  "subgenre",
  "status",
  "authorEn",
  "wordCount",
  "released",
  "sourceUpdatedAt",
  "mature",
  "sourceUrl",
] as const;
type Field = (typeof FIELDS)[number];
/** 可以清空的单值字段：书名与作者不能为空（#331）。 */
const CLEARABLE: readonly Field[] = FIELDS.filter((f) => f !== "title" && f !== "author");
/** 列表字段：写入时给出最终的整个列表（#331）。 */
const LISTS = ["tags", "aliases", "facets", "alsoOn"] as const;
type ListName = (typeof LISTS)[number];
type Facet = ScrapedBook["facets"][number];
type AlsoOn = ScrapedBook["alsoOn"][number];
/** 列表条目的标识，前端用同样的规则（apps/web/src/api/scrape.ts 的 listItemId）：平台标记是 key 与取值，其他平台是链接。 */
export const facetId = (f: Facet) => `${f.key}:${f.raw ?? f.value}`;
const LIST_ID: { [K in ListName]: (item: ListItem<K>) => string } = {
  tags: (t) => t,
  aliases: (a) => a,
  facets: facetId,
  alsoOn: (e) => e.url,
};
type ListItem<K extends ListName> = K extends "facets" ? Facet : K extends "alsoOn" ? AlsoOn : string;
/** 列表中的一项来自书上现有的（"book"）或某个读到的刮削源。 */
type ListPick = { source: string; id: string };

// 刮削设置。挂在 /api/admin 下，受 session 保护。
export function createScrapeRoutes() {
  const app = new Hono<Env>();

  app.get("/settings/scrape", async (c) => {
    const status = await getScrapeStatus(c.get("deps").db);
    return c.json(c.get("restricted") ? { ...status, keyHint: null } : status);
  });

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
    /** 搜一个源；失败时返回 null，report 为 true 时记在 failures。 */
    const searchOne = async (source: (typeof sources)[number], query: string, report = true): Promise<ScrapeHit[] | null> => {
      try {
        const results = await source.search(query);
        // 搜索已经完成（可能已扣点），读缓存状态出错时只当作没有缓存，不让整个响应失败。
        return await Promise.all(
          results.map(async (r) => ({ ...r, source: source.id, cached: await source.bookStatus(r.ref).catch(() => "none" as const) })),
        );
      } catch (error) {
        // 意外的异常（例如解析出错）也只算这个源失败，不拖垮整次搜索。
        if (error instanceof ScrapeError) {
          console.warn(JSON.stringify({ message: "scrape search failed", source: source.id, kind: error.kind, detail: error.message.slice(0, 200) }));
        } else console.error("scrape search crashed", source.id, error);
        if (report) failures.push({ source: source.id, kind: error instanceof ScrapeError ? error.kind : "unavailable" });
        return null;
      }
    };
    const found = await Promise.all(sources.map((source) => searchOne(source, q)));
    // 阅评说、推书君只认书名中连续的字，搜索词多了字（如文件名带的后缀）就搜不到；DaoSearch 是模糊搜索。
    // DaoSearch 搜到时，用它前两个结果的中文书名补搜结果为空的源，搜到即停（#344）。
    // 只用含汉字的书名（zh 缺失时 title 是英文）；规范化后相同的书名只搜一次。
    const dao = found[sources.findIndex((s) => s.id === "daosearch")] ?? [];
    const titles = new Map<string, string>();
    for (const h of dao.slice(0, 2)) {
      const t = h.title?.trim() ?? "";
      const key = normalizeName(t);
      if (/\p{Script=Han}/u.test(t) && key !== normalizeName(q) && !titles.has(key)) titles.set(key, t);
    }
    await Promise.all(
      sources.map(async (source, i) => {
        if (source.id === "daosearch" || found[i]?.length !== 0) return;
        for (const title of titles.values()) {
          // 补搜出错只写日志：第一次搜索是成功的，不把这个源标成不可用。
          const hits = await searchOne(source, title, false);
          if (hits === null) return;
          found[i] = hits;
          if (hits.length > 0) return;
        }
      }),
    );
    return c.json({ groups: groupHits(found.map((hits) => hits ?? []), q, author), failures });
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

  // 写入所有者选定的字段与标签，并记下每个用到的刮削源（ADR 0009）。
  // body：refs 是每个刮削源的作品 ID；fields 是每个字段取自哪个源；tags 是逐个选定的标签及其来源。
  // 服务端按作品 ID 重新读取各源（通常命中缓存），只写读到的值，不信任浏览器传来的值；不在该源标签里的标签忽略。
  app.post("/books/:bookId/scrape", async (c) => {
    const deps = c.get("deps");
    const { db } = deps;
    const bookId = c.req.param("bookId");
    const body = (await c.req.json().catch(() => null)) as { refs?: unknown; fields?: unknown; clear?: unknown; lists?: unknown } | null;
    const refs = body?.refs && typeof body.refs === "object" ? (body.refs as Record<string, unknown>) : null;
    const fields = body?.fields && typeof body.fields === "object" ? (body.fields as Record<string, unknown>) : null;
    const clear = body?.clear === undefined ? [] : Array.isArray(body.clear) ? (body.clear as unknown[]) : null;
    const lists = body?.lists === undefined ? {} : body.lists && typeof body.lists === "object" ? (body.lists as Record<string, unknown>) : null;
    const validPick = (p: unknown) =>
      !!p &&
      typeof (p as ListPick).source === "string" &&
      typeof (p as ListPick).id === "string" &&
      (p as ListPick).id.length <= 1000 &&
      ((p as ListPick).source === "book" || Object.hasOwn(refs!, (p as ListPick).source));
    const valid =
      refs &&
      fields &&
      clear &&
      lists &&
      Object.keys(refs).length > 0 &&
      Object.entries(refs).every(([id, ref]) => SOURCE_IDS.includes(id as ScrapeSourceId) && typeof ref === "string" && ref.length <= 200) &&
      Object.entries(fields).every(([f, id]) => FIELDS.includes(f as Field) && typeof id === "string" && Object.hasOwn(refs, id)) &&
      clear.every((f) => CLEARABLE.includes(f as Field) && !Object.hasOwn(fields, f as string)) &&
      Object.entries(lists).every(([name, items]) => LISTS.includes(name as ListName) && Array.isArray(items) && items.length <= 200 && items.every(validPick));
    if (!valid) return c.json({ error: "invalid_body" }, 400);
    const current = await db
      .select({ title: books.title, coverKey: books.coverKey, aliases: books.aliases, facets: books.facets, alsoOn: books.alsoOn })
      .from(books)
      .where(eq(books.id, bookId))
      .get();
    if (!current) return c.json({ error: "not_found" }, 404);
    const sources = await getScrapeSources(deps);
    if (sources.length === 0) return c.json({ error: "scrape_not_configured" }, 409);
    const used = Object.keys(refs).map((id) => sources.find((s) => s.id === id));
    if (used.some((s) => !s)) return c.json({ error: "invalid_source" }, 400);

    const read = new Map<ScrapeSourceId, ScrapedBook>();
    try {
      const got = await Promise.all((used as ScrapeSource[]).map((s) => s.getBook(refs[s.id] as string)));
      (used as ScrapeSource[]).forEach((s, i) => read.set(s.id, got[i]!));
    } catch (error) {
      return scrapeErrorResponse(c, error);
    }
    /** 字段 f 选定的刮削源读到的作品；没选时为 undefined。 */
    const from = (f: Field) => read.get(fields[f] as ScrapeSourceId);
    const value = <T,>(f: Field, get: (b: ScrapedBook) => T) => {
      const b = from(f);
      return b ? { v: get(b), daosearch: fields[f] === "daosearch" } : null;
    };

    const now = new Date();
    // books 的 scrape_* 列与快照只记 DaoSearch（ADR 0009）：书源简介的 DaoSearch 署名、书库的平台筛选都靠它们。
    // 快照不逐项对比，每次从 DaoSearch 刮削都整体替换（#43）。
    const dao = read.get("daosearch");
    const set: Partial<typeof books.$inferInsert> = dao
      ? { scrapeSource: "daosearch", scrapeRef: dao.ref, scrapeUrl: dao.url, scrapedAt: now, updatedAt: now, snapshot: dao.snapshot }
      : { updatedAt: now };
    const text = (f: Field, get: (b: ScrapedBook) => string | null) => value(f, get)?.v?.trim() || null;
    const title = text("title", (b) => b.title);
    if (title) set.title = clip(title, MAX_TITLE_LENGTH);
    const author = text("author", (b) => b.author);
    if (author) set.author = clip(author, MAX_AUTHOR_LENGTH);
    const intro = text("intro", (b) => b.intro);
    if (intro) set.intro = clip(intro, MAX_INTRO_LENGTH);
    const genre = text("genre", (b) => b.genre);
    if (genre) set.genre = clip(genre, MAX_GENRE_LENGTH);
    const subgenre = text("subgenre", (b) => b.subgenre);
    if (subgenre) set.subgenre = clip(subgenre, MAX_GENRE_LENGTH);
    const status = value("status", (b) => b.status)?.v;
    if (status) set.serialStatus = status;
    // 以下是只读字段：所有者不能编辑，选定后按刮削结果整体替换。
    // 结果为空时只有 DaoSearch 会清空（源站删了的旧值）；免密钥源本来就没有这些字段，空值不说明源站删了。
    const readOnly = <T,>(f: Field, get: (b: ScrapedBook) => T | null, write: (v: T | null) => void) => {
      const r = value(f, get);
      const empty = r === null || r.v === null || (Array.isArray(r.v) && r.v.length === 0);
      if (r && (!empty || r.daosearch)) write(empty ? null : r.v);
    };
    readOnly("authorEn", (b) => b.authorEn?.trim() || null, (v) => (set.authorEn = v ? clip(v, MAX_AUTHOR_LENGTH) : null));
    readOnly("wordCount", (b) => b.wordCount, (v) => (set.sourceWordCount = v));
    readOnly("released", (b) => b.released, (v) => (set.released = v));
    readOnly("sourceUpdatedAt", (b) => b.sourceUpdatedAt, (v) => {
      const updatedAt = v ? new Date(v) : null;
      set.sourceUpdatedAt = updatedAt && !Number.isNaN(updatedAt.getTime()) ? updatedAt : null;
    });
    readOnly("mature", (b) => b.mature, (v) => (set.mature = v));
    readOnly("sourceUrl", (b) => b.sourceUrl, (v) => (set.sourceUrl = v));

    // 清空：所有者在预览中清掉的字段（#331）。
    const cleared = new Set(clear as Field[]);
    if (cleared.has("intro")) set.intro = "";
    if (cleared.has("genre")) set.genre = null;
    if (cleared.has("subgenre")) set.subgenre = null;
    if (cleared.has("status")) set.serialStatus = null;
    if (cleared.has("authorEn")) set.authorEn = null;
    if (cleared.has("wordCount")) set.sourceWordCount = null;
    if (cleared.has("released")) set.released = null;
    if (cleared.has("sourceUpdatedAt")) set.sourceUpdatedAt = null;
    if (cleared.has("mature")) set.mature = null;
    if (cleared.has("sourceUrl")) set.sourceUrl = null;

    // 列表：给出的列表整体替换。每项只能取自书上现有的或读到的刮削源，找不到的丢掉，不接受任意文字。
    const currentTags = lists.tags ? await getTags(db, bookId) : [];
    const resolve = <K extends ListName>(name: K, own: ListItem<K>[], get: (b: ScrapedBook) => ListItem<K>[]): ListItem<K>[] => {
      const id = LIST_ID[name] as (item: ListItem<K>) => string;
      const out: ListItem<K>[] = [];
      for (const pick of lists[name] as ListPick[]) {
        const pool = pick.source === "book" ? own : get(read.get(pick.source as ScrapeSourceId)!);
        const found = pool.find((item) => id(item) === pick.id);
        if (found && !out.some((item) => id(item) === pick.id)) out.push(found);
      }
      return out;
    };
    if (lists.aliases) {
      // 别名不含书名：既排除现在的书名，也排除这次写入的书名。
      const titles = new Set([current.title, set.title]);
      set.aliases = mergeAliases([], resolve("aliases", current.aliases, (b) => b.aliases).filter((alias) => !titles.has(alias.trim())));
    }
    if (lists.facets) {
      const facets = resolve("facets", current.facets ?? [], (b) => b.facets).slice(0, MAX_LIST_ITEMS);
      set.facets = facets.length > 0 ? facets : null;
    }
    if (lists.alsoOn) {
      const alsoOn = resolve("alsoOn", current.alsoOn ?? [], (b) => b.alsoOn).slice(0, MAX_LIST_ITEMS);
      set.alsoOn = alsoOn.length > 0 ? alsoOn : null;
    }

    const queries: BatchQuery[] = [];
    let stale: string[] = [];
    const coverUrl = value("cover", (b) => b.coverUrl)?.v;
    if (cleared.has("cover") && current.coverKey) {
      set.coverKey = null;
      set.coverType = null;
      stale = [current.coverKey];
      queries.push(...staleFileEntries(db, stale));
    }
    // 封面下载失败只跳过封面，其余照常写入（#346）：有些图床从边缘建连偶尔超时，不该让整次写入落空。
    let coverFailed = false;
    if (coverUrl) {
      const cover = await downloadCover(deps.fetch ?? fetch, coverUrl);
      if ("failure" in cover) {
        coverFailed = true;
        // 只记主机名：链接的查询参数可能带签名。
        const host = URL.canParse(coverUrl) ? new URL(coverUrl).host : null;
        console.warn(JSON.stringify({ message: "scrape cover download failed", host, reason: cover.failure }));
      } else {
        const key = coverKey(bookId, crypto.randomUUID());
        await deps.storage.put(key, cover.bytes);
        set.coverKey = key;
        set.coverType = cover.type;
        stale = current.coverKey ? [current.coverKey] : [];
        queries.push(...staleFileEntries(db, stale));
      }
    }
    if (lists.tags) {
      const tags = mergeTags([], resolve("tags", currentTags, (b) => b.tags));
      queries.push(db.delete(bookTags).where(eq(bookTags.bookId, bookId)));
      if (tags.length > 0) queries.push(db.insert(bookTags).values(tags.map((tag) => ({ bookId, tag }))));
    }
    for (const [source, scraped] of read) {
      const record = { ref: scraped.ref, url: scraped.url, scrapedAt: now };
      queries.push(
        db
          .insert(bookScrapeSources)
          .values({ bookId, source, ...record })
          .onConflictDoUpdate({ target: [bookScrapeSources.bookId, bookScrapeSources.source], set: record }),
      );
    }
    // 读取刮削源和下载封面要几秒，期间书可能进了回收站或换了封面。
    await guardedBatch(deps, hasCover(bookId, current.coverKey), [db.update(books).set(set).where(eq(books.id, bookId)), ...queries]).catch(async (error: unknown) => {
      // 其他错误可能是提交成功、只是没收到回应，这时新封面已在使用，不能删。
      if (set.coverKey && error instanceof StateChangedError) await deps.storage.delete(set.coverKey);
      throw error;
    });
    await deleteStaleFiles(deps, stale);
    return c.json(coverFailed ? { ok: true, coverFailed: true } : { ok: true });
  });

  return app;
}
