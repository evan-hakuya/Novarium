import { extractChapterOrder } from "./vendor/novel-processor/novel";
import { CHAPTER_TITLE_MAX_LEN, detectChapterUnit, isChapterTitleLine, isNoticeTitle } from "./vendor/novel-processor/regex";
import { applyNumberFixes, findNumberAnomalies, renumberTitle } from "./numbering";
import { isSymbolNumberedHeading } from "./number-symbols";
import { editedLineTexts } from "./edits";
import type { TextEdit } from "./options";
import {
  candidateLines,
  leadLine,
  lineIds,
  lineOverrideMap,
  LONG_CHAPTER_FACTOR,
  looseTitleNumber,
  markSuspicious,
  parseLineOverrideKey,
  TEXT_MARKER,
  utf8Length,
  type CandidateLine,
  type TitleKind,
} from "./line-review";
import type { ChapterDraft } from "./types";

export type { ChapterDraft };

/** 本书章节正则与内置规则的关系：extend 两者任一命中即为标题；replace 只用本书正则。 */
export type ChapterPatternMode = "extend" | "replace";

export interface SplitOptions {
  /** 本书的章节标题正则；为 null 时只用内置规则。 */
  chapterPattern: string | null;
  /** 缺省为 extend。 */
  chapterPatternMode?: ChapterPatternMode;
  /** AI 复核得出的行级修正，优先于规则（见 line-review.ts）。 */
  lineOverrides?: readonly string[];
  /** 手动的正文修改：改过的行不交给 AI 复核（ADR 0008）。 */
  textEdits?: readonly TextEdit[];
  /** 按 EPUB 目录分章（ADR 0010）：目录给出的标题行（行级修正 key）。有这一项时不按规则识别，行级修正仍然优先。 */
  tocTitles?: readonly string[];
}

/** 第一个章节标题之前有正文时，这段正文作为一个章节，使用此标题。 */
export const PREFACE_TITLE = "前言";
/** 全文找不到任何章节标题时，整本书作为一个章节，使用此标题。 */
export const WHOLE_BOOK_TITLE = "正文";

const encoder = new TextEncoder();

