import { ApiError, describeError, request, type Released, type ScrapeSnapshot } from "./books";

export type ScrapeSourceId = "daosearch" | "ypshuo" | "tuishujun";

/** 刮削源的显示名（ADR 0006、0009）。 */
export const sourceNames: Record<ScrapeSourceId, string> = { daosearch: "DaoSearch", ypshuo: "阅评说", tuishujun: "推书君" };

/** 刮削的状态。configured：已填写 DaoSearch 密钥；keyHint：密钥的前后几位；sources：全部刮削源，按优先级排列，available 为 false 表示还不能启用。 */
export interface ScrapeStatus {
  configured: boolean;
  source: "daosearch";
  keyHint: string | null;
  sources: { id: ScrapeSourceId; enabled: boolean; available: boolean }[];
}

/** 刮削源当天的用量。 */
export interface ScrapeQuota {
  remaining: number | null;
  limit: number | null;
  resetsAt: string | null;
}

export const scrapeStatusQueryKey = ["settings", "scrape"] as const;

export const fetchScrapeStatus = () => request<ScrapeStatus>("/api/admin/settings/scrape");

export const saveScrapeKey = (key: string) =>
  request<ScrapeStatus>("/api/admin/settings/scrape", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key }),
  });

export const saveScrapeSources = (sources: { id: ScrapeSourceId; enabled: boolean }[]) =>
  request<ScrapeStatus>("/api/admin/settings/scrape/sources", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sources: sources.map(({ id, enabled }) => ({ id, enabled })) }),
  });

export const clearScrapeKey = () => request<ScrapeStatus>("/api/admin/settings/scrape", { method: "DELETE" });

export const checkScrape = () =>
  request<{ ok: true; quota: ScrapeQuota }>("/api/admin/settings/scrape/check", { method: "POST" }).then((r) => r.quota);

/** 已启用且可用的刮削源，按优先级排列。为空时不显示刮削入口。 */
export const activeSources = (status: ScrapeStatus | undefined) => status?.sources.filter((s) => s.enabled && s.available).map((s) => s.id) ?? [];

/** 搜索得到的候选作品。 */
export interface ScrapeCandidate {
  source: ScrapeSourceId;
  ref: string;
  url: string;
  title: string | null;
  author: string | null;
  coverUrl: string | null;
  platform: string;
  /** 搜索结果中带有：这个候选的详情在服务端缓存中的状态。 */
  cached?: CacheStatus;
}

/** 一次请求在服务端缓存中的状态：fresh 不消耗点数；stale 内容没变时不消耗点数；none 消耗点数。 */
export type CacheStatus = "fresh" | "stale" | "none";

/** 一次请求的点数提示，例如「消耗 5 点」。 */
export function costText(status: CacheStatus, points: number): string {
  if (status === "fresh") return "已缓存，不消耗点数";
  if (status === "stale") return "已缓存，内容没变时不消耗点数";
  return `消耗 ${points} 点`;
}

/** 点击候选后读取到的作品详情。 */
export interface ScrapedBook extends ScrapeCandidate {
  intro: string | null;
  tags: string[];
  wordCount: number | null;
  status: "ongoing" | "completed" | null;
  released: Released | null;
  genre: string | null;
  subgenre: string | null;
  aliases: string[];
  authorEn: string | null;
  sourceUpdatedAt: string | null;
  facets: Facet[];
  mature: boolean | null;
  sourceUrl: string | null;
  alsoOn: { platform: string; url: string }[];
  /** 刮削时自动整体替换，不逐项对比。 */
  snapshot: ScrapeSnapshot;
}

export type ScrapeField =
  | "title"
  | "author"
  | "intro"
  | "tags"
  | "cover"
  | "genre"
  | "subgenre"
  | "status"
  | "aliases"
  | "authorEn"
  | "wordCount"
  | "released"
  | "sourceUpdatedAt"
  | "facets"
  | "mature"
  | "sourceUrl"
  | "alsoOn";

/** 搜索与详情在浏览器内缓存到页面关闭。服务端另有 6 小时的缓存，重复请求不消耗点数。 */
export const SCRAPE_STALE_MS = Infinity;

