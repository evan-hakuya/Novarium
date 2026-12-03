import { DEFAULT_PROCESS_OPTIONS } from "@novarium/core/validate";
import { describe, expect, it } from "vitest";
import { bookHealth } from "./books";

const chapter = (order: number, number: number | null, byteLength = 10) => ({ order, title: `第${number}章`, number, volume: null, byteLength });

describe("bookHealth", () => {
  it("counts unhandled anomalies by kind and empty chapters, skipping ignored ones and volume boundaries", () => {
    // 缺第 3 章、第 5 章重复、第 7 章是空章节；之后序号从 1 重新开始（分卷边界，不算）。
    const index = [1, 2, 4, 5, 5, 6, 7, 1, 2].map((n, i) => chapter(i, n, n === 7 ? 0 : 10));
    expect(bookHealth(index, DEFAULT_PROCESS_OPTIONS)).toEqual({ anomalies: { missing: 1, duplicate: 1 }, emptyChapters: 1 });
    expect(bookHealth(index, { ...DEFAULT_PROCESS_OPTIONS, numberIgnores: ["missing|0|3|3"] })).toEqual({
      anomalies: { duplicate: 1 },
      emptyChapters: 1,
    });
  });

  it("reports nothing for a clean book, and reads options saved by older versions", () => {
    const { numberIgnores, ...old } = DEFAULT_PROCESS_OPTIONS;
    expect(numberIgnores).toEqual([]);
    expect(bookHealth([1, 2, 3].map((n, i) => chapter(i, n)), old)).toEqual({ anomalies: {}, emptyChapters: 0 });
  });

  it("counts every chapter of a failed split as empty", () => {
    expect(bookHealth([1, 2, 3, 4].map((n, i) => chapter(i, n, 0)), DEFAULT_PROCESS_OPTIONS)).toEqual({ anomalies: {}, emptyChapters: 4 });
  });

  it("does not count title-only author notices as empty chapters", () => {
    const index = [chapter(0, 1), { order: 1, title: "请假", number: null, volume: null, byteLength: 0, notice: true }, chapter(2, 2)];
    expect(bookHealth(index, DEFAULT_PROCESS_OPTIONS).emptyChapters).toBe(0);
  });
});
