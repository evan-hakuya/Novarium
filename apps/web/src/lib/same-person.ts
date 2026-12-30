import type { BookPeople, FoundAlias, MixedName, PeopleCounts } from "@/api/people";
import { DOTS, isRanked, parseRank, SURNAMES } from "@/lib/names";
import { allNames, type Person } from "@/lib/people";

/** 父母的称呼加在名字后面，说的是另一个人。 */
const MOTHER = ["母亲", "妈妈", "老妈"];
const FATHER = ["父亲", "爸爸", "老爸"];
/** 「罗兰夫人」可能就是罗兰；「林太太」「林晚太太」不是林晚。 */
const WIFE = ["太太", "夫人"];
const KIN = [...MOTHER, ...FATHER, ...WIFE];
/** 平辈的称呼：同姓有几个人时，多半说的是最常出现的那个。长辈和职务不行。 */
const PEER = ["同学", "君", "桑", "酱", "某"];
/** 只有一个字的姓加上这些，是泛称。 */
const GENERIC = ["哥", "姐", "爷", "妹"];
const TITLES = [
  ...[...KIN, ...PEER, ...GENERIC],
  ..."代理理事长 副会长 理事长 董事长 委员长 检察长 先生 小姐 女士 老师 医生 主任 院长 教授 会长 社长 部长 局长 队长 学姐 学长 学妹 学弟 老板 阿姨 少爷 伯爵 公爵 侯爵 子爵 亲王 大帝 总 叔 姨".split(" "),
].sort((a, b) => b.length - a.length);
/** 名单里一个词最多几个字（服务端同样限制）。 */
export const MAX_NAME_CHARS = 30;
/** 连写的全名至少要占次数少的那个名字的这么多，才当作同一个人。 */
const MIN_SHARE = 1 / 3;
const MIN_JOINED = 3;
/** 「沈九爷」这类叫法至少几次；另一个姓也有同样的排行时，要多出几倍。 */
const MIN_RANKED = 3;
const CLEAR_RANK = 3;
/** 平辈称呼：最常出现的人要比其他同姓的合计多几倍。 */
const CLEAR_PEER = 10;

const titleOf = (name: string) => TITLES.find((t) => name.endsWith(t) && name.length > t.length) ?? "";

/** 去掉「老」和称呼；两样都没有时返回 null。 */
export function withoutTitle(name: string): string | null {
  const rest = name.slice(0, name.length - titleOf(name).length).replace(/^老(?=.)/, "");
  return rest === name ? null : rest;
}

/** 一个角色的另一种叫法。 */
export interface Alias {
  person: Pick<Person, "main" | "name" | "words" | "total">;
  reason: string;
  /** 正文里连写的全名。 */
  full?: string;
  /** 正文里有，名单里没有。 */
  unlisted?: true;
  /** AI 找到的（ADR 0017）：一句原文，和里面的两个名字。 */
  found?: Pick<FoundAlias, "a" | "b" | "quote">;
  /** 规则已经认出和 person 是同一个人的，一起合并。 */
  together?: Alias[];
  /** 原文说的是这个叫法，不是这一组的角色：它不合并时，也不能合并 person。 */
  via?: Alias["person"];
}

/** 一个角色，和可能也是这个人的叫法。 */
export interface Group {
  to: Person;
  aliases: Alias[];
}

/** 一条规则找到的：from 可能就是 to。 */
interface Hint extends Omit<Alias, "person"> {
  from: Alias["person"];
  to: Person;
}

type Apart = (a: Alias["person"], b: Alias["person"]) => boolean;

/**
 * 从名单里找可能是同一个人的几行（ADR 0017）。只看前 end 章，不透露后面的内容。
 * joined 是正文里连写的全名，ranks 是姓加排行的叫法，found 是 AI 找到的别称。
 */
