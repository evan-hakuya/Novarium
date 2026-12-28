import type { NameCandidate } from "@/lib/names";
import { request } from "./books";

/** 词的分类；unknown 表示没有用 AI，只按规则找出。 */
export type NameKind = "person" | "title" | "place" | "group" | "item" | "other" | "unknown";

/** 一本书的人物名单（GLOSSARY「人物」、ADR 0017）。 */
export interface BookPeople {
  words: Record<string, NameKind>;
  added: string[];
  removed: string[];
  /** 同一个人：别名 → 主名。 */
  merged: Record<string, string>;
}

// 不放在 ["books", id] 下面：那个键一失效就会重新读取，名单和书目信息互不影响。
export const peopleQueryKey = (bookId: string) => ["people", bookId] as const;
export const fetchPeople = (bookId: string) => request<{ people: BookPeople | null }>(`/api/admin/books/${bookId}/people`).then((r) => r.people);

const send = <T>(method: string, path: string, body: unknown) =>
  request<T>(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** base 是改动前的名单；别的页面改过时返回 people_changed，不覆盖。 */
export const savePeople = (bookId: string, people: BookPeople, base: BookPeople | null) =>
  send<{ people: BookPeople }>("PUT", `/api/admin/books/${bookId}/people`, { people, base }).then((r) => r.people);

export const classifyNames = (candidates: readonly NameCandidate[]) =>
  send<{ kinds: Record<string, NameKind> }>("POST", "/api/admin/ai/names", {
    candidates: candidates.map(({ word, examples }) => ({ word, examples })),
  }).then((r) => r.kinds);
