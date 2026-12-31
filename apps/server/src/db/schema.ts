import { sqliteTable, text, integer, primaryKey, index } from "drizzle-orm/sqlite-core";
import type { Released, ScrapeSnapshot, ScrapeSourceId } from "../scrape";
import type { BookHealth } from "../books";
import type { BookPeople, PeopleCounts } from "../people";

/** 访问令牌的权限：progress 记录阅读进度，edit 编辑正文，metadata 编辑书籍信息。 */
export const TOKEN_SCOPES = ["progress", "edit", "metadata"] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];

// 访问令牌。鉴权按 tokenHash 查找；token 存明文，供所有者再次查看书源（迁移 0004 之前创建的令牌为空）。
// 撤销后保留记录，revokedAt 非空；所有者可以删除记录。
export const accessTokens = sqliteTable("access_tokens", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  token: text("token"),
  tokenHash: text("token_hash").notNull().unique(),
  /** 「查看」之外的权限（ADR 0016）。「查看」每个令牌都有，不记录。 */
  scopes: text("scopes", { mode: "json" }).$type<TokenScope[]>().notNull().default(["progress"]),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
  revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
});

// 书库级别的键值设置，例如默认整理选项与过滤词表。
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value", { mode: "json" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

const bookColumns = {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  author: text("author").notNull().default(""),
  originalName: text("original_name").notNull(),
  originalSize: integer("original_size").notNull(),
  /** 原稿在存储中的键名。为空时是导入时的 books/{id}/original；以新版本替换原稿后指向新文件。 */
  originalKey: text("original_key"),
  /** 简介，所有者编辑；空字符串表示没有简介。 */
  intro: text("intro").notNull().default(""),
  /** 封面在存储中的键名与图片类型；没有封面时为空。每次上传换一个键，旧键随后删除。 */
  coverKey: text("cover_key"),
  coverType: text("cover_type"),
  /** 刮削来源（ADR 0006）：刮削源、作品在刮削源中的 ID、作品页链接与最近一次刮削的时间。没有刮削过时为空。 */
  scrapeSource: text("scrape_source"),
  scrapeRef: text("scrape_ref"),
  scrapeUrl: text("scrape_url"),
  scrapedAt: integer("scraped_at", { mode: "timestamp_ms" }),
  /** 描述字段（#42）。分类、子分类、连载状态与别名可由所有者编辑；其余只读，刮削时写入。没有刮削过时为空。 */
  genre: text("genre"),
  subgenre: text("subgenre"),
  /** ongoing 或 completed。 */
  serialStatus: text("serial_status"),
  /** 别名：曾用名、源站给出的其他书名与英文书名。 */
  aliases: text("aliases", { mode: "json" }).$type<string[]>().notNull().default([]),
  authorEn: text("author_en"),
  /** 源站字数（汉字）。 */
  sourceWordCount: integer("source_word_count"),
  /** 首发日期，见 Released。 */
  released: text("released", { mode: "json" }).$type<Released>(),
  /** 源站最后更新章节的时间。 */
  sourceUpdatedAt: integer("source_updated_at", { mode: "timestamp_ms" }),
  /** 平台标记，例如 { key: "signed", label: "签约", value: "签约", raw: "true" }。#99 之前保存的没有 raw，#428 之前保存的是英文。 */
  facets: text("facets", { mode: "json" }).$type<{ key: string; label: string; value: string; raw?: string }[]>(),
  /** 成人向。null 表示不知道。 */
  mature: integer("mature", { mode: "boolean" }),
  /** 这本书在源站的页面。 */
  sourceUrl: text("source_url"),
  /** 其他平台上的同一本书。 */
  alsoOn: text("also_on", { mode: "json" }).$type<{ platform: string; url: string }[]>(),
  /** 快照（#43）：会随时间变化的平台数据，每次刮削整体替换。刮削日期取 scrapedAt。 */
  snapshot: text("snapshot", { mode: "json" }).$type<ScrapeSnapshot>(),
  currentVersionId: text("current_version_id").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
};

