import type { BookSummary } from "@/api/books";

/** 书库列表的排序方式。 */
export type LibrarySort = "updated" | "title" | "health";

export const LIBRARY_SORTS: { value: LibrarySort; label: string }[] = [
  { value: "updated", label: "最近更新" },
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

/** 排序；同级的按最近更新排在前。 */
export function sortBooks<T extends Pick<BookSummary, "title" | "updatedAt" | "chapterCount" | "health">>(books: readonly T[], sort: LibrarySort): T[] {
  const list = [...books];
  if (sort === "title") return list.sort((a, b) => a.title.localeCompare(b.title, "zh-CN") || byUpdated(a, b));
  if (sort === "health") return list.sort((a, b) => healthRank(a) - healthRank(b) || byUpdated(a, b));
  return list.sort(byUpdated);
}
