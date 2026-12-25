import { describe, expect, it } from "vitest";
import { locateSpot, spotFromCookie } from "./landing";

const TITLE = "第一章";
/** 位置落在哪一段。 */
const at = (text: string, spot: string | undefined, title = TITLE) => {
  const hit = locateSpot(text, title, spot);
  return hit && text.slice(hit.start, hit.end);
};

describe("阅读：页首的字数", () => {
  // 客户端显示「第一章\n　　甲甲甲\n　　乙乙乙乙\n　　丙丙\n」：三段从第 4、10、17 个字开始。
  const text = "　　甲甲甲\n\n　　乙乙乙乙\n　　丙丙";
  it("落在页首所在的段", () => {
    expect([9, 10, 16, 17, 21].map((n) => at(text, `c${n}-${TITLE}`))).toEqual([null, "乙乙乙乙", "乙乙乙乙", "丙丙", "丙丙"]);
  });

  it("第一段、超出正文、章节名不符、格式不对或没有位置时不给", () => {
    for (const spot of [`c0-${TITLE}`, `c4-${TITLE}`, `c22-${TITLE}`, "c10-第二章", "c10", `cNaN-${TITLE}`, `x-${TITLE}`, "", undefined]) expect([spot, at(text, spot)]).toEqual([spot, null]);
  });

  it("注脚图标和插图各占一个字；注脚写成文字时按文字算", () => {
    const noted = "甲<note>很长的一条注释</note>甲\n乙乙\n丙丙";
    // 图标：甲注甲 = 3 字，乙从 10 开始，丙从 15 开始。
    expect([10, 15].map((n) => at(noted, `c${n}-${TITLE}`))).toEqual(["乙乙", "丙丙"]);
    // 文字：〔注：很长的一条注释〕多 10 字。
    expect([10, 20, 25].map((n) => at(noted, `ct${n}-${TITLE}`))).toEqual([null, "乙乙", "丙丙"]);
    // 插图占 1 字：乙从 8 开始。
    expect([7, 8].map((n) => at('<img src="images/0.jpg">\n乙乙\n丙丙', `c${n}-${TITLE}`))).toEqual([null, "乙乙"]);
  });

  it("章节名里可以有连字符和换行以外的任何字符", () => {
    expect(at("甲\n乙", "c9-一-二 & 三", "一-二 & 三")).toBe(null);
    expect(at("甲\n乙", "c13-一-二 & 三", "一-二 & 三")).toBe("乙");
  });
});

describe("轻悦时光：页码比例", () => {
  // 20 段，每段 100 字；每页 200 字，共 10 页。
  const text = Array.from({ length: 20 }, (_, i) => String.fromCharCode(0x4e00 + i).repeat(100)).join("\n");
  const para = (spot: string) => { const hit = at(text, spot); return hit ? hit.charCodeAt(0) - 0x4e00 : null; };
  it("读完的比例减去一页是页首", () => {
    expect(para(`r0.5_0.1-${TITLE}`)).toBe(8);
    expect(para(`r0.1_0.1-${TITLE}`)).toBe(null);
  });

  it("平板上一页一千多字也按实际页长算", () => {
    expect(para(`r0.6_0.6-${TITLE}`)).toBe(null);
    expect(para(`r0.95_0.6-${TITLE}`)).toBe(7);
  });

  it("不知道一页多长，或长得不像一页时，按 300 字算", () => {
    expect(para(`r0.500000_0.000000-${TITLE}`)).toBe(7);
    expect(para(`r0.9_0.8-${TITLE}`)).toBe(15);
  });
});

it("Cookie 只认同一本书的，坏的当作没有", () => {
  const cookie = `a=1; novarium_at=${encodeURIComponent("b1/r0.5_0.1-第一章; 二")}; c=2`;
  expect(spotFromCookie("b1", cookie)).toBe("r0.5_0.1-第一章; 二");
  expect(spotFromCookie("b2", cookie)).toBeUndefined();
  expect(spotFromCookie("b1", "")).toBeUndefined();
  expect(spotFromCookie("b1", "novarium_at=%E4%")).toBeUndefined();
});
