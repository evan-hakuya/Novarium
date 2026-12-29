// 角色（ADR 0017）：从整本正文里找出可能是人名的词。只用统计，不联网；普通词混在里面，由 AI 或分词词典再筛。

export interface NameCandidate {
  word: string;
  count: number;
  /** 两处例句，给 AI 判断用。 */
  examples: [string, string];
  /** 分词词典认识这个词：多半是普通词，也有恰好同形的名字。 */
  known: boolean;
  /** 以虚字开头或结尾，但那个字是词的一部分：「沈清如」。不占名额。 */
  bound?: true;
}

/** 含有这些字的几乎都是半截句子。 */
const FUNCTION = /[的了着是我你他她它们这那不没就也都很吗呢吧啊呀嘛哦过说道问把被让给什么怎]|^第|^[一二三四五六七八九十两几][个位只名]/;
/** 以这些字开头、结尾的也是，除非这个字几乎总跟着前后的词（见 isBound）。「当」常是名字的最后一个字，只管开头。 */
const FUNCTION_START = /^[在和与又再却但而若如当从对向为有要会能可还只将并已到上下来去个地得之所以及于]/;
const FUNCTION_END = /[在与又再却但而若如从对向为有要会能可还只将并已到来去个地得以及于]$/;
export const isPhrase = (word: string) => FUNCTION.test(word) || FUNCTION_START.test(word) || FUNCTION_END.test(word);
/** 词的一边这么多次都跟着同一个字，就是切错了位置，那个字也是词的一部分。 */
export const BOUND = 0.9;
const MAX_LENGTH = 6;
const EXAMPLE_CHARS = 14;
/** 「洛维安·格雷」中间的点；有的文稿写成句点。 */
export const DOTS = "·•‧・.．";
/** 名字后面常接的动作。 */
const ACTION = /^(?:(?:低声|轻声|沉声|冷声|微微|连忙|立刻|缓缓|轻轻)?(?:说|问|笑|答|喊|叹|道[：:，,。])|点了?点?头|摇了?摇?头|皱了?皱?眉|看着|看了|望着|沉默|愣了|抬起|转过|走到|站在|坐在)/;

export const isHan = (code: number) => code >= 0x4e00 && code <= 0x9fff;

let segmenter: Intl.Segmenter | null | undefined;
/** 分词词典是否把它当作一个词。浏览器没有分词器时都算不认识。 */
export function isKnownWord(word: string): boolean {
  segmenter ??= typeof Intl.Segmenter === "function" ? new Intl.Segmenter("zh", { granularity: "word" }) : null;
  return !!segmenter && [...segmenter.segment(word)].length === 1;
}

interface Found {
  word: string;
  count: number;
  bound: boolean;
  /** 前面不是汉字的次数：句首或引号后。 */
  starts: number;
  /** 前面或后面是名字中间的点的次数。 */
  dotted: number;
  /** 后面接「说」「点头」等动作的次数。 */
  acts: number;
  /** 相邻汉字的次数。 */
  left: Map<string, number>;
  right: Map<string, number>;
}

/** 相邻字有多杂：固定搭配里的半截词总跟着同一个字。标点每次都算不同的邻居，词在标点处本来就断开了。 */
function variety(neighbours: Map<string, number>, total: number): number {
  let sum = 0;
  let han = 0;
  for (const n of neighbours.values()) {
    han += n;
    sum -= (n / total) * Math.log2(n / total);
  }
  return sum + ((total - han) / total) * Math.log2(total);
}

/** 出现够多次的 2～6 字词。长词只从两个常见的短词拼出来，内存不随正文长度爆开。 */
function frequentWords(text: string, min: number): Map<string, number>[] {
  const levels: Map<string, number>[] = [];
  for (let n = 1; n <= MAX_LENGTH; n++) {
    const shorter = levels.at(-1);
    const counts = new Map<string, number>();
    for (let i = 0, run = 0; i < text.length; i++) {
      run = isHan(text.charCodeAt(i)) ? run + 1 : 0;
      if (run < n) continue;
      const word = text.slice(i - n + 1, i + 1);
      if (shorter && !(shorter.has(word.slice(0, -1)) && shorter.has(word.slice(1)))) continue;
      counts.set(word, (counts.get(word) ?? 0) + 1);
    }
    for (const [word, count] of counts) if (count < min) counts.delete(word);
    levels.push(counts);
  }
  return levels;
}

