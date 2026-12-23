import type { BookSummary } from "@/api/books";
import { facetText, platformName, refPlatform, statusText } from "@/api/scrape";

/** 书库列表的排序方式。 */
export type LibrarySort = "updated" | "read" | "title" | "health";

export const LIBRARY_SORTS: { value: LibrarySort; label: string }[] = [
  { value: "updated", label: "最近更新" },
  { value: "read", label: "最近阅读" },
  { value: "title", label: "书名" },
  { value: "health", label: "整理健康度" },
];

/**
 * 一本书的整理健康度文字。一半以上的章节没有正文多半是分章失败，乱序会挡住导入：这两种是警告；
 * 缺号、重复编号、序号笔误与少量空章节只供参考。health 为 null 时两组都为空。
 */
export function healthTexts(book: Pick<BookSummary, "chapterCount" | "health">): { warnings: string[]; notes: string[] } {
  if (!book.health) return { warnings: [], notes: [] };
  const { anomalies, emptyChapters } = book.health;
  const splitFailed = book.chapterCount > 0 && emptyChapters * 2 >= book.chapterCount;
  const pick = (items: (string | false | 0 | undefined)[]) => items.filter((t): t is string => !!t);
  return {
    warnings: pick([
      splitFailed && `分章可能失败：${book.chapterCount} 章中 ${emptyChapters} 章没有正文`,
      anomalies.outOfOrder && `${anomalies.outOfOrder} 处乱序`,
    ]),
    notes: pick([
      anomalies.missing && `${anomalies.missing} 处缺号`,
      anomalies.duplicate && `${anomalies.duplicate} 处重复编号`,
      anomalies.numberTypo && `${anomalies.numberTypo} 处序号笔误`,
      !splitFailed && emptyChapters > 0 && `${emptyChapters} 个空章节`,
    ]),
  };
}

/** 按书名、作者、别名筛选，不区分大小写；空白的关键词不筛选。 */
export function filterBooks<T extends Pick<BookSummary, "title" | "author" | "aliases">>(books: readonly T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...books];
  return books.filter((b) => [b.title, b.author, ...b.aliases].some((s) => s.toLowerCase().includes(q)));
}

/** 健康度排序的级别：有警告的在前，有供参考的其次，整理正常与没有健康度的在后。 */
const healthRank = (book: Pick<BookSummary, "chapterCount" | "health">) => {
  const { warnings, notes } = healthTexts(book);
  return warnings.length > 0 ? 0 : notes.length > 0 ? 1 : 2;
};

/** 这本书是否存在警告或供参考的整理异常。 */
export const hasHealthIssues = (book: Pick<BookSummary, "chapterCount" | "health">): boolean => healthRank(book) < 2;

const byUpdated = (a: Pick<BookSummary, "updatedAt">, b: Pick<BookSummary, "updatedAt">) => b.updatedAt.localeCompare(a.updatedAt);

/** 排序；同级的按最近更新排在前。没有阅读时间的书在「最近阅读」里排最后。 */
export function sortBooks<T extends Pick<BookSummary, "title" | "updatedAt" | "chapterCount" | "health" | "reading">>(books: readonly T[], sort: LibrarySort): T[] {
  const list = [...books];
  if (sort === "read") return list.sort((a, b) => (b.reading?.readAt ?? "").localeCompare(a.reading?.readAt ?? "") || byUpdated(a, b));
  if (sort === "title") return list.sort((a, b) => a.title.localeCompare(b.title, "zh-CN") || byUpdated(a, b));
  if (sort === "health") return list.sort((a, b) => healthRank(a) - healthRank(b) || byUpdated(a, b));
  return list.sort(byUpdated);
}

/** 阅读状态（GLOSSARY「阅读状态」）。 */
export const readingText = (reading: BookSummary["reading"]) => (!reading ? "未读" : reading.status === "finished" ? "读完" : "在读");

/** 首发年份的筛选值，如「2021 年」。 */
export const yearValue = (year: number | string) => `${year} 年`;

/** 书库筛选面板的分组：阅读状态、整理异常，以及刮削的字段、作者与标签。 */
export const FILTER_GROUPS = [
  { key: "reading", label: "阅读" },
  { key: "health", label: "整理" },
  { key: "genre", label: "分类" },
  { key: "status", label: "连载状态" },
  { key: "platform", label: "平台" },
  { key: "audience", label: "读者" },
  { key: "year", label: "首发年份" },
  { key: "author", label: "作者" },
  { key: "tag", label: "标签" },
] as const;

