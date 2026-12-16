import type { ScrapedBook, ScrapeField, ScrapeSelection, ScrapeSourceId } from "@/api/scrape";
import type { ScrapeTarget } from "@/components/scrape-dialog";

/**
 * 对比窗口的「预览」（#332）：左边就是写入后的结果。每个单值字段记下取自哪里（书上现有的 "book"、某个刮削源，或 null 表示清空），
 * 列表字段记下最终的每一项及其来源。写入时只把和书上不同的部分交给服务端（ADR 0009）。
 */
export const LISTS = ["tags", "aliases", "facets", "alsoOn"] as const;
export type ListName = (typeof LISTS)[number];
export type SingleField = Exclude<ScrapeField, ListName>;
export type Origin = "book" | ScrapeSourceId;
export interface ListPick {
  origin: Origin;
  id: string;
}
export interface Preview {
  single: Record<SingleField, Origin | null>;
  lists: Record<ListName, ListPick[]>;
}
type Books = Partial<Record<ScrapeSourceId, ScrapedBook>>;
type Facet = ScrapedBook["facets"][number];
type AlsoOn = ScrapedBook["alsoOn"][number];
export type ListItem = string | Facet | AlsoOn;

export const SINGLE_FIELDS: SingleField[] = [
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
];
/** 书名与作者不能清空。 */
export const clearable = (f: SingleField) => f !== "title" && f !== "author";
/** 只读字段：书详情页不能编辑；再次从 DaoSearch 刮削时，变了的默认跟着这次的作品走。 */
const READ_ONLY = new Set<SingleField | ListName>(["authorEn", "wordCount", "released", "sourceUpdatedAt", "mature", "sourceUrl", "facets", "alsoOn"]);

/** 书上现有的值。 */
export function bookValue(t: ScrapeTarget, f: SingleField): unknown {
  const map: Record<SingleField, unknown> = {
    title: t.title,
    author: t.author,
    intro: t.intro,
    cover: t.coverUrl,
    genre: t.genre,
    subgenre: t.subgenre,
    status: t.serialStatus,
    authorEn: t.authorEn,
    wordCount: t.sourceWordCount,
    released: t.released,
    sourceUpdatedAt: t.sourceUpdatedAt,
    mature: t.mature,
    sourceUrl: t.sourceUrl,
  };
  return map[f];
}

/** 刮削源的值。 */
export function sourceValue(b: ScrapedBook, f: SingleField): unknown {
  const map: Record<SingleField, unknown> = {
    title: b.title,
    author: b.author,
    intro: b.intro,
    cover: b.coverUrl,
    genre: b.genre,
    subgenre: b.subgenre,
    status: b.status,
    authorEn: b.authorEn,
    wordCount: b.wordCount,
    released: b.released,
    sourceUpdatedAt: b.sourceUpdatedAt,
    mature: b.mature,
    sourceUrl: b.sourceUrl,
  };
  return map[f];
}

export const isEmpty = (v: unknown) => v === null || v === undefined || (typeof v === "string" && !v.trim());
/** 比较用的键：文字去首尾空白，时间按时刻比（服务端存的格式与源站不同）。 */
const valueKey = (f: SingleField, v: unknown) =>
  isEmpty(v) ? "" : f === "sourceUpdatedAt" ? String(new Date(v as string).getTime()) : JSON.stringify(typeof v === "string" ? v.trim() : v);
/** 两个值相同：都为空也算相同。封面只看地址。 */
export const sameValue = (f: SingleField, a: unknown, b: unknown) => valueKey(f, a) === valueKey(f, b);

/** 列表条目的标识，与服务端一致（apps/server/src/scrape-routes.ts 的 LIST_ID）：平台标记是 key 与取值，其他平台是链接。 */
export function listItemId(name: ListName, item: ListItem): string {
  if (name === "facets") return `${(item as Facet).key}:${(item as Facet).raw ?? (item as Facet).value}`;
  if (name === "alsoOn") return (item as AlsoOn).url;
  return item as string;
}

export function bookList(t: ScrapeTarget, name: ListName): ListItem[] {
  if (name === "tags") return t.tags;
  if (name === "aliases") return t.aliases;
  if (name === "facets") return t.facets ?? [];
  return t.alsoOn ?? [];
}

