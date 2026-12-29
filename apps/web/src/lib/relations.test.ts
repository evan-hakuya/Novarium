import { describe, expect, it } from "vitest";
import type { Person } from "@/lib/people";
import { circles, fit, relate, spread, strongest, type Box, type Relation } from "./relations";

const person = (main: string) => ({ main, name: main, words: [main], total: 1 }) as Person;
const link = (a: number, b: number, closeness = 0.5): Relation => ({ a, b, closeness, shared: 5, first: 0, peak: 0, peakShared: 5 });

describe("relate", () => {
  const near = {
    people: ["甲\n阿甲", "乙", "丙"],
    rows: { "0": [0, 4, 5, 12], "1": [0, 4], "2": [5, 9], "0 1": [0, 1, 2, 3], "0 2": [5, 2, 6, 4, 8, 4] },
  };

  it("给出段数、紧密程度、第一次与最多的章节，最紧密的在前", () => {
    // 名单的顺序可以和统计时不同；没数过的人跳过。
    const found = relate([person("丙"), person("甲"), person("乙"), person("丁")], near, 10);
    expect(found.map(({ a, b }) => [a, b])).toEqual([[0, 1], [1, 2]]);
    expect(found[0]).toMatchObject({ shared: 10, first: 5, peak: 6, peakShared: 4 });
    expect(found[0]!.closeness).toBeCloseTo(10 / Math.sqrt(9 * 16));
    expect(found[1]).toMatchObject({ shared: 4, first: 0, peak: 2, peakShared: 3 });
  });

  it("只算前 end 章；同段少于 3 次的不列", () => {
    const people = [person("甲"), person("乙"), person("丙")];
    expect(relate(people, near, 5).map(({ a, b, shared }) => [a, b, shared])).toEqual([[0, 1, 4]]);
    expect(relate(people, near, 2)).toEqual([]);
    expect(relate(people, near, 6)).toHaveLength(1);
  });
});

describe("circles", () => {
  it("出现最多的人单独一色，圈子按人数编号，没进圈子的用最后一种", () => {
    const relations = [link(1, 2), link(3, 4), link(4, 5), link(3, 5), ...[1, 2, 3, 4, 5, 6].map((i) => link(0, i))];
    expect(circles(7, relations)).toEqual([0, 2, 2, 1, 1, 1, 5]);
  });

  it("没有人、没有关系时也有结果", () => {
    expect(circles(0, [])).toEqual([]);
    expect(circles(2, [])).toEqual([0, 5]);
  });
});

it("strongest 每人取最紧密的两条，不重复", () => {
  const relations = [link(0, 1, 0.9), link(0, 2, 0.8), link(0, 3, 0.7), link(0, 4, 0.6), link(1, 2, 0.5)];
  expect(strongest(relations, [0, 1, 2, 3, 4])).toHaveLength(5);
  expect(strongest(relations, [0, 1])).toEqual([relations[0], relations[1], relations[4]]);
});

describe("布局", () => {
  const box: Box = { top: 12, bottom: 36, half: 42 };
  for (const [count, width, height] of [[20, 680, 520], [14, 340, 460]] as const) {
    it(`${count} 人放进 ${width}×${height}：不重叠，不出画框，每次一样`, () => {
      const shown = Array.from({ length: count }, (_, i) => i);
      const relations = shown.slice(1).flatMap((i) => [link(0, i, 0.3), ...(i > 3 ? [link(i - 3, i, 0.2 + (i % 5) / 10)] : [])]);
      const draw = () => fit(spread(shown, strongest(relations, shown), circles(count, relations)), () => box, width, height);
      const at = [...draw().values()];
      expect([...draw().values()]).toEqual(at);
      for (const [i, p] of at.entries()) {
        expect(p.x).toBeGreaterThanOrEqual(box.half);
        expect(p.x).toBeLessThanOrEqual(width - box.half);
        expect(p.y).toBeGreaterThanOrEqual(box.top);
        expect(p.y).toBeLessThanOrEqual(height - box.bottom);
        for (const q of at.slice(i + 1)) expect(Math.abs(p.x - q.x) >= box.half * 2 - 1 || Math.abs(p.y - q.y) >= box.top + box.bottom - 1).toBe(true);
      }
    });
  }

  it("一个人、没有连线时放在中间", () => {
    expect(fit(spread([1], [], [0, 5]), () => box, 400, 300).get(1)).toEqual({ x: 200, y: 141 });
  });
});
