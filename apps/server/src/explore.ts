import { and, eq, gte, lt, sql, type SQL } from "drizzle-orm";
import type { AppDeps } from "./app";
import { books, bookTags, readingProgress } from "./db/schema";
import { SOURCE_BASE } from "./source";

/** 书源发现页（ADR 0011）。筛选值直接用界面上的中文文字：两个客户端的下拉框只给得出显示的文字。 */

/** 筛选项：请求参数名与下拉框标题。 */
export const EXPLORE_FILTERS = { reading: "阅读", genre: "分类", tag: "标签", words: "字数", status: "连载状态", sort: "排序" } as const;
type FilterKey = keyof typeof EXPLORE_FILTERS;

// shortcut: 名为「全部」的标签不能用下拉框筛选，真有人这样命名时再改用不会重名的写法
const ALL = "全部";
const SORTS = ["最新", "字数", "书名"];
/** 阅读状态（ADR 0015）：没有阅读进度就是未读。 */
const READING: Record<string, string> = { 未读: "unread", 在读: "reading", 读完: "finished" };
const STATUS: Record<string, string> = { 连载: "ongoing", 完结: "completed" };
const WORDS: Record<string, [min: number, max: number]> = {
  "100 万以下": [0, 1_000_000],
  "100–200 万": [1_000_000, 2_000_000],
  "200 万以上": [2_000_000, Number.MAX_SAFE_INTEGER],
};
const COMMON_TAGS = 8;

/** 不同的值，按出现次数从多到少，次数相同按名称。 */
function ranked(values: string[]) {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN"));
}

/** 发现页的内容：能区分出书的筛选项（至少两个值），以及至少 2 本书用到的常用标签。 */
export async function exploreOptions(db: AppDeps["db"]) {
  const rows = await db
    .select({ genre: books.genre, status: books.serialStatus, words: books.sourceWordCount, reading: readingProgress.status })
    .from(books)
    .leftJoin(readingProgress, eq(readingProgress.bookId, books.id));
  const tags = ranked((await db.select({ tag: bookTags.tag }).from(bookTags).innerJoin(books, eq(books.id, bookTags.bookId))).map((r) => r.tag));
  const values: Record<Exclude<FilterKey, "sort">, string[]> = {
    reading: Object.keys(READING).filter((k) => rows.some((r) => (r.reading ?? "unread") === READING[k])),
    genre: ranked(rows.flatMap((r) => r.genre || [])).map(([v]) => v),
    tag: tags.map(([v]) => v),
    words: Object.keys(WORDS).filter((k) => rows.some((r) => r.words !== null && r.words >= WORDS[k]![0] && r.words < WORDS[k]![1])),
    status: Object.keys(STATUS).filter((k) => rows.some((r) => r.status === STATUS[k])),
  };
  const filters = (Object.keys(values) as (keyof typeof values)[])
    .filter((key) => values[key].length > 1)
    .map((key) => ({ key: key as FilterKey, title: EXPLORE_FILTERS[key] as string, values: [ALL, ...values[key]] }));
  return {
    filters: [...filters, { key: "sort" as const, title: EXPLORE_FILTERS.sort, values: SORTS }],
    common: tags.filter(([, n]) => n > 1).slice(0, COMMON_TAGS).map(([v]) => v),
  };
}

/** 快捷入口：标题与排序方式。 */
export const QUICK_ENTRIES = [["最近导入", "最新"], ["字数最多", "字数"], ["随便看看", "随机"]] as const;

/** 阅读（Sigma）的发现页入口。下拉框选中的值由 App 写进 infoMap，打开「查看筛选结果」时代入地址。 */
export function legadoExploreKinds({ filters, common }: Awaited<ReturnType<typeof exploreOptions>>) {
  const link = (title: string, query: string, basis = -1) => ({
    title,
    url: `${SOURCE_BASE}/explore?${query}&page={{page}}`,
    style: { layout_flexGrow: basis > 0 ? 1 : 0, layout_flexBasisPercent: basis },
  });
  // 没有 infoMap 的客户端（原版阅读），或 App 重启后 infoMap 还是 null 时，得到空值，列出全部书
  const chosen = (title: string) => `{{encodeURIComponent(typeof infoMap=='undefined'||!infoMap?'':String(infoMap['${title}']||''))}}`;
  return [
    ...QUICK_ENTRIES.map(([title, sort]) => link(title, `sort=${encodeURIComponent(sort)}`, 0.25)),
    ...filters.map(({ title, values }) => ({
      title,
      type: "select",
      chars: values,
      default: values[0],
      action: "infoMap.save()",
      style: { layout_flexGrow: 1, layout_flexBasisPercent: 0.4 },
    })),
    link("查看筛选结果", `filter=1&${filters.map((f) => `${f.key}=${chosen(f.title)}`).join("&")}`, 1),
    ...common.map((tag) => link(tag, `tag=${encodeURIComponent(tag)}`)),
  ];
}

/** 阅读书源的 exploreUrl：向服务端取入口。Sigma 会缓存结果，所以失败时（断网、401）返回空，不让报错文字被当成入口缓存。 */
export const legadoExploreUrl = (origin: string) =>
  `@js:var r = String(java.ajax(${JSON.stringify(`${origin}${SOURCE_BASE}/explore-entries`)})).trim(); r.charAt(0) == '[' ? r : ''`;

/** 按请求参数得出筛选条件与排序。 */
export async function exploreQuery(db: AppDeps["db"], query: Record<string, string>) {
  // 来自下拉框时，忽略书库里已经没有的值：App 存着旧值，界面却显示「全部」。
  const known = query.filter ? (await exploreOptions(db)).filters : null;
  const pick = (key: FilterKey) => {
    const value = (query[key] ?? "").trim();
    return known && (value === ALL || !known.find((f) => f.key === key)?.values.includes(value)) ? "" : value;
  };
  const conditions: SQL[] = [];
  const tag = pick("tag");
  const genre = pick("genre");
  const reading = new Map(Object.entries(READING)).get(pick("reading"));
  const words = new Map(Object.entries(WORDS)).get(pick("words"));
  const status = new Map(Object.entries(STATUS)).get(pick("status"));
  if (reading) {
    conditions.push(sql`coalesce((select ${readingProgress.status} from ${readingProgress} where ${readingProgress.bookId} = ${books.id}), 'unread') = ${reading}`);
  }
  if (tag) conditions.push(sql`exists (select 1 from ${bookTags} where ${bookTags.bookId} = ${books.id} and ${bookTags.tag} = ${tag})`);
  if (genre) conditions.push(eq(books.genre, genre));
  if (words) conditions.push(gte(books.sourceWordCount, words[0]), lt(books.sourceWordCount, words[1]));
  if (status) conditions.push(eq(books.serialStatus, status));
  return { where: and(...conditions), sort: pick("sort") };
}
