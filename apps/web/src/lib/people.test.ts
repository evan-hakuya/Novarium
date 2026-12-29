import { describe, expect, it } from "vitest";
import type { BookPeople } from "@/api/people";
import { addName, allNames, binCounts, bodyRanges, classify, countPeople, groupPeople, mergeAs, mergeName, rankPeople, removeName, splitName } from "./people";

const people: BookPeople = { words: { 甲: "person", 乙: "unknown", 长安: "place", 丙: "person" }, added: [], removed: [], merged: {} };

describe("角色名单", () => {
  it("只列角色；加入、移除与重新加入", () => {
    expect(groupPeople(people)).toEqual([["甲"], ["乙"], ["丙"]]);
    expect(groupPeople(addName(people, "长安"))).toEqual([["甲"], ["乙"], ["丙"], ["长安"]]);
    const removed = removeName(addName(people, "丁"), "丁");
    expect(removed.added).toEqual([]);
    expect(groupPeople(removeName(people, "甲"))).toEqual([["乙"], ["丙"]]);
    expect(groupPeople(addName(removeName(people, "甲"), "甲"))).toHaveLength(3);
  });

  it("合并时带上已有的别名；再加一次就分开", () => {
    const twice = mergeName(mergeName(people, "甲", "乙"), "乙", "丙");
    expect(twice.merged).toEqual({ 甲: "丙", 乙: "丙" });
    expect(groupPeople(twice)).toEqual([["丙", "甲", "乙"]]);
    expect(groupPeople(addName(twice, "甲"))).toEqual([["甲"], ["丙", "乙"]]);
  });
});

describe("mergeAs", () => {
  it("合并成正文里的全名，带上已有的别名；再加一次就分开", () => {
    const full = mergeAs(mergeName(people, "长安", "乙"), ["甲", "乙"], "甲·乙");
    expect(groupPeople(full)).toEqual([["丙"], ["甲·乙", "长安", "甲", "乙"]]);
    expect(groupPeople(mergeAs(full, ["甲·乙", "丙"], "先生"))).toEqual([["先生", "长安", "甲", "乙", "甲·乙", "丙"]]);
    expect(groupPeople(addName(full, "甲"))).toEqual([["甲"], ["丙"], ["甲·乙", "长安", "乙"]]);
    // 不留下「主名又是别名」的名单，服务端不收。
    expect(mergeAs(full, ["甲·乙", "丙"], "甲").merged).toEqual({ 长安: "甲", 乙: "甲", "甲·乙": "甲", 丙: "甲" });
  });

  it("合并成移除过的名字时，那一行要显示出来", () => {
    expect(groupPeople(mergeAs(removeName(people, "丙"), ["甲", "乙"], "丙"))).toEqual([["丙", "甲", "乙"]]);
  });

  it("单个的名字不随移除与合并变化", () => {
    expect(allNames(removeName(mergeAs(people, ["甲", "乙"], "先生"), "丙"))).toEqual(["甲", "乙", "丙"]);
  });
});

describe("splitName", () => {
  const merged = mergeAs(people, ["甲", "乙", "丙"], "甲", "先生");

  it("别名单独一行，记为不是同一个人，其余的不动", () => {
    const next = splitName(merged, { main: "甲", words: ["甲", "乙", "丙"] }, "乙");
    expect(groupPeople(next)).toEqual(expect.arrayContaining([["甲", "丙"], ["乙"]]));
    expect(next).toMatchObject({ apart: [["乙", "甲"], ["乙", "丙"]], labels: { 甲: "先生" } });
  });

  it("拆主名时，换下一个出现过的名字作主名，显示名留下；只剩一个名字时去掉显示名", () => {
    const next = splitName(merged, { main: "甲", words: ["甲", "丙"] }, "甲");
    expect(groupPeople(next)).toEqual(expect.arrayContaining([["甲"], ["丙", "乙"]]));
    expect(next).toMatchObject({ labels: { 丙: "先生" } });
    expect(splitName(mergeAs(people, ["甲", "乙"], "甲", "先生"), { main: "甲", words: ["甲", "乙"] }, "甲").labels).toBeUndefined();
  });

  it("别的名字都还没读到时，也能拆主名", () => {
    expect(groupPeople(splitName(merged, { main: "甲", words: ["甲"] }, "甲"))).toEqual(expect.arrayContaining([["甲"], ["乙", "丙"]]));
  });

  it("留下的名字不在名单里也不会消失；合并时才有的全名除外", () => {
    const outside = mergeAs(people, ["甲", "名单外"], "甲", "先生");
    expect(groupPeople(splitName(outside, { main: "甲", words: ["甲", "名单外"] }, "甲"))).toEqual(expect.arrayContaining([["甲"], ["名单外"]]));
    const full = mergeAs(people, ["甲", "乙"], "甲·乙");
    const once = splitName(full, { main: "甲·乙", words: ["甲·乙", "甲", "乙"] }, "乙");
    const twice = splitName(once, { main: "甲·乙", words: ["甲·乙", "甲"] }, "甲");
    expect(groupPeople(twice).flat()).not.toContain("甲·乙");
    expect(twice.apart).toContainEqual(["乙", "甲"]);
  });

  it("换主名后，旧主名记过的不是同一个人仍有效，不重复记", () => {
    const next = splitName({ ...merged, apart: [["丁", "甲"]] }, { main: "甲", words: ["甲", "丙"] }, "甲");
    expect(next.apart).toEqual([["丁", "甲"], ["甲", "乙"], ["甲", "丙"], ["丁", "丙"]]);
  });
});

