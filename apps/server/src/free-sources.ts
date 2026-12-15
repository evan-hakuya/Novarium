// 不需要密钥的刮削源：阅评说与推书君（ADR 0009，`docs/agents/scrape-sources.md`）。
// 两者都是网站自用的接口，没有文档与授权：出错时只是这个刮削源暂时不可用。
import { ScrapeError, type CacheStatus, type ScrapeCache, type ScrapeCandidate, type ScrapedBook, type ScrapeSnapshot, type ScrapeSource } from "./scrape";
// 两站与 DaoSearch 用同一个标明 Novarium 的 User-Agent。
import { DAOSEARCH_USER_AGENT as USER_AGENT } from "./daosearch";

export const YPSHUO_BASE = "https://m.ypshuo.com/api/novel";
export const TUISHUJUN_BASE = "https://pre-api.tuishujun.com/api";
export const FREE_SOURCE_TIMEOUT_MS = 8_000;
export const FREE_SEARCH_CACHE_MS = 24 * 60 * 60 * 1000;
export const FREE_BOOK_CACHE_MS = 7 * 24 * 60 * 60 * 1000;

const EMPTY_SNAPSHOT: ScrapeSnapshot = {
  metrics: [],
  scoreScale: null,
  rankings: [],
  ratingCount: null,
  commentCount: null,
  booklistCount: null,
  pace: null,
  availability: null,
  refreshedAt: null,
};

/**
 * 对冲重试的发起时间（毫秒）：前面的请求到这时还没回，就再发一个，谁先回来用谁（#313）。
 * 从 Workers 边缘请求阅评说时，建连接偶尔丢包，按 1、2、4 秒退避重传，单个请求会拖到 8 秒以上。
 */
export const FREE_HEDGE_MS = [1_500, 3_500];

export interface FreeSourceOptions {
  timeoutMs?: number;
  hedgeMs?: number[];
  cache?: ScrapeCache;
  now?: () => number;
}

const ID = /^[1-9]\d{0,11}$/;
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
/** 两站给的图片与源站链接有 http 的；只用 https（对应站点都支持）。解析不了或没有主机名的返回 null。 */
const https = (v: unknown) => {
  const raw = str(v);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol === "http:") url.protocol = "https:";
    return url.protocol === "https:" && url.hostname ? url.href : null;
  } catch {
    return null;
  }
};
const isTimeout = (error: unknown) => error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");

/** 源站名称换成 DaoSearch 的平台代号，认不出的保留原文（显示时原样显示）。 */
const PLATFORM_NAMES: [RegExp, string][] = [
  [/起点/, "qidian"],
  [/番茄/, "fanqie"],
  [/晋江/, "jjwxc"],
  [/飞卢/, "faloo"],
  [/七猫/, "qimao"],
  [/纵横/, "zongheng"],
  [/17K/i, "seventeenk"],
  [/SF|菠萝包/, "sfacg"],
  [/刺猬猫/, "ciweimao"],
];
export function platformCode(name: string | null): string {
  if (!name) return "";
  return PLATFORM_NAMES.find(([re]) => re.test(name))?.[1] ?? name;
}

/** 简介里的 HTML：<br> 换成换行，去掉其他标签，解开常见实体。 */
export function plainText(html: unknown): string | null {
  const text = str(html);
  if (!text) return null;
  const decoded = text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ");
  const plain = decoded
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&");
  return str(plain.split("\n").map((l) => l.trim()).join("\n").replace(/\n{3,}/g, "\n\n"));
}

/**
 * 带缓存的 GET JSON。缓存未过期时不发请求。parse 返回 undefined 表示响应格式不对，返回 null 表示作品不存在；
 * 两种都不写缓存。HTTP 404 当作接口不可用（两站用响应体表示「不存在」）。
 */
