import { BOUND, escape, example, isHan, isKnownWord, isPhrase, SURNAMES, type NameCandidate } from "@/lib/names";

// 识别角色的补充（ADR 0017）：全书统计漏掉的配角和全名。混进的普通词比较多，要由 AI 再判断。

/** 说话前后常写的神态，夹在名字和动作之间。 */
const MANNER =
  // 每个词只能有一种拆法：同时写「微」和「微微」，一长串「微」会让正则卡住。
  "(?:低声|轻声|沉声|冷声|小声|大声|高声|柔声|连忙|立刻|缓缓|轻轻|突然|忽然|无奈|平静|忍不住|继续|笑着|冷冷|淡淡|再次|回头|扭头|抬头|低头|转头|偏头|认真|好奇|疑惑|惊讶|一边|刚|又|微|赶忙|赶紧|地|着)*";
const SPEAKS = `(?:小姐|先生|女士|大人)?${MANNER}(?:说|问|笑|答|喊|叹|道|回答|开口|大笑|坏笑|苦笑|冷笑|点了?点?头|摇了?摇?头|皱了?皱?眉|看着|看了|望着|沉默|愣了|抬起|转过|耸耸?肩|撇了?撇?嘴|挑了?挑?眉|吐槽|嘀咕|打断|接过|惊呼|嘟囔|解释|补充)`;
/** 紧跟着的「地、着、微、刚、道」可能是名字的最后一个字，不算断开；「道：」是动作。 */
const SPEAKS_NEXT = new RegExp(`^(?![地着微刚]|道[^：:，,。])${SPEAKS}`);
/** 段落开头、引号后面的「某某说」，和引号前面的「过了片刻，某某说：“」。 */
const SPEAKERS = [new RegExp(`(?:^|[”」])([\\u4e00-\\u9fff]{2,6}?)(?=${SPEAKS})`, "g"), new RegExp(`[，。！？；]([\\u4e00-\\u9fff]{2,6}?)(?=${SPEAKS}[^，。！？“”「」]{0,12}[：:，][“「])`, "g")];
/** 常见的复姓。「司马砚秋」不用列：「马砚秋」会补全。 */
export const DOUBLE_SURNAMES = "欧阳|上官|司徒|诸葛|慕容|端木|南宫|东方|西门|皇甫|令狐|夏侯|公孙|司空";
const MIN_SPOKEN = 3;
/** 「沈砚秋」这样的全名至少几次。 */
const MIN_FULL = 5;
const MAX_CHARS = 8;

/** 全书统计之外可能是人名的词，最多 limit 个。people 是已经认出的名字，asked 是已经判断过的词。 */
export function findMoreNames(text: string, people: readonly string[], asked: readonly string[], limit: number): NameCandidate[] {
  const seen = new Set([...asked, ...people]);
  const hasPerson = (word: string) => people.some((p) => word.includes(p) || p.includes(word));
  const found = new Map<string, NameCandidate>();
  const add = (word: string) => {
    if (!seen.has(word) && !found.has(word)) found.set(word, { word, count: text.split(word).length - 1, examples: [example(text, word, 0.3), example(text, word, 0.7)], known: isKnownWord(word) });
  };

  // 姓加已知的名：名单有「砚秋」，正文还有「沈砚秋」。
  const given = people.filter((w) => w.length > 1 && w.length < 4 && !SURNAMES.includes(w[0]!));
  if (given.length > 0) {
    const pattern = new RegExp(`(?=((?:${DOUBLE_SURNAMES}|[${SURNAMES}])(?:${[...given].sort((a, b) => b.length - a.length).map(escape).join("|")})))`, "g");
    // 「白砚秋」补成「明白砚秋」，AI 才看得出不是名字；「马砚秋」补成「司马砚秋」。
    for (const [word] of tally(text.matchAll(pattern), MIN_FULL)) {
      const whole = complete(text, word);
      // 「于砚秋」的「于」多半是介词；「上官」的「上」不是。
      if (whole !== word || !isPhrase(word) || new RegExp(`^(?:${DOUBLE_SURNAMES})`).test(word)) add(whole);
    }
  }

  // 对话前后写的说话人。
  const spoken = text.split("\n").flatMap((line) => (/[“「]/.test(line) ? SPEAKERS.flatMap((pattern) => [...line.trim().matchAll(pattern)]) : []));
  const speakers = tally(spoken, MIN_SPOKEN).flatMap(([word, count]) => {
    if (hasPerson(word)) return [];
    const whole = complete(text, word);
    return (whole === word && isPhrase(word)) || hasPerson(whole) ? [] : [{ whole, count }];
  });
  // 词典认识的多半是「点头」这样的普通词，名额不够时先去掉它们。
  for (const { whole } of speakers.sort((a, b) => Number(isKnownWord(a.whole)) - Number(isKnownWord(b.whole)) || b.count - a.count)) add(whole);
  return [...found.values()].slice(0, limit);
}

/** 每个词几次，去掉不到 min 次的，多的在前。 */
function tally(matches: Iterable<RegExpMatchArray>, min: number): [string, number][] {
  const counts = new Map<string, number>();
  for (const [, word] of matches) counts.set(word!, (counts.get(word!) ?? 0) + 1);
  return [...counts].filter(([, n]) => n >= min).sort((a, b) => b[1] - a[1]);
}

/** 某一边几乎总跟着同一个字时，把它补上：「白砚秋」左边总是「明」，其实是「明白砚秋」。 */
function complete(text: string, word: string): string {
  while (word.length < MAX_CHARS) {
    const before = new Map<string, number>();
    const after = new Map<string, number>();
    let count = 0;
    for (let i = text.indexOf(word); i >= 0; i = text.indexOf(word, i + 1)) {
      count++;
      const [left, right] = [text[i - 1], text[i + word.length]];
      if (left && isHan(left.charCodeAt(0))) before.set(left, (before.get(left) ?? 0) + 1);
      // 后面接「说」「无奈道」时，词在这里断开。
      if (right && isHan(right.charCodeAt(0)) && !SPEAKS_NEXT.test(text.slice(i + word.length, i + word.length + 12))) after.set(right, (after.get(right) ?? 0) + 1);
    }
    const always = (sides: Map<string, number>) => [...sides].find(([, n]) => n >= count * BOUND)?.[0];
    const left = always(before);
    const right = left ? undefined : always(after);
    if (!left && !right) break;
    word = (left ?? "") + word + (right ?? "");
  }
  return word;
}
