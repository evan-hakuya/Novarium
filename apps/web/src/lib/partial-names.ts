import { escape, parseRank, SURNAMES } from "@/lib/names";
import { DOUBLE_SURNAMES } from "@/lib/more-names";
import { withoutTitle } from "@/lib/same-person";

// AI 查找别称（ADR 0017）：「沈总」「沈父」这样不完整的叫法，同姓有几个人时规则不敢猜，列出能对上的姓名让 AI 选。

export interface PartialName {
  word: string;
  /** 能对上的姓名，一个人只列一个。 */
  options: string[];
  quotes: PartialQuote[];
}
export interface PartialQuote {
  text: string;
  /** 在第几章。 */
  order: number;
  /** 这句里和叫法一起出现的是第几个姓名，可能有几个；只有叫法自己时为空。 */
  options: number[];
}

const KIN = /^(.{1,3}?)(?:父亲|母亲|爸爸|妈妈|老爸|老妈|父|母|爸|妈|警官|经理|秘书|司机)$/;
const SURNAME = new RegExp(`^(?:[${SURNAMES}]|${DOUBLE_SURNAMES})$`);
const MAX_OPTIONS = 6;
/** 例句太少时，换几句把握就差很多（实测见 docs/agents/workers-ai.md）。由能对上的姓名平分。 */
const MAX_NEAR_QUOTES = 12;
const ALONE = 2;
/** 前后几段内一起出现才算有关。 */
const NEAR = 2;
const BEFORE = 25;
const AFTER = 45;

/** 去掉称呼、「小、阿、老」后剩下的字；本来就是姓名时为 null。 */
function coreOf(word: string): string | null {
  if (parseRank(word)) return null;
  return KIN.exec(word)?.[1] ?? withoutTitle(word) ?? /^[小阿](.+)$/.exec(word)?.[1] ?? null;
}

