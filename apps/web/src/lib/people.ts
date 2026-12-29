import { PREFACE_TITLE } from "@novarium/core";
import { classifyNames, type BookPeople, type PeopleCounts } from "@/api/people";
import { DOTS, type NameCandidate } from "@/lib/names";
import type { NamesRequest, NamesResponse } from "@/workers/names.worker";
import { WORKER_STALE } from "@/lib/process";

/** 送给 AI 的候选词数。128 个会漏掉主要角色（实测见 docs/agents/workers-ai.md）。 */
export const CANDIDATES = 256;
/** 认出名字后，再补问的词数。 */
export const MORE_CANDIDATES = 128;
/** 没有 AI 时直接采用的词数：越靠后混进的普通词越多。 */
const WITHOUT_AI = 40;

/** 各章正文的位置。作者公告与正文前的「前言」（书名、简介等）里出现的名字不算出场，按空章处理。 */
export const bodyRanges = (chapters: readonly { title: string; notice: boolean; byteOffset: number; byteLength: number }[]) =>
  chapters.map(({ title, notice, byteOffset, byteLength }, i) => ({
    byteOffset,
    byteLength: notice || (i === 0 && title === PREFACE_TITLE && chapters.length > 1) ? 0 : byteLength,
  }));

/** 在新的 Worker 里扫一遍正文，完成后结束它。正文留给调用方，发送的是副本。 */
export function scanNames(text: Uint8Array, request: Omit<NamesRequest, "text">): Promise<NamesResponse> {
  const worker = new Worker(new URL("../workers/names.worker.ts", import.meta.url), { type: "module" });
  return new Promise<NamesResponse>((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<NamesResponse>) => resolve(e.data);
    worker.onerror = (e) => reject(new Error(e.message || WORKER_STALE));
    const copy = text.slice().buffer;
    worker.postMessage({ text: copy, ...request } satisfies NamesRequest, [copy]);
  }).finally(() => worker.terminate());
}

/** 给候选词分类。batchSize 是一次最多几题，null 表示没有 AI，改用分词词典去掉普通词。 */
export async function classify(candidates: NameCandidate[], batchSize: number | null): Promise<BookPeople["words"]> {
  if (batchSize === null) return Object.fromEntries(candidates.filter((c) => !c.known).slice(0, WITHOUT_AI).map((c) => [c.word, "unknown"]));
  const batches = [];
  for (let i = 0; i < candidates.length; i += batchSize) batches.push(candidates.slice(i, i + batchSize));
  return Object.assign({}, ...(await Promise.all(batches.map(classifyNames))));
}

const isPerson = (kind: BookPeople["words"][string]) => kind === "person" || kind === "unknown";

/** 所有单个的名字，包括移除的：在这里面找连写的全名，移除或合并后不用重找。 */
export const allNames = ({ words, added }: BookPeople): string[] => [...new Set([...Object.keys(words).filter((w) => isPerson(words[w]!)), ...added])];

/** 名单里的每个人：主名在前，后面是并进来的别名。 */
export function groupPeople({ words, added, removed, merged }: BookPeople): string[][] {
  const found = Object.entries(words).flatMap(([word, kind]) => (isPerson(kind) ? [word] : []));
  // 主名可能不在重新识别的结果里，并进它的别名还在，要留着这一行。
  return [...new Set([...found, ...added, ...Object.values(merged)])].filter((w) => !removed.includes(w) && !Object.hasOwn(merged, w)).map((w) => [w, ...Object.keys(merged).filter((alias) => merged[alias] === w)]);
}

/** 只留下还有别名的那些行的显示名：分开或并入别人后，显示名跟着去掉。 */
function tidyLabels({ labels, ...people }: BookPeople): BookPeople {
  const kept = Object.entries(labels ?? {}).filter(([main]) => Object.values(people.merged).includes(main));
  return kept.length > 0 ? { ...people, labels: Object.fromEntries(kept) } : people;
}

/** 加一个名字；移除过或并进别人的，恢复成单独一行。 */
export function addName(people: BookPeople, word: string): BookPeople {
  const { [word]: _, ...merged } = people.merged;
  return tidyLabels({ ...people, added: [...people.added.filter((w) => w !== word), word], removed: people.removed.filter((w) => w !== word), merged });
}

export const removeName = (people: BookPeople, word: string): BookPeople => ({
  ...people,
  added: people.added.filter((w) => w !== word),
  removed: [...people.removed.filter((w) => w !== word), word],
});

/** 把 word 并入 main，连同已经并进 word 的别名。 */
export const mergeName = (people: BookPeople, word: string, main: string): BookPeople =>
  tidyLabels({
    ...people,
    merged: { ...Object.fromEntries(Object.entries(people.merged).map(([alias, to]) => [alias, to === word ? main : to])), [word]: main },
  });

/** 把几个名字（连同它们的别名）合并成一行，主名是 main：其中一个名字，或正文里连写的全名。label 是所有者另起的显示名。 */
export function mergeAs(people: BookPeople, words: string[], main: string, label?: string): BookPeople {
  const { [main]: _, ...merged } = people.merged;
  const { [main]: __, ...labels } = people.labels ?? {};
  const aliases = [...words, ...Object.keys(merged).filter((alias) => words.includes(merged[alias]!))].filter((w) => w !== main);
  return tidyLabels({
    ...people,
    removed: people.removed.filter((w) => w !== main),
    merged: { ...merged, ...Object.fromEntries(aliases.map((w) => [w, main])) },
    labels: label ? { ...labels, [main]: label } : labels,
  });
}

