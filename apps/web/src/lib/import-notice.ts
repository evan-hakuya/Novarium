export type ImportedNotice = "book" | "version";

/** 刚完成导入的一次性提示标记，书详情页挂载后读取并清空，刷新或离开后不重复显示。 */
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