// 书。原稿与当前版本的正文都存在对象存储中，键名见 storage/keys.ts。
export const books = sqliteTable("books", bookColumns);

// 回收站（ADR 0013）：删除时把 books 的一行原样移到这里，标签、刮削记录、版本与章节留在原处。
// 列与 books 相同，读书库的查询都从 books 出发，所以不用逐处排除回收站里的书。
export const trashedBooks = sqliteTable("trashed_books", {
  ...bookColumns,
  deletedAt: integer("deleted_at", { mode: "timestamp_ms" }).notNull(),
});

// 每本书保留的旧版本（ADR 0013），最多 3 个：版本与章节的记录、正文文件都还在，这里记下是哪个版本、当时的原稿，以及从什么时候开始保留。
export const oldVersions = sqliteTable("old_versions", {
  bookId: text("book_id").notNull(),
  versionId: text("version_id").notNull(),
  /** 生成这个版本所用原稿的键名；几个版本可以共用一份原稿。 */
  originalKey: text("original_key").notNull(),
  originalName: text("original_name").notNull(),
  originalSize: integer("original_size").notNull(),
  savedAt: integer("saved_at", { mode: "timestamp_ms" }).notNull(),
}, (t) => [primaryKey({ columns: [t.bookId, t.versionId] })]);

// 已停用：只能存一个旧版本，由 old_versions 取代（#434）。先扩展、后收缩，以后的迁移再删这张表。
export const previousVersions = sqliteTable("previous_versions", {
  bookId: text("book_id").primaryKey(),
  versionId: text("version_id").notNull(),
  originalKey: text("original_key").notNull(),
  originalName: text("original_name").notNull(),
  originalSize: integer("original_size").notNull(),
  savedAt: integer("saved_at", { mode: "timestamp_ms" }).notNull(),
});

// 分组（GLOSSARY「分组」）：所有者自己建的归类，ord 从小到大是标签页的顺序。
export const libraryGroups = sqliteTable("library_groups", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  ord: integer("ord").notNull(),
});

// 书所在的分组，每本书最多一行；没有记录就是未分组。书移到回收站时不动，放回来还在原来的分组。
export const bookGroups = sqliteTable("book_groups", {
  bookId: text("book_id").primaryKey(),
  groupId: text("group_id").notNull(),
});

// 阅读进度（ADR 0015）：每本书最后读到的章节，由阅读客户端上报或所有者手动设置；没有记录就是未读。ord 与 title 对应当前版本。
export const readingProgress = sqliteTable("reading_progress", {
  bookId: text("book_id").primaryKey(),
  status: text("status").$type<"reading" | "finished">().notNull(),
  ord: integer("ord").notNull(),
  title: text("title").notNull(),
  /** 最近一次上报或手动设到某一章的时间；只手动标过读完时为空。 */
  readAt: integer("read_at", { mode: "timestamp_ms" }),
});

// 正在读的位置（ADR 0016）：每个访问令牌只留最近一处，打开编辑页时落到那一段。at 的格式见 apps/web/src/lib/landing.ts。
export const readingSpots = sqliteTable("reading_spots", {
  tokenId: text("token_id").primaryKey(),
  bookId: text("book_id").notNull(),
  at: text("at").notNull(),
});

// 角色名单（ADR 0017），每本书一行；没有记录就是还没识别过。
export const bookPeople = sqliteTable("book_people", {
  bookId: text("book_id").primaryKey(),
  data: text("data", { mode: "json" }).$type<BookPeople>().notNull(),
});

// 角色在各章的次数（ADR 0017），由浏览器数好存下。只是缓存：版本对不上就重数，不进备份。
export const bookPeopleCounts = sqliteTable("book_people_counts", {
  bookId: text("book_id").primaryKey(),
  data: text("data", { mode: "json" }).$type<PeopleCounts>().notNull(),
});

