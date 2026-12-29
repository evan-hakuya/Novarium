import { describe, expect, it } from "vitest";
import { countJoined, countRanks, parseRank } from "./names";
import type { BookPeople } from "@/api/people";
import type { Person } from "./people";
import { keepApart, namesFor, suggestGroups, withoutTitle, type Group } from "./same-person";

const person = (name: string, total: number, words = [name]): Person => ({ main: name, name, words, counts: [total], total, first: 0, peak: 0 });
const NONE: BookPeople = { words: {}, added: [], removed: [], merged: {} };
const suggest = (rows: Person[], joined: Record<string, number[]> = {}, apart?: BookPeople["apart"], end = 1) => suggestGroups(rows, { joined }, { ...NONE, apart }, end);
/** 「叫法→角色」。 */
const brief = (groups: Group[]) => groups.flatMap(({ to, aliases }) => aliases.map((a) => `${a.person.name}→${to.name}`));
const names = (groups: Group[]) => groups.map((g) => namesFor(g.to, g.aliases));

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
    expect(["林同学", "老林", "老林先生", "林晚", "老", "先生", "林会长", "林副会长"].map(withoutTitle)).toEqual(["林", "林", "林", null, null, null, "林", "林"]);
  });

  it("只对得上一个人时提示，写明原因", () => {
    const people = [person("林晚", 90), person("林同学", 20), person("周叔", 9), person("周", 5)];
    const groups = suggest(people);
    expect(brief(groups)).toEqual(["林同学→林晚", "周叔→周"]);
    expect(groups.map((g) => g.aliases[0]!.reason)).toEqual(["去掉称呼是「林」，名单里以它开头的姓名只有「林晚」。", "去掉称呼就是「周」。"]);
    expect(brief(suggest([...people, person("林早", 80)]))).toEqual(["周叔→周"]);
  });

  it("已经有不带称呼的名字时不提示；「林文君」也算一个姓林的人", () => {
    expect(suggest([person("林同学", 20, ["林同学", "林晚"]), person("林早", 8)])).toEqual([]);
    expect(suggest([person("林同学", 20), person("林文君", 9), person("林早", 8)])).toEqual([]);
    expect(brief(suggest([person("林同学", 20), person("林叔", 9), person("林早", 8)]))).toEqual(["林同学→林早", "林叔→林早"]);
  });

  it("对上的那一行起过显示名时，原因里写真名", () => {
    const groups = suggest([person("林同学", 20), { ...person("林晚", 90), name: "旅人先生" }]);
    expect(names(groups)).toEqual([["旅人先生", "林同学"]]);
    expect(groups[0]!.aliases[0]!.reason).toContain("只有「林晚」");
  });

  it("平辈称呼在同姓的几个人里取明显最多的；职务和长辈不取", () => {
    const people = [person("白石凛", 900), person("白石遥", 80), person("白石同学", 50), person("白石老师", 40), person("白石叔", 30)];
    expect(brief(suggest(people))).toEqual(["白石同学→白石凛"]);
    expect(suggest(people)[0]!.aliases[0]!.reason).toBe("去掉称呼是「白石」，名单里以它开头的姓名出现最多的是「白石凛」。");
    expect(suggest([person("白石凛", 900), person("白石遥", 100), person("白石同学", 50)])).toEqual([]);
  });

  it("亲属称呼不提示给本人，只和同类的配", () => {
    expect(brief(suggest([person("白石凛", 900), person("白石太太", 50), person("白石母亲", 30), person("白石父亲", 20)]))).toEqual(["白石母亲→白石太太"]);
    expect(suggest([person("林晚", 900), person("林太太", 50), person("林晚母亲", 30), person("林晚太太", 20)])).toEqual([]);
    expect(brief(suggest([person("罗兰", 900), person("罗兰夫人", 50)]))).toEqual(["罗兰夫人→罗兰"]);
  });

  it("泛称和排行去掉称呼后不当作姓名", () => {
    expect(suggest([person("林晚", 900), person("林哥", 50), person("小姨", 40), person("小满月", 30), person("大叔", 20), person("大山海", 10)])).toEqual([]);
    expect(suggest([person("沈二郎", 90), person("沈二叔", 50)])).toEqual([]);
  });
});

describe("只叫名", () => {
  it("名、「小、阿」加名，对方要是常见的姓", () => {
    expect(brief(suggest([person("沈砚秋", 900), person("砚秋", 950), person("阿秋", 20), person("小砚秋", 10)]))).toEqual(["砚秋→沈砚秋", "阿秋→沈砚秋", "小砚秋→沈砚秋"]);
    expect(suggest([person("凯瑟琳", 90), person("瑟琳", 50), person("费尔德", 40), person("阿尔德", 30), person("贝法", 90), person("小贝法", 20)])).toEqual([]);
  });

  it("有几个人叫这个名，或只剩一个字而对方更少见时不提示", () => {
    expect(suggest([person("沈砚秋", 90), person("林砚秋", 80), person("砚秋", 50)])).toEqual([]);
    expect(suggest([person("沈砚秋", 10), person("阿秋", 20)])).toEqual([]);
  });
});

