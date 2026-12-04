// AI 复核（ADR 0007）用到的行：候选行的识别与行级修正的记法。只看整理后的正文，不调用 AI。

import { LEAVE_WORDS, NOTICE_WORDS } from "./notice-words";
import { isSymbolNumberedHeading } from "./number-symbols";
import { chineseNumeralToNumber } from "./vendor/novel-processor/order";

/** 一行的类别。notice 是作者公告的标题：单独成章，不带序号（GLOSSARY「作者公告」）。 */
export type LineKind = "chapter" | "volume" | "notice" | "body";
/** 标题行的类别。 */
export type TitleKind = Exclude<LineKind, "body">;

/** 提示词改动时加 1：浏览器中缓存的旧结果随之失效。 */
export const AI_LINE_PROMPT_VERSION = 1;
/** 每次调用 clef 的题数上限（questions 的 maxProperties）。 */
export const AI_LINE_BATCH_SIZE = 64;
/** 单次复核最多判断的候选行数（10 批）。 */
export const AI_LINES_PER_RUN = 640;
/** 置信度不低于此值的结果直接采用，低于此值的交给所有者确认。 */
export const AI_CONFIDENT = 0.8;
/** 判断 1 行约占每日免费额度（10,000 Neurons）的百分比：实测 1,000 行约 45%。 */
export const AI_QUOTA_PERCENT_PER_LINE = 0.045;

/**
 * 一行在整理后正文中的标识：去掉首尾空白后的文字，加上它是第几次出现（从 0 开始）。
 * 不用行号：清洗选项改变时行号会变，文字与出现次序通常不变。
 */
export const lineId = (text: string, occurrence: number) => `${occurrence}|${text}`;

/** 行级修正与忽略记录的 key：`类别|出现次序|文字`。 */
export const lineOverrideKey = (kind: LineKind, text: string, occurrence: number) => `${kind}|${lineId(text, occurrence)}`;

/** 所有者手动修正的前缀（ADR 0008）：同一行上手动修正优先于 AI 修正。 */
const MANUAL_PREFIX = "manual|";
/** 手动行级修正的 key：`manual|类别|出现次序|文字`。 */
export const manualOverrideKey = (kind: LineKind, text: string, occurrence: number) => MANUAL_PREFIX + lineOverrideKey(kind, text, occurrence);

export function parseLineOverrideKey(
  key: string,
): { kind: LineKind; text: string; occurrence: number; id: string; manual: boolean } | null {
  const manual = key.startsWith(MANUAL_PREFIX);
  const [kind, occurrence, ...rest] = (manual ? key.slice(MANUAL_PREFIX.length) : key).split("|");
  const text = rest.join("|");
  if (!(kind === "chapter" || kind === "volume" || kind === "notice" || kind === "body") || !occurrence || !/^\d+$/.test(occurrence) || !text) {
    return null;
  }
  return { kind, text, occurrence: Number(occurrence), id: lineId(text, Number(occurrence)), manual };
}

/** 整理选项中的行级修正，按行标识索引。同一行既有手动修正又有 AI 修正时，用手动修正。 */
export function lineOverrideMap(keys: readonly string[] | undefined): Map<string, LineKind> {
  const map = new Map<string, LineKind>();
  const manual = new Set<string>();
  for (const key of keys ?? []) {
    const parsed = parseLineOverrideKey(key);
    if (!parsed || (manual.has(parsed.id) && !parsed.manual)) continue;
    map.set(parsed.id, parsed.kind);
    if (parsed.manual) manual.add(parsed.id);
  }
  return map;
}

/** 给每行编上标识：空行为 null。 */
export function lineIds(lines: readonly string[]): (string | null)[] {
  const seen = new Map<string, number>();
  return lines.map((line) => {
    const text = line.trim();
    if (!text) return null;
    const n = seen.get(text) ?? 0;
    seen.set(text, n + 1);
    return lineId(text, n);
  });
}

/** 交给 AI 判断的一行。 */
export interface CandidateLine {
  /** 行标识，见 lineId。 */
  id: string;
  text: string;
  occurrence: number;
  /** 上一行（可能是空行）。 */
  prev: string;
  /** 下一个非空行；没有时为空串。 */
  next: string;
  /** 本行与下一个非空行之间隔着空行。 */
  gap: boolean;
  /** 只按规则（不含行级修正）给出的类别。 */
  rule: LineKind;
  /** 本行在整理后正文中的起始字节，用于定位章节。 */
  byteOffset: number;
  /** 优先判断：规则最可能出错的行。单次复核有上限时先发送这些行。 */
  priority: boolean;
  /** 可疑：「AI 复核可疑行」只发送这些行，见 markSuspicious。 */
  suspicious: boolean;
}