export function suggestGroups(listed: Person[], { joined = {}, ranks = {}, found = [] }: { joined?: Record<string, number[]>; ranks?: PeopleCounts["ranks"]; found?: FoundAlias[] }, people: BookPeople, end: number): Group[] {
  const isApart = apartIn(people);
  // 名单里已经有的、并进别人的和移除过的，不算「名单里没有」。
  const known = new Set([...allNames(people), ...Object.keys(people.merged), ...Object.values(people.merged), ...people.removed]);
  const hints = new Map<string, Hint>();
  for (const hint of [...byRank(listed, ranks, known, end, isApart), ...byTitle(listed), ...byGivenName(listed), ...byFullName(listed, joined, end, isApart)]) {
    // 一个叫法只提示一次；两行互相指着时，用先找到的。
    if (!isApart(hint.from, hint.to) && !hints.has(hint.from.main) && hints.get(hint.to.main)?.to !== hint.from) hints.set(hint.from.main, hint);
  }
  // 「砚秋先生」是砚秋，砚秋是沈砚秋：都归到沈砚秋。绕回来的不提示。
  const chains = [...hints.values()].flatMap((hint) => {
    let to = hint.to;
    const seen = new Set([hint.from.main]);
    while (hints.has(to.main) && !seen.has(to.main)) {
      seen.add(to.main);
      to = hints.get(to.main)!.to;
    }
    return seen.has(to.main) ? [] : [{ hint, to, depth: seen.size }];
  });
  const groups = new Map<Person, Alias[]>();
  for (const { hint: { from: person, to: direct, ...hint }, to } of chains.sort((a, b) => a.depth - b.depth)) {
    const group = groups.get(to) ?? [];
    // 中间那个叫法没进组，靠它连上的也不进。
    if (direct !== to && !group.some((a) => a.person === direct)) continue;
    // 说过不是同一个人的，也不能一起并进第三个人。
    if (isApart(person, to) || group.some((a) => isApart(person, a.person))) continue;
    groups.set(to, [...group, { person, ...hint }]);
  }
  return [...withFound(groups, listed, found.filter((f) => f.order < end), known, isApart, end)]
    .map(([to, aliases]) => ({ to, aliases: aliases.sort((a, b) => b.person.total - a.person.total) }))
    .sort((a, b) => b.aliases.length - a.aliases.length || b.to.total - a.to.total);
}

/** 加上 AI 找到的。规则的分组不动，AI 说的是「规则认出的整体」：格雷和洛维安连写成全名时，「洛维安是旅人」连同格雷一起算。 */
function withFound(groups: Map<Person, Alias[]>, listed: Person[], found: FoundAlias[], known: Set<string>, isApart: Apart, end: number): Map<Person, Alias[]> {
  const rowOf = (word: string) => listed.find((p) => p.words.includes(word));
  const parent = new Map<string, { to: Person; direct: Person; alias: Alias }>();
  /** 每个整体里的所有叫法。 */
  const members = new Map<string, Alias["person"][]>();
  const membersOf = (p: Alias["person"]) => members.get(p.main) ?? [p, ...(groups.get(p as Person) ?? []).map((a) => a.person)];
  /** 规则认出的整体的主名。 */
  const unitOf = (p: Person) => [...groups].find(([, aliases]) => aliases.some((a) => a.person === p))?.[0] ?? p;
  const rootOf = (p: Person): Person => {
    const unit = unitOf(p);
    const to = parent.get(unit.main)?.to;
    return to ? rootOf(to) : unit;
  };
  const totalOf = (f: FoundAlias) => Math.max(0, ...[rowOf(f.a), rowOf(f.b)].map((p) => (p ? unitOf(p).total : 0)));
  // 名单外的叫法，规则已经列出的不再列。
  const ruled = new Set([...groups.values()].flat().map((a) => a.person.main));
  // 先连出现多的，少绕一个中间的叫法。
  for (const { a, b, quote, row, full } of [...found].sort((x, y) => totalOf(y) - totalOf(x))) {
    const [rowA, rowB] = [rowOf(a), rowOf(b)];
    if (!rowB) continue;
    let from: Alias["person"];
    let to = rootOf(rowB);
    let direct = rowB;
    if (rowA) {
      from = rootOf(rowA);
      if (from === to) continue;
      // 并进出现多的那个；知道哪个是姓名时，并进姓名。
      if (!(full && from === rowA) && from.total > to.total) [from, to, direct] = [to, from as Person, rowA];
    } else {
      // 名单里有、但还没读到或移除过的，不提示。
      if (!row || known.has(a) || ruled.has(a) || parent.has(a)) continue;
      from = { main: a, name: a, words: [a], total: countUntil(row, end) };
    }
    if (membersOf(from).some((x) => membersOf(to).some((y) => isApart(x, y)))) continue;
    members.set(to.main, [...membersOf(to), ...membersOf(from)]);
    const together = groups.get(from as Person);
    parent.set(from.main, { to, direct, alias: { person: from, reason: "", found: { a, b, quote }, ...(together && { together }), ...(!rowA && { unlisted: true as const }) } });
  }
  const all = new Map(groups);
  for (const { to, direct, alias } of parent.values()) {
    const root = rootOf(to);
    // 原文说的那一行在别的整体里时，勾选的是那个整体。
    const via = unitOf(direct) === root ? direct : unitOf(direct);
    all.set(root, [...(all.get(root) ?? []), via === root ? alias : { ...alias, via }]);
  }
  return all;
}

