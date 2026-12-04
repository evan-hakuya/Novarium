import { addTextEdit, parseLineOverrideKey, type ChapterDraft, type ProcessOptions } from "@novarium/core";
import { LINE_KIND_TEXT } from "@/lib/ai-review";
import type { ProcessedVersion } from "@/lib/process";

// 整理预览中的手动修改（ADR 0008）：把页面上的一段对应到整理选项中的一条正文修改，列出失效的手动修改。

const decoder = new TextDecoder();

/** 「手动修改已达上限」：条数或合计字节数到了上限，这次修改没有记录。 */
export const EDIT_LIMIT_TEXT = "手动修改已达上限";

/**
 * 把一章正文中的一段改为 next，返回新的整理选项；达到上限时返回 null。
 * line 是这一段去掉首尾空白后的文字，k 是它在本章正文中第几次出现（从 0 开始）。
 */
export function editParagraph(
  options: ProcessOptions,
  version: Pick<ProcessedVersion, "text">,
  chapter: Pick<ChapterDraft, "byteOffset">,
  line: string,
  k: number,
  next: string,
): ProcessOptions | null {
  // 正文修改按全书定位：加上本章之前同文字的行数。
  const before = decoder.decode(version.text.subarray(0, chapter.byteOffset)).split("\n");
  const occurrence = before.filter((l) => l.trim() === line).length + k;
  return addTextEdit(options, decoder.decode(version.text), { line, occurrence, text: next });
}

/** 失效的手动修改中的一条：显示的文字与删除它之后的整理选项。 */
export interface OrphanEdit {
  key: string;
  text: string;
  remove: (options: ProcessOptions) => ProcessOptions;
}

const quote = (s: string) => `「${s.length > 30 ? `${s.slice(0, 30)}…` : s}」`;

export function orphanEdits(options: ProcessOptions, orphans: ProcessedVersion["orphans"]): OrphanEdit[] {
  const edits = orphans.textEdits.flatMap((i) => {
    const edit = options.textEdits[i];
    if (!edit) return [];
    return [
      {
        key: `text:${i}`,
        text: edit.text.trim() ? `把 ${quote(edit.line)} 改为 ${quote(edit.text.trim())}` : `删除 ${quote(edit.line)}`,
        remove: (o: ProcessOptions) => ({ ...o, textEdits: o.textEdits.filter((e) => e !== edit) }),
      },
    ];
  });
  const overrides = orphans.lineOverrides.flatMap((key) => {
    const p = parseLineOverrideKey(key);
    if (!p) return [];
    return [
      {
        key: `line:${key}`,
        text: `把 ${quote(p.text)} 设为${LINE_KIND_TEXT[p.kind]}`,
        remove: (o: ProcessOptions) => ({ ...o, lineOverrides: o.lineOverrides.filter((k) => k !== key) }),
      },
    ];
  });
  return [...edits, ...overrides];
}

/** 失效的手动修改条数；不为 0 时挡住保存。 */
export const orphanCount = (version: Pick<ProcessedVersion, "orphans"> | undefined) =>
  version ? version.orphans.textEdits.length + version.orphans.lineOverrides.length : 0;
