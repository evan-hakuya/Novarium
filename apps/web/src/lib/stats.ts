import type { BookSummary } from "@/api/books";
import type { Stats } from "@/api/stats";

const DAY_MS = 24 * 60 * 60 * 1000;
const HEAT_DAYS = 26 * 7;
/** 首发年份最多列这么多年，更早的合成一栏。 */
const MAX_YEARS = 15;

/** 字数按 UTF-8 字节数估算：汉字与中文标点各占 3 个字节。 */
const chars = (bytes: number) => bytes / 3;

/** 「5,850 万字」「3.3 万字」「820 字」：不到一万时写整数，一百万以上精确到十万。 */
export function aboutChars(bytes: number): string {
  const n = chars(bytes);
  if (n < 10_000) return `${Math.round(n).toLocaleString("zh-CN")} 字`;
  const wan = n / 10_000;
  return `${(wan >= 100 ? Math.round(wan / 10) * 10 : Math.round(wan * 10) / 10).toLocaleString("zh-CN")} 万字`;
}

/** 每分钟 500 字、每天 2 小时，读完要多久。 */
export function readingTime(bytes: number): string {
  const days = Math.max(1, Math.round(chars(bytes) / 500 / 120));
  if (days < 60) return `${days} 天`;
  const months = Math.round(days / 30.4);
  const [y, m] = [Math.floor(months / 12), months % 12];
  return [y && `${y} 年`, m && `${m} 个月`].filter(Boolean).join(" ");
}

/** 某一刻在本地是哪天，YYYY-MM-DD。 */
export const localDay = (now: Date) => new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * DAY_MS).toISOString().slice(0, 10);

/** 图随记录变长：一周内画 7 天的柱，8 周内画 28 天的柱，再长画格子。 */
const WEEK = 7;
const BARS_UP_TO_DAYS = 8 * 7;
const BAR_DAYS = 28;

/**
 * 阅读记录：一句话结论、最近 26 周的天数与章数、最近读的书，以及要画的图（#430）。没有记录时返回 null。
 * 只读过一天，或停读超过一周时不画图：大半是空的，看不出什么。
 */
export function readingStats(all: Stats["days"], today: string) {
  // 设备的日期比服务器慢时，会有「明天」的记录：先不算。
  const days = all.filter((d) => d.day <= today);
  const last = days.at(-1);
  if (!last) return null;
  const counts = new Map<string, number>();
  for (const d of days) counts.set(d.day, (counts.get(d.day) ?? 0) + d.chapters);
  // 今天还没读时，连续天数算到昨天。
  let streak = 0;
  for (let day = counts.has(today) ? today : addDays(today, -1); counts.has(day); day = addDays(day, -1)) streak++;
  const ago = Math.round((Date.parse(today) - Date.parse(last.day)) / DAY_MS);
  const headline = streak > 1 ? `你已经连续读了 ${streak} 天。` : ago <= 0 ? `今天翻开了 ${counts.get(last.day)} 章。` : ago === 1 ? "昨天读过书。" : `上次读书是 ${ago} 天前。`;

  const recent = days.filter((d) => d.day > addDays(today, -HEAT_DAYS));
  const books = new Map<string, { bookId: string; chapters: number; last: string }>();
  for (const { day, bookId, chapters } of recent) books.set(bookId, { bookId, chapters: (books.get(bookId)?.chapters ?? 0) + chapters, last: day });
  const activeDays = new Set(recent.map((d) => d.day)).size;
  const paused = ago > WEEK;
  const lastDays = (n: number) => Array.from({ length: n }, (_, i) => addDays(today, i - n + 1)).map((day) => ({ day, chapters: counts.get(day) ?? 0 }));
  const span = recent[0] ? Math.round((Date.parse(today) - Date.parse(recent[0].day)) / DAY_MS) + 1 : 0;
  const chart =
    activeDays < 2 || paused
      ? null
      : span <= BARS_UP_TO_DAYS
        ? { kind: "bars" as const, days: lastDays(span <= WEEK ? WEEK : BAR_DAYS) }
        : { kind: "grid" as const, days: lastDays(Math.ceil(span / 7) * 7) };
  return {
    headline,
    activeDays,
    chapters: recent.reduce((n, d) => n + d.chapters, 0),
    paused,
    chart,
    /** 最近读的在前；同一天读的，章数多的在前。 */
    books: [...books.values()].sort((a, b) => b.last.localeCompare(a.last) || b.chapters - a.chapters),
  };
}

