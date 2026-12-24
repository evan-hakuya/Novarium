import { describe, expect, it } from "vitest";
import { aboutChars, dayName, favouriteTags, readingStats, readingStatusLine, readingTime, releaseYears, repeatAuthors } from "./stats";

const wan = (n: number) => n * 30_000;
const days = (...list: string[]) => list.map((day) => ({ day, bookId: "a", chapters: 3 }));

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
    const headline = (today: string) => readingStats(days("2026-03-01"), today)!.headline;
    expect([headline("2026-03-01"), headline("2026-03-02"), headline("2026-03-05")]).toEqual(["今天翻开了 3 章。", "昨天读过书。", "上次读书是 4 天前。"]);
  });

  it("图随记录变长；只读过一天或停读超过一周时不画", () => {
    const chart = (today: string, ...list: string[]) => {
      const c = readingStats(days(...list), today)!.chart;
      return c && [c.kind, c.days.length, c.days[0]!.day];
    };
    const today = "2026-03-02";
    expect(chart(today, today)).toBeNull();
    expect(chart(today, "2026-02-24", today)).toEqual(["bars", 7, "2026-02-24"]);
    expect(chart(today, "2026-02-23", today)).toEqual(["bars", 28, "2026-02-03"]);
    expect(chart(today, "2026-01-06", today)).toEqual(["bars", 28, "2026-02-03"]);
    // 从第 57 天起画格子，从第一次读的那一周开始，最多 26 周。
    expect(chart(today, "2026-01-05", today)).toEqual(["grid", 63, "2025-12-30"]);
    expect(chart(today, "2025-01-01", "2025-09-02", today)).toEqual(["grid", 182, "2025-09-02"]);
    // 26 周以前的记录不影响图。
    expect(chart(today, "2025-01-01", today)).toBeNull();
    expect(chart("2026-03-09", "2026-03-01", "2026-03-02")).toEqual(["bars", 28, "2026-02-10"]);
    expect(chart("2026-03-10", "2026-03-01", "2026-03-02")).toBeNull();
  });

  it("最近读的书：最近读的在前，章数只算最近 26 周；同一天的几本合成一天", () => {
    const row = (day: string, bookId: string, chapters: number) => ({ day, bookId, chapters });
    const today = "2026-03-02";
    const result = readingStats([row("2025-01-01", "a", 50), row("2026-02-20", "c", 9), row("2026-03-01", "a", 2), row(today, "a", 1), row(today, "b", 4)], today)!;
    expect(result.books).toEqual([{ bookId: "b", chapters: 4, last: today }, { bookId: "a", chapters: 3, last: today }, { bookId: "c", chapters: 9, last: "2026-02-20" }]);
    expect(result).toMatchObject({ activeDays: 3, chapters: 16, paused: false });
    expect(result.chart!.days.at(-1)).toEqual({ day: today, chapters: 5 });
    expect(readingStats([row("2026-03-02", "a", 1), row("2026-03-02", "b", 4)], today)!.headline).toBe("今天翻开了 5 章。");
    // 日期在今天之后的不算。
    expect(readingStats([row(today, "a", 2), row("2026-03-03", "a", 5)], today)).toMatchObject({ headline: "今天翻开了 2 章。", activeDays: 1, chapters: 2, chart: null });
    // 半年多没读：只剩一句话。
    expect(readingStats([row("2025-01-01", "a", 50)], today)).toMatchObject({ paused: true, activeDays: 0, books: [], chart: null });
    expect([today, "2026-03-01", "2026-02-09"].map((d) => dayName(d, today))).toEqual(["今天", "昨天", "2 月 9 日"]);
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
