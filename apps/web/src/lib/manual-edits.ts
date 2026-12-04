import { addTextEdit, parseLineOverrideKey, setLineKind, type ChapterDraft, type LineKind, type ProcessOptions } from "@novarium/core";
import { LINE_KIND_TEXT } from "@/lib/ai-review";
import { chapterText, type ProcessedVersion } from "@/lib/process";
import type { SearchHit } from "@/lib/search";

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

/** 整理后正文中的一行：去掉首尾空白后的文字与它是全书第几次出现（从 0 开始）。 */
export interface LineRef {
  line: string;
  occurrence: number;
}

/** end 之前最后一个非空行等于 title 时返回它的下标。 */
function titleBefore(lines: readonly string[], end: number, title: string): number | null {
  let j = end - 1;
  while (j >= 0 && !lines[j]!.trim()) j--;
  return j >= 0 && lines[j]!.trim() === title ? j : null;
}

const occurrenceAt = (lines: readonly string[], index: number) => {
  const t = lines[index]!.trim();
  return lines.slice(0, index).filter((l) => l.trim() === t).length;
};

/**
 * 章节列表中一行对应的标题行：kind 为 chapter 时是这一章的标题行，为 volume 时是卷名行（chapter 须是这一卷的第一章）。
 * 没有标题行（前言、无标题的全文）时为 null；以卷名为标题的卷首章节只能在卷名行上修改，作为章节时也为 null。
 */
export function titleLineOf(version: Pick<ProcessedVersion, "text">, chapter: ChapterDraft, kind: "chapter" | "volume"): LineRef | null {
  // byteOffset 是正文第一行的开头，切出的最后一段是空串；空章节在全书末尾时，最后一段就是标题行。
  const lines = decoder.decode(version.text.subarray(0, chapter.byteOffset)).split("\n");
  const t = titleBefore(lines, lines.length, chapter.title);
  if (t === null) return null;
  const volumeHead = chapter.title === chapter.volume;
  if (kind === "chapter") return volumeHead ? null : { line: chapter.title, occurrence: occurrenceAt(lines, t) };
  if (!chapter.volume) return null;
  const v = volumeHead ? t : titleBefore(lines, t, chapter.volume);
  return v === null ? null : { line: chapter.volume, occurrence: occurrenceAt(lines, v) };
}

/**
 * 把 at 这一行改成 parts 各行（一条正文修改），再把第 which 行设为 kind（一条手动行级修正）。
 * 重命名与「选中一行中的一部分设为章节」都用它，两条修改一起记录。达到上限时返回 null。
 */
function replaceAndSet(options: ProcessOptions, text: string, at: LineRef, parts: string[], which: number, kind: LineKind) {
  const target = parts[which]!;
  if (parts.length === 1 && target === at.line) return setLineKind(options, at.line, at.occurrence, kind);
  const edited = addTextEdit(options, text, { line: at.line, occurrence: at.occurrence, text: parts.join("\n") });
  if (!edited) return null;
  const lines = text.split("\n");
  let index = -1;
  for (let seen = 0, i = 0; i < lines.length && index < 0; i++) if (lines[i]!.trim() === at.line && seen++ === at.occurrence) index = i;
  const occurrence = lines.slice(0, index).filter((l) => l.trim() === target).length + parts.slice(0, which).filter((p) => p === target).length;
  return setLineKind(edited, target, occurrence, kind);
}

/** 重命名章节或卷：改标题行的文字，并记一条同类别的手动修正，新标题不符合章节规则时仍是标题。 */
export const renameTitle = (options: ProcessOptions, version: Pick<ProcessedVersion, "text">, at: LineRef, kind: LineKind, name: string) =>
  replaceAndSet(options, decoder.decode(version.text), at, [name.trim()], 0, kind);

/** 这一处能否「替换」：标题中的结果要有标题行（前言等合成标题没有），替换后标题不能为空。 */
export function canReplaceHit(version: Pick<ProcessedVersion, "text" | "chapters">, hit: SearchHit, query: string, replacement: string): boolean {
  const chapter = version.chapters[hit.order];
  if (!chapter) return false;
  if (hit.kind === "body") return true;
  if (!chapter.title.split(query).join(replacement).trim()) return false;
  return titleLineOf(version, chapter, chapter.title === chapter.volume ? "volume" : "chapter") !== null;
}

/**
 * 查找替换的「替换」：把一处搜索结果中的 query 换成 replacement，记成一条正文修改（标题中的结果按重命名记录）。
 * 达到上限时返回 null；这一处不能替换时（前言等没有标题行的章节，或替换后标题为空）返回 undefined。
 */
export function replaceHit(
  options: ProcessOptions,
  version: Pick<ProcessedVersion, "text" | "chapters">,
  hit: SearchHit,
  query: string,
  replacement: string,
): ProcessOptions | null | undefined {
  const chapter = version.chapters[hit.order];
  if (!chapter) return undefined;
  if (hit.kind === "title") {
    const volumeHead = chapter.title === chapter.volume;
    const at = titleLineOf(version, chapter, volumeHead ? "volume" : "chapter");
    const name = chapter.title.split(query).join(replacement).trim();
    if (!at || !name) return undefined;
    return renameTitle(options, version, at, volumeHead ? "volume" : chapter.notice ? "notice" : "chapter", name);
  }
  const text = chapterText(version.text, chapter);
  const lineStart = text.lastIndexOf("\n", hit.start - 1) + 1;
  const newline = text.indexOf("\n", hit.end);
  const raw = text.slice(lineStart, newline < 0 ? text.length : newline);
  const line = raw.trim();
  const k = text.slice(0, lineStart).split("\n").filter((l) => l.trim() === line).length;
  const next = raw.slice(0, hit.start - lineStart) + replacement + raw.slice(hit.end - lineStart);
  return editParagraph(options, version, chapter, line, k, next.trim());
}

/**
 * 把正文中选中的文字设为 kind。raw 是选中文字所在的那一行（未去空白），k 是它在本章正文中第几次出现，
 * [start, end) 是选中部分在 raw 中的位置。选中整行时只设类别；选中一部分时先把这一行拆开，再设选中的那部分。
 */
export function setSelectionKind(
  options: ProcessOptions,
  version: Pick<ProcessedVersion, "text">,
  chapter: Pick<ChapterDraft, "byteOffset">,
  raw: string,
  k: number,
  start: number,
  end: number,
  kind: LineKind,
): ProcessOptions | null {
  const line = raw.trim();
  const before = decoder.decode(version.text.subarray(0, chapter.byteOffset)).split("\n");
  const at = { line, occurrence: before.filter((l) => l.trim() === line).length + k };
  const head = raw.slice(0, start).trim();
  const parts = [head, raw.slice(start, end).trim(), raw.slice(end).trim()].filter(Boolean);
  return replaceAndSet(options, decoder.decode(version.text), at, parts, head ? 1 : 0, kind);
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
