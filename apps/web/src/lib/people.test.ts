import { describe, expect, it } from "vitest";
import type { BookPeople } from "@/api/people";
import { addName, binCounts, bodyRanges, classify, countPeople, groupPeople, mergeName, rankPeople, removeName } from "./people";

const people: BookPeople = { words: { 甲: "person", 乙: "unknown", 长安: "place", 丙: "person" }, added: [], removed: [], merged: {} };

describe("人物名单", () => {
  it("只列人物；加入、移除与重新加入", () => {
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

describe("rankPeople", () => {
  it("只看前 end 章，没出场的不列，多的在前", async () => {
    const groups = [["甲"], ["乙"], ["丙"]];
    const counts = [[1, 0, 0, 9], [0, 2, 3, 0], [0, 0, 0, 5]];
    const counted = await countPeople(groups, async () => counts);
    expect(rankPeople(counted, 3)).toEqual([
      { main: "乙", name: "乙", words: ["乙"], counts: [0, 2, 3], total: 5, first: 1, peak: 2 },
      { main: "甲", name: "甲", words: ["甲"], counts: [1, 0, 0], total: 1, first: 0, peak: 0 },
    ]);
    expect(rankPeople(counted, 4)[0]!.name).toBe("甲");
  });

  it("主名在后面才出现时，先显示已经出现的别名", async () => {
    const counted = await countPeople([["真名", "化名"]], async (people) => people.map((words) => (words.length > 1 ? [1, 1] : words[0] === "真名" ? [0, 1] : [1, 0])));
    expect(rankPeople(counted, 1)[0]).toMatchObject({ main: "真名", name: "化名", words: ["化名"] });
    expect(rankPeople(counted, 2)[0]).toMatchObject({ main: "真名", name: "真名", words: ["真名", "化名"] });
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