function cachedJson(name: string, doFetch: typeof fetch, options: FreeSourceOptions) {
  const { timeoutMs = FREE_SOURCE_TIMEOUT_MS, hedgeMs = FREE_HEDGE_MS, cache, now = Date.now } = options;
  const key = (url: string) => `${name}:${url}`;
  return {
    async get<T>(url: string, maxAgeMs: number, parse: (body: unknown) => T | undefined): Promise<T> {
      const entry = cache ? await cache.get(key(url)) : null;
      if (entry && now() - entry.fetchedAt < maxAgeMs) {
        const hit = parse(entry.data);
        if (hit !== undefined) {
          await cache!.touch(key(url), false);
          return hit;
        }
      }
      let res: Response;
      try {
        res = await hedgedFetch(doFetch, url, { headers: { "user-agent": USER_AGENT, accept: "application/json" } }, timeoutMs, hedgeMs);
      } catch (error) {
        throw new ScrapeError("network", isTimeout(error) ? `${name} timed out after ${timeoutMs} ms` : `${name}: ${String(error)}`);
      }
      if (res.status === 429) throw new ScrapeError("rate_limited", `${name} 429`);
      if (!res.ok) throw new ScrapeError("unavailable", `${name} ${res.status}`);
      let body: unknown;
      try {
        body = await res.json();
      } catch (error) {
        if (isTimeout(error)) throw new ScrapeError("network", `${name} timed out after ${timeoutMs} ms`);
        throw new ScrapeError("unavailable", `${name}: unexpected response`);
      }
      const parsed = parse(body);
      if (parsed === undefined) throw new ScrapeError("unavailable", `${name}: unexpected response`);
      if (parsed !== null) await cache?.put(key(url), null, body);
      return parsed;
    },
    /** 缓存状态，不发请求。url 由无效的 ref 生成时抛错，这里当作没有缓存。 */
    async status(url: () => string, maxAgeMs: number): Promise<CacheStatus> {
      let k: string;
      try {
        k = key(url());
      } catch {
        return "none";
      }
      const entry = cache ? await cache.get(k) : null;
      return !entry ? "none" : now() - entry.fetchedAt < maxAgeMs ? "fresh" : "stale";
    },
  };
}

/**
 * 对冲请求：先发一个，到 hedgeMs 的每个时间点还没有回应就再发一个；第一个回应胜出，其余取消。
 * 总时长不超过 timeoutMs（响应体也在这个时限内读完）。某次请求出错而没有其他在途请求时，立即发下一个；都失败时抛出最后的错误。
 * 还有其他在途请求时，非 2xx 的响应按出错处理，不抢先胜出。
 */
export function hedgedFetch(doFetch: typeof fetch, url: string, init: RequestInit, timeoutMs: number, hedgeMs: number[]): Promise<Response> {
  const total = AbortSignal.timeout(timeoutMs);
  return new Promise<Response>((resolve, reject) => {
    const controllers: AbortController[] = [];
    const timers: ReturnType<typeof setTimeout>[] = [];
    let settled = false;
    let pending = 0;
    let next = 0;
    const finish = (winner: AbortController | null) => {
      settled = true;
      timers.forEach(clearTimeout);
      for (const c of controllers) if (c !== winner) c.abort();
    };
    total.addEventListener(
      "abort",
      () => {
        if (settled) return;
        finish(null);
        reject(total.reason);
      },
      { once: true },
    );
    const fail = (error: unknown) => {
      pending--;
      if (settled || pending > 0) return;
      if (next < hedgeMs.length && !total.aborted) {
        clearTimeout(timers[next]!);
        next++;
        start();
        return;
      }
      finish(null);
      reject(error);
    };
    const start = () => {
      if (settled || total.aborted) return;
      const c = new AbortController();
      controllers.push(c);
      pending++;
      // 包一层 Promise：doFetch 同步抛错也走 fail。
      Promise.resolve()
        .then(() => doFetch(url, { ...init, signal: AbortSignal.any([total, c.signal]) }))
        .then(
          (res) => {
            if (settled) return;
            if (!res.ok && pending > 1) {
              void res.body?.cancel();
              fail(new Error(`HTTP ${res.status}`));
              return;
            }
            finish(c);
            resolve(res);
          },
          fail,
        );
    };
    hedgeMs.forEach((ms, i) =>
      timers.push(
        setTimeout(() => {
          if (next > i) return;
          next = i + 1;
          start();
        }, ms),
      ),
    );
    start();
  });
}

