/** 前两种是导入了新书或新版本；后两种是从阅读客户端过来改完保存，toc 表示目录也变了（#425）。 */
export type ImportedNotice = "book" | "version" | "savedText" | "savedToc";

/** 刚完成导入或保存的一次性提示标记，书详情页挂载后读取并清空，刷新或离开后不重复显示。 */
let justImported: { bookId: string; mode: ImportedNotice } | null = null;

export function markJustImported(bookId: string, mode: ImportedNotice) {
  justImported = { bookId, mode };
}

export function peekJustImported(bookId: string): ImportedNotice | null {
  return justImported?.bookId === bookId ? justImported.mode : null;
}

export function clearJustImported(bookId: string) {
  if (justImported?.bookId === bookId) justImported = null;
}