export type FilterGroup = (typeof FILTER_GROUPS)[number]["key"];
/** 这些组的值按固定顺序列出；首发年份从新到旧，其余组按书数排。 */
const FIXED_ORDER: Partial<Record<FilterGroup, readonly string[]>> = { reading: ["未读", "在读", "读完"], health: ["有异常", "正常"], status: ["连载", "完结"] };
/** 每组选中的值；没有的组或空数组表示这一组不筛选。 */
export type LibraryFilters = Partial<Record<FilterGroup, string[]>>;

type FilterFields = Pick<BookSummary, "reading" | "chapterCount" | "health" | "genre" | "subgenre" | "serialStatus" | "scrapeRef" | "facets" | "released" | "author" | "tags">;

/** 一本书在每组里的取值（显示用的文字）。整理按 hasHealthIssues 取「有异常」或「正常」；分类同时含子分类；读者取平台标记 audience（男频、女频）。 */
export function filterValues(book: FilterFields): Record<FilterGroup, string[]> {
  const present = (items: (string | null | undefined)[]) => items.filter((v): v is string => !!v);
  return {
    reading: [readingText(book.reading)],
    health: [hasHealthIssues(book) ? "有异常" : "正常"],
    genre: present([book.genre, book.subgenre]),
    status: present([book.serialStatus && statusText[book.serialStatus]]),
    platform: present([book.scrapeRef && platformName(refPlatform(book.scrapeRef))]),
    audience: present((book.facets ?? []).filter((f) => f.key === "audience").map((f) => facetText(f)?.value)),
    year: present([book.released?.date.match(/^\d{4}/)?.[0]]).map(yearValue),
    author: present([book.author]),
    tag: book.tags,
  };
}

/** 同一组内选中多个时满足任一即可，不同组之间都要满足。 */
export function matchesFilters(book: FilterFields, filters: LibraryFilters): boolean {
  const values = filterValues(book);
  return FILTER_GROUPS.every(({ key }) => !filters[key]?.length || filters[key].some((v) => values[key].includes(v)));
}

/** 每组可选的值与带这个值的书数，顺序见 FIXED_ORDER；没有值的组不列出。只有一本书的作者不列出，用搜索框找。 */
export function filterOptions(books: readonly FilterFields[]) {
  const counts = Object.fromEntries(FILTER_GROUPS.map(({ key }) => [key, new Map<string, number>()])) as Record<FilterGroup, Map<string, number>>;
  for (const book of books) {
    const values = filterValues(book);
    for (const { key } of FILTER_GROUPS) for (const v of new Set(values[key])) counts[key].set(v, (counts[key].get(v) ?? 0) + 1);
  }
  return FILTER_GROUPS.map(({ key, label }) => ({
    key,
    label,
    values: [...counts[key]]
      .map(([value, count]) => ({ value, count }))
      .filter((v) => key !== "author" || v.count > 1)
      .sort((a, b) => {
        if (key === "year") return b.value.localeCompare(a.value);
        const order = FIXED_ORDER[key];
        return order ? order.indexOf(a.value) - order.indexOf(b.value) : b.count - a.count || a.value.localeCompare(b.value, "zh-CN");
      }),
  })).filter((g) => g.values.length > 0);
}

/** 每组里还选得出书的值：只按其他组的筛选算，所以本组多选不会让同组的值变暗。 */
export function reachableValues(books: readonly FilterFields[], filters: LibraryFilters): Record<FilterGroup, Set<string>> {
  const reachable = Object.fromEntries(FILTER_GROUPS.map(({ key }) => [key, new Set<string>()])) as Record<FilterGroup, Set<string>>;
  for (const book of books) {
    const values = filterValues(book);
    for (const { key } of FILTER_GROUPS) {
      if (matchesFilters(book, { ...filters, [key]: [] })) for (const v of values[key]) reachable[key].add(v);
    }
  }
  return reachable;
}

/** 标签组收起时列出的值：前 limit 个，加上排在后面但已选的。 */
export function visibleTags<T extends { value: string }>(values: readonly T[], selected: readonly string[] = [], limit = 12): T[] {
  return values.filter(({ value }, i) => i < limit || selected.includes(value));
}

/** 从 sessionStorage 读回的筛选；坏 JSON 当作没有筛选。 */
export function parseFilters(raw: string | null): LibraryFilters {
  try {
    return pickFilters(JSON.parse(raw ?? "{}"));
  } catch {
    return {};
  }
}

/** 从 sessionStorage 或网址来的筛选：只留已知分组里的字符串，其余丢掉。 */
export function pickFilters(v: unknown): LibraryFilters {
  if (!v || typeof v !== "object") return {};
  const record = v as Record<string, unknown>;
  return Object.fromEntries(
    FILTER_GROUPS.flatMap(({ key }) => {
      const list = record[key];
      return Array.isArray(list) ? [[key, list.filter((s): s is string => typeof s === "string")]] : [];
    }),
  );
}
