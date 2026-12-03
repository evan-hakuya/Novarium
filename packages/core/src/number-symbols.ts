/** NFKC 拆不出数字的数字符号：起始字符、个数、首个数值。 */
const SYMBOL_RANGES: readonly (readonly [string, number, number])[] = [
  ["❶", 10, 1],
  ["⓫", 10, 11],
  ["➀", 10, 1],
  ["➊", 10, 1],
  ["⓵", 10, 1],
  ["⓿", 1, 0],
];
const CHINESE_VALUES = "〇一二三四五六七八九十";
/** 上标、下标数字也是 \p{No}，但它们是注释记号，不是序号。 */
const SCRIPT_DIGITS = /[⁰¹²³⁴-⁹₀-₉]/;

/**
 * 数字符号表示的数值：带圈 ①–㊿、负形带圈 ❶–⓴、➀ ➊ ⓵、带括号 ⑴、带点 ⒈、带圈或带括号的汉字 ㊀ ㈠、⓪ ⓿。
 * 普通数字、汉字数字和其他字符返回 null。
 */
export function symbolNumber(c: string): number | null {
  const code = c.codePointAt(0)!;
  for (const [start, count, base] of SYMBOL_RANGES) {
    const k = code - start.codePointAt(0)!;
    if (k >= 0 && k < count) return base + k;
  }
  if (!/^\p{No}$/u.test(c) || SCRIPT_DIGITS.test(c)) return null;
  const m = /^\(?(\d+|[一二三四五六七八九十])\)?\.?$/.exec(c.normalize("NFKC"));
  if (!m) return null;
  return /\d/.test(m[1]!) ? Number(m[1]) : CHINESE_VALUES.indexOf(m[1]!);
}

/**
 * 以数字符号序号开头的标题形状：「〇② 标题」「①③ 标题」「❸ 标题」。
 * 序号最多 4 个字符，由数字符号和 〇 组成、至少含一个数字符号，后面隔空白跟标题。
 * 只看形状，是不是标题由调用方按全书判断。
 */
export function isSymbolNumberedHeading(text: string): boolean {
  const m = /^(\S{1,4})\s+\S/.exec(text.trim());
  if (!m) return false;
  const chars = [...m[1]!];
  return chars.some((c) => symbolNumber(c) !== null) && chars.every((c) => c === "〇" || symbolNumber(c) !== null);
}
