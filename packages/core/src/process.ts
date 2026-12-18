import { cleaningKey, cleanText } from "./clean";
import { decodeManuscript } from "./decode";
import { applyReplaceRules, applyTextEdits } from "./edits";
import { convertEpub, isZipBytes, type EpubTitleLine } from "./epub";
import { lineIds, parseLineOverrideKey } from "./line-review";
import type { ProcessOptions } from "./options";
import { applyNumberFixesToText, splitChapters, type ChapterDraft, type SplitOptions } from "./split";

/** 一次整理的结果：版本正文、章节索引与失效的手动修改。 */
export interface VersionDraft {
  /** 整理后的正文；按 UTF-8 编码后即为版本文件。 */
  text: string;
  chapters: ChapterDraft[];
  /** 失效的手动修改（ADR 0008）：找不到那一行的正文修改（textEdits 的下标）与手动行级修正（lineOverrides 中的 key）。 */
  orphans: { textEdits: number[]; lineOverrides: string[] };
  /** EPUB 原稿（ADR 0010）：目录中能用来分章的项数，以及这次是否按目录分章。TXT 原稿为 null。 */
  epub: { tocSize: number; byToc: boolean } | null;
}

/** 整理的输入：TXT 解码后的文字，或 EPUB 转成的文字与目录标题行。 */
interface Source {
  text: string;
  titles: EpubTitleLine[] | null;
  epub: { tocSize: number } | null;
}

/** 比较目录标题与清洗后的行：清洗会半角化、把「第4章、」改成「第4章 」，所以忽略宽度、空白、标点与符号。 */
const looseKey = (s: string) => s.normalize("NFKC").replace(/[\s\p{P}\p{S}]/gu, "");
/** EPUB 插图行：相对路径的 <img>（ADR 0010）。 */
const IMAGE_LINE = /^<img src="(?![a-z][a-z0-9+.-]*:)[^"]*">$/i;

/** 按顺序在正文中找目录标题行，得到行级修正 key；找不到的（被过滤掉的）跳过。 */
function tocTitleKeys(text: string, titles: readonly EpubTitleLine[]): string[] {
  const lines = text.split("\n");
  const ids = lineIds(lines);
  const at = new Map<string, number[]>();
  lines.forEach((line, i) => {
    const key = ids[i] && looseKey(line);
    if (!key) return;
    const list = at.get(key);
    if (list) list.push(i);
    else at.set(key, [i]);
  });
  const cursor = new Map<string, number>();
  const keys: string[] = [];
  let from = 0;
  for (const title of titles) {
    const key = looseKey(title.text);
    const list = at.get(key);
    if (!list) continue;
    let c = cursor.get(key) ?? 0;
    while (c < list.length && list[c]! < from) c++;
    cursor.set(key, c);
    if (c === list.length) continue;
    keys.push(`${title.kind}|${ids[list[c]!]}`);
    from = list[c]! + 1;
  }
  return keys;
}

/** 整理：从原稿字节（TXT 或 EPUB）生成一个版本。 */
export const processManuscript = (bytes: Uint8Array, options: ProcessOptions) => createProcessor(bytes)(options);

/**
 * 同一份原稿反复整理用的处理器：记住解码结果与上一次的清洗结果，清洗相关的选项没变时不再清洗（#235）。
 * 手动修改每次都完整重新整理（ADR 0008），清洗占了大书整理时间的三分之一左右。
 */
export function createProcessor(bytes: Uint8Array): (options: ProcessOptions) => Promise<VersionDraft> {
  const epub = isZipBytes(bytes);
  // EPUB 按目录与按规则转换出的文字不同（按目录时放了标题行），各记一份。
  const sources = new Map<string, Promise<Source>>();
  let cleaned: { key: string; text: Promise<string> } | undefined;
  const load = (mode: string): Promise<Source> => {
    if (!epub) return decodeManuscript(bytes).then((text) => ({ text, titles: null, epub: null }));
    return convertEpub(bytes, { toc: mode === "toc" }).then((m) => ({
      text: m.text,
      titles: m.titleLines.length > 0 ? m.titleLines : null,
      epub: { tocSize: m.tocSize },
    }));
  };
  return async (options) => {
    const mode = epub ? options.chapterSource : "txt";
    let source = sources.get(mode);
    if (!source) {
      source = load(mode);
      sources.set(mode, source);
      // 出错的结果不留在缓存中，下次重新转换。
      source.catch(() => sources.delete(mode));
    }
    const { titles, epub: info } = await source;
    const key = `${mode}\n${cleaningKey(options)}`;
    if (cleaned?.key !== key) {
      const titleKeys = new Set(titles?.map((t) => looseKey(t.text)).filter(Boolean));
      const keep = epub ? (line: string) => IMAGE_LINE.test(line.trim()) || titleKeys.has(looseKey(line)) : undefined;
      cleaned = { key, text: source.then((s) => cleanText(s.text, options, keep)) };
    }
    const current = cleaned;
    // 出错的结果不留在缓存中，下次重新清洗。
    const text = await current.text.catch((error: unknown) => {
      if (cleaned === current) cleaned = undefined;
      throw error;
    });
    return finishProcessing(text, options, titles, info);
  };
}

function finishProcessing(
  cleaned: string,
  options: ProcessOptions,
  titles: readonly EpubTitleLine[] | null = null,
  epub: { tocSize: number } | null = null,
): VersionDraft {
  let text = applyReplaceRules(cleaned, options.replaceRules ?? []);
  // 目录标题行按替换规则之后、序号修复与正文修改之前的正文定位，和 AI 复核的行级修正一样。
  const tocTitles = titles ? tocTitleKeys(text, titles) : undefined;
  const split: SplitOptions = tocTitles ? { ...options, tocTitles } : options;
  // 修复移动的是整段章节（含标题行），移动后再分章，版本正文与章节索引的顺序始终一致。
  if (options.numberFixes.length > 0) text = applyNumberFixesToText(text, split, options.numberFixes);
  // 正文修改在序号修复之后套用：按整理预览中显示的正文定位，所有者看到哪一行就改哪一行。
  const edited = applyTextEdits(text, options.textEdits ?? []);
  text = edited.text;
  const manual = options.lineOverrides.filter((key) => parseLineOverrideKey(key)?.manual);
  const ids = manual.length > 0 ? new Set(lineIds(text.split("\n"))) : null;
  return {
    text,
    chapters: splitChapters(text, split),
    orphans: { textEdits: edited.orphans, lineOverrides: manual.filter((key) => !ids!.has(parseLineOverrideKey(key)!.id)) },
    epub: epub && { tocSize: epub.tocSize, byToc: !!tocTitles },
  };
}