/** 番外、后记这类非「第 N 章」的标题用词：找候选行与清洗时保持单独成行都用它。 */
const EXTRA_TITLE_WORDS = /番外|完结|后记|尾声|楔子|序章|终章/;
/** 规则判为正文、但像标题的短行：含这些词之一。 */
const NEAR_MISS_WORDS = new RegExp(`第|卷|${EXTRA_TITLE_WORDS.source}|${NOTICE_WORDS.source}`);
/** 规则判为章节、且有「第 N 章/回/节」编号的行：规则基本不会错，排在后面。 */
const NUMBERED_TITLE = /^第\s*[〇零一二两三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾佰仟\d]+\s*[章回节话]/;
const MAX_TITLE_CHARS = 40;
/** 单独成行的短行：疑似作者公告与卷名的长度上限。正文折行的片段通常更长。 */
const SHORT_LINE_CHARS = 20;

const LOOSE_NUMERAL = "〇零一二两三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾佰仟\\d";
/** 「第」+ 数字，至多一个单位字（缺失或写错），再接空白或「. 、 ：」和标题。「第99-100章」「第八百三十五、六章」这类合并章节不算。 */
const LOOSE_TITLE = new RegExp(
  `^第\\s*([${LOOSE_NUMERAL}]+)(?![-－~～、至到][${LOOSE_NUMERAL}])[^\\s${LOOSE_NUMERAL}.．、:：，,。]?[\\s.．、:：]+\\S`,
);

/**
 * 单位字缺失或写错的章节标题形状：「第一百三十二 标题」「第258掌 标题」「第128.标题」「第89种：标题」。
 * 返回其中的序号；不是这种形状、超过标题长度或以句末标点结尾时返回 null。是不是章节由调用方按序号缺口判断。
 */
export function looseTitleNumber(line: string): number | null {
  const text = line.trim();
  if ([...text].length > MAX_TITLE_CHARS || /[。，,；;]$/.test(text)) return null;
  const m = LOOSE_TITLE.exec(text);
  return m ? chineseNumeralToNumber(m[1]!) : null;
}

/** 字符串按 UTF-8 编码后的字节数，与 TextEncoder 一致（单个代理项按 U+FFFD 计 3 字节），不分配内存（#235）。 */
export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

/**
 * 候选行（GLOSSARY「候选行」）：规则已识别为章节或卷的行、规则未识别但较短且含关键词的行，以及下面两个参数带来的短行。
 * ruleKinds 是规则给出的标题行类别（行下标 → 类别）。
 * firstChapters 是规则判为第 1 章的标题行下标（含序号重置）：它前面的短行可能是规则漏判的卷名，也作为候选行。
 * longRanges 是超长章节正文的字节范围 [起, 止)：其中像标题的短行可能是规则漏判的标题（如不带「番外」的番外），也作为候选行。
 * demoted 是规则先认作标题、又因与本书标题写法不符而改为正文的行下标（如「第 N 章」书中的「1.」列表项），也作为候选行。
 */
export function candidateLines(
  lines: readonly string[],
  ruleKinds: ReadonlyMap<number, TitleKind>,
  firstChapters: Iterable<number> = [],
  longRanges: readonly (readonly [number, number])[] = [],
  demoted: Iterable<number> = [],
): CandidateLine[] {
  const ids = lineIds(lines);
  const leads = new Set<number>(demoted);
  for (const t of firstChapters) {
    const j = leadLine(lines, t);
    if (j !== null && !ruleKinds.has(j)) leads.add(j);
  }
  const candidates: CandidateLine[] = [];
  let offset = 0;
  lines.forEach((line, i) => {
    const byteOffset = offset;
    offset += utf8Length(line) + 1;
    const id = ids[i];
    if (!id) return;
    const text = line.trim();
    const rule = ruleKinds.get(i) ?? "body";
    const inLong = () => isShortLine(text) && longRanges.some(([from, to]) => byteOffset >= from && byteOffset < to);
    // 「正文」标记行不是标题也不是公告，AI 怎么判都不改变分章，不发送。
    if (TEXT_MARKER.test(text)) return;
    if (rule === "body" && (isPostscript(text) || (!looksLikeTitle(text) && !leads.has(i) && !inLong()))) return;
    let k = i + 1;
    while (k < lines.length && !lines[k]!.trim()) k++;
    candidates.push({
      id,
      text,
      occurrence: Number(id.slice(0, id.indexOf("|"))),
      prev: lines[i - 1] ?? "",
      next: lines[k] ?? "",
      gap: k > i + 1,
      rule,
      byteOffset,
      priority: rule !== "chapter" || !NUMBERED_TITLE.test(text),
      suspicious: false,
    });
  });
  return candidates;
}

/** 章节正文不到这么多字时，它的标题算可疑：请假条、感言这类作者公告通常很短。 */
export const SHORT_CHAPTER_CHARS = 500;
/**
 * 正文字数超过本书章节字数中位数这么多倍的章节是超长章节：可能有规则漏判的标题，把后面几章并了进来。
 * 用中位数而不是平均值：超长章节本身会拉高平均值。
 */
