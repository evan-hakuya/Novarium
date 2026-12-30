import type { AliasPair } from "@/lib/alias-pairs";
import type { PartialName } from "@/lib/partial-names";
import type { NameCandidate } from "@/lib/names";
import { request } from "./books";

/** 词的分类；unknown 表示没有用 AI，只按规则找出。 */
export type NameKind = "person" | "title" | "place" | "group" | "item" | "other" | "unknown";

/** 一本书的角色名单（GLOSSARY「角色」、ADR 0017）。 */
export interface BookPeople {
  words: Record<string, NameKind>;
  added: string[];
  removed: string[];
  /** 同一个人：别名 → 主名。 */
  merged: Record<string, string>;
  /** 所有者说过不是同一个人的，不再提示合并。 */
  apart?: [string, string][];
  /** 所有者给一行起的显示名：主名 → 显示名。不在正文里找，总是显示。 */
  labels?: Record<string, string>;
}

/** AI 判断是同一个人的两个名字，附一句原文和它在第几章。row 见 AliasPair。 */
export interface FoundAlias {
  a: string;
  b: string;
  quote: string;
  order: number;
  row?: number[];
  /** b 是姓名，a 是不完整的叫法：合并时用 b，不看谁出现得多。 */
  full?: true;
}

/** 有时指不同的人的叫法。options 是可能指的人，各附一句原文和它在第几章。 */
export interface MixedName {
  word: string;
  options: { name: string; quote: string; order: number }[];
}

/** 按一个版本数好的次数：一组名字（用换行连接）→ [章节序号, 次数, …]，只列有出现的章。 */
export interface PeopleCounts {
  versionId: string;
  rows: Record<string, number[]>;
  /** 正文里「洛维安·格雷」这样连写的全名，按 names 这些名字找；没有这一项表示还没找过。 */
  joined?: { names: string[]; forms: Record<string, number[]> };
  /** 正文里「沈九爷」「沈九」这样姓加排行的叫法。没有这一项表示还没数过。 */
  ranks?: Record<string, number[]>;
  /** 角色关系：people 是几组名字；rows 的键「0」是第 0 组出现的段数，「0 1」是两组同段的段数。没有这一项表示还没数过。 */
  near?: { people: string[]; rows: Record<string, number[]> };
  /** AI 找到的别称。没有这一项表示还没查过。 */
  found?: FoundAlias[];
  /** AI 认为有时指不同的人的叫法。 */
  mixed?: MixedName[];
}

export interface PeopleData {
  people: BookPeople | null;
  counts: PeopleCounts | null;
}

// 不放在 ["books", id] 下面：那个键一失效就会重新读取，名单和书目信息互不影响。
export const peopleQueryKey = (bookId: string) => ["people", bookId] as const;
export const fetchPeople = (bookId: string) => request<PeopleData>(`/api/admin/books/${bookId}/people`);

const send = <T>(method: string, path: string, body: unknown) =>
  request<T>(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** base 是改动前的名单；别的页面改过时返回 people_changed，不覆盖。 */
export const savePeople = (bookId: string, people: BookPeople, base: BookPeople | null) =>
  send<{ people: BookPeople }>("PUT", `/api/admin/books/${bookId}/people`, { people, base }).then((r) => r.people);

export const savePeopleCounts = (bookId: string, counts: PeopleCounts) => send<{ ok: true }>("PUT", `/api/admin/books/${bookId}/people/counts`, counts);

export const classifyNames = (candidates: readonly NameCandidate[]) =>
  send<{ kinds: Record<string, NameKind> }>("POST", "/api/admin/ai/names", {
    candidates: candidates.map(({ word, examples }) => ({ word, examples })),
  }).then((r) => r.kinds);

/** 让 AI 判断每一对是不是同一个人，返回有把握的那些。 */
export const confirmAliases = (pairs: readonly AliasPair[]) =>
  send<{ same: number[] }>("POST", "/api/admin/ai/aliases", {
    pairs: pairs.map(({ a, b, quotes }) => ({ a, b, quotes: quotes.map((q) => q.text) })),
  }).then(({ same }) => same.flatMap((i) => pairs[i] ?? []));

/** 让 AI 判断每个不完整的叫法指第几个姓名；"mixed" 是有时指不同的人，null 是拿不准。 */
export const resolvePartials = (partials: readonly PartialName[]) =>
  send<{ picks: (number | "mixed" | null)[] }>("POST", "/api/admin/ai/partial-names", {
    partials: partials.map(({ word, options, quotes }) => ({ word, options, quotes: quotes.map((q) => q.text) })),
  }).then((r) => r.picks);
