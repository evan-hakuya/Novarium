// EPUB 插图行：convertEpub 把插图写成独占一行的 `<img src="EPUB 内的路径">`（ADR 0010）。
// 带协议的地址（如 TXT 里的 https 插图）不算，按原样当正文处理。
export const IMAGE_LINE = /^\s*<img src="(?![a-z][a-z0-9+.-]*:)([^"\n]+)">\s*$/i;

/** 插图行里的 EPUB 内路径；不是插图行时返回 null。 */
export function imageLinePath(line: string): string | null {
  return IMAGE_LINE.exec(line)?.[1] ?? null;
}