export const LONG_CHAPTER_FACTOR = 3;
/** 一个章节在可疑判断中用到的信息。 */
export interface ChapterSignal {
  title: string;
  /** 正文（不含标题行）的起始字节。 */
  byteOffset: number;
  /** 正文字数。 */
  chars: number;
  /** 这个章节涉及章节序号异常（乱序、重复编号、缺号前后）。 */
  numberAnomaly: boolean;
}

/**
 * 标出可疑的候选行（ADR 0007）：
 * 1. 优先行：规则漏判的短行，以及没有「第 N 章」编号的标题；
 * 2. 涉及章节序号异常的章节标题；
 * 3. 正文不到 SHORT_CHAPTER_CHARS 字的章节标题；
 * 4. 含作者公告用词的行，例如「第 100 章 请假」。
 * 第 1 章前的短行（见 candidateLines）规则判为正文或卷（#105），都属于第 1 类。
 * 其余编号连续、正文正常的「第 N 章」标题直接相信规则。
 */
export function markSuspicious(candidates: readonly CandidateLine[], chapters: readonly ChapterSignal[]): CandidateLine[] {
  let k = 0;
  return candidates.map((c) => {
    // 标题行所在的章节：标题相同、正文从这一行之后开始的第一个章节。两者都按位置排序。
    while (k < chapters.length && chapters[k]!.byteOffset <= c.byteOffset) k++;
    const chapter = c.rule !== "body" && chapters[k]?.title === c.text ? chapters[k] : undefined;
    const suspicious =
      c.priority ||
      NOTICE_WORDS.test(c.text) ||
      (!!chapter && (chapter.numberAnomaly || chapter.chars < SHORT_CHAPTER_CHARS));
    return { ...c, suspicious };
  });
}

/** 形状像标题：不以引号、括号开头，不以标点结尾。 */
const titleShaped = (text: string) => !/^[「『“"'‘（(【《]/.test(text) && !/[。！？!?…”」』】—，,；;：:]$/.test(text);

function looksLikeTitle(text: string): boolean {
  if ([...text].length > MAX_TITLE_CHARS) return false;
  // 数字符号序号已经说明是标题形状，「！」「？」结尾也算，与 markSymbolVolumes 一致。
  return (titleShaped(text) && NEAR_MISS_WORDS.test(text)) || (isSymbolNumberedHeading(text) && !/[。，,；;：:]$/.test(text));
}

const isShortLine = (text: string) => [...text].length <= SHORT_LINE_CHARS && titleShaped(text);

/** 章末附言：以 PS、P.S.、PPS（可带编号，如 PS2）或「注」开头，后跟冒号。它属于本章正文，不是标题或作者公告。 */
const isPostscript = (text: string) => /^(?:p{1,2}\.?\s*s\.?\s*\d*|注)\s*[:：]/i.test(text);

/** 单独一行的「正文」「正文卷」：正文开始的标记。后面没有内容时不成为章节（见 chapterSegments），也不是候选行。 */
export const TEXT_MARKER = /^正文卷?$/;

/** 标题行 t 前面最近的非空行，是不超过 20 字、形状像标题的短行（附言除外）时返回它的下标，否则返回 null。 */
export function leadLine(lines: readonly string[], t: number): number | null {
  let j = t - 1;
  while (j >= 0 && !lines[j]!.trim()) j--;
  const text = lines[j]?.trim() ?? "";
  return j >= 0 && isShortLine(text) && !isPostscript(text) ? j : null;
}

/** 清洗时保持单独成行的词：请假条用词与标题用词。「第」「卷」在折行正文的片段里太常见，不在其中。 */
const KEEP_LINE_WORDS = new RegExp(`${LEAVE_WORDS.source}|${EXTRA_TITLE_WORDS.source}`);

/**
 * 疑似作者公告或标题的独立短行，例如「生病了，请假一天」「个人番外篇 : 与你相配」。
 * 以数字符号序号开头的标题形状（「〇② 标题」，见 isSymbolNumberedHeading）也保持单独成行，不论结尾标点。
 * 单位字缺失或写错的「第 N」标题形状（见 looseTitleNumber）也保持单独成行，以便按序号缺口找回漏掉的章节。
 * 清洗时它保持单独成行（单独成段、没有缩进），不与下一行正文合并，这样它会成为候选行，交给 AI 判断；规则仍判为正文。
 */
export const isKeptShortLine = (line: string) => {
  const text = line.trim();
  return (
    (isShortLine(text) && KEEP_LINE_WORDS.test(text)) ||
    ([...text].length <= MAX_TITLE_CHARS && isSymbolNumberedHeading(text)) ||
    looseTitleNumber(text) !== null
  );
};
