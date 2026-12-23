import type { BookSummary } from "@/api/books";
import type { Stats } from "@/api/stats";

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKS = 26;
export const HEAT_DAYS = WEEKS * 7;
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

/** 阅读记录：最近 26 周每天的章数，以及一句话结论。没有记录时返回 null。 */
export function readingStats(days: Stats["days"], today: string) {
  const last = days.at(-1);
  if (!last) return null;
  const counts = new Map(days.map((d) => [d.day, d.chapters]));
  const heat = Array.from({ length: HEAT_DAYS }, (_, i) => {
    const day = addDays(today, i - HEAT_DAYS + 1);
    return { day, chapters: counts.get(day) ?? 0 };
  });
  // 今天还没读时，连续天数算到昨天。
  let streak = 0;
  for (let day = counts.has(today) ? today : addDays(today, -1); counts.has(day); day = addDays(day, -1)) streak++;
  const ago = Math.round((Date.parse(today) - Date.parse(last.day)) / DAY_MS);
  const headline = streak > 1 ? `你已经连续读了 ${streak} 天。` : ago <= 0 ? `今天翻开了 ${last.chapters} 章。` : ago === 1 ? "昨天读过书。" : `上次读书是 ${ago} 天前。`;
  return { heat, headline, activeDays: heat.filter((d) => d.chapters > 0).length, chapters: heat.reduce((n, d) => n + d.chapters, 0) };
}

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