/** 「今天」「昨天」「12 月 3 日」。 */
export const dayName = (day: string, today: string) =>
  day === today ? "今天" : day === addDays(today, -1) ? "昨天" : `${Number(day.slice(5, 7))} 月 ${Number(day.slice(8))} 日`;

/** 「在读 2 本，读完 1 本，还有 19 本没翻开。」 */
export function readingStatusLine(books: readonly Pick<BookSummary, "reading">[]): string {
  const count = (status: "reading" | "finished") => books.filter((b) => b.reading?.status === status).length;
  const [reading, finished] = [count("reading"), count("finished")];
  const unread = books.length - reading - finished;
  if (unread === books.length) return `${books.length} 本书都还没翻开。`;
  return `${[reading && `在读 ${reading} 本`, finished && `读完 ${finished} 本`, unread && `还有 ${unread} 本没翻开`].filter(Boolean).join("，")}。`;
}

/** 首发年份：每年几本，与一句话结论。没有首发日期时返回 null。 */
export function releaseYears<T extends Pick<BookSummary, "released">>(books: readonly T[]) {
  const dated = books.flatMap((book) => (/^\d{4}/.test(book.released?.date ?? "") ? [{ book, ...book.released! }] : [])).sort((a, b) => a.date.localeCompare(b.date));
  const oldest = dated[0];
  if (!oldest) return null;
  const counts = new Map<number, number>();
  for (const r of dated) counts.set(Number(r.date.slice(0, 4)), (counts.get(Number(r.date.slice(0, 4))) ?? 0) + 1);
  const years = [...counts.keys()];
  const [first, last] = [Math.min(...years), Math.max(...years)];
  // 按全部年份比，不只看列出来的。
  const max = Math.max(...counts.values());
  const top = years.filter((y) => counts.get(y) === max);
  const from = Math.max(first, last - MAX_YEARS + 1);
  const columns = Array.from({ length: last - from + 1 }, (_, i) => ({ label: String(from + i), count: counts.get(from + i) ?? 0, years: [from + i], top: counts.get(from + i) === max }));
  const earlier = years.filter((y) => y < from);
  if (earlier.length > 0) columns.unshift({ label: "更早", count: earlier.reduce((n, y) => n + counts.get(y)!, 0), years: earlier, top: false });
  const headline =
    first === last ? `有首发日期的 ${dated.length} 本都是 ${first} 年的。` : top.length === 1 ? `${top[0]} 年首发的书最多，有 ${max} 本。` : `首发年份从 ${first} 年到 ${last} 年。`;
  return { columns, headline, oldest: { book: oldest.book, year: first, estimated: oldest.estimated } };
}

/** 明显多于其余的标签，最多两个；并列分不出先后时不列。 */
export function favouriteTags<T extends { count: number }>(tags: readonly T[]): T[] {
  const n = [2, 1].find((k) => tags[k - 1] && tags[k - 1]!.count > (tags[k]?.count ?? 1));
  return tags.slice(0, n ?? 0);
}

/** 书多于一本的作者，从多到少；没有写作者的不算。 */
export function repeatAuthors<T extends Pick<BookSummary, "author">>(books: readonly T[]): { author: string; books: T[] }[] {
  const byAuthor = new Map<string, T[]>();
  for (const book of books) if (book.author) byAuthor.set(book.author, [...(byAuthor.get(book.author) ?? []), book]);
  return [...byAuthor].map(([author, list]) => ({ author, books: list })).filter((a) => a.books.length > 1).sort((a, b) => b.books.length - a.books.length);
}
