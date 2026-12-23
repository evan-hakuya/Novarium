import { describe, expect, it } from "vitest";
import { aboutChars, favouriteTags, HEAT_DAYS, readingStats, readingStatusLine, readingTime, releaseYears, repeatAuthors } from "./stats";

const wan = (n: number) => n * 30_000;
const days = (...list: string[]) => list.map((day) => ({ day, chapters: 3 }));

describe("统计", () => {
  it("字数与读完时间按大小换单位", () => {
    expect([300, wan(3.34), wan(99.96), wan(610.1), wan(5852)].map(aboutChars)).toEqual(["100 字", "3.3 万字", "100 万字", "610 万字", "5,850 万字"]);
    expect([10, wan(60), wan(5852), wan(4377.6)].map(readingTime)).toEqual(["1 天", "10 天", "2 年 8 个月", "2 年"]);
    expect(readingTime(wan(400))).toBe("2 个月");
  });

  it("连续天数算到今天或昨天，断开后写上次读书的时间", () => {
    expect(readingStats([], "2026-03-02")).toBeNull();
    const result = readingStats(days("2025-01-01", "2026-02-27", "2026-02-28", "2026-03-01"), "2026-03-02")!;
    expect(result).toMatchObject({ headline: "你已经连续读了 3 天。", activeDays: 3, chapters: 9 });
    expect(result.heat).toHaveLength(HEAT_DAYS);
    expect(result.heat.at(-1)).toEqual({ day: "2026-03-02", chapters: 0 });
    const headline = (today: string) => readingStats(days("2026-03-01"), today)!.headline;
    expect([headline("2026-03-01"), headline("2026-03-02"), headline("2026-03-05")]).toEqual(["今天翻开了 3 章。", "昨天读过书。", "上次读书是 4 天前。"]);
  });

  it("阅读状态只写有的", () => {
    const reading = { reading: { status: "reading" as const, order: 0, title: "", readAt: null } };
    const finished = { reading: { ...reading.reading, status: "finished" as const } };
    const unread = { reading: null };
    expect(readingStatusLine([unread, unread])).toBe("2 本书都还没翻开。");
    expect(readingStatusLine([reading, finished, unread])).toBe("在读 1 本，读完 1 本，还有 1 本没翻开。");
    expect(readingStatusLine([finished])).toBe("读完 1 本。");
  });

  it("首发年份：并列时不说最多，跨度太长时合并更早的", () => {
    const at = (...dates: string[]) => dates.map((date, i) => ({ id: i, released: { date, precision: "day", estimated: i === 1 } }));
    expect(releaseYears([...at("未知"), { released: null }])).toBeNull();
    expect(releaseYears(at("2021", "2019-05", "2021-03-04"))).toMatchObject({
      columns: [{ label: "2019", count: 1, years: [2019], top: false }, { label: "2020", count: 0, years: [2020], top: false }, { label: "2021", count: 2, years: [2021], top: true }],
      headline: "2021 年首发的书最多，有 2 本。",
      oldest: { book: { id: 1 }, year: 2019, estimated: true },
    });
    expect(releaseYears(at("2019", "2021"))!.headline).toBe("首发年份从 2019 年到 2021 年。");
    expect(releaseYears(at("2020"))!.headline).toBe("有首发日期的 1 本都是 2020 年的。");
    const long = releaseYears(at("1957", "1981", "1981", "1981", "2020", "2020"))!;
    expect(long.columns).toHaveLength(16);
    expect(long.columns[0]).toEqual({ label: "更早", count: 4, years: [1957, 1981], top: false });
    expect(long.headline).toBe("1981 年首发的书最多，有 3 本。");
    expect(long.columns.some((c) => c.top)).toBe(false);
  });

  it("最爱的标签：并列分不出先后时不写", () => {
    const pick = (...counts: number[]) => favouriteTags(counts.map((count) => ({ count }))).length;
    expect([pick(9, 7, 4), pick(9, 4, 4), pick(4, 4, 4), pick(4, 4), pick(5, 1), pick(1, 1), pick(1), pick()]).toEqual([2, 1, 0, 2, 1, 0, 0, 0]);
  });

  it("常收的作者：至少两本，没写作者的不算", () => {
    const books = ["甲", "", "乙", "乙", "", "甲", "乙", "丙"].map((author) => ({ author }));
    expect(repeatAuthors(books).map((a) => [a.author, a.books.length])).toEqual([["乙", 3], ["甲", 2]]);
  });
});