// 阅读记录（ADR 0015）：什么时候翻开过哪一章，每 15 分钟最多一行。quarter 是 Unix 时间除以 15 分钟；算哪一天由所有者的时区决定，读取时再换算（时区与 UTC 的差都是 15 分钟的倍数）。
export const readingLog = sqliteTable(
  "reading_log",
  {
    bookId: text("book_id").notNull(),
    quarter: integer("quarter").notNull(),
    /** 当时的版本里的章节。重新整理后不改。 */
    ord: integer("ord").notNull(),
    title: text("title").notNull(),
    /** 这次翻开算读完了这本书。 */
    finished: integer("finished", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.bookId, t.quarter, t.ord] })],
);

// 书的标签。tag 保存所有者输入的文本，(book_id, tag) 唯一。
export const bookTags = sqliteTable(
  "book_tags",
  {
    bookId: text("book_id").notNull(),
    tag: text("tag").notNull(),
  },
  (t) => [primaryKey({ columns: [t.bookId, t.tag] }), index("book_tags_tag_idx").on(t.tag)],
);

// 版本：一本书整理后的正文及其章节索引。options 记录生成它的整理选项。
export const versions = sqliteTable(
  "versions",
  {
    id: text("id").primaryKey(),
    bookId: text("book_id").notNull(),
    options: text("options", { mode: "json" }).notNull(),
    textSize: integer("text_size").notNull(),
    chapterCount: integer("chapter_count").notNull(),
    // 整理健康度（GLOSSARY「整理健康度」，BookHealth），新建版本时算好；早于 #145 的版本为 null，书库列表第一次读到时补上。
    health: text("health", { mode: "json" }).$type<BookHealth>(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("versions_book_id_idx").on(t.bookId)],
);

// 章节索引：正文在版本文件中的 UTF-8 字节范围。ord 是阅读顺序。
export const chapters = sqliteTable(
  "chapters",
  {
    versionId: text("version_id").notNull(),
    ord: integer("ord").notNull(),
    title: text("title").notNull(),
    number: integer("number"),
    byteOffset: integer("byte_offset").notNull(),
    byteLength: integer("byte_length").notNull(),
    // 所属卷名；没有卷时为 null。
    volume: text("volume"),
    // 作者公告（GLOSSARY「作者公告」）。
    notice: integer("notice", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.versionId, t.ord] })],
);

// 已上传但尚未被提交的书引用的文件。提交成功时删除记录；超时仍在的视为孤立文件，由定时清理删除。
export const pendingUploads = sqliteTable(
  "pending_uploads",
  {
    key: text("key").primaryKey(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("pending_uploads_created_at_idx").on(t.createdAt)],
);

// 每本书在每个刮削源的刮削记录（ADR 0009）：一个源一行。books 的 scrape_* 列仍只记 DaoSearch。
export const bookScrapeSources = sqliteTable(
  "book_scrape_sources",
  {
    bookId: text("book_id").notNull(),
    source: text("source").$type<ScrapeSourceId>().notNull(),
    ref: text("ref").notNull(),
    /** 作品在刮削源的页面；推书君没有书页时为空字符串。 */
    url: text("url").notNull(),
    scrapedAt: integer("scraped_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.bookId, t.source] })],
);

// 刮削源响应的缓存（ADR 0006）。key 是请求路径；fetchedAt 是最近一次从刮削源取得或验证的时间，usedAt 用于清理。
export const scrapeCache = sqliteTable(
  "scrape_cache",
  {
    key: text("key").primaryKey(),
    etag: text("etag"),
    data: text("data", { mode: "json" }).notNull(),
    fetchedAt: integer("fetched_at", { mode: "timestamp_ms" }).notNull(),
    usedAt: integer("used_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("scrape_cache_used_at_idx").on(t.usedAt)],
);

// 登录失败记录，用于限制登录尝试次数（见 login-limit.ts）。移出时间窗口的记录在下次登录失败时删除。
export const loginFailures = sqliteTable(
  "login_failures",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    ip: text("ip").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    index("login_failures_ip_created_at_idx").on(t.ip, t.createdAt),
    index("login_failures_created_at_idx").on(t.createdAt),
  ],
);