export const scrapeSearchQueryKey = (q: string, author: string) => ["scrape", "search", q, author] as const;
export const scrapeBookQueryKey = (source: ScrapeSourceId, ref: string) => ["scrape", "book", source, ref] as const;

/**
 * 同时搜索所有启用的刮削源（ADR 0009）。groups：书名与作者都相同的候选合为一组，组内按刮削源优先级；
 * failures：失败的刮削源。author 用于把作者一致的候选排在前面。
 */
export const searchScrape = (q: string, author: string) =>
  request<{ groups: ScrapeCandidate[][]; failures: { source: ScrapeSourceId; kind: string }[] }>(
    `/api/admin/scrape/search?${new URLSearchParams({ q, author })}`,
  );

/** 搜索前查这次搜索是否消耗点数。只查服务端缓存，不请求刮削源。没有启用 DaoSearch 时为 null（不消耗点数）。 */
export const fetchSearchStatus = (q: string) =>
  request<{ status: CacheStatus | null }>(`/api/admin/scrape/search/status?${new URLSearchParams({ q })}`).then((r) => r.status);

export const fetchScrapedBook = (source: ScrapeSourceId, ref: string) =>
  request<{ book: ScrapedBook }>(`/api/admin/scrape/books?${new URLSearchParams({ source, ref })}`).then((r) => r.book);

/**
 * 对比窗口的预览中和书上不同的部分（ADR 0009，#331）。refs：用到的每个刮削源的作品 ID；fields：单值字段取自哪个源；
 * clear：清空的单值字段；lists：给出的列表整体替换，每项取自书上现有的（"book"）或某个源。服务端按作品 ID 重新读取各源，只写读到的值。
 */
export interface ScrapeSelection {
  refs: Partial<Record<ScrapeSourceId, string>>;
  fields: Partial<Record<Exclude<ScrapeField, "tags" | "aliases" | "facets" | "alsoOn">, ScrapeSourceId>>;
  clear: Exclude<ScrapeField, "tags" | "aliases" | "facets" | "alsoOn">[];
  lists: Partial<Record<"tags" | "aliases" | "facets" | "alsoOn", { source: ScrapeSourceId | "book"; id: string }[]>>;
}

/** 写入刮削结果。coverFailed：封面没下载下来，其余已写入，原封面保留（#346）。 */
export const applyScrape = (bookId: string, selection: ScrapeSelection) =>
  request<{ ok: true; coverFailed?: true }>(`/api/admin/books/${bookId}/scrape`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(selection),
  });

const platformNames: Record<string, string> = {
  qidian: "起点",
  fanqie: "番茄",
  jjwxc: "晋江",
  faloo: "飞卢",
  qimao: "七猫",
  zongheng: "纵横",
  seventeenk: "17K",
  sfacg: "SF 轻小说",
  ciweimao: "刺猬猫",
  shuqi: "书旗",
  changpei: "长佩",
};

export const platformName = (platform: string) => platformNames[platform] ?? platform;

export { formatWordCount } from "@novarium/core";

export const statusText = { ongoing: "连载", completed: "完结" } as const;

/** 首发日期，例如「2017（估算）」。 */
export function formatReleased(released: Released | null): string | null {
  if (!released) return null;
  return released.estimated ? `${released.date}（估算）` : released.date;
}

export const formatDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("zh-CN") : null);

/** 平台标记。label 与 value 是 DaoSearch 的官方中文，2026-12-24 之前保存的是英文；raw 是原值（#99 起保存，如 male、true、女主）。 */
export interface Facet {
  key: string;
  label: string;
  value: string;
  raw?: string;
}

// 下面三张对照表用于还是英文的标记，叫法与 DaoSearch 的官方中文一致。

/** 是或否的标记：只显示名称，例如「签约」。 */
const flagNames: Record<string, string> = {
  signed: "签约",
  vip: "VIP",
  paid_vip: "VIP付费",
  editors_pick: "精品",
  exclusive: "独家",
  first_on_source: "首发",
  licensed: "授权作品",
  branching_story: "多分支",
};

/** 只显示值的标记，例如「男频」。 */
const valueOnly: Record<string, Record<string, string>> = {
  audience: { male: "男频", Male: "男频", female: "女频", Female: "女频" },
  access: { paid: "VIP付费", "Paid (VIP)": "VIP付费", free: "免费", Free: "免费" },
  first_on_source: { "First on Ciweimao": "刺猬猫首发", "First on Qimao": "七猫首发", "First on 17K": "17K首发" },
};

