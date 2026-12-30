import { describe, expect, it } from "vitest";
import { countJoined, countRanks, parseRank } from "./names";
import type { BookPeople, FoundAlias, MixedName } from "@/api/people";
import type { Person } from "./people";
import { findAmbiguous, keepApart, namesFor, settleAmbiguous, suggestGroups, unsettled, withoutTitle, type Group } from "./same-person";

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
    for (const kin of ["白石阿姨", "白石太太"]) expect(brief(suggest([person("白石凛", 900), person(kin, 50), person("白石母亲", 30)]))).toEqual([`白石母亲→${kin}`]);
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
    expect(suggest([person("沈砚秋", 90), person("欧阳砚秋", 80), person("砚秋", 50)])).toEqual([]);
    expect(suggest([person("狼王", 90), person("小王", 20)])).toEqual([]);
  });
});

describe("合成一组", () => {
  it("叫法的叫法归到同一个角色", () => {
    expect(brief(suggest([person("沈砚秋", 900), person("砚秋", 90), person("砚秋先生", 9)]))).toEqual(["砚秋→沈砚秋", "砚秋先生→沈砚秋"]);
    expect(brief(suggest([person("洛维安", 80), person("格雷", 40), person("格雷先生", 5)], { "洛维安·格雷": [0, 20] }))).toEqual(["格雷→洛维安", "格雷先生→洛维安"]);
  });

  it("有准确的名字时用它；译名的后半截不算", () => {
    expect(brief(suggest([person("丽安娜", 90), person("安娜", 50), person("安娜小姐", 9)]))).toEqual(["安娜小姐→安娜"]);
    expect(suggest([person("丽安娜", 90), person("安娜小姐", 9)])).toEqual([]);
  });

  it("记下的名字并进了别人，仍然不再提示；也不能一起并进第三个人", () => {
    const rows = [{ ...person("砚秋", 90), main: "沈砚秋" }, person("砚秋同学", 9)];
    const people = { ...NONE, merged: { 沈砚秋: "旅人", 砚秋: "旅人" }, apart: [["砚秋同学", "沈砚秋"]] as [string, string][] };
    expect(suggestGroups([{ ...rows[0]!, main: "旅人" }, rows[1]!], {}, people, 1)).toEqual([]);
    expect(brief(suggest([person("沈砚秋", 900), person("砚秋", 90), person("阿秋", 9)], {}, [["阿秋", "砚秋"]]))).toEqual(["砚秋→沈砚秋"]);
  });

  it("重新统计完之前，只留下还没处理的", () => {
    const groups = suggest([person("沈砚秋", 900), person("砚秋", 90), person("阿秋", 9), person("林晚", 50), person("林同学", 5)]);
    expect(brief(unsettled(groups, { ...NONE, merged: { 砚秋: "沈砚秋" }, apart: [["阿秋", "沈砚秋"]] }))).toEqual(["林同学→林晚"]);
    expect(brief(unsettled(groups, { ...NONE, merged: { 沈砚秋: "砚秋", 阿秋: "砚秋" }, removed: ["林同学"] }))).toEqual([]);
  });
});

