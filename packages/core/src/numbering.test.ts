import { describe, expect, it } from "vitest";
import { applyNumberFixes, findNumberAnomalies, parseFixKey, renumberTitle, toChineseNumeral } from "./numbering";
import { DEFAULT_PROCESS_OPTIONS } from "./options";
import { processManuscript } from "./process";

const chapters = (numbers: (number | null)[]) =>
  numbers.map((number, order) => ({ order, number, title: number === null ? `无号${order}` : `第${number}章` }));

describe("findNumberAnomalies", () => {
  it("正常编号没有异常，无序号章节不参与检查", () => {
    expect(findNumberAnomalies(chapters([null, 1, 2, null, 3, null]))).toEqual([]);
  });

  it("找出缺号、重复编号与乱序，并给出章节位置与 key", () => {
    // 阅读顺序：0 序章，1 第1章，2 第2章，3 第4章，4 第6章，5 第5章，6 第5章，7 番外
    expect(findNumberAnomalies(chapters([null, 1, 2, 4, 6, 5, 5, null]))).toEqual([
      { key: "missing|0|3|3", section: 0, kind: "missing", from: 3, to: 3, after: 2 },
      { key: "duplicate|0|5", section: 0, kind: "duplicate", number: 5, orders: [5, 6] },
      { key: "outOfOrder|0|6|第6章", section: 0, kind: "outOfOrder", order: 4, number: 6, title: "第6章" },
    ]);
  });

  it("缺号前一个序号重复时，缺口在最后一个之后（#325）", () => {
    const missing = findNumberAnomalies(chapters([1, 2, 2, 5, 6])).find((a) => a.kind === "missing");
    expect(missing).toMatchObject({ from: 3, to: 4, after: 2 });
  });

  it("只把需要移动的最少章节标为乱序", () => {
    // 第5章放错了位置，2、3、4 本身顺序正确。
    const anomalies = findNumberAnomalies(chapters([1, 5, 2, 3, 4]));
    expect(anomalies.map((a) => a.key)).toEqual(["outOfOrder|0|5|第5章"]);
  });

  it("把序号重置识别为分卷边界，并在分卷内检查异常", () => {
    expect(findNumberAnomalies(chapters([1, 2, 1, 2, 4]))).toEqual([
      { key: "sectionReset|1", section: 1, kind: "sectionReset", order: 2, previous: 2 },
      { key: "missing|1|3|3", section: 1, kind: "missing", from: 3, to: 3, after: 3 },
    ]);
  });

  it("可修复异常的 key 可以读回类型、序号与标题", () => {
    expect(parseFixKey("outOfOrder|2|7|第七章 a|b")).toEqual({ kind: "outOfOrder", section: 2, number: 7, title: "第七章 a|b" });
    expect(parseFixKey("numberTypo|0|6|第6章")).toEqual({ kind: "numberTypo", section: 0, number: 6, title: "第6章" });
    expect(parseFixKey("missing|0|3|3")).toBeNull();
  });

  it("前后两章是 p 与 p+2、分卷中没有 p+1 时，这一章是序号笔误，应为 p+1；按改正后的序号检查其他异常", () => {
    expect(findNumberAnomalies(chapters([5, 6, 6, 8, 9]))).toEqual([
      { key: "numberTypo|0|7|第6章", section: 0, kind: "numberTypo", order: 2, previous: 1, number: 6, expected: 7, title: "第6章" },
    ]);
    // 无序号章节夹在中间也算相邻。
    expect(findNumberAnomalies(chapters([6, null, 6, 8])).map((a) => a.kind)).toEqual(["numberTypo"]);
    // 第一个第 64 章夹在 61 与 63 之间：应为 62，重复编号、缺号与乱序都不再出现。
    expect(findNumberAnomalies(chapters([61, 64, 63, 64, 65]))).toMatchObject([{ kind: "numberTypo", order: 1, number: 64, expected: 62 }]);
    // 写错一位：554、455、556。
    expect(findNumberAnomalies(chapters([554, 455, 556]))).toMatchObject([{ kind: "numberTypo", order: 1, number: 455, expected: 555 }]);
  });

  it("前后两章不是 p 与 p+2、p+1 在别处或没有前后章时不是序号笔误", () => {
    const kinds = (numbers: (number | null)[]) => findNumberAnomalies(chapters(numbers)).map((a) => a.kind);
    // 拆成上下篇，不缺号。
    expect(kinds([5, 6, 6, 7])).toEqual(["duplicate"]);
    expect(kinds([6, 5, 6, 8])).not.toContain("numberTypo");
    expect(kinds([6, 6, 9])).toEqual(["missing", "duplicate"]);
    expect(kinds([5, 6, 6])).toEqual(["duplicate"]);
    // 第 7 章只是乱序：修复成第 7 章会出现两个第 7 章。
    expect(kinds([5, 6, 6, 8, 7])).not.toContain("numberTypo");
    // 第三个第 6 章是笔误，前两个仍是重复编号。
    expect(kinds([6, 6, 6, 8])).toEqual(["numberTypo", "duplicate"]);
  });

  it("连续两处笔误按改正后的前一章判断，不会多报", () => {
    expect(findNumberAnomalies(chapters([6, 6, 8, 8, 10]))).toMatchObject([
      { kind: "numberTypo", order: 1, expected: 7 },
      { kind: "numberTypo", order: 3, expected: 9 },
    ]);
    expect(findNumberAnomalies(chapters([6, 6, 8, 8, 10]))).toHaveLength(2);
  });

  it("标题序号不能按原写法改写（大写数字）时，仍报重复编号与缺号", () => {
    const list = ["第伍章", "第陆章 甲", "第陆章 乙", "第捌章"].map((title, order) => ({ order, number: [5, 6, 6, 8][order]!, title }));
    expect(findNumberAnomalies(list).map((a) => a.kind)).toEqual(["missing", "duplicate"]);
  });
});