export const sourceList = (b: ScrapedBook, name: ListName): ListItem[] => b[name];

const picks = (name: ListName, origin: Origin, items: ListItem[]): ListPick[] => items.map((item) => ({ origin, id: listItemId(name, item) }));

/** 加进列表，已有的不重复。 */
export function addPicks(list: ListPick[], more: ListPick[]): ListPick[] {
  const ids = new Set(list.map((p) => p.id));
  return [...list, ...more.filter((p) => !ids.has(p.id) && ids.add(p.id))];
}

/**
 * 打开对比窗口时的预览，只看优先级最高的源 first。
 * 新书（fresh）：有值的字段都填这个源的；列表也取这个源的。
 * 已有的书：从现有值开始，空的字段与空的列表填这个源的；删掉过的标签再次打开时不会被加回来。
 * 刮削过 DaoSearch 的书再次从 DaoSearch 刮削时，变了的只读字段跟着这次的作品走（包括清空）。
 */
export function initialPreview(target: ScrapeTarget, first: ScrapedBook, source: ScrapeSourceId, fresh: boolean): Preview {
  const sync = !fresh && source === "daosearch" && !!target.scrapes?.some((s) => s.source === "daosearch");
  const single = Object.fromEntries(
    SINGLE_FIELDS.map((f) => {
      const own = bookValue(target, f);
      const next = sourceValue(first, f);
      if (sameValue(f, own, next)) return [f, "book"];
      if (!isEmpty(next) && (fresh || isEmpty(own))) return [f, source];
      if (sync && READ_ONLY.has(f)) return [f, isEmpty(next) ? null : source];
      return [f, "book"];
    }),
  ) as Preview["single"];
  const lists = Object.fromEntries(
    LISTS.map((name) => {
      const own = picks(name, "book", bookList(target, name));
      const next = picks(name, source, sourceList(first, name));
      if (fresh || own.length === 0) return [name, next];
      if (sync && READ_ONLY.has(name)) return [name, next];
      return [name, own];
    }),
  ) as Preview["lists"];
  return { single, lists };
}

/** 预览中单值字段的值。 */
export function previewValue(p: Preview, f: SingleField, target: ScrapeTarget, books: Books): unknown {
  const origin = p.single[f];
  if (origin === null) return null;
  if (origin === "book") return bookValue(target, f);
  const b = books[origin];
  return b ? sourceValue(b, f) : null;
}

/** 预览中列表的每一项；来源还没读到的项跳过。 */
export function previewList(p: Preview, name: ListName, target: ScrapeTarget, books: Books): { pick: ListPick; item: ListItem }[] {
  return p.lists[name].flatMap((pick) => {
    const pool = pick.origin === "book" ? bookList(target, name) : books[pick.origin] ? sourceList(books[pick.origin]!, name) : [];
    const item = pool.find((i) => listItemId(name, i) === pick.id);
    return item === undefined ? [] : [{ pick, item }];
  });
}

const ids = (list: ListPick[]) => list.map((p) => p.id).join("\n");
/** 和书上现有的不同的单值字段与列表。 */
export function changedFields(p: Preview, target: ScrapeTarget, books: Books): (SingleField | ListName)[] {
  return [
    ...SINGLE_FIELDS.filter((f) => !sameValue(f, previewValue(p, f, target, books), bookValue(target, f))),
    ...LISTS.filter((name) => ids(p.lists[name]) !== ids(picks(name, "book", bookList(target, name)))),
  ];
}

/** 写入的请求体，只含和书上不同的部分；refs 由调用方给出。 */
export function toSelection(p: Preview, target: ScrapeTarget, books: Books, refs: ScrapeSelection["refs"]): ScrapeSelection {
  const changed = new Set(changedFields(p, target, books));
  const fields: ScrapeSelection["fields"] = {};
  const clear: SingleField[] = [];
  for (const f of SINGLE_FIELDS) {
    if (!changed.has(f)) continue;
    const origin = p.single[f];
    if (origin === null) clear.push(f);
    else if (origin !== "book") fields[f] = origin;
  }
  const lists = Object.fromEntries(
    LISTS.filter((name) => changed.has(name)).map((name) => [name, p.lists[name].map((pick) => ({ source: pick.origin, id: pick.id }))]),
  );
  return { refs, fields, clear, lists };
}

