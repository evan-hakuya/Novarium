// EPUB 插图行：convertEpub 把插图写成独占一行的 `<img src="EPUB 内的路径">`（ADR 0010）。
// 带协议的地址（如 TXT 里的 https 插图）不算，按原样当正文处理。
export const IMAGE_LINE = /^\s*<img src="(?![a-z][a-z0-9+.-]*:)([^"\n]+)">\s*$/i;

/** 插图行里的 EPUB 内路径；不是插图行时返回 null。 */
export function imageLinePath(line: string): string | null {
  return IMAGE_LINE.exec(line)?.[1] ?? null;
}

/** 按文件头判断图片类型，不信任请求的 Content-Type。 */
export function sniffImageType(bytes: Uint8Array): string | null {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (starts(0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (starts(0x52, 0x49, 0x46, 0x46) && String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP") return "image/webp";
  return null;
}
