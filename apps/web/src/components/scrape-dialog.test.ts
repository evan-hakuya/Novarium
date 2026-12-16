import { describe, expect, it } from "vitest";
import { emptyDescription } from "@/api/books";
import type { ScrapedBook } from "@/api/scrape";
import { sameFields, type ScrapeTarget } from "./scrape-dialog";

const snapshot = { metrics: [], scoreScale: null, rankings: [], ratingCount: null, commentCount: null, booklistCount: null, pace: null, availability: null, refreshedAt: null };
const facets = [{ key: "signed", label: "Signed", value: "Signed", raw: "true" }];
const target: ScrapeTarget = {
  ...emptyDescription,
  title: "孤灯集",
  author: "海龟",
  intro: "旧简介",
  tags: [],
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
  title: " 孤灯集 ", author: "海龟", intro: "新简介", tags: [], wordCount: 1000, status: null,
  released: { date: "2019-05", precision: "month", estimated: true }, genre: null, subgenre: null, aliases: ["旧名"],
  authorEn: "Turtle", sourceUpdatedAt: "2025-08-14T01:00:00Z", facets, mature: null, sourceUrl: null, alsoOn: [], snapshot,
};

describe("sameFields", () => {
  it("值没变的项算相同，变了的、封面、双方都为空的不算", () => {
    const same = sameFields(target, scraped);
    expect(Object.entries(same).filter(([, v]) => v).map(([k]) => k).sort()).toEqual(
      ["aliases", "author", "authorEn", "facets", "released", "sourceUpdatedAt", "title", "wordCount"].sort(),
    );
  });

  it("字数或平台标记变了就不算相同", () => {
    const same = sameFields(target, { ...scraped, wordCount: 2000, facets: [] });
    expect(same.wordCount).toBe(false);
    expect(same.facets).toBe(false);
  });
});
