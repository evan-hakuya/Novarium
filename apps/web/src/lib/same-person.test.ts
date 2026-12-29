import { describe, expect, it } from "vitest";
import { countJoined } from "./names";
import type { Person } from "./people";
import { keepApart, suggestPairs, withoutTitle } from "./same-person";

const person = (name: string, total: number, words = [name]): Person => ({ main: name, name, words, counts: [total], total, first: 0, peak: 0 });
const brief = (pairs: ReturnType<typeof suggestPairs>) => pairs.map((p) => [p.from.name, p.to.name, p.names]);

describe("countJoined", () => {
  it("按章数出用点连写的全名，不到 3 次的不要", () => {
    const chapters = ["洛维安·格雷来了。洛维安·格雷说。", "洛维安和格雷。", "洛维安.格雷。洛维安·格雷。", "安娜·格雷"];
    expect(countJoined(chapters, ["格雷", "洛维安", "安娜"])).toEqual({ "洛维安·格雷": [0, 2, 2, 2] });
    expect(countJoined(["甲·乙·丙"], ["甲", "乙", "丙"], 1)).toEqual({ "甲·乙": [0, 1], "乙·丙": [0, 1] });
    expect(countJoined(["甲·乙"], ["甲"], 1)).toEqual({});
    // 点的写法不同合起来算；长名字里不找短名字。
    expect(countJoined(["甲·乙甲・乙甲・乙"], ["甲", "乙"])).toEqual({ "甲・乙": [0, 3] });
    expect(countJoined(["丽安娜·格雷"], ["丽安娜", "安娜", "格雷"], 1)).toEqual({ "丽安娜·格雷": [0, 1] });
  });
});

describe("称呼", () => {
  it("去掉「老」和称呼", () => {
    expect(["林同学", "老林", "老林先生", "林晚", "老", "先生"].map(withoutTitle)).toEqual(["林", "林", "林", null, null, null]);
  });

  it("只对得上一个人时提示，写明原因", () => {
    const people = [person("林晚", 90), person("林同学", 20), person("周叔", 9), person("周", 5)];
    const pairs = suggestPairs(people, {}, undefined, 1);
    expect(brief(pairs)).toEqual([["林同学", "林晚", ["林晚", "林同学"]], ["周叔", "周", ["周", "周叔"]]]);
    expect(pairs.map((p) => p.reason)).toEqual(["「林同学」去掉称呼是「林」，名单里以它开头的姓名只有「林晚」。", "「周叔」去掉称呼就是「周」。"]);
    expect(suggestPairs([...people, person("林早", 8)], {}, undefined, 1)).toHaveLength(1);
  });
});

it("已经有不带称呼的名字时不提示；「林文君」也算一个姓林的人", () => {
  expect(suggestPairs([person("林同学", 20, ["林同学", "林晚"]), person("林早", 8)], {}, undefined, 1)).toEqual([]);
  expect(suggestPairs([person("林同学", 20), person("林文君", 9), person("林早", 8)], {}, undefined, 1)).toEqual([]);
  expect(brief(suggestPairs([person("林同学", 20), person("林叔", 9), person("林早", 8)], {}, undefined, 1)).map((p) => p[1])).toEqual(["林早", "林早"]);
});

it("对上的那一行起过显示名时，原因里写真名", () => {
  const [pair] = suggestPairs([person("林同学", 20), { ...person("林晚", 90), name: "旅人先生" }], {}, undefined, 1);
  expect(pair).toMatchObject({ names: ["旅人先生", "林同学"], reason: "「林同学」去掉称呼是「林」，名单里以它开头的姓名只有「林晚」。" });
});

describe("连写的全名", () => {
  const people = [person("洛维安", 80), person("格雷", 40), person("安娜", 30)];

  it("占次数少的名字三分之一以上才提示，同一个姓只配连写最多的", () => {
    const pairs = suggestPairs(people, { "洛维安·格雷": [0, 20], "安娜·格雷": [0, 15] }, undefined, 1);
    expect(brief(pairs)).toEqual([["格雷", "洛维安", ["洛维安·格雷", "洛维安", "格雷"]]]);
    expect(pairs[0]!.reason).toBe("原文把两个名字连写成「洛维安·格雷」，共 20 次，占「格雷」出现次数的 50%。");
    expect(suggestPairs(people, { "洛维安·格雷": [0, 13] }, undefined, 1)).toEqual([]);
  });

  it("连写最多的那个不合适时，不换下一个", () => {
    const forms = { "洛维安·格雷": [0, 100], "安娜·格雷": [0, 20] };
    expect(suggestPairs([person("格雷", 1000), person("洛维安", 900), person("安娜", 30)], forms, undefined, 1)).toEqual([]);
    expect(suggestPairs(people, { "洛维安·格雷": [0, 20], "安娜·格雷": [0, 15] }, [["格雷", "洛维安"]], 1)).toEqual([]);
  });

  it("起过显示名的，先用它；称呼只看真名", () => {
    const named = { ...people[0]!, name: "旅人先生" };
    expect(suggestPairs([named, people[1]!, person("旅人", 5)], { "洛维安·格雷": [0, 20] }, undefined, 1).map((p) => p.names)).toEqual([["旅人先生", "洛维安·格雷", "格雷"]]);
  });

  it("分开一个名字后，可选的名字不重复", () => {
    const rows = [person("洛维安·格雷", 90, ["洛维安·格雷", "洛维安"]), person("格雷", 40)];
    expect(suggestPairs(rows, { "洛维安·格雷": [0, 20] }, undefined, 1)[0]!.names).toEqual(["洛维安·格雷", "格雷"]);
  });

  it("合并好的全名不再和同姓的人配对", () => {
    const merged = [person("洛维安·格雷", 100, ["洛维安·格雷", "洛维安", "格雷"]), person("安娜", 30)];
    expect(suggestPairs(merged, { "洛维安·格雷": [0, 20], "安娜·格雷": [0, 15] }, undefined, 1)).toEqual([]);
  });

  it("只算前 end 章", () => {
    expect(suggestPairs(people, { "洛维安·格雷": [0, 2, 5, 30] }, undefined, 5)).toEqual([]);
    expect(suggestPairs(people, { "洛维安·格雷": [0, 2, 5, 30] }, undefined, 6)).toHaveLength(1);
  });

  it("说过不是同一个人的不再提示，合并过别的名字后也一样", () => {
    const forms = { "洛维安·格雷": [0, 20] };
    const base = { words: {}, added: [], removed: [], merged: {} };
    const { apart } = keepApart(base, suggestPairs(people, forms, undefined, 1)[0]!);
    expect(suggestPairs(people, forms, apart, 1)).toEqual([]);
    expect(suggestPairs([person("旅人", 90, ["旅人", "洛维安"]), people[1]!], forms, apart, 1)).toEqual([]);
  });
});
