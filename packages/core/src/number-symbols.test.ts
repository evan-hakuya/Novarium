import { describe, expect, it } from "vitest";
import { isSymbolNumberedHeading, symbolNumber } from "./number-symbols";

describe("symbolNumber", () => {
  it("reads the value of number symbols", () => {
    const cases: [string, number][] = [
      ["①", 1], ["⑩", 10], ["㉑", 21], ["㊿", 50], ["❶", 1], ["⓴", 20], ["➀", 1], ["➓", 10],
      ["⓵", 1], ["⑴", 1], ["⒇", 20], ["⒈", 1], ["㊀", 1], ["㈩", 10], ["⓪", 0], ["⓿", 0],
    ];
    for (const [c, v] of cases) expect(symbolNumber(c), c).toBe(v);
  });

  it("ignores plain digits, Chinese numerals, superscripts and fractions", () => {
    for (const c of ["1", "１", "〇", "一", "²", "½", "字"]) expect(symbolNumber(c), c).toBeNull();
  });
});

describe("isSymbolNumberedHeading", () => {
  it("accepts a symbol number followed by a title", () => {
    for (const t of ["〇② 标题", "①〇 标题", "①③ 标题", "❸　标题", "⑴ 标题"]) expect(isSymbolNumberedHeading(t), t).toBe(true);
  });

  it("rejects footnotes without a space, plain numbers and long tokens", () => {
    for (const t of ["①注释", "02 标题", "〇〇 标题", "①②③④⑤ 标题", "②"]) expect(isSymbolNumberedHeading(t), t).toBe(false);
  });
});
