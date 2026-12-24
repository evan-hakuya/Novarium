import { booksQueryKey, request } from "./books";

export interface Stats {
  longestChapter: { bookId: string; bytes: number } | null;
  /** 每天每本书翻开的章数，按所有者的时区，从早到晚。 */
  days: { day: string; bookId: string; chapters: number }[];
  /** 最近 26 周里读的天数最多的书。 */
  mostDays: { bookId: string; days: number } | null;
  finishedThisMonth: number;
}

/** 放在 booksQueryKey 下：书有变化时一起重新读取。 */
export const statsQueryKey = [...booksQueryKey, "stats"] as const;
export const fetchStats = () => request<Stats>(`/api/admin/stats?offset=${-new Date().getTimezoneOffset()}`);
