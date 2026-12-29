import type { BookPeople, PeopleCounts } from "@/api/people";
import { DOTS } from "@/lib/names";
import type { Person } from "@/lib/people";

const TITLES = "同学 先生 小姐 女士 太太 夫人 老师 医生 主任 院长 教授 理事长 学姐 学长 老板 少爷 伯爵 公爵 侯爵 子爵 亲王 大帝 叔 君 桑 酱".split(" ");
/** 名单里一个词最多几个字（服务端同样限制）。 */
export const MAX_NAME_CHARS = 30;
/** 连写的全名至少要占次数少的那个名字的这么多，才当作同一个人。 */
const MIN_SHARE = 1 / 3;
const MIN_JOINED = 3;

/** 去掉「老」和称呼；两样都没有时返回 null。 */
export function withoutTitle(name: string): string | null {
  const title = TITLES.find((t) => name.endsWith(t) && name.length > t.length);
  const rest = (title ? name.slice(0, -title.length) : name).replace(/^老(?=.)/, "");
  return rest === name ? null : rest;
}

/** 可能是同一个人的两行。 */
export interface Pair {
  from: Person;
  to: Person;
  /** 可以显示的名字，「合并」用第一个。 */
  names: string[];
  reason: string;
}

/**
 * 从名单里找可能是同一个人的两行（ADR 0017）。只看前 end 章，不透露后面的内容。
 * forms 是正文里连写的全名。
 */
export function suggestPairs(people: Person[], forms: NonNullable<PeopleCounts["joined"]>["forms"], apart: BookPeople["apart"], end: number): Pair[] {
  const all = (p: Person) => [p.main, ...p.words];
  const isApart = (a: Person, b: Person) => !!apart?.some(([x, y]) => (all(a).includes(x) && all(b).includes(y)) || (all(a).includes(y) && all(b).includes(x)));
  const pairs: Pair[] = [];
  const add = (pair: Pair) => {
    if (!pairs.some((p) => [p.from, p.to].includes(pair.from) && [p.from, p.to].includes(pair.to))) pairs.push(pair);
  };

  for (const from of people) {
    const rest = withoutTitle(from.name);
    if (rest === null) continue;
    const hits = people.filter((p) => p !== from && withoutTitle(p.name) === null && p.words.some((w) => w.startsWith(rest)));
    // 同姓的不止一个时猜不准，不提示。
    const [to] = hits;
    if (hits.length !== 1 || !to || isApart(from, to)) continue;
    const reason = to.words.includes(rest) ? `「${from.name}」去掉称呼就是「${rest}」。` : `「${from.name}」去掉称呼是「${rest}」，名单里以它开头的姓名只有「${to.name}」。`;
    add({ from, to, names: [to.name, from.name], reason });
  }

  const rowOf = (word: string) => people.find((p) => p.words.includes(word));
  const found = Object.entries(forms).flatMap(([form, row]) => {
    let count = 0;
    for (let i = 0; i < row.length && row[i]! < end; i += 2) count += row[i + 1]!;
    const [a, b, ...more] = form.split(new RegExp(`[${DOTS}]`)).map(rowOf);
    return a && b && more.length === 0 && count >= MIN_JOINED ? [{ form, count, a, b }] : [];
  });
  // 一个姓常跟着几个名字：每人只和连写最多的那个配对，已经合并成全名的也不再配。
  const used = new Set(found.flatMap(({ a, b }) => (a === b ? [a] : [])));
  for (const { form, count, a, b } of found.sort((x, y) => y.count - x.count)) {
    const [to, from] = a.total >= b.total ? [a, b] : [b, a];
    if (used.has(a) || used.has(b) || count / from.total < MIN_SHARE || isApart(a, b)) continue;
    used.add(a).add(b);
    const share = Math.min(100, Math.floor((count / from.total) * 100));
    add({
      from,
      to,
      names: [...(form.length <= MAX_NAME_CHARS ? [form] : []), to.name, from.name],
      reason: `原文把两个名字连写成「${form}」，共 ${count.toLocaleString("zh-CN")} 次，占「${from.name}」出现次数的 ${share}%。`,
    });
  }
  return pairs;
}

/** 记下两行不是同一个人。 */
export const keepApart = (people: BookPeople, { from, to }: Pair): BookPeople => ({ ...people, apart: [...(people.apart ?? []), [from.main, to.main]] });