function book(candidate: ScrapeCandidate, rest: Partial<ScrapedBook>): ScrapedBook {
  return {
    ...candidate,
    intro: null,
    tags: [],
    wordCount: null,
    status: null,
    released: null,
    genre: null,
    subgenre: null,
    aliases: [],
    authorEn: null,
    sourceUpdatedAt: null,
    facets: [],
    mature: null,
    sourceUrl: null,
    alsoOn: [],
    snapshot: EMPTY_SNAPSHOT,
    ...rest,
  };
}

const splitTags = (...values: unknown[]) => [
  ...new Set(values.flatMap((v) => (Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,，]/) : [])).map(str).filter((t): t is string => !!t)),
];

function parseRef(ref: string): string {
  if (!ID.test(ref)) throw new ScrapeError("not_found", "invalid ref");
  return ref;
}

// ---- 阅评说 ----

interface YpshuoNovel {
  id: number;
  novel_name?: string;
  author_name?: string;
  novel_img?: string;
  synopsis?: string;
  tags?: string | null;
  impression?: string | null;
  word_number?: number;
  /** 0 连载，1 完结。 */
  update_status?: number;
  /** JSON 字符串：[{ bookId, siteName, bookPage }]。 */
  source?: string;
  novel_category?: { cate_name?: string } | null;
}

/** 外部 ID 必须是正的安全整数，避免生成 NaN、小数之类的 ref。 */
const positiveId = (id: unknown) => Number.isSafeInteger(id) && (id as number) > 0;
const isNovel = (v: unknown): v is YpshuoNovel => !!v && typeof v === "object" && positiveId((v as YpshuoNovel).id);

function ypshuoSites(novel: YpshuoNovel): { siteName: string | null; bookPage: string | null }[] {
  try {
    const list: unknown = JSON.parse(novel.source ?? "[]");
    return Array.isArray(list) ? list.map((s) => ({ siteName: str(s?.siteName), bookPage: https(s?.bookPage) })) : [];
  } catch {
    return [];
  }
}

function ypshuoCandidate(n: YpshuoNovel): ScrapeCandidate {
  return {
    ref: String(n.id),
    url: `https://www.ypshuo.com/novel/${n.id}.html`,
    title: str(n.novel_name),
    author: str(n.author_name),
    coverUrl: https(n.novel_img),
    platform: platformCode(ypshuoSites(n)[0]?.siteName ?? null),
  };
}

export function createYpshuoSource(doFetch: typeof fetch = fetch, options: FreeSourceOptions = {}): ScrapeSource {
  const http = cachedJson("ypshuo", doFetch, options);
  const searchUrl = (q: string) => `${YPSHUO_BASE}/search?${new URLSearchParams({ keyword: q, searchType: "1", page: "1" })}`;
  const bookUrl = (ref: string) => `${YPSHUO_BASE}/getInfo?${new URLSearchParams({ novelId: parseRef(ref) })}`;
  const parseSearch = (body: unknown) => {
    const data = (body as { code?: string; data?: { data?: unknown } } | null)?.data?.data;
    return (body as { code?: string })?.code === "00" && Array.isArray(data) ? data.filter(isNovel) : undefined;
  };
  return {
    id: "ypshuo",
    async search(q) {
      return (await http.get(searchUrl(q), FREE_SEARCH_CACHE_MS, parseSearch)).map(ypshuoCandidate);
    },
    async getBook(ref) {
      const n = await http.get(bookUrl(ref), FREE_BOOK_CACHE_MS, (body) => {
        const b = body as { code?: string; data?: unknown } | null;
        // 不存在的书返回 code "00"、data null。
        return b?.code === "00" ? (isNovel(b.data) ? b.data : null) : undefined;
      });
      if (!n) throw new ScrapeError("not_found", "ypshuo: no such novel");
      const sites = ypshuoSites(n);
      return book(ypshuoCandidate(n), {
        intro: plainText(n.synopsis),
        tags: splitTags(n.tags, n.impression),
        wordCount: num(n.word_number),
        status: n.update_status === 1 ? "completed" : n.update_status === 0 ? "ongoing" : null,
        genre: str(n.novel_category?.cate_name),
        sourceUrl: sites[0]?.bookPage ?? null,
      });
    },
    searchStatus: (q) => http.status(() => searchUrl(q), FREE_SEARCH_CACHE_MS),
    bookStatus: (ref) => http.status(() => bookUrl(ref), FREE_BOOK_CACHE_MS),
  };
}

