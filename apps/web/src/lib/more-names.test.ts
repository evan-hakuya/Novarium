import { describe, expect, it } from "vitest";
import { findMoreNames } from "./more-names";

const find = (text: string, people: string[] = [], asked: string[] = [], limit = 99) => findMoreNames(text, people, asked, limit).map((c) => c.word);
/** 每句前后的字都不同，免得碰巧总跟着同一个字。 */
const lines = (make: (left: string, right: string) => string, n = 10) => Array.from({ length: n }, (_, i) => make("甲乙丙丁戊己庚辛壬癸"[i]!, "东南西北春夏秋冬风雨"[i]!)).join("\n");

describe("引号旁的说话人", () => {
  it("引号前后「某某说」至少三次", () => {
    const text = "　　林晚笑道：“早。”\n　　“走吧。”林晚点点头。\n　　过了片刻，林晚小姐低声说：“好。”";
    expect(find(text)).toEqual(["林晚"]);
    expect(find(text.split("\n").slice(1).join("\n"))).toEqual([]);
    // 没有对话的段落不算。
    expect(find(text.replaceAll("“", "").replaceAll("”", ""))).toEqual([]);
  });

  it("已经问过的、已知名字加上动作的、虚字开头的都不要", () => {
    const say = (who: string) => lines((_, r) => `“${r}。”${who}说道。`);
    expect(find(say("林晚"), ["林晚"])).toEqual([]);
    expect(find(say("林晚"), [], ["林晚"])).toEqual([]);
    expect(find(say("林晚摆手"), ["林晚"])).toEqual([]);
    expect(find(say("然后"))).toEqual(["然后"]);
    expect(find(say("可是"))).toEqual([]);
  });

  it("名额不够时先去掉词典认识的词；附次数和两处例句", () => {
    const text = `${lines((_, r) => `“${r}。”然后说道。`)}\n${lines((_, r) => `“${r}。”洛维安说道。`, 4)}`;
    const [first, ...rest] = findMoreNames(text, [], [], 1);
    expect(first).toMatchObject({ word: "洛维安", count: 4 });
    expect(first!.examples.every((e) => e.includes("洛维安"))).toBe(true);
    expect(rest).toEqual([]);
  });
});

describe("姓加已知的名", () => {
  it("至少五次；名字本身有姓的不加", () => {
    expect(find(lines((l, r) => `${l}沈砚秋${r}`, 5), ["砚秋"])).toEqual(["沈砚秋"]);
    expect(find(lines((l, r) => `${l}沈砚秋${r}`, 4), ["砚秋"])).toEqual([]);
    expect(find(lines((l, r) => `${l}白林晚${r}`), ["林晚"])).toEqual([]);
  });

  it("复姓也算", () => {
    expect(find(lines((l, r) => `${l}上官砚秋${r}`), ["砚秋"])).toEqual(["上官砚秋"]);
  });

  it("「于」多半是介词", () => {
    expect(find(lines((l, r) => `${l}于砚秋${r}`), ["砚秋"])).toEqual([]);
  });
});

describe("补上总跟着的字", () => {
  it("切在半中间的补完整，让 AI 看得出是不是名字", () => {
    expect(find(lines((l, r) => `${l}明白砚秋${r}`), ["砚秋"])).toEqual(["明白砚秋"]);
    expect(find(lines((l, r) => `${l}司马砚秋${r}`), ["砚秋"])).toEqual(["司马砚秋"]);
    expect(find(lines((l, r) => `${l}艾尔温格雷${r}`), ["格雷", "艾尔温"])).toEqual(["艾尔温格雷"]);
  });

  it("名字最后的「地」和神态的「地」分得开", () => {
    const text = lines((_, r) => `“${r}。”郑安地说道。`);
    expect(find(text)).toEqual(["郑安地"]);
    expect(find(`${text}\n${lines((l, r) => `${l}郑安${r}`)}`)).toEqual(["郑安"]);
  });

  it("以「微、刚、道」结尾的名字不切短", () => {
    for (const who of ["沈知微", "王小刚", "沈问道"]) expect(find(lines((_, r) => `“${r}。”${who}说道。`))).toEqual([who]);
  });

  it("后面总接动作时在那里断开", () => {
    for (const act of ["说道", "开口道", "无奈道", "淡淡道", "小声说", "耸耸肩"]) expect(find(lines((_, r) => `“${r}。”林晚${act}。`, 3))).toEqual(["林晚"]);
  });

  it("用「」的对话也认；一长串重复的字不会卡住", () => {
    expect(find(lines((_, r) => `「${r}。」林晚说道。`))).toEqual(["林晚"]);
    expect(find(`“好。”林晚${"微".repeat(200)}`)).toEqual([]);
  });
});
