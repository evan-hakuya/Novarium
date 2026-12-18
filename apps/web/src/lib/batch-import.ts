import type { ProcessOptions } from "@novarium/core";
import { MAX_UPLOAD_BYTES, formatBytes, type DuplicateBook } from "@/api/books";
import { countPending, reviewNumbers } from "@/lib/number-review";
import { volumeNames, type ProcessedVersion } from "@/lib/process";

/** 一次批量导入最多的文件数。 */
export const MAX_BATCH_FILES = 50;

/** 选中的文件中能进入批量导入的，以及其余文件和原因。 */
export function splitBatchFiles<T extends { name: string; size: number }>(files: readonly T[]) {
  const accepted: T[] = [];
  const rejected: { name: string; reason: string }[] = [];
  for (const file of files) {
    if (!/\.(txt|epub)$/i.test(file.name)) rejected.push({ name: file.name, reason: "不是 TXT 或 EPUB 文件" });
    else if (file.size > MAX_UPLOAD_BYTES) rejected.push({ name: file.name, reason: `${formatBytes(file.size)}，超过 100 MB 上限` });
    else if (accepted.length >= MAX_BATCH_FILES) rejected.push({ name: file.name, reason: `超过一次 ${MAX_BATCH_FILES} 本的上限` });
    else accepted.push(file);
  }
  return { accepted, rejected };
}

/** 一本书整理后的概况：章节数、卷数、挡住导入的异常数、整理后大小。 */
export interface BatchSummary {
  chapters: number;
  volumes: number;
  pending: number;
  bytes: number;
}

export function summarize(version: ProcessedVersion, options: ProcessOptions): BatchSummary {
  return {
    chapters: version.chapters.length,
    volumes: volumeNames(version.chapters).length,
    pending: countPending(reviewNumbers(version.chapters, options)),
    bytes: version.text.byteLength,
  };
}

/** 批量导入中的一本书。options 在第一次整理后才有，之后记下「检查」中的修复与忽略。 */
export interface BatchItem {
  key: number;
  file: File;
  title: string;
  author: string;
  /** 书名、作者是否已从原稿开头猜过；猜过后不再覆盖所有者的修改。 */
  named: boolean;
  options: ProcessOptions | null;
  phase: "waiting" | "processing" | "done" | "importing" | "imported" | "failed";
  summary: BatchSummary | null;
  duplicates: DuplicateBook[];
  importAnyway: boolean;
  error: string | null;
  failedAt: "process" | "import" | null;
  bookId: string | null;
}

export type BatchStatus = "等待" | "整理中" | "需检查" | "缺书名" | "重名" | "可导入" | "导入中" | "已导入" | "失败";

/** 和本批前面某本书名、作者都相同的书。导入时只有第一本不算重名。 */
export function batchClashes(items: readonly Pick<BatchItem, "key" | "title" | "author">[]): Set<number> {
  const seen = new Set<string>();
  const clashes = new Set<number>();
  for (const item of items) {
    if (!item.title.trim()) continue;
    const id = `${item.title.trim()}\n${item.author.trim()}`;
    if (seen.has(id)) clashes.add(item.key);
    seen.add(id);
  }
  return clashes;
}

export function batchStatus(
  item: Pick<BatchItem, "phase" | "summary" | "title" | "duplicates" | "importAnyway">,
  /** 和本批前面的书重名（见 batchClashes）。 */
  clash = false,
): BatchStatus {
  if (item.phase === "waiting") return "等待";
  if (item.phase === "processing") return "整理中";
  if (item.phase === "importing") return "导入中";
  if (item.phase === "imported") return "已导入";
  if (item.phase === "failed") return "失败";
  if (item.summary && item.summary.pending > 0) return "需检查";
  if (!item.title.trim()) return "缺书名";
  if ((item.duplicates.length > 0 || clash) && !item.importAnyway) return "重名";
  return "可导入";
}