// ---- 推书君 ----

interface TsjBook {
  book_id: number;
  title?: string;
  author_nickname?: string;
  cover?: string;
  info?: string;
  word_number?: number;
  /** 「连载」或「完结」。 */
  process_name?: string;
  tag?: string[];
  second_type_name?: string;
  third_type_name?: string;
  source_name?: string;
  source_url?: string;
}

const isTsj = (v: unknown): v is TsjBook => !!v && typeof v === "object" && positiveId((v as TsjBook).book_id);

function tsjCandidate(b: TsjBook): ScrapeCandidate {
  return {
    ref: String(b.book_id),
    // 推书君网站已暂停（2026-12-15），没有可打开的书页；链接指向源站。
    url: https(b.source_url) ?? "",
    title: str(b.title),
    author: str(b.author_nickname),
    coverUrl: https(b.cover),
    platform: platformCode(str(b.source_name)),
  };
}

export function createTuishujunSource(doFetch: typeof fetch = fetch, options: FreeSourceOptions = {}): ScrapeSource {
  const http = cachedJson("tuishujun", doFetch, options);
  const searchUrl = (q: string) => `${TUISHUJUN_BASE}/searchBook?${new URLSearchParams({ search_value: q, page: "1", pageSize: "20" })}`;
  const bookUrl = (ref: string) => `${TUISHUJUN_BASE}/getBookDetail?${new URLSearchParams({ book_id: parseRef(ref) })}`;
  return {
    id: "tuishujun",
    async search(q) {
      const found = await http.get(searchUrl(q), FREE_SEARCH_CACHE_MS, (body) => {
        const data = (body as { code?: number; data?: { data?: unknown } } | null)?.data?.data;
        return (body as { code?: number })?.code === 200 && Array.isArray(data) ? data.filter(isTsj) : undefined;
      });
      return found.map(tsjCandidate);
    },
    async getBook(ref) {
      const b = await http.get(bookUrl(ref), FREE_BOOK_CACHE_MS, (body) => {
        const r = body as { code?: number; data?: unknown } | null;
        // 不存在的书返回 HTTP 200、code 400「小说不存在」。
        return r?.code === 200 ? (isTsj(r.data) ? r.data : undefined) : r?.code === 400 ? null : undefined;
      });
      if (!b) throw new ScrapeError("not_found", "tuishujun: no such book");
      return book(tsjCandidate(b), {
        intro: plainText(b.info),
        tags: splitTags(b.tag),
        wordCount: num(b.word_number),
        status: b.process_name === "完结" ? "completed" : b.process_name === "连载" ? "ongoing" : null,
        genre: str(b.second_type_name),
        subgenre: str(b.third_type_name),
        sourceUrl: https(b.source_url),
      });
    },
    searchStatus: (q) => http.status(() => searchUrl(q), FREE_SEARCH_CACHE_MS),
    bookStatus: (ref) => http.status(() => bookUrl(ref), FREE_BOOK_CACHE_MS),
  };
}
