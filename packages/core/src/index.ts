// 整理引擎：把原稿整理成版本（解码、清洗、分章）。纯 TypeScript，不依赖平台。
export {
  DEFAULT_PROCESS_OPTIONS,
  manualEditBytes,
  MAX_MANUAL_EDIT_BYTES,
  MAX_REPLACE_RULE_LENGTH,
  MAX_REPLACE_RULES,
  MAX_TEXT_EDIT_LENGTH,
  MAX_TEXT_EDITS,
  parseProcessOptions,
  type ProcessOptions,
  type ReplaceRule,
  type TextEdit,
} from "./options";
export { addTextEdit, addTextEdits, applyReplaceRules, applyTextEdits, setLineKind } from "./edits";
export { decodeManuscript } from "./decode";
export { convertEpub, EpubError, isZipBytes, readEpubInfo, type EpubInfo, type EpubManuscript, type EpubTitleLine } from "./epub";
export { crc32, createZipWriter, findCentralDirectory, inflateEntry, localHeaderLength, openZip, parseCentralDirectory, ZIP_TAIL_SIZE, ZipError, type ZipEntry } from "./zip";
export { manuscriptHead } from "./head";
export { IMAGE_LINE, imageLinePath, sniffImageType } from "./image-line";
export { notePattern, notesAsText } from "./note";
export * from "./line-review";
export { NOTICE_WORDS } from "./notice-words";
export { cleaningKey, cleanText } from "./clean";
export {
  checkChapterPattern,
  findCandidateLines,
  splitChapters,
  PREFACE_TITLE,
  WHOLE_BOOK_TITLE,
  type ChapterDraft,
  type SplitOptions,
} from "./split";
export { createProcessor, processManuscript, type VersionDraft } from "./process";
export {
  applyNumberFixes,
  findNumberAnomalies,
  isFixable,
  needsNoAction,
  parseFixKey,
  renumberTitle,
  type NumberAnomaly,
  type NumberAnomalyKind,
  type NumberedChapter,
} from "./numbering";
export { validateChapterIndex, MAX_CHAPTERS } from "./validate";
export { formatWordCount } from "./word-count";