/** 名单里不完整的叫法，各附能对上的姓名和两者相邻出现的原文，最多 limit 个。people 是名单里的每个人（一组名字）。 */
export function findPartialNames(chapters: readonly string[], people: readonly (readonly string[])[], limit: number): PartialName[] {
  const owner = new Map(people.flatMap((words, i) => words.map((w) => [w, i] as const)));
  const names = [...owner.keys()];
  const hasSurname = (w: string) => SURNAMES.includes(w[0]!);
  const others = (w: string, test: (n: string) => boolean) => names.some((n) => n !== w && test(n));
  const fulls = names.filter((w) => {
    if (w.length < 2 || parseRank(w)) return false;
    // 名单有「沈砚秋」时，「砚秋」只是名，不当作姓名。
    if (others(w, (n) => n.endsWith(w) && SURNAME.test(n.slice(0, -w.length)))) return false;
    // 「小野澄子」是姓名；有「沈砚秋」时，「小秋」不是。
    if (/^[小阿]/.test(w)) return !others(w, (n) => n.endsWith(w.slice(1)) || n.startsWith(w.slice(1)));
    // 「沈文君」是姓名；有「白石凛」时，「白石君」不是。
    return coreOf(w) === null || (/^..君$/.test(w) && hasSurname(w) && !others(w, (n) => n.startsWith(w.slice(0, 2)) && !n.startsWith(w)));
  });
  const asked = [...owner.keys()].flatMap((word) => {
    const core = coreOf(word) ?? (word.length === 2 ? word : null);
    if (!core) return [];
    // 只有名的（「砚秋」）只看结尾；去掉称呼的，姓和名都可能。
    const fits = fulls.filter((n) => n !== word && (n.endsWith(core) || (core !== word && n.startsWith(core))));
    // 都是自己人时不用问。已经合并的也要问：它可能还指别人。
    return fits.some((n) => owner.get(n) !== owner.get(word)) ? [{ word, fits }] : [];
  });
  if (asked.length === 0) return [];

  const wanted = [...new Set(asked.flatMap(({ word, fits }) => [word, ...fits]))].sort((a, b) => b.length - a.length);
  // 长的在前：「沈总管」不算「沈总」。
  const pattern = new RegExp([...new Set([...wanted, ...owner.keys()])].sort((a, b) => b.length - a.length).map(escape).join("|"), "g");
  const paragraphs = chapters.flatMap((text, order) => text.split("\n").map((line) => ({ text: line.trim(), order }))).filter((p) => p.text);
  /** 每个名字在哪些段出现，和它在段里的位置。 */
  const at = new Map(wanted.map((w) => [w, new Map<number, number>()]));
  paragraphs.forEach(({ text }, i) => {
    for (const { 0: w, index } of text.matchAll(pattern)) {
      const places = at.get(w);
      if (places && !places.has(i)) places.set(i, index);
    }
  });
  const show = (i: number, word: string) => {
    const from = Math.max(0, at.get(word)!.get(i)! - BEFORE);
    return paragraphs[i]!.text.slice(from, from + BEFORE + word.length + AFTER).replace(/\s+/g, " ");
  };

  return asked
    .flatMap(({ word, fits }) => {
      const own = [...at.get(word)!.keys()];
      if (own.length === 0) return [];
      const near = fits.map((name) => {
        const places = at.get(name)!;
        const hits = own.flatMap((i) => {
          for (let d = 0; d <= NEAR; d++) for (const j of [i + d, i - d]) if (places.has(j) && paragraphs[j]!.order === paragraphs[i]!.order) return [{ i, j, d }];
          return [];
        });
        return { name, hits, total: places.size };
      });
      const seen = new Set<number>();
      const options = near
        .sort((a, b) => b.hits.length - a.hits.length || b.total - a.total)
        .filter(({ name }) => !seen.has(owner.get(name)!) && seen.add(owner.get(name)!))
        .slice(0, MAX_OPTIONS);
      const n = Math.floor(MAX_NEAR_QUOTES / options.length);
      const quotes = options.flatMap(({ name, hits }, option) =>
        // 从前到后分成 n 份，各取两者离得最近的一处。
        Array.from({ length: n }, (_, k) => hits.slice(Math.floor((hits.length * k) / n), Math.floor((hits.length * (k + 1)) / n)).sort((a, b) => a.d - b.d)[0]).flatMap((hit): PartialQuote[] => {
          if (!hit) return [];
          const { i, j } = hit;
          const [first, second] = i < j ? [show(i, word), show(j, name)] : [show(j, name), show(i, word)];
          return [{ text: i === j ? joint(paragraphs[i]!.text, [at.get(word)!.get(i)!, word], [at.get(name)!.get(i)!, name]) : `${first} / ${second}`, order: paragraphs[i]!.order, options: [option] }];
        }),
      );
      const alone = Array.from({ length: ALONE }, (_, k) => own[Math.floor((own.length * (k + 1)) / (ALONE + 1))]!).map((i): PartialQuote => ({ text: show(i, word), order: paragraphs[i]!.order, options: [] }));
      // 同一句只发一次，记下它说到的每个姓名；章节取第一次出现的，读到那里就能提示。
      const texts = new Map<string, PartialQuote>();
      for (const q of [...quotes, ...alone]) {
        const same = texts.get(q.text) ?? q;
        texts.set(q.text, { ...same, order: Math.min(same.order, q.order), options: [...new Set([...same.options, ...q.options])] });
      }
      return [{ word, count: own.length, options: options.map((o) => o.name), quotes: [...texts.values()] }];
    })
    .sort((a, b) => b.count - a.count)
    .slice(0, limit)
    .map(({ word, options, quotes }) => ({ word, options, quotes }));
}

/** 两两比较说 a、b 是同一个人，和单选的回答重复或冲突时为 true：免得把两个人连起来。和别的叫法配成的对照常用。 */
export function isOverruled(a: string, b: string, partials: readonly PartialName[], picks: readonly (number | "mixed" | null)[], people: readonly (readonly string[])[]): boolean {
  return partials.some(({ word, options }, i) => {
    if (picks[i] === null || (word !== a && word !== b)) return false;
    const other = word === a ? b : a;
    return picks[i] === "mixed" || (people.find((words) => words.includes(other)) ?? [other]).some((w) => options.includes(w));
  });
}

/** 同一段里的两个名字：离得近时取一整句，远时各取一截。 */
function joint(text: string, [i, a]: [number, string], [j, b]: [number, string]): string {
  const [from, to] = [Math.min(i, j), Math.max(i + a.length, j + b.length)];
  const cut = (x: number, y: number) => text.slice(Math.max(0, x), y).replace(/\s+/g, " ");
  return to - from <= BEFORE + AFTER ? cut(from - BEFORE, to + BEFORE) : `${cut(from - BEFORE, from + AFTER)}…${cut(to - AFTER, to + BEFORE)}`;
}
