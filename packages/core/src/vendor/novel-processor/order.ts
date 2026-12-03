// 移植自 rockbenben/novel-processor（MIT，© 2026 rockbenben），见同目录 README.md 与 LICENSE。
// 从 novel.ts 拆出的章节序号解析（#132）：服务端用它检查章节序号异常，服务端按 noUncheckedIndexedAccess 编译，
// 所以这个文件按该选项写（只在下标取值处加了非空断言），novel.ts 原样导出这些函数。
import { isNoticeTitle } from "./regex";

// 将中文数字转为阿拉伯数字（支持到万级,含大写数字）。
// 万级与大写(壹贰叁…拾佰仟萬)必须支持:chapterTitleRegex 接受这些字符,
// 长篇网文跨过第 9999 章是常态 —— 解析不出序号的章节全被排到文档末尾。
export const chineseNumeralToNumber = (input: string): number | null => {
  const map: Record<string, number> = {
    零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
    壹: 1, 贰: 2, 叁: 3, 肆: 4, 伍: 5, 陆: 6, 柒: 7, 捌: 8, 玖: 9,
  };
  const unit: Record<string, number> = { 十: 10, 拾: 10, 百: 100, 佰: 100, 千: 1000, 仟: 1000 };
  // 位数式写法(一一〇/一二三):全串均为数字字符、不含任何单位且长度>1 时
  // 按位拼接(一一〇 → 110)。下方累加路径会逐位【求和】得到 2 —— 在任何中文
  // 数字读法下都不成立,还会与真实低号章节撞号,触发同章误判整段删除。
  const chars = [...input];
  if (chars.length > 1 && chars.every((ch) => map[ch] !== undefined || /\d/.test(ch))) {
    let v = 0;
    for (const ch of chars) v = v * 10 + (map[ch] ?? Number(ch));
    return v;
  }
  let total = 0;
  let section = 0; // 当前万段内的累计
  let current = 0;
  let has = false;
  for (const ch of input) {
    if (map[ch] !== undefined) {
      current = current + map[ch];
      has = true;
    } else if (unit[ch] !== undefined) {
      if (current === 0) current = 1; // 十、百、千前省略“一”
      section += current * unit[ch];
      current = 0;
      has = true;
    } else if (ch === "万" || ch === "萬") {
      section += current;
      if (section === 0) section = 1; // “万”前省略“一”
      total += section * 10000;
      section = 0;
      current = 0;
      has = true;
    } else if (/\d/.test(ch)) {
      // 阿拉伯数字逐位累入 current,与中文单位正常结合:旧实现遇到任何数字
      // 就 parseInt 首段数字直接返回 —— "第1万章" 解析成 1 而非 10000,
      // reorder 把万章级章节排到最前,同号去重还会把它与"第一章"误判同章。
      current = current * 10 + Number(ch);
      has = true;
    }
  }
  if (!has) return null;
  return total + section + current;
};

export const romanToInt = (s: string): number | null => {
  const map: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  let res = 0;
  let has = false;
  const up = s.toUpperCase();
  for (let i = 0; i < up.length; i++) {
    const val = map[up[i]!];
    if (!val) continue;
    has = true;
    const next = i + 1 < up.length ? map[up[i + 1]!] || 0 : 0;
    if (val < next) {
      res += next - val;
      i++;
    } else {
      res += val;
    }
  }
  return has ? res : null;
};

// 从章节标题提取顺序号
export const extractChapterOrder = (title: string): number | null => {
  // 带编号的番外标题使用自己的序列，不是正文章节序号。
  if (/^\s*(?:序章|序言|引子|前言|卷首语|扉页|楔子|终章|后记|附录|尾声|番外)/.test(title)) return null;
  // 「第一部总结与请假」这类作者公告的编号不是章节序号。
  if (isNoticeTitle(title)) return null;
  // 常见：第十二章 / 第12章 / 第一万章 / 第壹拾章 / Chapter 5 / CH 5
  // 「话」必须带「第」：「12. 二话不说」的序号是 12，不是 2。
  const m = title.match(/第?([〇零一二三四五六七八九十百千万两壹贰叁肆伍陆柒捌玖拾佰仟萬\d]+)\s*[章节卷集幕回部篇]|第([〇零一二三四五六七八九十百千万两壹贰叁肆伍陆柒捌玖拾佰仟萬\d]+)\s*话/);
  if (m) {
    // 纯数字与混合写法("1万"、"2万3千")统一走 chineseNumeralToNumber:
    // 旧的 /\d+/ 短路只取首段数字,单位被丢弃("第1万章" → 1)。
    const cn = chineseNumeralToNumber((m[1] ?? m[2])!);
    if (cn !== null) return cn;
  }
  const en = title.match(/\b(?:chapter|ch)\.?\s*(\d+)\b/i);
  if (en) return parseInt(en[1]!, 10);

  const roman = title.match(/\b(?:chapter|ch)\.?\s*([ivxlcdm]+)\b/i);
  if (roman) {
    const r = romanToInt(roman[1]!);
    if (r !== null) return r;
  }

  const anyNum = title.match(/\d+/);
  if (anyNum) return parseInt(anyNum[0], 10);
  return null;
};
