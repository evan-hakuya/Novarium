import { describe, expect, it } from "vitest";
import { countNames, countNear, findNameCandidates, namePattern } from "./names";

/** 合成的正文：两个名字反复出现在不同的上下文里，混着常见的普通词。 */
const verbs = ["推开门", "收起伞", "翻开书", "放下杯子", "看见一只猫", "听见雨声", "想起旧事", "沿着河边散步", "点亮灯", "合上窗"];
const text = Array.from({ length: 200 }, (_, i) => {
  const verb = verbs[i % 10];
  return `　　沈砚秋${verb}。${i % 3 ? "“" : ""}洛维安${verbs[(i * 7) % 10]}，虽然${verb}。\n　　沈砚秋说道：“${verbs[(i * 3) % 10]}。”洛维安·格雷${verbs[(i * 9) % 10]}。`;
}).join("\n");

describe("findNameCandidates", () => {
  const found = findNameCandidates(text, 10);

  it("人名排在前面，旁边总是标点或点号的名字也找得到", () => {
    expect(found.slice(0, 2).map((c) => c.word).sort()).toEqual(["沈砚秋", "洛维安"].sort());
    const words = findNameCandidates(text, 100).map((c) => c.word);
    // 只在「洛维安·格雷」里出现。
    expect(words).toContain("格雷");
    // 名字的半截和拼上动词的都不要。
    expect(words.filter((w) => w !== "洛维安" && /洛|维|砚/.test(w) && w !== "沈砚秋")).toEqual([]);
  });

  it("给出次数与两处例句，不超过上限", () => {
    const name = found.find((c) => c.word === "沈砚秋")!;
    expect(name.count).toBe(400);
    for (const e of name.examples) expect(e).toContain("沈砚秋");
    expect(name.examples.every((e) => e.length <= 40 && !e.includes("\n"))).toBe(true);
    expect(findNameCandidates(text, 1)).toHaveLength(1);
  });

  it("以虚字结尾的名字，那个字几乎总跟着时才算，而且不占名额", () => {
    const more = `${text}\n${verbs.map((v, i) => `　　沈清如${v}。安静地${v}。安静${verbs[(i * 3) % 10]}。`).join("\n").repeat(9)}`;
    const all = findNameCandidates(more, 100);
    expect(all.find((c) => c.word === "沈清如")).toMatchObject({ count: 90, bound: true });
    expect(all.map((c) => c.word)).not.toContain("安静地");
    const two = findNameCandidates(more, 2);
    expect(two.filter((c) => !c.bound).map((c) => c.word)).toEqual(all.filter((c) => !c.bound).slice(0, 2).map((c) => c.word));
  });

  it("普通词标为词典认识；太短的正文没有候选", () => {
    expect(findNameCandidates(text, 100).find((c) => c.word === "虽然")?.known ?? true).toBe(true);
    expect(findNameCandidates("他推开门。", 10)).toEqual([]);
    expect(findNameCandidates("", 10)).toEqual([]);
  });
});

describe("countNames", () => {
  it("按章统计；同一个人的几个名字连写时只算一次", () => {
    const chapters = ["洛维安·格雷来了。格雷坐下。", "没有人。", "洛维安和格雷。"];
    expect(countNames(chapters, [["洛维安", "格雷"], ["格雷"]])).toEqual([[2, 0, 2], [2, 0, 1]]);
  });

  it("长名字包含短名字时只算一次；名字里的符号按原样匹配", () => {
    expect(countNames(["老格雷走了，格雷。"], [["格雷", "老格雷"]])).toEqual([[2]]);
    expect(countNames(["A.B 与 AxB"], [["A.B"]])).toEqual([[1]]);
    expect("甲乙".match(namePattern(["乙"]))).toHaveLength(1);
  });
});

describe("countNear", () => {
  const people = [["沈砚秋", "阿秋"], ["格雷"], ["洛维安"]];

  it("数每人出现的段数与两人同段的段数，一段里出现几次都只算一段", () => {
    const chapters = ["沈砚秋看着格雷，阿秋和格雷都没说话。\n格雷走了。\n沈砚秋", "没有人。", "洛维安、格雷和阿秋。"];
    expect(countNear(chapters, people, [])).toEqual({ "0": [0, 2, 2, 1], "1": [0, 2, 2, 1], "2": [2, 1], "0 1": [0, 1, 2, 1], "0 2": [2, 1], "1 2": [2, 1] });
  });

  it("名单里其余的长名字不算成短名字", () => {
    expect(countNear(["沈砚秋和老格雷。"], people, ["老格雷"])).toEqual({ "0": [0, 1] });
    expect(countNear(["沈砚秋"], [], [])).toEqual({});
  });
});