/** 找出最像人名的 limit 个词，最像的在前；其中另有同样像的 bound 词。 */
export function findNameCandidates(text: string, limit: number): NameCandidate[] {
  const total = text.length;
  const levels = frequentWords(text, Math.max(5, total / 45_000));
  const count = (word: string) => levels[word.length - 1]!.get(word) ?? 1;

  /** 「沈清如」里的「如」不是虚字：「沈清」后面几乎总是它。 */
  const isBound = (word: string, rest: string) => rest.length > 1 && count(word) >= count(rest) * BOUND;

  const found = new Map<string, Found>();
  for (const words of levels.slice(1)) {
    for (const [word, n] of words) {
      if (FUNCTION.test(word)) continue;
      const [start, end] = [FUNCTION_START.test(word), FUNCTION_END.test(word)];
      if ((start && !isBound(word, word.slice(1))) || (end && !isBound(word, word.slice(0, -1)))) continue;
      // 凝固度：各部分凑在一起的次数比随机相遇多多少倍。
      let bond = Infinity;
      for (let k = 1; k < word.length; k++) bond = Math.min(bond, (n * total) / (count(word.slice(0, k)) * count(word.slice(k))));
      if (bond > 20) found.set(word, { word, count: n, bound: start || end, starts: 0, dotted: 0, acts: 0, left: new Map(), right: new Map() });
    }
  }
  const add = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);
  for (let i = 0; i < total; i++) {
    if (!isHan(text.charCodeAt(i))) continue;
    for (let n = 2; n <= MAX_LENGTH; n++) {
      const f = found.get(text.slice(i, i + n));
      if (!f) continue;
      const before = text[i - 1] ?? "";
      const after = text[i + n] ?? "";
      if (before && isHan(before.charCodeAt(0))) add(f.left, before);
      else f.starts++;
      if (after && isHan(after.charCodeAt(0))) add(f.right, after);
      if ((before && DOTS.includes(before) && isHan(text.charCodeAt(i - 2))) || (after && DOTS.includes(after) && isHan(text.charCodeAt(i + n + 1)))) f.dotted++;
      if (ACTION.test(text.slice(i + n, i + n + 6))) f.acts++;
    }
  }

  const kept = [...found.values()].filter((f) => Math.min(variety(f.left, f.count), variety(f.right, f.count)) > 2.5);
  const byWord = new Map(kept.map((f) => [f.word, f]));
  const dropped = new Set<string>();
  for (const f of kept) {
    for (let a = 0; a < f.word.length; a++) {
      for (let b = a + 2; b <= f.word.length; b++) {
        const part = b - a < f.word.length ? byWord.get(f.word.slice(a, b)) : undefined;
        // bound 词是另外加的，不动原来的词。
        if (!part || f.bound !== part.bound) continue;
        // 大半次都出现在更长的词里：半截词。反过来，短的常见得多：长的是「看到洛维安」这样拼上去的。
        if (f.count > part.count * 0.6) dropped.add(part.word);
        else if (part.count > f.count * 4) dropped.add(f.word);
      }
    }
  }
  /** 常在句首、名字的点旁边，后面常接动作的更像人名。词典认识的词只看后两项：「虽然」也常在句首。 */
  const score = (f: Found, known: boolean) => {
    const acting = Math.min(1, (f.acts / f.count) * 10);
    return (f.starts * Math.sqrt(f.starts / f.count) + f.dotted * 3) * (known ? acting * acting * 0.5 : 0.2 + acting);
  };
  let room = limit;
  return kept
    .filter((f) => !dropped.has(f.word))
    .map((f) => {
      const known = isKnownWord(f.word);
      return { f, known, score: score(f, known) };
    })
    .sort((a, b) => b.score - a.score)
    .filter(({ f }) => room > 0 && (f.bound || room--))
    .map(({ f, known }) => ({ word: f.word, count: f.count, known, ...(f.bound && { bound: true as const }), examples: [example(text, f.word, 0.3), example(text, f.word, 0.7)] }));
}

/** 全书 at 处（0～1）之后第一次出现的上下文；后面没有时从头找。 */
export function example(text: string, word: string, at: number): string {
  const from = text.indexOf(word, Math.floor(text.length * at));
  const i = from < 0 ? text.indexOf(word) : from;
  return text.slice(Math.max(0, i - EXAMPLE_CHARS), i + word.length + EXAMPLE_CHARS).replace(/\s+/g, " ");
}

/** 各章里由两个名字用点连成的全名，例如「洛维安·格雷」：全名 → [章节序号, 次数, …]。总共不到 min 次的不要。点的写法不同算同一个，用最常见的写法。 */
export function countJoined(chapters: readonly string[], names: readonly string[], min = 3): Record<string, number[]> {
  if (names.length < 2) return {};
  const any = `(${[...names].sort((a, b) => b.length - a.length).map(escape).join("|")})`;
  // 只向前看，「甲·乙·丙」里的「甲·乙」和「乙·丙」都算。
  const pattern = new RegExp(`(?=${any}([${DOTS}])${any})`, "g");
  type Form = { row: number[]; total: number; dots: Map<string, number> };
  const found = new Map<string, Form>();
  chapters.forEach((text, order) => {
    let last = -1;
    for (const { index, 1: a, 2: dot, 3: b } of text.matchAll(pattern)) {
      // 同一个点前面已经找到更长的名字：「丽安娜·格雷」里没有「安娜·格雷」。
      const at = index + a!.length;
      if (at === last) continue;
      last = at;
      const form: Form = found.get(`${a}\n${b}`) ?? { row: [], total: 0, dots: new Map() };
      if (form.row.at(-2) === order) form.row[form.row.length - 1]!++;
      else form.row.push(order, 1);
      form.total++;
      form.dots.set(dot!, (form.dots.get(dot!) ?? 0) + 1);
      found.set(`${a}\n${b}`, form);
    }
  });
  return Object.fromEntries(
    [...found].filter(([, { total }]) => total >= min).map(([names, { row, dots }]) => [names.replace("\n", [...dots].sort((x, y) => y[1] - x[1])[0]![0]), row]),
  );
}