/** 显示名称和值的标记，例如「作家等级 白金」。值的中文只收实测见过的，没见过的显示源站文字。 */
const named: Record<string, { name: string; values?: Record<string, string> }> = {
  author_tier: { name: "作家等级", values: { Platinum: "白金", "Great God": "大神" } },
  pov: { name: "视角", values: { "Female Lead": "女主", "Male Lead": "男主" } },
  theme: { name: "主题", values: { Love: "爱情" } },
  age: { name: "年龄" },
  licensed_from: { name: "版权方", values: { "Chinese Online": "中文在线", Zongheng: "纵横中文网" } },
  fan_title: { name: "粉丝称号" },
  first_published: { name: "首发" },
};

const hasHan = (s: string) => /\p{Script=Han}/u.test(s);

/**
 * 平台标记的中文显示：name 为空时只显示 value。DaoSearch 书页的标签区也是这样显示的。
 * 是或否的标记为否时返回 null，不显示（实测中没有出现过否定值）。
 */
export function facetText(facet: Facet): { name: string | null; value: string } | null {
  const flag = flagNames[facet.key];
  if (flag && facet.raw === "false") return null;
  if (hasHan(facet.label) && hasHan(facet.value) && (facet.key in valueOnly || facet.label === facet.value)) return { name: null, value: facet.value };
  const only = valueOnly[facet.key];
  const value = only?.[facet.raw ?? ""] ?? only?.[facet.value];
  if (value) return { name: null, value };
  if (flag && (facet.raw === "true" || facet.value === facet.label)) return { name: null, value: flag };
  const n = named[facet.key];
  if (facet.key === "first_published" && facet.raw && /^\d{4}-\d{2}$/.test(facet.raw)) {
    return { name: n!.name, value: `${facet.raw.slice(0, 4)}年${Number(facet.raw.slice(5))}月` };
  }
  const v = hasHan(facet.value)
    ? facet.value
    : (n?.values?.[facet.raw ?? ""] ?? n?.values?.[facet.value] ?? (facet.raw && hasHan(facet.raw) ? facet.raw : facet.value));
  return { name: hasHan(facet.label) ? facet.label : (n?.name ?? flag ?? facet.label), value: v };
}

/** 平台标记的文字，例如「男频」「作家等级 白金」；不显示的标记为 null。 */
export const formatFacet = (facet: Facet) => {
  const text = facetText(facet);
  return text && (text.name ? `${text.name} ${text.value}` : text.value);
};

const kindText: Record<string, string> = {
  invalid_key: "密钥无效或已撤销，请在 DaoSearch 账号页检查",
  rate_limited: "请求过于频繁",
  quota: "今日点数已用完",
  not_found: "没有找到这本书",
  unavailable: "刮削源暂时不可用",
  network: "无法连接刮削源",
};

/** 刮削错误类型的文字。 */
export const scrapeKindText = (kind: string) => kindText[kind] ?? kindText.unavailable;

/** 刮削请求失败的原因，例如「请求过于频繁，30 秒后重试」。其他错误（如登录失效）按通用文字显示。 */
export function scrapeFailureReason(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "scrape_not_configured") return "没有启用的刮削源";
    if (error.code === "scrape_unavailable") {
      const text = kindText[error.kind ?? ""] ?? kindText.unavailable;
      const wait = error.retryAfterSeconds;
      return wait ? `${text}，${formatWait(wait)}后重试` : text;
    }
  }
  return describeError(error);
}

/** 作品 ID 中的平台，例如 qidian/1000000001 → qidian。 */
export const refPlatform = (ref: string) => ref.split("/")[0] ?? "";

/** 是否为「刮削源上没有这部作品」。 */
export const isScrapeNotFound = (error: unknown) =>
  error instanceof ApiError && error.code === "scrape_unavailable" && error.kind === "not_found";

export function formatWait(seconds: number): string {
  if (seconds < 60) return `${seconds} 秒`;
  if (seconds < 3600) return `${Math.ceil(seconds / 60)} 分钟`;
  return `${Math.ceil(seconds / 3600)} 小时`;
}
