import { parseRank } from "@/lib/names";
import { withoutTitle } from "@/lib/same-person";

// AI 查找别称（ADR 0017）：两两配对太多，先用统计挑出正文里有线索的，每对附几句原文给 AI 判断。

export interface AliasPair {
  a: string;
  b: string;
  /** 第一句给所有者看。 */
  quotes: Quote[];
  /** a 是名单外的称号（「“夜莺”沈砚秋」），这是它在各章的次数：[章节序号, 次数, …]。 */
  row?: number[];
}
interface Quote {
  text: string;
  /** 在第几章。 */
  order: number;
}

/** 两个名字中间有这些词，可能在说同一个人。 */
const LINK = /就是|正是|即是|便是|其实是|真名|本名|原名|化名|自称|绰号|外号|代号|人称|又名|又叫|名叫|叫做|叫作|身份|伪装|假扮|扮演|马甲/;
const LINK_GAP = 14;
/** 中间只有引号、括号或空格。用点连起来的是全名，另有规则。 */
const NEAR = /^[“”‘’"「」『』《》【】（）()\s]{0,3}$/;
/** 偶尔紧挨一次多半是并列。 */
const MIN_NEAR = 2;
/** 称号要紧跟同一个名字这么多次：少的多半是职业或形容。 */
const MIN_TITLE = 20;
/** 另一个人也有这个称号，出现这么多次就算两个人共用。 */
const MIN_SHARED = 3;
const MAX_QUOTES = 4;
const QUOTE_AROUND = 22;
const QUOTE_CHARS = 90;

const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const cut = (text: string, from: number, to: number) => text.slice(Math.max(0, from - QUOTE_AROUND), to + QUOTE_AROUND).replace(/\s+/g, " ").trim().slice(0, QUOTE_CHARS);

interface Found extends AliasPair {
  near: number;
  links: number;
  /** 称号、昵称和有说明的，比只是紧挨着的更可能是别称，排在前面。 */
  strong: boolean;
}

/** 可能是同一个人的 limit 对名字，最像的在前。people 是名单里的每个人（一组名字）。 */
export function findAliasPairs(chapters: readonly string[], people: readonly (readonly string[])[], limit: number): AliasPair[] {
  const owner = new Map(people.flatMap((words, i) => words.map((w) => [w, i] as const)));
  const names = [...owner.keys()].sort((a, b) => b.length - a.length);
  if (names.length === 0) return [];
  const any = names.map(escape).join("|");
  const nameOf = new RegExp(any, "g");
  const titled = new RegExp(`[“「‘『]([\\u4e00-\\u9fff]{1,6})[”」’』]的?(${any})`, "g");

  const pairs = new Map<string, Found>();
  const get = (a: string, b: string, strong = false) => {
    const key = [a, b].sort().join("\n");
    const pair: Found = pairs.get(key) ?? { a, b, quotes: [], near: 0, links: 0, strong };
    pairs.set(key, pair);
    return pair;
  };
  // 昵称、称呼与姓名有相同的字：「小贤」和「徐贤」。
  const similar = names.flatMap((nick) => {
    const rest = parseRank(nick) ? null : (withoutTitle(nick) ?? (/^[小阿]./.test(nick) ? nick.slice(1) : null));
    if (!rest || rest.length > 2) return [];
    return names.filter((n) => owner.get(n) !== owner.get(nick) && n.includes(rest) && withoutTitle(n) === null && !/^[小阿老]/.test(n)).map((name) => ({ nick, name, quotes: [] as Quote[] }));
  });
  const titles = new Map<string, Map<number, { count: number; name: string; quotes: Quote[] }>>();

  chapters.forEach((text, order) => {
    for (const paragraph of text.split("\n")) {
      for (const { index, 0: all, 1: title, 2: name } of paragraph.matchAll(titled)) {
        if (owner.has(title!)) continue;
        const people = titles.get(title!) ?? new Map();
        const found = people.get(owner.get(name!)!) ?? { count: 0, name: name!, quotes: [] };
        found.count++;
        if (found.quotes.length < MAX_QUOTES) found.quotes.push({ text: cut(paragraph, index, index + all.length), order });
        titles.set(title!, people.set(owner.get(name!)!, found));
      }
      for (const sentence of paragraph.split(/(?<=[。！？!?])/)) {
        const hits = [...sentence.matchAll(nameOf)];
        hits.slice(1).forEach((hit, i) => {
          const last = hits[i]!;
          if (owner.get(last[0]) === owner.get(hit[0])) return;
          const gap = sentence.slice(last.index + last[0].length, hit.index);
          const isNear = NEAR.test(gap);
          if (!isNear && !(gap.length <= LINK_GAP && LINK.test(gap))) return;
          const pair = get(last[0], hit[0]);
          const quote = { text: cut(sentence, last.index, hit.index + hit[0].length), order };
          // 有说明的句子放前面，各按出现的先后：在读的书只有读到第一句才提示。
          pair.quotes.splice(isNear ? pair.quotes.length : pair.links, 0, quote);
          pair.quotes.length = Math.min(pair.quotes.length, MAX_QUOTES);
          if (isNear) pair.near++;
          else pair.links++;
        });
      }
      for (const { nick, name, quotes } of similar) {
        if (quotes.length >= 2 || !paragraph.includes(nick) || !paragraph.includes(name)) continue;
        const [i, j] = [paragraph.indexOf(nick), paragraph.indexOf(name)];
        const isClose = Math.abs(i - j) < 60;
        quotes.push({ order, text: isClose ? cut(paragraph, Math.min(i, j), Math.max(i + nick.length, j + name.length)) : cut(paragraph, i, i + nick.length) });
      }
    }
  });

  for (const [key, pair] of pairs) if (pair.near < MIN_NEAR && pair.links === 0) pairs.delete(key);
  for (const { nick, name, quotes } of similar) {
    const pair = get(nick, name, true);
    // 紧挨或有说明的句子更有用，已经有就不换。
    if (pair.quotes.length === 0) pair.quotes = [...quotes, ...[sample(chapters, nick, 0.3), sample(chapters, nick, 0.7), sample(chapters, name, 0.5)].flatMap((q) => q ?? [])].slice(0, MAX_QUOTES);
    pair.strong = true;
  }
  const wanted: Found[] = [];
  for (const [title, people] of titles) {
    const [best, ...others] = [...people.values()].sort((a, b) => b.count - a.count);
    if (best!.count >= MIN_TITLE && !others.some((o) => o.count >= MIN_SHARED)) wanted.push({ a: title, b: best!.name, quotes: best!.quotes, near: best!.count, links: 0, strong: true, row: [] });
  }
  const score = (p: Found) => (p.strong || p.links > 0 ? 1e6 : 0) + p.near * 2 + p.links * 3;
  const chosen = [...pairs.values(), ...wanted].filter((p) => p.quotes.length > 0).sort((x, y) => score(y) - score(x)).slice(0, limit);

  const rows = new Map(chosen.flatMap((p) => (p.row ? [[p.a, p.row] as const] : [])));
  if (rows.size > 0) {
    const pattern = new RegExp([...rows.keys()].sort((a, b) => b.length - a.length).join("|"), "g");
    chapters.forEach((text, order) => {
      for (const [word] of text.matchAll(pattern)) {
        const row = rows.get(word)!;
        if (row.at(-2) === order) row[row.length - 1]!++;
        else row.push(order, 1);
      }
    });
  }
  return chosen.map(({ a, b, quotes, row }) => ({ a, b, quotes, ...(row && { row }) }));
}

/** 从全书 at 处（0～1）往后第一次出现的上下文，后面没有时从头找。 */
function sample(chapters: readonly string[], word: string, at: number): Quote | null {
  for (let i = 0; i < chapters.length; i++) {
    const order = (Math.floor(chapters.length * at) + i) % chapters.length;
    const index = chapters[order]!.indexOf(word);
    if (index >= 0) return { text: cut(chapters[order]!, index, index + word.length), order };
  }
  return null;
}
