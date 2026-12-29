import { describe, expect, it } from "vitest";
import { findAliasPairs } from "./alias-pairs";

const find = (chapters: string[], people: string[][], limit = 9) => findAliasPairs(chapters, people, limit);
const brief = (...args: Parameters<typeof find>) => find(...args).map(({ a, b }) => `${a}=${b}`);
const PEOPLE = [["沈砚秋"], ["洛维安"], ["林晚"]];

describe("挑出可能是同一个人的配对", () => {
  it("中间有「就是、化名」等词，附上原文和它在第几章", () => {
    expect(find(["没有线索。", "原来洛维安就是沈砚秋。林晚点头。"], PEOPLE)).toEqual([{ a: "洛维安", b: "沈砚秋", quotes: [{ text: "原来洛维安就是沈砚秋。", order: 1 }] }]);
    // 隔得太远、隔了一句或没有这些词的不算。
    expect(brief(["洛维安和沈砚秋。洛维安就是这样。沈砚秋笑了。", `洛维安就是${"很".repeat(20)}沈砚秋。`], PEOPLE)).toEqual([]);
  });

  it("紧挨着至少两次；偶尔一次多半是并列", () => {
    expect(brief(["洛维安（沈砚秋）来了。"], PEOPLE)).toEqual([]);
    expect(brief(["洛维安（沈砚秋）来了。", "沈砚秋（洛维安）走了。"], PEOPLE)).toEqual(["洛维安=沈砚秋"]);
  });

  it("有说明的句子在前，按出现的先后，最多 4 句", () => {
    const chapters = ["洛维安（沈砚秋）来了。", "洛维安就是沈砚秋。", "", "洛维安，化名沈砚秋。", "洛维安（沈砚秋）走了。", "洛维安又名沈砚秋。"];
    expect(find(chapters, PEOPLE)[0]!.quotes.map((q) => q.order)).toEqual([1, 3, 5, 0]);
  });

  it("已经是同一个人的、用点连成全名的不算", () => {
    expect(brief(["洛维安就是沈砚秋。"], [["沈砚秋", "洛维安"], ["林晚"]])).toEqual([]);
    expect(brief(["洛维安·格雷，洛维安·格雷。"], [["洛维安"], ["格雷"]])).toEqual([]);
  });

  it("昵称、称呼与姓名有相同的字", () => {
    const [pair] = find(["小晚笑了。", "林晚回头，小晚也回头。"], [["林晚"], ["小晚"], ["沈砚秋"]]);
    expect(pair).toMatchObject({ a: "小晚", b: "林晚" });
    expect(pair!.quotes[0]).toEqual({ text: "林晚回头，小晚也回头。", order: 1 });
    // 从没在一段里出现过，也各附一句。
    expect(find(["小晚笑了。", "林晚回头。"], [["林晚"], ["小晚"]])[0]!.quotes.length).toBeGreaterThan(1);
  });

  it("称号要紧跟同一个名字 20 次，附上各章次数", () => {
    const line = "“夜莺”沈砚秋。";
    expect(find([line.repeat(19)], PEOPLE)).toEqual([]);
    const [pair] = find([line.repeat(5), "", `${line.repeat(15)}夜莺飞了。`], PEOPLE);
    expect(pair).toMatchObject({ a: "夜莺", b: "沈砚秋", row: [0, 5, 2, 16] });
    expect(pair!.quotes).toHaveLength(4);
  });

  it("两个人共用的称号不算", () => {
    expect(brief(["“队长”沈砚秋。".repeat(30) + "“队长”林晚。".repeat(2)], PEOPLE)).toEqual(["队长=沈砚秋"]);
    expect(brief(["“队长”沈砚秋。".repeat(30) + "“队长”林晚。".repeat(3)], PEOPLE)).toEqual([]);
  });

  it("有说明的不会被昵称配对挤掉", () => {
    const family = [..."东南西北"].map((c) => [`林${c}`]);
    const chapters = ["洛维安就是沈砚秋。".repeat(3), "林先生。林老师。林东、林南、林西、林北。"];
    const pairs = brief(chapters, [...family, ["林先生"], ["林老师"], ["洛维安"], ["沈砚秋"]], 3);
    expect(pairs).toHaveLength(3);
    expect(pairs).toContain("洛维安=沈砚秋");
  });

  it("只取最像的几对；例句不超过服务端的上限", () => {
    const chapters = [`${"“夜莺”沈砚秋。".repeat(20)}洛维安就是林晚。`];
    expect(brief(chapters, PEOPLE)).toEqual(["夜莺=沈砚秋", "洛维安=林晚"]);
    expect(brief(chapters, PEOPLE, 1)).toEqual(["夜莺=沈砚秋"]);
    const [long] = find([`${"长".repeat(200)}洛维安，化名${"长".repeat(10)}沈砚秋${"长".repeat(200)}`], PEOPLE);
    expect(long!.quotes[0]!.text.length).toBeLessThanOrEqual(120);
    expect(find(["正文"], [])).toEqual([]);
  });
});
