import { describe, expect, it } from "vitest";
import { findPartialNames } from "./partial-names";

const find = (chapters: string[], people: string[][], limit = 9) => findPartialNames(chapters, people, limit);
const brief = (...args: Parameters<typeof find>) => find(...args).map(({ word, options }) => `${word}：${options.join(" ")}`);

describe("不完整的叫法", () => {
  it("称呼、只有名、「小」加字，列出能对上的姓名，常一起出现的在前", () => {
    const people = [["沈砚秋"], ["沈建"], ["沈总"], ["沈父"], ["砚秋"], ["小秋"], ["林晚"]];
    const text = "沈总来了。\n沈建点头。\n雨。\n雨。\n雨。\n沈父、砚秋和小秋在等沈砚秋。林晚走了。";
    expect(brief([text], people).sort()).toEqual(["小秋：沈砚秋", "沈总：沈建 沈砚秋", "沈父：沈砚秋 沈建", "砚秋：沈砚秋"].sort());
  });

  it("姓名和姓名之间、排行、对不上的不问", () => {
    expect(brief(["沈砚秋、沈建、九哥、周总。"], [["沈砚秋"], ["沈建"], ["九哥"], ["周总"]])).toEqual([]);
    expect(find(["没有名字"], [["沈砚秋"], ["沈总"]])).toEqual([]);
    expect(find(["正文"], [])).toEqual([]);
  });

  it("已经合并的，还能对上别人时才问；一个人只列一个姓名", () => {
    expect(brief(["沈总，沈砚秋。"], [["沈砚秋", "沈总"]])).toEqual([]);
    expect(brief(["沈总，沈砚秋。沈建。"], [["沈砚秋", "沈总"], ["沈建"]])).toEqual(["沈总：沈砚秋 沈建"]);
    expect(brief(["沈总，沈砚秋。沈砚。"], [["沈砚秋", "沈砚"], ["沈总"]])).toHaveLength(1);
    expect(find(["沈总，沈砚秋。沈砚。"], [["沈砚秋", "沈砚"], ["沈总"]])[0]!.options).toHaveLength(1);
  });

  it("例句取相邻两段，写明是哪个姓名、在第几章；不跨章，长名字不算短的", () => {
    const people = [["沈总"], ["沈砚秋"], ["沈总管"]];
    const [q] = find(["沈总管来了，沈砚秋。", "沈总笑了。\n沈砚秋点头。", "沈总。", "沈砚秋。"], people);
    expect(q!.word).toBe("沈总");
    expect(q!.quotes.filter((x) => x.option !== undefined && q!.options[x.option] === "沈砚秋")).toEqual([{ text: "沈总笑了。 / 沈砚秋点头。", order: 1, option: q!.options.indexOf("沈砚秋") }]);
    expect(q!.quotes.some((x) => x.option === undefined)).toBe(true);
  });

  it("例句数和长度不超过服务端的上限；只取出现多的几个", () => {
    const long = "长".repeat(300);
    const people = [["沈总"], ["阿秋"], ...[..."东南西北春夏秋冬"].map((c) => [`沈${c}`])];
    const chapters = Array.from({ length: 40 }, (_, i) => people.slice(2).map(([n]) => `${long}沈总${long}${n}${i}${long}`).join("\n") + "\n阿秋");
    const [first, ...rest] = find(chapters, people, 1);
    expect(rest).toEqual([]);
    expect(first!.word).toBe("沈总");
    expect(first!.options).toHaveLength(6);
    expect(first!.quotes.length).toBeLessThanOrEqual(14);
    for (const q of first!.quotes) expect(q.text.length).toBeLessThanOrEqual(250);
  });
});