/** 校验自定义章节正则；无效时返回错误信息，有效时返回 null。 */
export function checkChapterPattern(pattern: string): string | null {
  try {
    new RegExp(pattern);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * 把整理后的正文切分为章节。正文本身不改动：调用方把 `text` 按 UTF-8 存成版本文件，
 * 再用每个章节的字节偏移和长度读取章节正文。
 */
export function splitChapters(text: string, options: SplitOptions): ChapterDraft[] {
  const lines = text.split("\n");
  const lineStart: number[] = [];
  const lineBytes: number[] = [];
  let pos = 0;
  for (const line of lines) {
    lineStart.push(pos);
    const len = utf8Length(line);
    lineBytes.push(len);
    pos += len + 1;
  }
  const totalBytes = Math.max(0, pos - 1);

  // 章节正文的字节范围：去掉首尾空行。
  const bodyRange = (from: number, to: number) => {
    let first = from;
    while (first < to && !lines[first]!.trim()) first++;
    let last = to - 1;
    while (last >= first && !lines[last]!.trim()) last--;
    if (first > last) {
      const at = from < lines.length ? lineStart[from]! : totalBytes;
      return { byteOffset: at, byteLength: 0 };
    }
    const byteOffset = lineStart[first]!;
    return { byteOffset, byteLength: lineStart[last]! + lineBytes[last]! - byteOffset };
  };

  const chapters: ChapterDraft[] = [];
  for (const segment of chapterSegments(lines, options)) {
    if (!segment.isChapter) continue;
    // 有标题的章节，正文从标题的下一行开始。
    const bodyFrom = segment.titleLine === null ? segment.from : segment.titleLine + 1;
    chapters.push({
      order: chapters.length,
      title: segment.title,
      number: segment.number,
      volume: segment.volume,
      notice: !!segment.notice,
      ...bodyRange(bodyFrom, segment.to),
    });
  }
  return chapters;
}

interface Segment {
  title: string;
  number: number | null;
  /** 标题所在行；前言与无标题的全文为 null。 */
  titleLine: number | null;
  /** 行范围 [from, to)，含标题行。所有段首尾相接，覆盖全部行。 */
  from: number;
  to: number;
  /** 所属卷的标题；没有卷时为 null。 */
  volume: string | null;
  /** 卷标题所在的段：它不随章节修复移动，并开始一个新的分卷。 */
  volumeStart: boolean;
  /** 是否生成章节。卷标题与第一章之间没有正文时，卷标题段不生成章节。 */
  isChapter: boolean;
  /** 作者公告：单独成章，不带序号。 */
  notice?: boolean;
}

const VOLUME_NUMERAL = "[\\d〇零一二两三四五六七八九十百千万壹贰叁肆伍陆柒捌玖拾佰仟]+";
const volumeHeadRegex = new RegExp(
  `^(?:第\\s*${VOLUME_NUMERAL}\\s*([卷部集])|卷\\s*${VOLUME_NUMERAL}|[上中下]\\s*[卷部册])(?=$|[\\s：:·\\-—（(【「《])`,
);
const chapterInVolumeTitleRegex = new RegExp(`第?\\s*${VOLUME_NUMERAL}\\s*[章节回话]`);

/**
 * 卷标题：「第一卷 xxx」「卷三」「上卷」「第二部 xxx」「第三集 xxx」这类短行。
 * 这本书本身用「卷」「部」或「集」作章节单位时，它们是章节，不是卷。
 * 「第一卷 第三章 xxx」这类带章节号的行仍是章节标题。
 */
function volumeMatcher(unit: string | null): (line: string) => boolean {
  return (line) => {
    const t = line.trim();
    if (!t || [...t].length > CHAPTER_TITLE_MAX_LEN || /[。！？!?]$/.test(t) || isNoticeTitle(t)) return false;
    const m = volumeHeadRegex.exec(t);
    if (!m) return false;
    if (m[1] && m[1] === unit) return false;
    if (unit === "卷" && !m[1]) return false;
    return !chapterInVolumeTitleRegex.test(t.slice(m[0].length));
  };
}

/** 整理时判断卷标题行，使它独立成段。不区分章节单位：把章节标题当作独立行也不影响结果。 */
export const isVolumeTitleLine = volumeMatcher(null);

/**
 * 按章节标题与卷标题把正文的行分段。卷标题之后的章节都属于这一卷，直到下一个卷标题。
 * 卷标题与第一章之间有正文时（如卷首语），这段正文作为一个以卷标题为标题的章节。
 */
/** 只按规则（不含行级修正）判断的标题行：行下标 → 章节或卷。 */
function ruleTitleLines(lines: string[], options: SplitOptions): { kinds: Map<number, TitleKind>; demoted: number[] } {
  if (options.tocTitles) return { kinds: new Map(), demoted: [] };
  // 一次整理里分章与找候选行各算一次，同一份正文只算一次（#235）。返回副本：调用方会修改 kinds。
  const hit = lastRuleTitles;
  if (
    !hit ||
    hit.pattern !== options.chapterPattern ||
    hit.mode !== options.chapterPatternMode ||
    hit.lines.length !== lines.length ||
    hit.lines.some((line, i) => line !== lines[i])
  ) {
    lastRuleTitles = { pattern: options.chapterPattern, mode: options.chapterPatternMode, lines: [...lines], ...computeRuleTitleLines(lines, options) };
  }
  return { kinds: new Map(lastRuleTitles!.kinds), demoted: [...lastRuleTitles!.demoted] };
}

let lastRuleTitles:
  | { pattern: string | null; mode: ChapterPatternMode | undefined; lines: string[]; kinds: Map<number, TitleKind>; demoted: number[] }
  | undefined;

function computeRuleTitleLines(lines: string[], options: SplitOptions): { kinds: Map<number, TitleKind>; demoted: number[] } {
  const unit = detectChapterUnit(lines);
  const isTitle = titleMatcher(lines, options, unit);
  // 只用本书正则时，所有者完全接管标题识别，不再识别卷。
  const replace = options.chapterPatternMode === "replace" && !!options.chapterPattern;
  const isVolume = replace ? () => false : volumeMatcher(unit);
  const kinds = new Map<number, TitleKind>();
  lines.forEach((line, i) => {
    if (isVolume(line)) kinds.set(i, "volume");
    else if (isTitle(line)) kinds.set(i, isNoticeTitle(line) ? "notice" : "chapter");
  });
  const demoted = replace ? [] : demoteMixedNumberTitles(lines, kinds, customTitleMatcher(options.chapterPattern));
  if (!replace) {
    markSymbolVolumes(lines, kinds);
    markLeadVolumes(lines, kinds);
    recoverMissingChapters(lines, kinds);
  }
  return { kinds, demoted };
}

/** 相邻两个有序号章节最多缺这么多章时，才在它们之间找漏掉的标题。 */
const MAX_RECOVER_GAP = 5;

/**
 * 序号缺口里漏掉的章节：第 p 章与第 q 章之间（缺 1 到 MAX_RECOVER_GAP 章），单位字缺失或写错的「第 n」标题行
 * （见 looseTitleNumber），n 落在 (p, q) 中时是第 n 章。它没有「第 N 章」编号，仍是可疑行，AI 复核可以纠正。
 */
function recoverMissingChapters(lines: string[], kinds: Map<number, TitleKind>): void {
  const numbered = [...kinds]
    .filter(([, kind]) => kind === "chapter")
    .map(([i]) => ({ i, n: extractChapterOrder(lines[i]!.trim()) }))
    .filter((c): c is { i: number; n: number } => c.n !== null)
    .sort((a, b) => a.i - b.i);
  for (let k = 1; k < numbered.length; k++) {
    const p = numbered[k - 1]!;
    const q = numbered[k]!;
    if (q.n - p.n < 2 || q.n - p.n > MAX_RECOVER_GAP + 1) continue;
    // 缺口内只认严格递增的序号，同一个序号只认第一行。
    let last = p.n;
    for (let j = p.i + 1; j < q.i; j++) {
      const n = kinds.has(j) ? null : looseTitleNumber(lines[j]!);
      if (n !== null && n > last && n < q.n) {
        kinds.set(j, "chapter");
        last = n;
      }
    }
  }
}

/**
 * 用数字符号编号的卷名：「〇② 标题」「①③ 标题」这类短行（见 isSymbolNumberedHeading），章节仍用别的写法编号。
 * 至少有两行、少于章节数，且每两行之间都隔着章节时才算卷；中间没有章节的连续几行是正文里的列表。
 * 不符合的行由 AI 复核判断（见 candidateLines）。
 */
function markSymbolVolumes(lines: string[], kinds: Map<number, TitleKind>): void {
  const heads = lines.flatMap((line, i) => {
    const t = line.trim();
    return !kinds.has(i) && [...t].length <= CHAPTER_TITLE_MAX_LEN && !/[。，,；;：:]$/.test(t) && isSymbolNumberedHeading(t) ? [i] : [];
  });
  const chapters = [...kinds].filter(([, kind]) => kind === "chapter").map(([i]) => i);
  const chapterBetween = (a: number, b: number) => chapters.some((i) => i > a && i < b);
  // 最后一行后面也要有章节，否则是最后一章正文里的注释；第一行可以在第一章之前。
  const volumes = heads.filter(
    (h, k) => (k === 0 || chapterBetween(heads[k - 1]!, h)) && chapterBetween(h, heads[k + 1] ?? Infinity),
  );
  if (volumes.length < 2 || chapters.length <= volumes.length) return;
  for (const h of volumes) kinds.set(h, "volume");
}

/** 有序号的标题中「第 N 章」写法至少占这个比例时，夹在其中的「1.」式标题视为列表项。 */
const MAIN_STYLE_SHARE = 0.9;

/**
 * 主体用「第 N 章」写法的书中，「1.」「2.」式标题后面还有「第 N 章」标题时，多半是作者说明或正文里的列表项，
 * 不是章节：改为正文，返回这些行，作为可疑的候选行交给 AI 复核。结尾成串的「01.【某人】」这类（后面没有「第 N 章」）保留。
 * 本书正则命中的行保留。
 */
function demoteMixedNumberTitles(lines: string[], kinds: Map<number, TitleKind>, custom: ((line: string) => boolean) | null): number[] {
  const numbered = [...kinds]
    .filter(([i, kind]) => kind === "chapter" && extractChapterOrder(lines[i]!.trim()) !== null)
    // 内置规则中不以「第」开头、又有序号的标题只有「1.」式（「12章 xxx」「Chapter 12」不算标题）。
    .map(([i]) => ({ i, di: lines[i]!.trim().startsWith("第") }))
    .sort((a, b) => a.i - b.i);
  if (numbered.filter((n) => n.di).length < MAIN_STYLE_SHARE * numbered.length) return [];
  const lastDi = numbered.findLast((n) => n.di)?.i ?? -1;
  const demoted = numbered.filter((n) => !n.di && n.i < lastDi && !custom?.(lines[n.i]!)).map((n) => n.i);
  for (const i of demoted) kinds.delete(i);
  return demoted;
}

/**
 * 没有卷标题、靠序号重置分卷的书：重置的第 1 章（前一个有序号的章节序号大于 1）前面，
 * 用空行隔开的独立短行是卷名。至少有一处这样的卷名时，全书第一个第 1 章前的短行也是卷名。
 * 它们仍是候选行，AI 复核可以纠正（ADR 0007）。
 */
function markLeadVolumes(lines: string[], kinds: Map<number, TitleKind>): void {
  const lead = (t: number) => {
    const j = leadLine(lines, t);
    // 上下都是空行（或在全书开头），且规则没有判为标题。
    return j !== null && j < t - 1 && (j === 0 || !lines[j - 1]!.trim()) && !kinds.has(j) ? j : null;
  };
  let first: number | null = null;
  let previous: number | null = null;
  const found: number[] = [];
  for (const [i, kind] of [...kinds].sort((a, b) => a[0] - b[0])) {
    // 卷标题已经说明了分卷，它后面的重置不再从短行找卷名。
    if (kind === "volume") previous = null;
    const number = kind === "chapter" ? extractChapterOrder(lines[i]!.trim()) : null;
    if (number === null) continue;
    if (number === 1 && first === null) first = i;
    else if (number === 1 && previous !== null && previous > 1) {
      const j = lead(i);
      if (j !== null) found.push(j);
    }
    previous = number;
  }
  const opening = found.length > 0 && first !== null ? lead(first) : null;
  for (const j of opening === null ? found : [opening, ...found]) kinds.set(j, "volume");
}

/**
 * 整理后正文中交给 AI 复核的候选行（GLOSSARY「候选行」），并标出其中可疑的行。
 * chapters 是同一份正文与选项刚分好的章节，传入时不再重新分章（#235）。
 */
export function findCandidateLines(text: string, options: SplitOptions, chapters = splitChapters(text, options)): CandidateLine[] {
  const lines = text.split("\n");
  const { kinds, demoted } = ruleTitleLines(lines, options);
  const firstChapters = [...kinds].filter(([i, kind]) => kind === "chapter" && extractChapterOrder(lines[i]!.trim()) === 1).map(([i]) => i);
  const bytes = encoder.encode(text);
  const decoder = new TextDecoder();
  const charsOf = (c: ChapterDraft) => decoder.decode(bytes.subarray(c.byteOffset, c.byteOffset + c.byteLength)).replace(/\s/g, "").length;
  // 超长章节只按规则分章判断（不含行级修正），候选行不随 AI 修正变化。
  const ruleChapters = options.lineOverrides?.length ? splitChapters(text, { ...options, lineOverrides: [] }) : chapters;
  const ruleChars = ruleChapters.map(charsOf);
  const median = [...ruleChars].sort((a, b) => a - b)[Math.floor(ruleChars.length / 2)] ?? 0;
  const longRanges = ruleChapters
    .filter((_, i) => ruleChars[i]! > LONG_CHAPTER_FACTOR * median)
    .map((c) => [c.byteOffset, c.byteOffset + c.byteLength] as const);
  const candidates = candidateLines(lines, kinds, firstChapters, longRanges, demoted);
  // 涉及序号异常的章节：乱序、重复编号，以及缺号前后的两章。分卷边界系统已自动处理，不算。
  const anomalous = new Set<number>();
  for (const a of findNumberAnomalies(chapters)) {
    if (a.kind === "missing") anomalous.add(a.after).add(a.after + 1);
    else if (a.kind === "duplicate") a.orders.forEach((o) => anomalous.add(o));
    else if (a.kind === "outOfOrder") anomalous.add(a.order);
    else if (a.kind === "numberTypo") anomalous.add(a.previous).add(a.order);
  }
  // 手动修正过、手动改过的行不交给 AI 复核（ADR 0008）。
  // shortcut: 改过的行按文字排除，其他位置文字相同的行也会被排除；如果需要精确，改由 applyTextEdits 返回改过的行号。
  const manual = new Set((options.lineOverrides ?? []).map(parseLineOverrideKey).filter((p) => p?.manual).map((p) => p!.id));
  const edited = editedLineTexts(options.textEdits);
  return markSuspicious(
    candidates,
    chapters.map((c) => ({
      title: c.title,
      byteOffset: c.byteOffset,
      chars: charsOf(c),
      numberAnomaly: anomalous.has(c.order),
    })),
  ).filter((c) => !manual.has(c.id) && !edited.has(c.text));
}

function chapterSegments(lines: string[], options: SplitOptions): Segment[] {
  const { kinds } = ruleTitleLines(lines, options);
  // 行级修正优先于规则：可以把正文行设为章节或卷，也可以把标题行设为正文。
  // 按目录分章时只认手动修改：规则识别时留下的 AI 修正不再生效（ADR 0010）。
  const own = options.tocTitles ? (options.lineOverrides ?? []).filter((key) => parseLineOverrideKey(key)?.manual) : options.lineOverrides;
  const overrides = lineOverrideMap([...(options.tocTitles ?? []), ...(own ?? [])]);
  if (overrides.size > 0) {
    lineIds(lines).forEach((id, i) => {
      const kind = id ? overrides.get(id) : undefined;
      if (kind === "body") kinds.delete(i);
      else if (kind) kinds.set(i, kind);
    });
  }
  const titleLines = [...kinds].sort((a, b) => a[0] - b[0]).map(([line, kind]) => ({ line, kind }));
  if (titleLines.length === 0) {
    return [
      { title: WHOLE_BOOK_TITLE, number: null, titleLine: null, from: 0, to: lines.length, volume: null, volumeStart: false, isChapter: true },
    ];
  }
  const segments: Segment[] = [];
  const firstTitle = titleLines[0]!.line;
  const lead = lines.slice(0, firstTitle).some((line) => line.trim());
  // 原稿自带「前言」标题时，开头内容并入这一章，不再另建一个同名的前言。
  const ownPreface = lead && titleLines[0]!.kind === "chapter" && lines[firstTitle]!.trim() === PREFACE_TITLE;
  if (lead && !ownPreface) {
    segments.push({ title: PREFACE_TITLE, number: null, titleLine: null, from: 0, to: firstTitle, volume: null, volumeStart: false, isChapter: true });
  }
  let volume: string | null = null;
  titleLines.forEach(({ line: lineIndex, kind }, k) => {
    const title = lines[lineIndex]!.trim();
    // 第一个标题前只有空行时，这些空行并入第一章。
    const from = k === 0 && segments.length === 0 ? 0 : lineIndex;
    const to = titleLines[k + 1]?.line ?? lines.length;
    if (kind === "volume") {
      volume = title;
      const hasBody = lines.slice(lineIndex + 1, to).some((line) => line.trim());
      segments.push({ title, number: null, titleLine: lineIndex, from, to, volume, volumeStart: true, isChapter: hasBody });
    } else {
      const notice = kind === "notice";
      // 先按「第」后的数字取序号，与 recoverMissingChapters 一致：单位字缺失或写错的标题里还有别的数字时，
      // extractChapterOrder 会退到标题中的第一段数字。「第N章」两者读出的序号相同。
      const number = notice ? null : (looseTitleNumber(title) ?? extractChapterOrder(title));
      // 单独一行的「正文」「正文卷」只是正文开始的标记，后面没有内容时不成为空章节。
      const marker = TEXT_MARKER.test(title) && !lines.slice(lineIndex + 1, to).some((line) => line.trim());
      // 并入开头内容的前言：章节正文是连续字节，从文件开头起，含「前言」这一行。
      const titleLine = ownPreface && k === 0 ? null : lineIndex;
      segments.push({ title, number, titleLine, from, to, volume, volumeStart: false, isChapter: !marker, notice });
    }
  });
  return segments;
}

/**
 * 按所有者选择的修复调整正文，返回调整后的正文：先改写序号笔误章节标题中的序号，
 * 再调整乱序章节的位置（规则见 applyNumberFixes）。
 */
/** 同一位置的行 id 变了（标题改写、整章移动）时，目录标题行的 key 跟着改（ADR 0010）。 */
function followIds(keys: readonly string[], from: readonly (string | null)[], to: readonly (string | null)[]): string[] {
  const moved = new Map<string, string>();
  from.forEach((id, i) => id && to[i] && id !== to[i] && moved.set(id, to[i]!));
  return keys.map((key) => {
    const bar = key.indexOf("|");
    return `${key.slice(0, bar)}|${moved.get(key.slice(bar + 1)) ?? key.slice(bar + 1)}`;
  });
}

/** 套用序号修复。按 EPUB 目录分章时同时返回跟着改过的目录标题行。 */
export function applyNumberFixesToText(
  text: string,
  options: SplitOptions,
  fixes: readonly string[],
): { text: string; tocTitles?: readonly string[] } {
  const lines = text.split("\n");
  const before = options.tocTitles ? lineIds(lines) : null;
  const asChapters = (segments: Segment[]) =>
    segments.map((s, i) => ({ order: i, title: s.title, number: s.number, volume: s.volume, volumeStart: s.volumeStart }));
  let segments = chapterSegments(lines, options);
  const wanted = new Set(fixes);
  const typos = findNumberAnomalies(asChapters(segments)).filter((a) => a.kind === "numberTypo" && wanted.has(a.key));
  for (const a of typos) {
    if (a.kind !== "numberTypo") continue;
    const at = segments[a.order]!.titleLine!;
    const next = renumberTitle(a.title, a.expected)!;
    // 用函数替换：标题中的「$&」等不会被当作替换模式。
    lines[at] = lines[at]!.replace(a.title, () => next);
  }
  let current = options;
  if (typos.length > 0) {
    // 改写后的标题行文字变了，目录标题行的 key 要跟过去，否则这一章找不到标题。
    if (before) current = { ...options, tocTitles: followIds(options.tocTitles!, before, lineIds(lines)) };
    segments = chapterSegments(lines, current);
  }
  const order = applyNumberFixes(asChapters(segments), fixes);
  const origin = order.flatMap((i) => Array.from({ length: segments[i]!.to - segments[i]!.from }, (_, k) => segments[i]!.from + k));
  const out = origin.map((k) => lines[k]!);
  if (!current.tocTitles) return { text: out.join("\n") };
  // 整章移动会改变同文字行的出现次序。
  const mid = lineIds(lines);
  return { text: out.join("\n"), tocTitles: followIds(current.tocTitles, origin.map((k) => mid[k]!), lineIds(out)) };
}

/**
 * 判断一行是不是章节标题。内置规则不是单个正则：它组合多条正则、标题长度上限、句末标点判断，
 * 以及按全文统计出的章节单位（章/回/节…），因此无法作为正则交给所有者编辑。
 * 本书正则命中的行同样受标题长度上限约束，避免把正文中提到同一词语的长句当作标题。
 */
function titleMatcher(lines: string[], options: SplitOptions, unit = detectChapterUnit(lines)): (line: string) => boolean {
  const builtin = (line: string) => isChapterTitleLine(line, unit);
  const custom = customTitleMatcher(options.chapterPattern);
  if (!custom) return builtin;
  return options.chapterPatternMode === "replace" ? custom : (line) => builtin(line) || custom(line);
}

/** 本书章节正则的匹配函数；没有本书正则时返回 null。只匹配不超过标题长度上限的行。 */
export function customTitleMatcher(pattern: string | null): ((line: string) => boolean) | null {
  if (!pattern) return null;
  const error = checkChapterPattern(pattern);
  if (error) throw new Error(`invalid chapter pattern: ${error}`);
  const re = new RegExp(pattern);
  return (line) => {
    const t = line.trim();
    return t.length > 0 && [...t].length <= CHAPTER_TITLE_MAX_LEN && re.test(t);
  };
}