describe("countPeople", () => {
  it("数过的不再数；移除后不用数，合并后只数合并的那一组", async () => {
    const asked: string[][][] = [];
    const count = async (people: string[][]) => {
      asked.push(people);
      return people.map(() => [0, 2, 1]);
    };
    const first = await countPeople([["甲"], ["乙"]], 3, {}, count);
    expect(first).toMatchObject({ rows: { 甲: [1, 2, 2, 1], 乙: [1, 2, 2, 1] }, counts: [[0, 2, 1], [0, 2, 1]], changed: true });
    expect(await countPeople([["乙"]], 3, first.rows, count)).toMatchObject({ rows: { 乙: [1, 2, 2, 1] }, counts: [[0, 2, 1]], changed: false });
    const merged = await countPeople([["甲", "乙"]], 3, first.rows, count);
    expect([...merged.firstOf]).toEqual([["甲", 1], ["乙", 1]]);
    expect(asked).toEqual([[["甲"], ["乙"]], [["甲", "乙"]]]);
  });
});

it("重新识别后主名不在结果里，合并的那一行还在", () => {
  expect(groupPeople({ ...mergeName(people, "甲", "丙"), words: { 甲: "person" } })).toEqual([["丙", "甲"]]);
});

describe("rankPeople", () => {
  it("只看前 end 章，没出场的不列，多的在前", async () => {
    const groups = [["甲"], ["乙"], ["丙"]];
    const counts = [[1, 0, 0, 9], [0, 2, 3, 0], [0, 0, 0, 5]];
    const counted = await countPeople(groups, 4, {}, async () => counts);
    expect(rankPeople(counted, 3)).toEqual([
      { main: "乙", name: "乙", words: ["乙"], counts: [0, 2, 3], total: 5, first: 1, peak: 2 },
      { main: "甲", name: "甲", words: ["甲"], counts: [1, 0, 0], total: 1, first: 0, peak: 0 },
    ]);
    expect(rankPeople(counted, 4)[0]!.name).toBe("甲");
  });

  it("主名在后面才出现时，先显示已经出现的别名", async () => {
    const counted = await countPeople([["真名", "化名"]], 2, {}, async (people) => people.map((words) => (words.length > 1 ? [1, 1] : words[0] === "真名" ? [0, 1] : [1, 0])));
    expect(rankPeople(counted, 1)[0]).toMatchObject({ main: "真名", name: "化名", words: ["化名"] });
    expect(rankPeople(counted, 2)[0]).toMatchObject({ main: "真名", name: "真名", words: ["真名", "化名"] });
  });
});

describe("所有者起的显示名", () => {
  const labelled = mergeAs(people, ["甲", "乙"], "乙", "丙");
  it("总是显示；和名单里的真名相同时，真名那一行还在", async () => {
    expect(groupPeople(labelled)).toEqual([["乙", "甲"], ["丙"]]);
    const counted = await countPeople(groupPeople(labelled), 1, {}, async (list) => list.map(() => [1]));
    expect(rankPeople(counted, 1, labelled.labels)[0]!.labelled).toBe(true);
    expect(rankPeople(counted, 1, labelled.labels).map((p) => [p.main, p.name, p.words])).toEqual([["乙", "丙", ["乙", "甲"]], ["丙", "丙", ["丙"]]]);
  });

  it("并入别人时带走；分开后去掉，以后加同名的人不受影响", () => {
    expect(mergeAs(labelled, ["乙", "丁"], "丁").labels).toBeUndefined();
    expect(mergeName(labelled, "丁", "乙").labels).toEqual({ 乙: "丙" });
    expect(mergeName(labelled, "乙", "丁").labels).toBeUndefined();
    expect(addName(labelled, "甲").labels).toBeUndefined();
  });
});

describe("bodyRanges", () => {
  it("开头的前言与作者公告不算，其他章照常", () => {
    const chapter = (title: string, notice = false) => ({ title, notice, byteOffset: 3, byteLength: 9 });
    const lengths = (list: ReturnType<typeof chapter>[]) => bodyRanges(list).map((c) => c.byteLength);
    expect(lengths([chapter("前言"), chapter("第一章"), chapter("请假", true), chapter("前言")])).toEqual([0, 9, 0, 9]);
    expect(lengths([chapter("前言")])).toEqual([9]);
  });
});

describe("binCounts", () => {
  it("每章都落在恰好一段里", () => {
    const bins = binCounts([1, 0, 4, 2, 0, 0, 0], 3);
    expect(bins.map((b) => [b.from, b.to, b.peak])).toEqual([[0, 2, 0], [2, 4, 2], [4, 7, 4]]);
    expect(bins.map((b) => b.avg)).toEqual([0.5, 3, 0]);
    expect(binCounts([1, 2], 40)).toHaveLength(2);
  });
});

describe("classify", () => {
  it("没有 AI 时去掉词典认识的词", async () => {
    const candidate = (word: string, known: boolean) => ({ word, known, count: 9, examples: ["", ""] as [string, string] });
    expect(await classify([candidate("甲", false), candidate("虽然", true)], null)).toEqual({ 甲: "unknown" });
  });
});