/** 常见的姓。不收「费」：多半是译名的开头。 */
export const SURNAMES =
  "王李张刘陈杨黄赵周吴徐孙朱马胡郭林何高梁郑罗宋谢唐韩曹许邓萧冯曾程蔡彭潘袁于董余苏叶吕魏蒋田杜丁沈姜范江傅钟卢汪戴崔任陆廖姚方金邱夏谭韦贾邹石熊孟秦阎薛侯雷白龙段郝孔邵史毛常万顾赖武康贺严尹钱施牛洪龚肖文欧裴柳花宁乔朴全权曲易颜柯温莫冷苗路凌童季柴车焦纪舒霍岳齐沐宫冉项祝鲍葛房鲁殷简楚阮墨洛慕卓翁华宗蓝关詹申游梅盛聂桂邢佟";
/** 排行后面接的称呼。 */
const RANK_TITLES = "哥爷叔弟姐妹少";
const RANKS = "二三四五六七八九十";

/** 「九哥」「老九」「沈九爷」这样的排行；不是时为 null。「沈九」可能就是姓名，不算。 */
export function parseRank(word: string): { surname?: string; rank: string; title: string } | null {
  const match = new RegExp(`^(?:[老小阿]|([${SURNAMES}])(?=..))?([${RANKS}])([${RANK_TITLES}]?)$`).exec(word);
  return match && word.length > 1 ? { surname: match[1], rank: match[2]!, title: match[3]! } : null;
}

/** 「沈九」：姓加排行。 */
export const isRanked = (word: string) => word.length === 2 && SURNAMES.includes(word[0]!) && RANKS.includes(word[1]!);

/** 各章里姓加排行的叫法：「沈九爷」「沈九」各几次 → [章节序号, 次数, …]。带称呼的总共不到 min 次的不要：「周三」多半是星期。 */
export function countRanks(chapters: readonly string[], min = 3): Record<string, number[]> {
  const pattern = new RegExp(`([${SURNAMES}][${RANKS}])(?:([${RANK_TITLES}])|(?![${RANKS}百千万]))`, "g");
  const rows: Record<string, number[]> = {};
  const titled = new Map<string, number>();
  chapters.forEach((text, order) => {
    for (const { 0: word, 1: short, 2: title } of text.matchAll(pattern)) {
      if (title) titled.set(short!, (titled.get(short!) ?? 0) + 1);
      const row = (rows[word] ??= []);
      if (row.at(-2) === order) row[row.length - 1]!++;
      else row.push(order, 1);
    }
  });
  return Object.fromEntries(Object.entries(rows).filter(([word]) => (titled.get(word.slice(0, 2)) ?? 0) >= min));
}

export const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** 匹配同一个人的任何一个名字。长的在前；「洛维安·格雷」的两部分都是他的名字时只算一次。 */
export function namePattern(words: readonly string[]): RegExp {
  const any = `(?:${[...words].sort((a, b) => b.length - a.length).map(escape).join("|")})`;
  return new RegExp(`${any}(?:[${DOTS}]${any})*`, "g");
}

/**
 * 每个人出现在几段里、每两个人同在几段里：键「0」是第 0 个人，「0 1」是两个人，值是 [章节序号, 段数, …]。
 * others 是名单里其余的名字：「老格雷」不在 people 里时，也不把它算成「格雷」。
 */
export function countNear(chapters: readonly string[], people: readonly (readonly string[])[], others: readonly string[]): Record<string, number[]> {
  const owner = new Map<string, number>(people.flatMap((words, i) => words.map((w) => [w, i] as const)));
  const words = [...new Set([...owner.keys(), ...others])];
  if (words.length === 0) return {};
  const pattern = new RegExp(words.sort((a, b) => b.length - a.length).map(escape).join("|"), "g");
  const rows: Record<string, number[]> = {};
  const add = (key: string, order: number) => {
    const row = (rows[key] ??= []);
    if (row.at(-2) === order) row[row.length - 1]!++;
    else row.push(order, 1);
  };
  chapters.forEach((text, order) => {
    for (const paragraph of text.split("\n")) {
      const seen = [...new Set((paragraph.match(pattern) ?? []).flatMap((w) => owner.get(w) ?? []))].sort((a, b) => a - b);
      seen.forEach((i, k) => {
        add(`${i}`, order);
        for (const j of seen.slice(k + 1)) add(`${i} ${j}`, order);
      });
    }
  });
  return rows;
}

/** 每个人（一组名字）在每章出现几次。 */
export function countNames(chapters: readonly string[], people: readonly (readonly string[])[]): number[][] {
  return people.map((words) => {
    const pattern = namePattern(words);
    return chapters.map((text) => text.match(pattern)?.length ?? 0);
  });
}