/** 所有者说过两行不是同一个人。记下的名字后来可能并进了别人，按现在的主名比。 */
function apartIn({ apart, merged }: BookPeople): Apart {
  const has = (p: Alias["person"], word: string) => p.main === (merged[word] ?? word) || p.words.includes(word);
  return (a, b) => !!apart?.some(([x, y]) => (has(a, x) && has(b, y)) || (has(a, y) && has(b, x)));
}

/** 改名单之前找到的提示里，还没处理的那些：重新统计完之前先显示它们。 */
export function unsettled(groups: Group[], people: BookPeople): Group[] {
  const isApart = apartIn(people);
  const isGone = (word: string) => Object.hasOwn(people.merged, word) || people.removed.includes(word);
  return groups.flatMap(({ to, aliases }) => {
    const left = isGone(to.main) ? [] : aliases.filter(({ person }) => !isGone(person.main) && !isApart(person, to));
    return left.length > 0 ? [{ to, aliases: left }] : [];
  });
}

/** 合并后可以显示的名字，「合并」用第一个：所有者起过的，正文里的全名，再是各个叫法。 */
export function namesFor(to: Person, aliases: readonly Alias[]): string[] {
  const rows = [to, ...aliases.map((a) => a.person)];
  const labels = rows.filter((p) => !p.words.includes(p.name));
  return [...new Set([...labels.map((p) => p.name), ...aliases.flatMap((a) => a.full ?? []), ...rows.map((p) => p.name)])];
}

const countUntil = (row: readonly number[], end: number) => {
  let count = 0;
  for (let i = 0; i < row.length && row[i]! < end; i += 2) count += row[i + 1]!;
  return count;
};

/** 像完整的姓名：不带称呼、「小、阿」，也不是排行。 */
const isPlain = (word: string) => withoutTitle(word) === null && !/^[小阿]/.test(word) && !parseRank(word);
const hasSurname = (word: string) => SURNAMES.includes(word[0]!);

/** 是某个人自己的姓名，数同姓的人时要算上。「沈文君」虽然以「君」结尾，也是；「沈会长」「沈晚母亲」和已经有沈晚时的「沈晚先生」不是。 */
function isFullName(word: string, words: Set<string>): boolean {
  if (parseRank(word)) return false;
  const bare = withoutTitle(word);
  return bare === null || (bare.length > 1 && !isRanked(bare) && !words.has(bare) && !KIN.includes(titleOf(word)));
}

const MALE = "哥爷弟少";
const FEMALE = "姐妹";
const genderOf = (title: string) => [MALE, FEMALE].find((t) => title && t.includes(title));

/** 「九哥」「老九」「沈九爷」：正文里有「沈九爷」，名单里姓沈的只有一个。 */
function byRank(people: Person[], ranks: Record<string, number[]>, known: Set<string>, end: number, isApart: Apart): Hint[] {
  const counts = new Map(Object.entries(ranks).map(([word, row]) => [word, countUntil(row, end)] as const));
  const words = new Set(people.flatMap((p) => p.words));
  const found = people.flatMap((from) => {
    const parsed = from.words.map(parseRank).find((r) => r);
    if (!parsed) return [];
    // 「九姐」不看「沈九爷」；「老九」都看。「三叔」是长辈，常和主角同姓，只在名单里就有「沈三」时才配。
    const isElder = parsed.title === "叔";
    const titles = isElder ? "叔" : (genderOf(parsed.title) ?? MALE + FEMALE);
    const [best, next] = [...(parsed.surname ?? SURNAMES)]
      .map((surname) => {
        const forms = [...titles].map((t) => surname + parsed.rank + t).sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0));
        return { short: surname + parsed.rank, form: forms[0]!, count: forms.reduce((sum, f) => sum + (counts.get(f) ?? 0), 0) };
      })
      .sort((a, b) => b.count - a.count);
    if (!best || best.count < MIN_RANKED || best.count < (next?.count ?? 0) * CLEAR_RANK) return [];
    // 名单里就有「沈九」时，「九哥」说的是他。
    const listed = people.filter((p) => p.words.includes(best.short));
    if (isElder && listed.length === 0) return [];
    const isMatch = (w: string) => w.length >= 2 && w.length <= 4 && w[0] === best.short[0] && isFullName(w, words);
    const hits = listed.length > 0 ? listed : people.filter((p) => p.words.some(isMatch));
    const [to] = hits;
    // 说过不是的，不再算进下面的冲突。
    if (hits.length !== 1 || !to || isApart(from, to)) return [];
    const start = `正文里有「${best.form}」这类叫法 ${best.count} 次，名单里`;
    const reason = listed.length > 0 ? `${start}有「${best.short}」。` : `${start}姓${best.short[0]}的只有「${to.words.find(isMatch)}」。`;
    const hints: Hint[] = to === from || from.words.some(isPlain) ? [] : [{ from, to, reason }];
    const total = counts.get(best.short) ?? 0;
    // 「周三」多半是星期。
    if (listed.length === 0 && !known.has(best.short) && best.short[0] !== "周" && total >= MIN_RANKED) hints.push({ from: { main: best.short, name: best.short, words: [best.short], total }, to, reason, unlisted: true });
    return [{ to, rank: parsed.rank, gender: genderOf(parsed.title), hints }];
  });
  // 「六哥」「九哥」或「九哥」「九姐」对上同一个人：至少有一个不是，都不提示。
  const clashes = (key: "rank" | "gender", to: Person) => new Set(found.flatMap((f) => (f.to === to && f[key] ? [f[key]] : []))).size > 1;
  return found.flatMap(({ to, hints }) => (clashes("rank", to) || clashes("gender", to) ? [] : hints));
}

