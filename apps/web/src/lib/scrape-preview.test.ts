import { describe, expect, it } from "vitest";
import { emptyDescription } from "@/api/books";
import type { ScrapedBook } from "@/api/scrape";
import type { ScrapeTarget } from "@/components/scrape-dialog";
import { applyToTarget, changedFields, initialPreview, mergeSelection, previewValue, toSelection, type Preview } from "./scrape-preview";

const snapshot = { metrics: [], scoreScale: null, rankings: [], ratingCount: null, commentCount: null, booklistCount: null, pace: null, availability: null, refreshedAt: null };
const facets = [{ key: "signed", label: "Signed", value: "Signed", raw: "true" }];
const target: ScrapeTarget = {
  ...emptyDescription,
  title: "孤灯集",
  author: "海龟",
  intro: "旧简介",
  tags: ["悬疑"],
  coverUrl: null,
  authorEn: "Turtle",
  sourceWordCount: 1000,
  released: { date: "2019-05", precision: "month", estimated: true },
  sourceUpdatedAt: "2025-08-14T01:00:00.000Z",
  facets,
  aliases: ["旧名"],
};
const scraped: ScrapedBook = {
  source: "daosearch", ref: "qidian/1", url: "", platform: "qidian", coverUrl: "https://img.example/1.png",
  title: " 孤灯集 ", author: "海龟", intro: "新简介", tags: ["悬疑", "群像"], wordCount: 1000, status: null,
  released: { date: "2019-05", precision: "month", estimated: true }, genre: null, subgenre: null, aliases: ["旧名"],
  authorEn: "Turtle", sourceUpdatedAt: "2025-08-14T01:00:00Z", facets, mature: null, sourceUrl: null, alsoOn: [], snapshot,
};

const books = { daosearch: scraped };

describe("对比窗口的预览（#332）", () => {
  it("已有的书从现有值开始：值相同的不算改动，空的字段与空的列表填优先级最高的源", () => {
    const p = initialPreview({ ...target, genre: null }, { ...scraped, genre: "玄幻" }, "daosearch", false);
    expect(p.single).toMatchObject({ title: "book", intro: "book", genre: "daosearch", cover: "daosearch", wordCount: "book" });
    expect(p.lists.tags.map((t) => t.id)).toEqual(["悬疑"]);
    expect(p.lists.alsoOn).toEqual([]);
    expect(changedFields(p, { ...target, genre: null }, { daosearch: { ...scraped, genre: "玄幻" } }).sort()).toEqual(["cover", "genre"].sort());
  });

  it("新书整列填源的值", () => {
    const p = initialPreview({ ...target, intro: "" }, scraped, "daosearch", true);
    expect(p.single.intro).toBe("daosearch");
    expect(previewValue(p, "intro", target, books)).toBe("新简介");
    expect(p.lists.tags.map((t) => t.origin)).toEqual(["daosearch", "daosearch"]);
  });

  it("再次从 DaoSearch 刮削：变了的只读字段跟着这次的作品走，源站删掉的清空", () => {
    const again = { ...target, scrapes: [{ source: "daosearch" as const, ref: "qidian/1" }] };
    const p = initialPreview(again, { ...scraped, wordCount: 2000, authorEn: null, facets: [] }, "daosearch", false);
    expect(p.single).toMatchObject({ wordCount: "daosearch", authorEn: null, released: "book" });
    expect(p.lists.facets).toEqual([]);
  });

  it("写入的请求体只含改动：取源、清空、整个列表", () => {
    const p: Preview = initialPreview(target, scraped, "daosearch", false);
    p.single.intro = "daosearch";
    p.single.authorEn = null;
    p.lists.aliases = [];
    p.lists.tags = [...p.lists.tags, { origin: "daosearch", id: "群像" }];
    const s = toSelection(p, target, books, { daosearch: "qidian/1" });
    expect(s.fields).toEqual({ intro: "daosearch", cover: "daosearch" });
    expect(s.clear).toEqual(["authorEn"]);
    expect(s.lists).toEqual({ tags: [{ source: "book", id: "悬疑" }, { source: "daosearch", id: "群像" }], aliases: [] });
  });

  it("导入页再次刮削：没动的沿用上次的来源，书上找不到的丢掉", () => {
    const first = { refs: { daosearch: "qidian/1" }, fields: { genre: "daosearch" as const }, clear: [], lists: { tags: [{ source: "daosearch" as const, id: "悬疑" }] } };
    const next = {
      refs: { ypshuo: "47" },
      fields: { subgenre: "ypshuo" as const },
      clear: ["genre" as const],
      lists: { tags: [{ source: "book" as const, id: "悬疑" }, { source: "book" as const, id: "编造" }, { source: "ypshuo" as const, id: "西幻" }] },
    };
    expect(mergeSelection(first, next)).toEqual({
      refs: { daosearch: "qidian/1", ypshuo: "47" },
      fields: { subgenre: "ypshuo" },
      clear: ["genre"],
      lists: { tags: [{ source: "daosearch", id: "悬疑" }, { source: "ypshuo", id: "西幻" }] },
    });
  });

  it("导入页再次刮削：同一个源换了作品，上次取自它的丢掉；没用到的源不再记下", () => {
    const first = {
      refs: { daosearch: "qidian/1", ypshuo: "47" },
      fields: { cover: "daosearch" as const, genre: "ypshuo" as const },
      clear: [],
      lists: { tags: [{ source: "daosearch" as const, id: "悬疑" }] },
    };
    const next = { refs: { daosearch: "qidian/2" }, fields: {}, clear: [], lists: { tags: [{ source: "book" as const, id: "悬疑" }] } };
    expect(mergeSelection(first, next)).toEqual({ refs: { daosearch: "qidian/2", ypshuo: "47" }, fields: { genre: "ypshuo" }, clear: [], lists: { tags: [] } });
    const unused = { refs: { tuishujun: "9" }, fields: {}, clear: [], lists: {} };
    expect(mergeSelection({ refs: { ypshuo: "47" }, fields: {}, clear: [], lists: {} }, unused).refs).toEqual({ tuishujun: "9" });
  });

  it("记下的选择套到书上，得到再次打开时的「书上现有」", () => {
    const s = { refs: {}, fields: { genre: "daosearch" as const }, clear: ["authorEn" as const], lists: { aliases: [{ source: "daosearch" as const, id: "旧名" }] } };
    const t = applyToTarget({ ...target, aliases: [] }, s, { daosearch: { ...scraped, genre: "玄幻" } });
    expect(t).toMatchObject({ genre: "玄幻", authorEn: null, aliases: ["旧名"], tags: ["悬疑"] });
  });
});
