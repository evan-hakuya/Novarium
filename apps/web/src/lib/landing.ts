import { imageLinePath, notePattern } from "@novarium/core";

/**
 * 阅读客户端里正在读的位置（ADR 0016），换算成本章正文中的一段。at 由书源写出，格式是「位置-章节名」：
 * - 阅读：`c1251`，页首在「章节名、换行、正文」中的字数，每段前有两个全角空格；`ct1251` 表示注脚写成了文字。
 * - 轻悦时光：`r0.166667_0.041667`，读完这一页时的比例与一页占的比例（0 表示还不知道）。
 */
const AT = /^(?:c(t?)(\d+)|r([\d.]+)_([\d.]+))-([\s\S]*)$/;
/** 不知道一页有多少字，或算出来不像一页（拖动进度条跳过很多页）时用的字数。 */
const PAGE_CHARS = 300;
const MAX_PAGE_CHARS = 1500;

/** 轻悦时光把位置写在 Cookie 里：它打开网页时地址是固定的。只认同一本书的。 */
export function spotFromCookie(bookId: string, cookie = document.cookie): string | undefined {
  try {
    const value = decodeURIComponent(/(?:^|;\s*)novarium_at=([^;]*)/.exec(cookie)?.[1] ?? "");
    return value.startsWith(`${bookId}/`) ? value.slice(bookId.length + 1) : undefined;
  } catch {
    return undefined;
  }
}

/** 位置所在的段在 text 中的起止；章节名对不上、超出正文，或就在第一段（从本章开头看就行）时返回 null。 */
export function locateSpot(text: string, title: string, at: string | undefined): { start: number; end: number } | null {
  const [, words, chars, done, page, name] = AT.exec(at ?? "") ?? [];
  if (name === undefined || name !== title) return null;
  let from = 0;
  const lines = text.split("\n").flatMap((raw) => {
    const line = raw.trim();
    const start = from + raw.indexOf(line);
    from += raw.length + 1;
    // 插图和注脚图标在客户端里各占一个字；空行不显示。
    const shown = imageLinePath(line) !== null ? 1 : line.replace(notePattern(), (_, note: string) => (words ? `〔注：${note}〕` : "注")).length;
    return line ? [{ start, end: start + line.length, shown }] : [];
  });
  let left: number;
  if (chars !== undefined) left = Number(chars) - title.length - 1;
  else {
    const total = lines.reduce((n, l) => n + l.shown, 0);
    const pageChars = Number(page) * total;
    left = Number(done) * total - (pageChars > 0 && pageChars <= MAX_PAGE_CHARS ? pageChars : PAGE_CHARS);
  }
  const extra = chars !== undefined ? 3 : 0; // 阅读里每段另有两个缩进空格和一个换行
  const index = lines.findIndex((l) => (left -= l.shown + extra) < 0);
  return index > 0 ? { start: lines[index]!.start, end: lines[index]!.end } : null;
}