/** 去掉称呼后，对得上一个人。 */
function byTitle(people: Person[]): Hint[] {
  const words = new Set(people.flatMap((p) => p.words));
  return people.flatMap((from) => {
    const name = from.words[0]!;
    const rest = withoutTitle(name);
    // 这一行已经有不带称呼的名字，不用再找。「大哥」「三叔」「沈二叔」去掉称呼剩下的不是名字。
    if (rest === null || parseRank(name) || isRanked(rest) || from.words.some((w) => withoutTitle(w) === null)) return [];
    if (rest.length === 1 && !hasSurname(rest)) return [];
    const title = titleOf(name);
    if (rest.length === 1 && GENERIC.includes(title)) return [];
    const kin = [[...MOTHER, ...WIFE, "阿姨"], FATHER].find((k) => k.includes(title));
    if (kin && !(title === "夫人" && words.has(rest))) return byKin(people, from, rest, kin, words);
    // 「林叔」和「林同学」只有姓，谁也说明不了谁。以它结尾、只多一个字时要是姓：「安娜小姐」不是「丽安娜」。
    const isPart = (w: string) => w.startsWith(rest) || (!!title && rest.length > 1 && w.endsWith(rest) && (w.length > rest.length + 1 || hasSurname(w)));
    const isMatch = (w: string) => w === rest || (isPart(w) && withoutTitle(w) !== rest && isFullName(w, words));
    // 名单里就有「砚秋」时，「砚秋先生」说的是他。
    const exact = people.filter((p) => p !== from && p.words.includes(rest));
    const hits = exact.length > 0 ? exact : people.filter((p) => p !== from && p.words.some(isMatch)).sort((a, b) => b.total - a.total);
    const [to, ...others] = hits;
    // 同姓的不止一个时猜不准，不提示。
    if (!to || (others.length > 0 && !(PEER.includes(title) && to.total > CLEAR_PEER * others.reduce((sum, p) => sum + p.total, 0)))) return [];
    const part = title ? "称呼" : "「老」";
    if (to.words.includes(rest)) return [{ from, to, reason: `去掉${part}就是「${rest}」。` }];
    const full = to.words.find(isMatch)!;
    return [{ from, to, reason: `去掉${part}是「${rest}」，名单里以它${full.startsWith(rest) ? "开头" : "结尾"}的姓名${others.length > 0 ? "出现最多的是" : "只有"}「${full}」。` }];
  });
}

/** 「白石母亲」和「白石太太」：同一家的同一类亲属称呼。「林晚母亲」和「林晚太太」不是，那里的名字是一个人的全名。 */
function byKin(people: Person[], from: Person, rest: string, kin: string[], words: Set<string>): Hint[] {
  if (rest.length < 2 || words.has(rest)) return [];
  const [to, ...others] = people.filter((p) => p !== from && p.words.some((w) => kin.includes(titleOf(w)) && withoutTitle(w) === rest));
  return to && others.length === 0 && to.total >= from.total ? [{ from, to, reason: `两个名字去掉称呼都是「${rest}」。` }] : [];
}