describe("排行", () => {
  it("认出排行，数带姓的叫法；不带称呼的「周三」不单独算", () => {
    expect(["老九", "九哥", "九", "小二", "阿七姐", "九天", "沈九爷"].map(parseRank)).toEqual([{ rank: "九", title: "" }, { rank: "九", title: "哥" }, null, { rank: "二", title: "" }, { rank: "七", title: "姐" }, null, null]);
    expect(countRanks(["沈九爷来了，沈九哥！", "沈九爷，沈九。沈九十岁。周三，周三，周三见。"])).toEqual({ 沈九爷: [0, 1, 1, 1], 沈九哥: [0, 1], 沈九: [1, 1] });
  });

  const people = [person("沈砚秋", 900), person("九爷", 50), person("老九", 40), person("九姐", 30), person("六哥", 20)];
  const known = { ...NONE, words: Object.fromEntries(people.map((p) => [p.main, "person" as const])) };
  const ranks = { 沈九爷: [0, 5, 4, 5], 沈九哥: [0, 1], 沈九: [0, 8] };

  it("带姓的叫法只对得上一个人时提示，名单外的叫法也列出", () => {
    const [group] = suggestGroups(people, { ranks }, known, 9);
    expect(group!.aliases.map((a) => [a.person.name, a.person.total, a.unlisted])).toEqual([["九爷", 50, undefined], ["老九", 40, undefined], ["沈九", 8, true]]);
    expect(new Set(group!.aliases.map((a) => a.reason))).toEqual(new Set(["正文里有「沈九爷」这类叫法 11 次，名单里姓沈的只有「沈砚秋」。"]));
  });

  it("排行已经合并过，仍提示名单外的叫法；合并、移除或说过不是的不再列", () => {
    const rows = [person("沈砚秋", 950, ["沈砚秋", "九爷"])];
    expect(brief(suggestGroups(rows, { ranks }, NONE, 9))).toEqual(["沈九→沈砚秋"]);
    expect(suggestGroups(rows, { ranks }, { ...NONE, merged: { 沈九: "沈砚秋" } }, 9)).toEqual([]);
    expect(suggestGroups(rows, { ranks }, { ...NONE, removed: ["沈九"] }, 9)).toEqual([]);
    expect(suggestGroups(rows, { ranks }, { ...NONE, apart: [["沈九", "沈砚秋"]] }, 9)).toEqual([]);
  });

  it("名单里就有「沈九」时，「九爷」说的是他", () => {
    expect(brief(suggestGroups([...people, person("沈九", 60)], { ranks }, known, 9))).toEqual(["九爷→沈九", "老九→沈九"]);
  });

  it("次数不够、同姓不止一个、别的姓也有这个排行时不提示；只算前 end 章", () => {
    expect(suggestGroups(people, { ranks: { 沈九爷: [0, 2, 5, 9] } }, known, 5)).toEqual([]);
    expect(suggestGroups([...people, person("沈清", 10)], { ranks }, known, 9)).toEqual([]);
    expect(suggestGroups(people, { ranks: { ...ranks, 赵九爷: [0, 4] } }, known, 9)).toEqual([]);
  });
});

describe("连写的全名", () => {
  const people = [person("洛维安", 80), person("格雷", 40), person("安娜", 30)];

  it("占次数少的名字三分之一以上才提示，同一个姓只配连写最多的", () => {
    const groups = suggest(people, { "洛维安·格雷": [0, 20], "安娜·格雷": [0, 15] });
    expect(brief(groups)).toEqual(["格雷→洛维安"]);
    expect(names(groups)).toEqual([["洛维安·格雷", "洛维安", "格雷"]]);
    expect(groups[0]!.aliases[0]!.reason).toBe("原文把两个名字连写成「洛维安·格雷」，共 20 次，占「格雷」出现次数的 50%。");
    expect(suggest(people, { "洛维安·格雷": [0, 13] })).toEqual([]);
  });

  it("连写最多的那个不合适时，不换下一个", () => {
    const forms = { "洛维安·格雷": [0, 100], "安娜·格雷": [0, 20] };
    expect(suggest([person("格雷", 1000), person("洛维安", 900), person("安娜", 30)], forms)).toEqual([]);
    expect(suggest(people, { "洛维安·格雷": [0, 20], "安娜·格雷": [0, 15] }, [["格雷", "洛维安"]], 1)).toEqual([]);
  });

  it("起过显示名的，先用它；称呼只看真名", () => {
    const named = { ...people[0]!, name: "旅人先生" };
    expect(names(suggest([named, people[1]!, person("旅人", 5)], { "洛维安·格雷": [0, 20] }))).toEqual([["旅人先生", "洛维安·格雷", "格雷"]]);
  });

  it("分开一个名字后，可选的名字不重复", () => {
    const rows = [person("洛维安·格雷", 90, ["洛维安·格雷", "洛维安"]), person("格雷", 40)];
    expect(names(suggest(rows, { "洛维安·格雷": [0, 20] }))).toEqual([["洛维安·格雷", "格雷"]]);
  });

  it("合并好的全名不再和同姓的人配对", () => {
    const merged = [person("洛维安·格雷", 100, ["洛维安·格雷", "洛维安", "格雷"]), person("安娜", 30)];
    expect(suggest(merged, { "洛维安·格雷": [0, 20], "安娜·格雷": [0, 15] })).toEqual([]);
  });

  it("只算前 end 章", () => {
    expect(suggest(people, { "洛维安·格雷": [0, 2, 5, 30] }, undefined, 5)).toEqual([]);
    expect(suggest(people, { "洛维安·格雷": [0, 2, 5, 30] }, undefined, 6)).toHaveLength(1);
  });

  it("说过不是同一个人的不再提示，合并过别的名字后也一样", () => {
    const forms = { "洛维安·格雷": [0, 20] };
    const [group] = suggest(people, forms);
    const { apart } = keepApart(NONE, group!.to, group!.aliases);
    expect(suggest(people, forms, apart, 1)).toEqual([]);
    expect(suggest([person("旅人", 90, ["旅人", "洛维安"]), people[1]!], forms, apart, 1)).toEqual([]);
  });
});
