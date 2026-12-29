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
  /** 正文里连写的全名。 */
  full?: string;
  reason: string;
}

type Apart = (a: Person, b: Person) => boolean;

/**
 * 从名单里找可能是同一个人的两行（ADR 0017）。只看前 end 章，不透露后面的内容。
 * forms 是正文里连写的全名。
 */
export function suggestPairs(people: Person[], forms: NonNullable<PeopleCounts["joined"]>["forms"], apart: BookPeople["apart"], end: number): Pair[] {
  const all = (p: Person) => [p.main, ...p.words];
  const isApart: Apart = (a, b) => !!apart?.some(([x, y]) => (all(a).includes(x) && all(b).includes(y)) || (all(a).includes(y) && all(b).includes(x)));
  const pairs: Pair[] = [];
  for (const pair of [...byTitle(people, isApart), ...byFullName(people, forms, end, isApart)]) {
    if (!pairs.some((p) => [p.from, p.to].includes(pair.from) && [p.from, p.to].includes(pair.to))) {
      // 所有者给哪一行起过名字，就先用它。
      const labels = [pair.to, pair.from].filter((p) => !p.words.includes(p.name)).map((p) => p.name);
      pairs.push({ ...pair, names: [...new Set([...labels, ...pair.names])] });
    }
  }
  return pairs;
}

/** 去掉称呼后，只对得上一个人。 */
function byTitle(people: Person[], isApart: Apart): Pair[] {
  return people.flatMap((from) => {
    const name = from.words[0]!;
    const rest = withoutTitle(name);
    // 这一行已经有不带称呼的名字，不用再找。
    if (rest === null || from.words.some((w) => withoutTitle(w) === null)) return [];
    // 「林叔」和「林同学」只有姓，谁也说明不了谁；「林文君」虽然以「君」结尾，也算一个姓林的人。
    const isMatch = (w: string) => w === rest || (w.startsWith(rest) && withoutTitle(w) !== rest);
    const hits = people.filter((p) => p !== from && p.words.some(isMatch));
    // 同姓的不止一个时猜不准，不提示。
    const [to] = hits;
    if (hits.length !== 1 || !to || isApart(from, to)) return [];
    const reason = to.words.includes(rest) ? `「${name}」去掉称呼就是「${rest}」。` : `「${name}」去掉称呼是「${rest}」，名单里以它开头的姓名只有「${to.words.find(isMatch)}」。`;
    return [{ from, to, names: [to.name, from.name], reason }];
  });
}

/** 正文把两个名字连写成全名。 */
function byFullName(people: Person[], forms: Record<string, number[]>, end: number, isApart: Apart): Pair[] {
  const rowOf = (word: string) => people.find((p) => p.words.includes(word));
  const found = Object.entries(forms).flatMap(([form, row]) => {
    let count = 0;
    for (let i = 0; i < row.length && row[i]! < end; i += 2) count += row[i + 1]!;
    const [a, b, ...more] = form.split(new RegExp(`[${DOTS}]`)).map(rowOf);
    return a && b && more.length === 0 && count >= MIN_JOINED ? [{ form, count, a, b }] : [];
  });
  // 一个姓常跟着几个名字：每人只看连写最多的那个，它不合适也不换下一个；已经合并成全名的不再配。
  const used = new Set(found.flatMap(({ a, b }) => (a === b ? [a] : [])));
  return found
    .sort((x, y) => y.count - x.count)
    .flatMap(({ form, count, a, b }) => {
      const taken = used.has(a) || used.has(b);
      used.add(a).add(b);
      const [to, from] = a.total >= b.total ? [a, b] : [b, a];
      if (taken || count / from.total < MIN_SHARE || isApart(a, b)) return [];
      const share = Math.min(100, Math.floor((count / from.total) * 100));
      const full = form.length <= MAX_NAME_CHARS ? form : undefined;
      return [
        {
          from,
          to,
          full,
          names: [...(full ? [full] : []), to.name, from.name],
          reason: `原文把两个名字连写成「${form}」，共 ${count.toLocaleString("zh-CN")} 次，占「${from.name}」出现次数的 ${share}%。`,
        },
      ];
    });
}

/** 记下两行不是同一个人。 */
export const keepApart = (people: BookPeople, { from, to }: Pair): BookPeople => ({ ...people, apart: [...(people.apart ?? []), [from.main, to.main]] });