/** 只叫名：「砚秋」是沈砚秋，「阿秋」「小秋」也是。两个字以上的名，前面要是常见的姓，「阿尔德」不是「费尔德」。 */
function byGivenName(people: Person[]): Hint[] {
  return people.flatMap((from) => {
    const name = from.words[0]!;
    if (withoutTitle(name) !== null || parseRank(name)) return [];
    const given = name.replace(/^[小阿](?=.)/, "");
    // 「小王」的王多半是姓。
    if (given.length === 1 && hasSurname(given)) return [];
    const isMatch = (w: string) => (given.length > 1 ? w.length === given.length + 1 && hasSurname(w) : w.length >= 2 && w.length <= 4);
    // 名字以它结尾的都算：「欧阳砚秋」虽然不提示，也让「砚秋」猜不准。
    const isRival = (w: string) => w !== name && w.length > given.length && w.endsWith(given) && isPlain(w);
    if (from.words.some(isRival)) return [];
    const rivals = people.flatMap((p) => (p === from ? [] : p.words.filter(isRival).map((full) => ({ p, full }))));
    // 「砚秋」和「沈砚秋」都叫「阿秋」：说的是同一个人，留下长的。
    const longest = rivals.filter(({ full }) => !rivals.some((x) => x.full !== full && x.full.endsWith(full)));
    const hit = longest.find(({ full }) => isMatch(full));
    const others = longest.filter(({ p }) => p !== hit?.p);
    // 只剩一个字时容易碰巧，要求对方更常出现。
    if (!hit || others.length > 0 || (given.length === 1 && hit.p.total <= from.total)) return [];
    const { p: to, full } = hit;
    return [{ from, to, reason: `${given === name ? "" : `「${given}」`}是「${full}」的名，名单里没有别人叫这个。` }];
  });
}

/** 正文把两个名字连写成全名。 */
function byFullName(people: Person[], forms: Record<string, number[]>, end: number, isApart: Apart): Hint[] {
  const rowOf = (word: string) => people.find((p) => p.words.includes(word));
  const found = Object.entries(forms).flatMap(([form, row]) => {
    const count = countUntil(row, end);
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
          reason: `原文把两个名字连写成「${form}」，共 ${count.toLocaleString("zh-CN")} 次，占「${from.name}」出现次数的 ${share}%。`,
        },
      ];
    });
}

/** 可能指不同角色的叫法，和它可能指的人。 */
export interface Ambiguous {
  word: string;
  /** 已经合并进这个人。 */
  mergedInto?: Person;
  options: { person: Person; name: string; quote: string }[];
}

/** AI 认为有时指不同的人的叫法里，还要提醒的那些。只看前 end 章；说过不是的不算，剩下不到两个人就不提醒。 */
export function findAmbiguous(listed: Person[], mixed: readonly MixedName[], people: BookPeople, end: number): Ambiguous[] {
  const rowOf = (word: string) => listed.find((p) => p.words.includes(word));
  const isOf = (p: Person, word: string) => p.main === (people.merged[word] ?? word) || p.words.includes(word);
  return mixed.flatMap(({ word, options }) => {
    const row = rowOf(word);
    if (!row) return [];
    // 按人比较：记下的名字后来可能并进了别人。
    const isApart = (person: Person) => person !== row && !!people.apart?.some(([a, b]) => (a === word && isOf(person, b)) || (b === word && isOf(person, a)));
    const left = new Map<Person, Ambiguous["options"][number]>();
    for (const { name, quote, order } of options) {
      const person = order < end ? rowOf(name) : undefined;
      if (person && !isApart(person) && !left.has(person)) left.set(person, { person, name, quote });
    }
    return left.size > 1 ? [{ word, ...(row.words.length > 1 && { mergedInto: row }), options: [...left.values()] }] : [];
  });
}

/** 不再提醒：记下这个叫法不专指其中任何一个人；已经合并的，只和另外的人分开。 */
export const settleAmbiguous = (people: BookPeople, { word, mergedInto, options }: Ambiguous): BookPeople => ({
  ...people,
  apart: [...(people.apart ?? []), ...options.filter((o) => o.person !== mergedInto).map(({ name }): [string, string] => [word, name])],
});

/** 记下这些叫法和 to 不是同一个人。 */
export const keepApart = (people: BookPeople, to: Person, aliases: readonly Alias[]): BookPeople =>
  aliases.length > 0 ? { ...people, apart: [...(people.apart ?? []), ...aliases.map(({ person }): [string, string] => [person.main, to.main])] } : people;