describe("renumberTitle", () => {
  it("保持原来的数字写法改写序号", () => {
    expect(renumberTitle("第六章 选择（周一求推荐票）", 7)).toBe("第七章 选择（周一求推荐票）");
    expect(renumberTitle("第二百三十章 三个问题", 231)).toBe("第二百三十一章 三个问题");
    expect(renumberTitle("第一千二百零一章 也姓林", 1202)).toBe("第一千二百零二章 也姓林");
    expect(renumberTitle("第十二话 开端", 13)).toBe("第十三话 开端");
    // 不带「第」的「二话」不是序号，不改写成「十三话」。
    expect(renumberTitle("12. 二话不说", 13)).toBeNull();
    expect(renumberTitle("第230章 三个问题", 231)).toBe("第231章 三个问题");
    expect(renumberTitle("第九章 雨", 10)).toBe("第十章 雨");
    // 大写数字不改写。
    expect(renumberTitle("第陆章 选择", 7)).toBeNull();
  });

  it("中文数字格式", () => {
    expect([10, 12, 20, 101, 110, 1010, 10001, 12000].map(toChineseNumeral)).toEqual([
      "十", "十二", "二十", "一百零一", "一百一十", "一千零一十", "一万零一", "一万二千",
    ]);
  });
});

describe("numberTypo fix", () => {
  it("修复后改写标题序号，章节变为第 n+1 章，不再有异常", async () => {
    // 每章两行正文：两个同号标题只隔一行时，清洗会把它们当作重复标题合并。
    const body = ["第一段。", "第二段。"];
    const manuscript = ["第五章 开端", ...body, "第六章 黄昏", ...body, "第六章 选择", ...body, "第八章 结尾", ...body].join("\n");
    const book = await processManuscript(new TextEncoder().encode(manuscript), { ...DEFAULT_PROCESS_OPTIONS, numberFixes: ["numberTypo|0|7|第六章 选择"] });
    expect(book.chapters.map((c) => [c.title, c.number])).toEqual([
      ["第五章 开端", 5], ["第六章 黄昏", 6], ["第七章 选择", 7], ["第八章 结尾", 8],
    ]);
    expect(findNumberAnomalies(book.chapters)).toEqual([]);
  });

  it("连续几章序号整体写错：逐章报笔误，全部修复后没有异常", async () => {
    // 第 13–15 章写成了第 3–5 章：3、4、5 在前面已有，13–15 缺号。
    const numbers = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 3, 4, 5, 16];
    const body = ["第一段。", "第二段。"];
    const manuscript = numbers.flatMap((n, i) => [`第${n}章 第${i}篇`, ...body]).join("\n");
    const typos = findNumberAnomalies((await processManuscript(new TextEncoder().encode(manuscript), DEFAULT_PROCESS_OPTIONS)).chapters).filter(
      (a) => a.kind === "numberTypo",
    );
    expect(typos.map((a) => a.kind === "numberTypo" && [a.number, a.expected])).toEqual([[3, 13], [4, 14], [5, 15]]);
    const book = await processManuscript(new TextEncoder().encode(manuscript), { ...DEFAULT_PROCESS_OPTIONS, numberFixes: typos.map((a) => a.key) });
    expect(book.chapters.map((c) => c.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    expect(findNumberAnomalies(book.chapters)).toEqual([]);
  });

  it("被整体挪走的几章（序号没有重复）是乱序，不是笔误", () => {
    // 第 3–5 章挪到了第 12 章之后。
    const list = chapters([1, 2, 6, 7, 8, 9, 10, 11, 12, 3, 4, 5, 13]);
    expect(findNumberAnomalies(list).some((a) => a.kind === "numberTypo")).toBe(false);
    expect(findNumberAnomalies(list).filter((a) => a.kind === "outOfOrder")).toHaveLength(3);
  });

  it("连续写错超过 10 章时不当作笔误", () => {
    // 第 31–41 章写成了第 3–13 章（11 章）；同样的 10 章则是笔误。
    const run = (n: number) => chapters([...Array.from({ length: 30 }, (_, i) => i + 1), ...Array.from({ length: n }, (_, i) => i + 3), 31 + n]);
    expect(findNumberAnomalies(run(11)).some((a) => a.kind === "numberTypo")).toBe(false);
    expect(findNumberAnomalies(run(10)).filter((a) => a.kind === "numberTypo")).toHaveLength(10);
  });

  it("按卷分别检查：卷内序号从 1 开始不算异常，也不是推断的分卷边界", () => {
    const list = [
      { order: 0, number: 1, title: "第一章", volume: "第一卷" },
      { order: 1, number: 2, title: "第二章", volume: "第一卷" },
      { order: 2, number: 1, title: "第一章", volume: "第二卷" },
      { order: 3, number: 3, title: "第三章", volume: "第二卷" },
    ];
    expect(findNumberAnomalies(list)).toEqual([{ key: "missing|1|2|2", section: 1, kind: "missing", from: 2, to: 2, after: 2 }]);
  });

  it("卷之间接着编号时，卷内重新从第 1 章开始是序号重置，不是乱序", () => {
    const list = [
      { order: 0, number: 1, title: "第一章", volume: "卷一" },
      { order: 1, number: 2, title: "第二章", volume: "卷一" },
      { order: 2, number: 3, title: "第三章", volume: "卷二" },
      { order: 3, number: 4, title: "第四章", volume: "卷二" },
      { order: 4, number: 1, title: "番外1", volume: "卷二" },
      { order: 5, number: 2, title: "番外2", volume: "卷二" },
    ];
    expect(findNumberAnomalies(list)).toEqual([{ key: "sectionReset|2", section: 2, kind: "sectionReset", order: 4, previous: 4 }]);
    // 卷首没有接着上一卷编号时，第 1 章仍是乱序。
    const jumbled = list.map((c, i) => (i === 2 ? { ...c, number: 7 } : i === 3 ? { ...c, number: 8 } : c));
    expect(findNumberAnomalies(jumbled).map((a) => a.kind)).not.toContain("sectionReset");
  });
});

describe("applyNumberFixes", () => {
  it("只移动选择修复的章节；无序号章节跟随移动，开头的留在最前", () => {
    // 0 序章，1 第3章，2 第1章，3 番外（跟随第1章），4 第2章 → 乱序的是第3章
    const list = chapters([null, 3, 1, null, 2]);
    expect(applyNumberFixes(list, [])).toEqual([0, 1, 2, 3, 4]);
    expect(applyNumberFixes(list, ["outOfOrder|0|3|第3章"])).toEqual([0, 2, 3, 4, 1]);
  });

  it("只修复其中一处时，其他乱序保持原位", () => {
    // 第4章与第2章都放错：只修复第4章。
    const list = chapters([1, 4, 3, 5, 2]);
    const keys = findNumberAnomalies(list).filter((a) => a.kind === "outOfOrder").map((a) => a.key);
    expect(keys).toEqual(["outOfOrder|0|4|第4章", "outOfOrder|0|2|第2章"]);
    expect(applyNumberFixes(list, ["outOfOrder|0|4|第4章"])).toEqual([0, 2, 1, 3, 4]);
    expect(applyNumberFixes(list, keys)).toEqual([0, 4, 2, 1, 3]);
  });

  it("在分卷内移动，不跨分卷", () => {
    // 卷一：1 3 2；卷二：1 2
    const list = chapters([1, 3, 2, 1, 2]);
    expect(applyNumberFixes(list, ["outOfOrder|0|3|第3章"])).toEqual([0, 2, 1, 3, 4]);
  });

  it("修复不越过卷标题", () => {
    // 第一卷：卷标题 0、第3章 1、第1章 2；第二卷：卷标题 3、第1章 4
    const list = [
      { order: 0, number: null, title: "第一卷", volume: "第一卷", volumeStart: true },
      { order: 1, number: 3, title: "第3章", volume: "第一卷" },
      { order: 2, number: 1, title: "第1章", volume: "第一卷" },
      { order: 3, number: null, title: "第二卷", volume: "第二卷", volumeStart: true },
      { order: 4, number: 1, title: "第1章", volume: "第二卷" },
    ];
    expect(applyNumberFixes(list, ["outOfOrder|0|3|第3章"])).toEqual([0, 2, 1, 3, 4]);
  });
});

describe("processManuscript 修复章节序号", () => {
  const raw = ["序章 开端", "楔子正文。", "第三章 丙", "丙正文。", "第一章 甲", "甲正文。", "番外 插曲", "番外正文。", "第二章 乙", "乙正文。"].join("\n");
  const bytes = new TextEncoder().encode(raw);
  const options = { ...DEFAULT_PROCESS_OPTIONS, smartLineBreak: false, indent: false };

  it("默认不修复", async () => {
    const draft = await processManuscript(bytes, options);
    expect(draft.chapters.map((c) => c.title)).toEqual(["序章 开端", "第三章 丙", "第一章 甲", "番外 插曲", "第二章 乙"]);
  });

  it("修复后正文与章节索引一致，番外跟随第一章，正文不丢失", async () => {
    const before = await processManuscript(bytes, options);
    const [anomaly] = findNumberAnomalies(before.chapters);
    expect(anomaly?.key).toBe("outOfOrder|0|3|第三章 丙");
    const draft = await processManuscript(bytes, { ...options, numberFixes: [anomaly!.key] });
    expect(draft.chapters.map((c) => c.title)).toEqual(["序章 开端", "第一章 甲", "番外 插曲", "第二章 乙", "第三章 丙"]);
    const text = new TextEncoder().encode(draft.text);
    const body = (i: number) =>
      new TextDecoder().decode(text.subarray(draft.chapters[i]!.byteOffset, draft.chapters[i]!.byteOffset + draft.chapters[i]!.byteLength));
    expect(draft.chapters.map((_, i) => body(i))).toEqual(["楔子正文。", "甲正文。", "番外正文。", "乙正文。", "丙正文。"]);
    expect([...draft.text].sort().join("")).toBe([...before.text].sort().join(""));
    expect(findNumberAnomalies(draft.chapters)).toEqual([]);
  });
});