describe("排行", () => {
  it("认出排行，数带姓的叫法；不带称呼的「周三」不单独算", () => {
    expect(["老九", "九哥", "九", "小二", "沈九", "九天", "沈九爷"].map(parseRank)).toEqual([{ rank: "九", title: "" }, { rank: "九", title: "哥" }, null, { rank: "二", title: "" }, null, null, { surname: "沈", rank: "九", title: "爷" }]);
    expect(countRanks(["沈九爷来了，沈九哥！", "沈九爷，沈九。沈九十岁。周三，周三，周三见。"])).toEqual({ 沈九爷: [0, 1, 1, 1], 沈九哥: [0, 1], 沈九: [1, 1] });
  });

  const people = [person("沈砚秋", 900), person("九爷", 50), person("老九", 40), person("六姐", 20)];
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

  it("名单里的「沈九爷」也合进来", () => {
    expect(brief(suggestGroups([...people, person("沈九爷", 11)], { ranks }, known, 9))).toEqual(["九爷→沈砚秋", "老九→沈砚秋", "沈九爷→沈砚秋", "沈九→沈砚秋"]);
  });

  it("「三叔」不当作主角；不同的排行或男女对上同一个人时都不提示", () => {
    const elder = { 沈三叔: [0, 9], 沈三: [0, 9] };
    expect(suggest([person("沈砚秋", 900), person("三叔", 50)], {})).toEqual([]);
    expect(suggestGroups([person("沈砚秋", 900), person("三叔", 50)], { ranks: elder }, NONE, 9)).toEqual([]);
    expect(brief(suggestGroups([person("沈砚秋", 900), person("三叔", 50), person("沈三", 9)], { ranks: elder }, NONE, 9))).toEqual(["三叔→沈三"]);
    for (const [name, form] of [["九姐", "沈九姐"], ["六哥", "沈六哥"]] as const)
      expect(suggestGroups([person("沈砚秋", 900), person("九哥", 50), person(name, 30)], { ranks: { ...ranks, [form]: [0, 5] } }, NONE, 9)).toEqual([]);
  });

  it("说过不是的不算冲突；它没进组时，靠它连上的也不进", () => {
    const rows = [person("沈砚秋", 900), person("九哥", 50), person("六哥", 30)];
    const clash = { ranks: { 沈九哥: [0, 9], 沈六哥: [0, 5] } };
    expect(brief(suggestGroups(rows, clash, { ...NONE, apart: [["六哥", "沈砚秋"]] }, 9))).toEqual(["九哥→沈砚秋"]);
    const chained = [person("沈砚秋", 900), person("九哥", 50), person("砚秋", 40), person("砚秋先生", 9)];
    expect(brief(suggestGroups(chained, { ranks: { 沈九哥: [0, 9] } }, { ...NONE, apart: [["九哥", "砚秋"]] }, 9))).toEqual(["九哥→沈砚秋"]);
  });

  it("名单里就有「沈九」时，「九爷」说的是他", () => {
    expect(brief(suggestGroups([...people, person("沈九", 60)], { ranks }, known, 9))).toEqual(["九爷→沈九", "老九→沈九"]);
  });

  it("次数不够、同姓不止一个、别的姓也有这个排行时不提示；只算前 end 章", () => {
    expect(suggestGroups(people, { ranks: { 沈九爷: [0, 2, 5, 9] } }, known, 5)).toEqual([]);
    for (const other of ["沈清", "沈文君"]) expect(suggestGroups([...people, person(other, 10)], { ranks }, known, 9)).toEqual([]);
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

describe("AI 找到的别称", () => {
  const rows = [person("沈砚秋", 900), person("洛维安", 80), person("格雷", 40), person("林晚", 30)];
  const joined = { "洛维安·格雷": [0, 20] };
  const link = (a: string, b: string, more: Partial<FoundAlias> = {}): FoundAlias => ({ a, b, quote: `${a}就是${b}`, order: 0, ...more });
  const withAi = (found: FoundAlias[], people: Partial<BookPeople> = {}, end = 9, forms: Record<string, number[]> = {}) => suggestGroups(rows, { joined: forms, found }, { ...NONE, ...people }, end);

  it("并进出现多的那个，附上原文", () => {
    const [group] = withAi([link("沈砚秋", "林晚")]);
    expect(brief([group!])).toEqual(["林晚→沈砚秋"]);
    expect(group!.aliases[0]).toMatchObject({ reason: "", found: { a: "沈砚秋", b: "林晚", quote: "沈砚秋就是林晚" } });
    expect(brief(withAi([link("沈砚秋", "林晚"), link("林晚", "沈砚秋")]))).toEqual(["林晚→沈砚秋"]);
  });

  it("知道哪个是姓名时并进姓名，即使叫法出现得多", () => {
    const listed = [person("沈父", 300), person("沈建", 100), person("沈老板", 50)];
    const found = [link("沈父", "沈建", { full: true }), link("沈老板", "沈建", { full: true })];
    const [group, ...rest] = suggestGroups(listed, { found }, NONE, 9);
    expect(rest).toEqual([]);
    expect([group!.to.name, ...group!.aliases.map((a) => [a.person.name, a.via])]).toEqual(["沈建", ["沈父", undefined], ["沈老板", undefined]]);
  });

  it("规则已经认出的算一个整体，它们自己那一组还在", () => {
    // 线索说的是格雷，也归到整体的主名。
    const groups = withAi([link("格雷", "沈砚秋")], {}, 9, joined);
    expect(brief(groups)).toEqual(["洛维安→沈砚秋", "格雷→洛维安"]);
    expect(groups[0]!.aliases[0]!.together!.map((a) => a.person.name)).toEqual(["格雷"]);
    expect(withAi([link("洛维安", "格雷")], {}, 9, joined)).toHaveLength(1);
  });

  it("一个连一个的都归到最后那个", () => {
    expect(brief(withAi([link("林晚", "格雷"), link("格雷", "沈砚秋")]))).toEqual(["格雷→沈砚秋", "林晚→沈砚秋"]);
    expect(brief(withAi([link("格雷", "沈砚秋"), link("林晚", "格雷"), link("林晚", "沈砚秋")]))).toEqual(["格雷→沈砚秋", "林晚→沈砚秋"]);
  });

  it("原文说的是中间那个叫法时记下它；能直接连上的不绕", () => {
    const via = (found: FoundAlias[]) => withAi(found).flatMap((g) => g.aliases.map((a) => [a.person.name, a.via?.name]));
    expect(via([link("林晚", "格雷"), link("格雷", "沈砚秋")])).toEqual([["格雷", undefined], ["林晚", "格雷"]]);
    expect(via([link("林晚", "格雷"), link("格雷", "沈砚秋"), link("林晚", "沈砚秋")])).toEqual([["格雷", undefined], ["林晚", undefined]]);
  });

  it("原文说的是规则找到的叫法时，也记下它", () => {
    const groups = suggestGroups([person("沈砚秋", 900), person("砚秋", 90), person("洛维安", 80)], { found: [link("洛维安", "砚秋")] }, NONE, 9);
    expect(groups[0]!.aliases.map((a) => [a.person.name, a.via?.name])).toEqual([["砚秋", undefined], ["洛维安", "砚秋"]]);
  });

  it("规则已经列出的名单外叫法，AI 找到也不再列", () => {
    const found = [link("沈九", "沈砚秋", { row: [0, 20] })];
    const groups = suggestGroups([person("沈砚秋", 900), person("九哥", 50)], { ranks: { 沈九哥: [0, 9], 沈九: [0, 20] }, found }, NONE, 9);
    expect(brief(groups)).toEqual(["九哥→沈砚秋", "沈九→沈砚秋"]);
  });

  it("名单外的称号写明；合并、移除过的不再提示", () => {
    const title = link("夜莺", "沈砚秋", { row: [0, 5, 8, 20] });
    expect(withAi([title])[0]!.aliases[0]).toMatchObject({ person: { name: "夜莺", total: 25 }, unlisted: true });
    expect(withAi([title], {}, 8)[0]!.aliases[0]!.person.total).toBe(5);
    expect(withAi([title], { merged: { 夜莺: "林晚" } })).toEqual([]);
    expect(withAi([title], { removed: ["夜莺"] })).toEqual([]);
    expect(withAi([link("夜莺", "沈砚秋")])).toEqual([]);
    expect(withAi([link("沈砚秋", "没有的人")])).toEqual([]);
  });

  it("还没读到的线索不显示", () => {
    expect(withAi([link("林晚", "沈砚秋", { order: 5 })], {}, 5)).toEqual([]);
    expect(withAi([link("林晚", "沈砚秋", { order: 5 })], {}, 6)).toHaveLength(1);
  });

  it("说过不是的不提示，整体里任何一个说过也一样", () => {
    expect(withAi([link("林晚", "沈砚秋")], { apart: [["沈砚秋", "林晚"]] })).toEqual([]);
    expect(brief(withAi([link("洛维安", "沈砚秋")], { apart: [["格雷", "沈砚秋"]] }, 9, joined))).toEqual(["格雷→洛维安"]);
    const [group] = withAi([link("夜莺", "沈砚秋", { row: [0, 5] })]);
    expect(withAi([link("夜莺", "沈砚秋", { row: [0, 5] })], keepApart(NONE, group!.to, group!.aliases))).toEqual([]);
  });
});

describe("可能指不同角色的叫法", () => {
  const rows = [person("沈砚秋", 900), person("沈建", 80), person("沈总", 40)];
  const mixed: MixedName[] = [{ word: "沈总", options: [{ name: "沈砚秋", quote: "沈总，沈砚秋", order: 3 }, { name: "沈建", quote: "沈总，沈建", order: 6 }] }];
  const find = (people: Partial<BookPeople> = {}, end = 9, listed = rows) => findAmbiguous(listed, mixed, { ...NONE, ...people }, end);

  it("列出可能指的人；读到两个人的线索之前不提醒", () => {
    expect(find()[0]).toMatchObject({ word: "沈总", options: [{ name: "沈砚秋" }, { name: "沈建" }] });
    expect(find()[0]).not.toHaveProperty("mergedInto");
    expect(find({}, 6)).toEqual([]);
  });

  it("已经合并的写明合并进谁；点过不再提示后不提醒，其他名字不受影响", () => {
    const people = { ...NONE, merged: { 沈总: "沈建" } };
    const listed = [rows[0]!, person("沈建", 120, ["沈建", "沈总"])];
    const [name] = find(people, 9, listed);
    expect(name!.mergedInto!.name).toBe("沈建");
    const next = settleAmbiguous(people, name!);
    expect(next.apart).toEqual([["沈总", "沈砚秋"]]);
    expect(find(next, 9, listed)).toEqual([]);
    expect(settleAmbiguous(NONE, find()[0]!).apart).toEqual([["沈总", "沈砚秋"], ["沈总", "沈建"]]);
    expect(find(settleAmbiguous(NONE, find()[0]!))).toEqual([]);
  });

  it("叫法自己是主名时也写明已经合并；记下的名字并进别人后仍不提醒", () => {
    const asMain = [rows[0]!, person("沈总", 120, ["沈总", "沈建"])];
    const [name] = find({ merged: { 沈建: "沈总" } }, 9, asMain);
    expect(name!.mergedInto!.name).toBe("沈总");
    expect(settleAmbiguous(NONE, name!).apart).toEqual([["沈总", "沈砚秋"]]);
    const listed = [person("沈砚秋", 950, ["沈砚秋", "沈惊鸿"]), ...rows.slice(1)];
    expect(find({ merged: { 沈惊鸿: "沈砚秋" }, apart: [["沈总", "沈惊鸿"]] }, 9, listed)).toEqual([]);
  });

  it("拆出来、移除，或两个人合并成一个后，不再提醒", () => {
    expect(find({ apart: [["沈总", "沈建"]] })).toEqual([]);
    expect(find({}, 9, rows.slice(0, 2))).toEqual([]);
    expect(find({ merged: { 沈建: "沈砚秋" } }, 9, [person("沈砚秋", 980, ["沈砚秋", "沈建"]), rows[2]!])).toEqual([]);
  });
});
