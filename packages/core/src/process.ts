import { cleanText } from "./clean";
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
export async function processManuscript(bytes: Uint8Array, options: ProcessOptions): Promise<VersionDraft> {
  const decoded = await decodeManuscript(bytes);
  let text = applyReplaceRules(await cleanText(decoded, options), options.replaceRules ?? []);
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