/** 用到的刮削源：取了值的字段与列表项的来源。 */
export function usedSources(selection: ScrapeSelection): Set<ScrapeSourceId> {
  const used = new Set<ScrapeSourceId>(Object.values(selection.fields));
  for (const items of Object.values(selection.lists)) for (const i of items ?? []) if (i.source !== "book") used.add(i.source);
  return used;
}

/**
 * 导入页：书还没建好，刮削结果先记下，导入后写入。再次刮削时，对比窗口的「书上现有」是上次记下的结果（applyToTarget），
 * 这次没动的字段与列表项（来源是 "book"）沿用上次的来源。
 */
export function mergeSelection(prev: ScrapeSelection | null, next: ScrapeSelection): ScrapeSelection {
  if (!prev) return next;
  // 同一个源这次换了作品：上次取自它的字段与列表项按新作品读会变成别的值，丢掉。
  const swapped = new Set(
    (Object.keys(next.refs) as ScrapeSourceId[]).filter((s) => prev.refs[s] !== undefined && prev.refs[s] !== next.refs[s]),
  );
  const kept = <T extends { source: Origin }>(i: T) => i.source === "book" || !swapped.has(i.source);
  const fields = Object.fromEntries(Object.entries(prev.fields).filter(([, s]) => !swapped.has(s))) as ScrapeSelection["fields"];
  Object.assign(fields, next.fields);
  for (const f of next.clear) delete fields[f as keyof typeof fields];
  const clear = [...new Set([...prev.clear, ...next.clear])].filter((f) => !(f in next.fields));
  const lists: ScrapeSelection["lists"] = Object.fromEntries(
    Object.entries(prev.lists).map(([name, items]) => [name, (items ?? []).filter(kept)]),
  );
  for (const name of LISTS) {
    const items = next.lists[name];
    if (!items) continue;
    lists[name] = items.flatMap((i) => {
      if (i.source !== "book") return [i];
      const before = prev.lists[name]?.find((p) => p.id === i.id);
      return before && kept(before) ? [before] : [];
    });
  }
  // 只留用到的源；DaoSearch 读过就留着，快照与来源才会存下（#43）。
  const merged = { refs: { ...prev.refs, ...next.refs }, fields, clear, lists };
  const used = usedSources(merged);
  const refs = Object.fromEntries(
    Object.entries(merged.refs).filter(([s]) => used.has(s as ScrapeSourceId) || (s === "daosearch" && next.refs.daosearch !== undefined)),
  );
  return { ...merged, refs: Object.keys(refs).length > 0 ? refs : next.refs };
}

/** 把记下的选择套到 target 上，得到写入后的样子（导入页再次打开对比窗口时的「书上现有」）。 */
export function applyToTarget(target: ScrapeTarget, s: ScrapeSelection, books: Books): ScrapeTarget {
  const get = (f: SingleField) => {
    if (s.clear.includes(f)) return null;
    const src = s.fields[f];
    const b = src && books[src];
    return b ? sourceValue(b, f) : bookValue(target, f);
  };
  const list = (name: ListName) => {
    const items = s.lists[name];
    if (!items) return bookList(target, name);
    return items.flatMap((i) => {
      const pool = i.source === "book" ? bookList(target, name) : books[i.source] ? sourceList(books[i.source]!, name) : [];
      const item = pool.find((x) => listItemId(name, x) === i.id);
      return item === undefined ? [] : [item];
    });
  };
  return {
    ...target,
    coverUrl: get("cover") as string | null,
    genre: get("genre") as string | null,
    subgenre: get("subgenre") as string | null,
    serialStatus: get("status") as ScrapeTarget["serialStatus"],
    authorEn: get("authorEn") as string | null,
    sourceWordCount: get("wordCount") as number | null,
    released: get("released") as ScrapeTarget["released"],
    sourceUpdatedAt: get("sourceUpdatedAt") as string | null,
    mature: get("mature") as boolean | null,
    sourceUrl: get("sourceUrl") as string | null,
    tags: list("tags") as string[],
    aliases: list("aliases") as string[],
    facets: list("facets") as Facet[],
    alsoOn: list("alsoOn") as AlsoOn[],
  };
}
