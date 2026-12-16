import { describe, expect, it } from "vitest";
import type { AiReviewItem } from "./ai-review";
import { countPending, excerpt, itemKind, reviewNumbers, seamRuns } from "./number-review";

const chapter = (order: number, number: number) => ({ order, number, title: `第${number}章` });
const none = { numberIgnores: [], numberFixes: [] };

describe("哪些章节异常挡住导入", () => {
  it("缺号与重复编号只提示，不计入", () => {
    // 第 2 章缺号，第 4 章重复。
    const items = reviewNumbers([chapter(0, 1), chapter(1, 3), chapter(2, 4), chapter(3, 4)], none);
    expect(items.map(itemKind).sort()).toEqual(["duplicate", "missing"]);
    expect(countPending(items)).toBe(0);
  });

  it("序号笔误只提示、可以修复；修复后按改写后的标题找到这一章", () => {
    const typo = reviewNumbers([chapter(0, 5), chapter(1, 6), chapter(2, 6), chapter(3, 8)], none);
    expect(typo.map(itemKind)).toEqual(["numberTypo"]);
    expect(countPending(typo)).toBe(0);
    const fixed = reviewNumbers([chapter(0, 5), chapter(1, 6), chapter(2, 7), chapter(3, 8)], { ...none, numberFixes: [typo[0]!.key] });
    expect(fixed).toEqual([{ key: typo[0]!.key, status: "fixed", kind: "numberTypo", number: 7, title: "第6章", order: 2 }]);
  });

  it("乱序计入，忽略后不再计入", () => {
    const chapters = [chapter(0, 1), chapter(1, 2), chapter(2, 5), chapter(3, 3), chapter(4, 4), chapter(5, 6)];
    const items = reviewNumbers(chapters, none);
    const outOfOrder = items.find((i) => itemKind(i) === "outOfOrder");
    expect(outOfOrder).toBeDefined();
    expect(countPending(items)).toBe(1);
    expect(countPending(reviewNumbers(chapters, { ...none, numberIgnores: [outOfOrder!.key] }))).toBe(0);
  });

  it("待处理的 AI 复核结果计入，分卷边界不计入", () => {
    // 序号从 3 回到 1：分卷边界，无需处理。
    const items = reviewNumbers([chapter(0, 1), chapter(1, 2), chapter(2, 3), chapter(3, 1), chapter(4, 2)], none);
    expect(items.map(itemKind)).toEqual(["sectionReset"]);
    const ai = { key: "ai|0|请假条", status: "pending", ai: { kind: "notice" } } as unknown as AiReviewItem;
    expect(countPending([...items, ai])).toBe(1);
  });
});

describe("对照前后文（#325）", () => {
  const dup = (orders: number[]) => ({ key: "d", section: 0, kind: "duplicate" as const, number: 5, orders });

  it("相邻的重复章节带前后各一章，合成一段", () => {
    expect(seamRuns(dup([4, 6]), 20)).toEqual([[3, 4, 5, 6, 7]]);
  });

  it("离得远的分成几段，并截在书的首尾", () => {
    expect(seamRuns(dup([0, 10]), 11)).toEqual([[0, 1], [9, 10]]);
  });

  it("缺号列出缺口两侧", () => {
    expect(seamRuns({ key: "m", section: 0, kind: "missing", from: 3, to: 3, after: 2 }, 20)).toEqual([[1, 2, 3, 4]]);
  });

  it("截取开头与结尾，空白合成一个空格", () => {
    const text = "　　甲乙丙\n\n　　" + "中".repeat(10) + "\n　　丁戊己";
    expect(excerpt(text, 3)).toEqual({ head: "甲乙丙", tail: "丁戊己", length: 16 });
    expect(excerpt(text, 5).head).toBe("甲乙丙 中");
  });

  it("短章只给开头", () => {
    expect(excerpt("　　短章。", 3)).toEqual({ head: "短章。", tail: "", length: 3 });
  });
});
