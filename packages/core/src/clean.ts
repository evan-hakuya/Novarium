import type { ProcessOptions } from "./options";
import { isKeptShortLine, lineOverrideMap } from "./line-review";
import { customTitleMatcher, isVolumeTitleLine } from "./split";
import { formatNovelText } from "./vendor/novel-processor/novel";

/** 按整理选项清洗解码后的文本：统一换行、去杂质与广告、整理段落和章节标题格式。 */
export function cleanText(text: string, options: ProcessOptions): Promise<string> {
  const custom = customTitleMatcher(options.chapterPattern);
  // 行级修正设为章节或卷的行，同样不能与正文合并。
  const forcedTitles = new Set(
    [...lineOverrideMap(options.lineOverrides)].filter(([, kind]) => kind !== "body").map(([id]) => id.slice(id.indexOf("|") + 1)),
  );
  // 重命名过的标题：结构修改已改用新文字，清洗时正文里还是旧文字，旧文字这一行也不能合并，否则两者一起失效。
  // 只保护改成标题的行：普通正文行当作标题时不加段首缩进。
  for (const edit of options.textEdits ?? []) {
    if (edit.text.split("\n").some((part) => forcedTitles.has(part.trim()))) forcedTitles.add(edit.line);
  }
  return formatNovelText(text, {
    enableChapterSplit: options.splitInlineChapterTitles,
    filterText: options.filterWords.join("\n"),
    maxFilterLineLength: options.filterMaxLineLength,
    enableLineEndNumbers: options.removeLineEndNumbers,
    enableParagraphSplit: options.paragraphSplit,
    smartLineBreak: options.smartLineBreak,
    enableTrim: options.trimLines,
    mergeDuplicateChapterTitles: options.mergeDuplicateChapterTitles,
    removeDuplicateLines: options.removeDuplicateLines,
    enableIndent: options.indent,
    specialStart: options.specialStart,
    // 本书正则命中的标题行与卷标题行不与正文合并，否则分章时找不到它们。疑似作者公告或标题的短行也不合并，留给 AI 判断。
    isExtraTitleLine: (line) => isVolumeTitleLine(line) || !!custom?.(line) || forcedTitles.has(line.trim()) || isKeptShortLine(line),
  });
}
