import { cleaningKey, cleanText } from "./clean";
import { decodeManuscript } from "./decode";
import { applyReplaceRules, applyTextEdits } from "./edits";
import { lineIds, parseLineOverrideKey } from "./line-review";
import type { ProcessOptions } from "./options";
import { applyNumberFixesToText, splitChapters, type ChapterDraft } from "./split";

/** 一次整理的结果：版本正文、章节索引与失效的手动修改。 */
export interface VersionDraft {
  /** 整理后的正文；按 UTF-8 编码后即为版本文件。 */
  text: string;
  chapters: ChapterDraft[];
  /** 失效的手动修改（ADR 0008）：找不到那一行的正文修改（textEdits 的下标）与手动行级修正（lineOverrides 中的 key）。 */
  orphans: { textEdits: number[]; lineOverrides: string[] };
}

/** 整理：从原稿字节生成一个版本。 */
export const processManuscript = (bytes: Uint8Array, options: ProcessOptions) => createProcessor(bytes)(options);

/**
 * 同一份原稿反复整理用的处理器：记住解码结果与上一次的清洗结果，清洗相关的选项没变时不再清洗（#235）。
 * 手动修改每次都完整重新整理（ADR 0008），清洗占了大书整理时间的三分之一左右。
 */
export function createProcessor(bytes: Uint8Array): (options: ProcessOptions) => Promise<VersionDraft> {
  let decoded: Promise<string> | undefined;
  let cleaned: { key: string; text: Promise<string> } | undefined;
  return async (options) => {
    decoded ??= decodeManuscript(bytes);
    const key = cleaningKey(options);
    if (cleaned?.key !== key) cleaned = { key, text: decoded.then((d) => cleanText(d, options)) };
    const current = cleaned;
    // 出错的结果不留在缓存中，下次重新清洗。
    const text = await current.text.catch((error: unknown) => {
      if (cleaned === current) cleaned = undefined;
      throw error;
    });
    return finishProcessing(text, options);
  };
}

function finishProcessing(cleaned: string, options: ProcessOptions): VersionDraft {
  let text = applyReplaceRules(cleaned, options.replaceRules ?? []);
  // 修复移动的是整段章节（含标题行），移动后再分章，版本正文与章节索引的顺序始终一致。
  if (options.numberFixes.length > 0) text = applyNumberFixesToText(text, options, options.numberFixes);
  // 正文修改在序号修复之后套用：按整理预览中显示的正文定位，所有者看到哪一行就改哪一行。
  const edited = applyTextEdits(text, options.textEdits ?? []);
  text = edited.text;
  const manual = options.lineOverrides.filter((key) => parseLineOverrideKey(key)?.manual);
  const ids = manual.length > 0 ? new Set(lineIds(text.split("\n"))) : null;
  return {
    text,
    chapters: splitChapters(text, options),
    orphans: { textEdits: edited.orphans, lineOverrides: manual.filter((key) => !ids!.has(parseLineOverrideKey(key)!.id)) },
  };
}