/** 把 word 从 person 里拆出来，单独一行，记为不是同一个人。拆的是主名时，换一个名字作主名（先用出现过的），显示名留在原来的行。 */
export function splitName(people: BookPeople, { main, words }: Pick<Person, "main" | "words">, word: string): BookPeople {
  const rest = [main, ...Object.keys(people.merged).filter((alias) => people.merged[alias] === main)].filter((w) => w !== word);
  const kept = word === main ? (words.find((w) => w !== word) ?? rest[0]) : main;
  if (!kept) return people;
  const next = addName(kept === main ? people : mergeAs(people, [main], kept, people.labels?.[main]), word);
  // 留下的名字可能不在名单里，以前靠别名撑着这一行。合并时才有的全名（「洛维安·格雷」）不用留：拆开后两个人各有一行。
  const isJoined = [...DOTS].some((dot) => kept.split(dot).includes(word));
  const added = allNames(next).includes(kept) || isJoined ? next.added : [...next.added, kept];
  // 和留下的每个名字都记一对，以后主名换了也有效；旧主名记过的，新主名也要有。
  const apart = [...(next.apart ?? []), ...rest.map((w): [string, string] => [word, w])];
  if (kept !== main) for (const [a, b] of people.apart ?? []) if ([a, b].includes(main)) apart.push([a === main ? kept : a, b === main ? kept : b]);
  return { ...next, added, apart: [...new Map(apart.map((pair) => [pair.join("\n"), pair])).values()] };
}

export interface Person {
  /** 名单里的主名，编辑名单时用它。 */
  main: string;
  /** 显示的名字：所有者起的显示名，没有时用主名；主名在后面才出现时用别名，不剧透。 */
  name: string;
  /** name 是所有者起的显示名，不是正文里的名字（可能碰巧相同）。 */
  labelled?: true;
  /** 出现过的名字，主名在前。 */
  words: string[];
  counts: number[];
  total: number;
  /** 首次出场与出现最多的章节。 */
  first: number;
  peak: number;
}

/**
 * 每个人在 chapterCount 章里的次数，以及每个名字第一次出现在哪一章（没有出现时为 -1）。
 * saved 是以前数好的，里面没有的才用 count 去数；changed 表示这次数过，rows 要存下来。
 */
export async function countPeople(groups: string[][], chapterCount: number, saved: PeopleCounts["rows"], count: (people: string[][]) => Promise<number[][]>) {
  const key = (words: string[]) => words.join("\n");
  const aliased = groups.filter((words) => words.length > 1).flat();
  const wanted = new Map([...groups, ...aliased.map((w) => [w])].map((words) => [key(words), words]));
  const missing = [...wanted].filter(([k]) => !Object.hasOwn(saved, k));
  const counted = missing.length > 0 ? await count(missing.map(([, words]) => words)) : [];
  const fresh = new Map(missing.map(([k], i) => [k, counted[i]!.flatMap((n, order) => (n > 0 ? [order, n] : []))]));
  const rows = Object.fromEntries([...wanted.keys()].map((k) => [k, fresh.get(k) ?? saved[k]!]));
  const counts = groups.map((words) => {
    const row = rows[key(words)]!;
    const all = new Array<number>(chapterCount).fill(0);
    for (let i = 0; i < row.length; i += 2) all[row[i]!] = row[i + 1]!;
    return all;
  });
  return { groups, counts, firstOf: new Map(aliased.map((w) => [w, rows[w]![0] ?? -1])), rows, changed: missing.length > 0 };
}

/** 前 end 章里出现过的人，出现多的在前。 */
export function rankPeople({ groups, counts, firstOf }: Pick<Awaited<ReturnType<typeof countPeople>>, "groups" | "counts" | "firstOf">, end: number, labels: BookPeople["labels"] = {}): Person[] {
  return groups
    .flatMap((words, i) => {
      const own = counts[i]!.slice(0, end);
      const first = own.findIndex((n) => n > 0);
      if (first < 0) return [];
      const seen = words.length > 1 ? words.filter((w) => firstOf.get(w)! >= 0 && firstOf.get(w)! < end) : words;
      return [{ main: words[0]!, name: labels[words[0]!] ?? seen[0]!, ...(labels[words[0]!] && { labelled: true as const }), words: seen, counts: own, total: own.reduce((a, b) => a + b, 0), first, peak: own.indexOf(Math.max(...own)) }];
    })
    .sort((a, b) => b.total - a.total);
}

/** 把章节合成最多 n 段来画柱子；peak 是这一段里出现最多的一章。 */
export function binCounts(counts: readonly number[], n: number) {
  const bins = Math.min(n, counts.length);
  return Array.from({ length: bins }, (_, i) => {
    const from = Math.floor((i * counts.length) / bins);
    const to = Math.floor(((i + 1) * counts.length) / bins);
    let sum = 0;
    let peak = from;
    for (let k = from; k < to; k++) {
      sum += counts[k]!;
      if (counts[k]! > counts[peak]!) peak = k;
    }
    return { from, to, avg: sum / (to - from), peak };
  });
}
