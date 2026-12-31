import { bytesToHex } from "@noble/hashes/utils.js";
import type { ChapterDraft, NumberAnomalyKind, ProcessOptions } from "@novarium/core";
import type { Facet, ScrapeSourceId } from "./scrape";

/** 单个上传文件的上限，与服务端一致。 */
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

/** 阅读进度（GLOSSARY「阅读进度」），由阅读客户端上报或所有者手动设置；没有记录（未读）时是 null。 */
export interface Reading {
  status: "reading" | "finished";
  /** 最后读到的章节在当前版本中的序号与标题。 */
  order: number;
  title: string;
  /** 最近阅读时间；只手动标过读完时为 null。 */
  readAt: string | null;
}

export interface BookSummary {
  id: string;
  title: string;
  author: string;
  aliases: string[];
  chapterCount: number;
  textSize: number;
  createdAt: string;
  /** 书目信息或版本最近一次修改的时间。 */
  updatedAt: string;
  coverKey: string | null;
  /** 当前版本生成的时间，即最近一次整理。 */
  processedAt: string;
  /** 整理健康度（GLOSSARY「整理健康度」），随版本保存，每次整理后更新；早期版本补算时恰好切换了版本，这次可能为 null。 */
  health: {
    anomalies: Partial<Record<Exclude<NumberAnomalyKind, "sectionReset">, number>>;
    emptyChapters: number;
  } | null;
  /** 书库筛选用的刮削字段与标签（#165）。没有刮削过时为空。 */
  genre: string | null;
  subgenre: string | null;
  serialStatus: "ongoing" | "completed" | null;
  scrapeRef: string | null;
  facets: Facet[] | null;
  released: Released | null;
  tags: string[];
  reading: Reading | null;
  /** 所在的分组；未分组时为 null。 */
  groupId: string | null;
}

/** 首发日期。date 为 YYYY-MM-DD、YYYY-MM 或 YYYY；precision 现在为 day、month 或 year，刮削源以后可能增加新值；estimated 表示是估算。 */
export interface Released {
  date: string;
  precision: string;
  estimated: boolean;
}

/** 快照：源站自己的数据，按平台给出的名称与周期保存，不跨平台换算。与服务端的 ScrapeSnapshot 一致。 */
export interface ScrapeSnapshot {
  metrics: { key: string; label: string; value: number; period: string | null }[];
  /** 评分满分，只用于 key 为 score 的数据项。 */
  scoreScale: number | null;
  rankings: { label: string; channel: string | null; position: number; url: string }[];
  ratingCount: number | null;
  commentCount: number | null;
  booklistCount: number | null;
  pace: { chaptersPerWeek: number; paused: boolean; days: number } | null;
  availability: { state: string; since: string | null } | null;
  refreshedAt: string | null;
}

/** 描述字段（#42）。分类、子分类、连载状态与别名可以编辑；其余只读，刮削时写入。没有刮削过时为空。 */
export interface BookDescription {
  genre: string | null;
  subgenre: string | null;
  serialStatus: "ongoing" | "completed" | null;
  aliases: string[];
  authorEn: string | null;
  sourceWordCount: number | null;
  released: Released | null;
  sourceUpdatedAt: string | null;
  facets: Facet[] | null;
  mature: boolean | null;
  sourceUrl: string | null;
  alsoOn: { platform: string; url: string }[] | null;
}

export const emptyDescription: BookDescription = {
  genre: null,
  subgenre: null,
  serialStatus: null,
  aliases: [],
  authorEn: null,
  sourceWordCount: null,
  released: null,
  sourceUpdatedAt: null,
  facets: null,
  mature: null,
  sourceUrl: null,
  alsoOn: null,
};

export interface BookDetail {
  book: BookDescription & {
    id: string;
    title: string;
    author: string;
    intro: string;
    tags: string[];
    coverKey: string | null;
    originalName: string;
    originalSize: number;
    /** DaoSearch 的刮削记录（ADR 0006）；其他刮削源只记在 scrapes。没有从 DaoSearch 刮削过时为 null。 */
    scrapeSource: string | null;
    /** 刮削源中的作品 ID，例如 qidian/1000000001。再次刮削时直接按它读取。 */
    scrapeRef: string | null;
    scrapeUrl: string | null;
    scrapedAt: string | null;
    /** 快照（#43）：刮削时的平台数据，日期取 scrapedAt。 */
    snapshot: ScrapeSnapshot | null;
    /** 每个刮削源的刮削记录（ADR 0009）。url 为空字符串时刮削源没有书页。 */
    scrapes: { source: ScrapeSourceId; ref: string; url: string; scrapedAt: string }[];
  };
  /** 当前版本。options 是生成它的整理选项。 */
  version: { id: string; options: ProcessOptions; textSize: number; createdAt: string };
  chapters: { order: number; title: string; number: number | null; byteOffset: number; byteLength: number; volume: string | null; notice: boolean }[];
  reading: Reading | null;
  /** 所在的分组；未分组，或没有所有者权限时为 null。ord 供备份恢复顺序。 */
  group: { id: string; name: string; ord: number } | null;
  /** 阅读记录，只在备份时带上。quarter 是 Unix 时间除以 15 分钟。 */
  readingLog?: { quarter: number; order: number; title: string; finished: boolean }[];
}

export interface ChapterContent {
  order: number;
  title: string;
  content: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: string[];
  /** AI 失败的类型（ai_unavailable 时有值）。 */
  readonly kind?: string;
  /** 外部服务要求等待的秒数（刮削限流）。 */
  readonly retryAfterSeconds?: number;

  constructor(status: number, code: string, details?: string[], kind?: string, retryAfterSeconds?: number) {
    super(code);
    this.status = status;
    this.code = code;
    this.details = details;
    this.kind = kind;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  const body = (await res.json().catch(() => null)) as
    | ({ error?: string; details?: string[]; kind?: string; retryAfterSeconds?: number } & T)
    | null;
  if (!res.ok) throw new ApiError(res.status, body?.error ?? `http_${res.status}`, body?.details, body?.kind, body?.retryAfterSeconds);
  return body as T;
}

export const booksQueryKey = ["books"] as const;
export const fetchBooks = () => request<{ books: BookSummary[] }>("/api/admin/books").then((r) => r.books);
export const fetchBook = (id: string) => request<BookDetail>(`/api/admin/books/${id}`);
export const fetchChapter = (id: string, order: number) =>
  request<ChapterContent>(`/api/admin/books/${id}/chapters/${order}`);

/** 封面图片地址；键名放进地址，换封面后浏览器不会显示缓存的旧图。 */
export const coverUrl = (book: { id: string; coverKey: string | null }) =>
  book.coverKey ? `/api/admin/books/${book.id}/cover?v=${book.coverKey.split("/").pop()}` : null;

export const MAX_COVER_BYTES = 5 * 1024 * 1024;

export interface BookMetadata {
  title: string;
  author: string;
  intro: string;
  tags: string[];
  genre: string | null;
  subgenre: string | null;
  serialStatus: "ongoing" | "completed" | null;
  aliases: string[];
}

export const updateBook = (id: string, metadata: BookMetadata) =>
  request<{ ok: true }>(`/api/admin/books/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(metadata),
  });

/** 手动标为读完或未读，或设到某一章：order 是 versionId 这个版本中的序号，换过版本时返回 409。 */
export const markReading = (id: string, to: { status: "finished" | "unread" } | { status: "reading"; versionId: string; order: number }) =>
  request<{ ok: true }>(`/api/admin/books/${id}/reading`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(to),
  });

export const uploadCover = (id: string, file: File) =>
  request<{ coverKey: string }>(`/api/admin/books/${id}/cover`, { method: "PUT", body: file });

export const removeCover = (id: string) => request<{ ok: true }>(`/api/admin/books/${id}/cover`, { method: "DELETE" });

export type BatchAction = "tag" | "finished" | "unread" | "group" | "trash" | "restore";
/** 书库页的批量操作：全部生效，或者都不改。标为未读要带上 confirmed：所有者确认过会清空进度的书。移到分组带 groupId（null 是移出），或用 groupName 新建一个再移入。 */
export const batchBooks = (ids: string[], action: BatchAction, extra?: { tags?: string[]; confirmed?: string[]; groupId?: string | null; groupName?: string }) =>
  request<{ ok: true }>("/api/admin/books/batch", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ids, action, ...extra }),
  });

/** 移到回收站。 */
export const deleteBook = (id: string) => request<{ deleted: true }>(`/api/admin/books/${id}`, { method: "DELETE" });

export interface NewBook {
  title: string;
  author: string;
  intro: string;
  original: File;
  text: Uint8Array;
  chapters: ChapterDraft[];
  options: ProcessOptions;
}

/** 下载一本书的原稿，用于重新整理。versionId 是读取原稿时的当前版本。 */
export async function fetchOriginal(bookId: string): Promise<{ bytes: ArrayBuffer; versionId: string | undefined }> {
  const res = await fetch(`/api/admin/books/${bookId}/original`);
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(res.status, body?.error ?? `http_${res.status}`);
  }
  return { bytes: await res.arrayBuffer(), versionId: res.headers.get("x-version-id") ?? undefined };
}

/** 局域网 HTTP 仍可用 getRandomValues，按 UUID v4 设置版本和变体位。 */
export function randomId(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytesToHex(bytes);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** 重新整理后保存为新版本：先上传正文，再提交章节索引；服务端随后切换当前版本，换下的留作旧版本。 */
export async function saveNewVersion(
  bookId: string,
  draft: { text: Uint8Array; chapters: ChapterDraft[]; options: ProcessOptions },
  onStep?: (step: "original" | "text" | "index") => void,
  /** 同时替换原稿：把重复导入的原稿作为这本书的新版本。 */
  original?: File,
  /** 整理所用原稿对应的版本；保存时已不是当前版本则不保存。 */
  baseVersionId?: string,
) {
  const versionId = randomId();
  let replacement: { uploadId: string; name: string } | undefined;
  if (original) {
    const uploadId = randomId();
    onStep?.("original");
    await request(`/api/admin/books/${bookId}/originals/${uploadId}`, { method: "PUT", body: original });
    replacement = { uploadId, name: original.name };
  }
  onStep?.("text");
  await request(`/api/admin/books/${bookId}/versions/${versionId}/text`, {
    method: "PUT",
    body: draft.text as Uint8Array<ArrayBuffer>,
  });
  onStep?.("index");
  await request(`/api/admin/books/${bookId}/versions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ versionId, options: draft.options, chapters: draft.chapters, original: replacement, baseVersionId }),
  });
  return versionId;
}

export interface DuplicateBook {
  id: string;
  title: string;
  author: string;
  originalName: string;
  chapterCount: number;
  createdAt: string;
  updatedAt: string;
}

/** 书库中与给定书名、作者完全相同的书。 */
export const findDuplicates = (title: string, author: string) =>
  request<{ books: DuplicateBook[] }>(
    `/api/admin/books/duplicates?${new URLSearchParams({ title: title.trim(), author: author.trim() })}`,
  ).then((r) => r.books);

/** 导入一本书：先上传原稿与版本正文，再提交元数据与章节索引。返回书 ID。 */
export async function importBook(book: NewBook, onStep?: (step: "original" | "text" | "index") => void) {
  const id = randomId();
  const versionId = randomId();
  onStep?.("original");
  await request(`/api/admin/books/${id}/original`, { method: "PUT", body: book.original });
  onStep?.("text");
  await request(`/api/admin/books/${id}/versions/${versionId}/text`, {
    method: "PUT",
    body: book.text as Uint8Array<ArrayBuffer>,
  });
  onStep?.("index");
  await request("/api/admin/books", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id,
      versionId,
      title: book.title,
      author: book.author,
      intro: book.intro,
      originalName: book.original.name,
      options: book.options,
      chapters: book.chapters,
    }),
  });
  return id;
}

const errorText: Record<string, string> = {
  version_text_missing: "新版本正文没有上传完整。",
  text_missing: "正文文件丢失。",
  cover_missing: "封面文件丢失。",
  file_damaged: "存储中的文件不完整。",
  bad_response: "服务端的回应无法识别。",
  invalid_backup: "备份中的书目信息无法识别。",
  original_missing: "原稿文件丢失。",
  too_large: "文件超过 100 MB，无法上传。",
  invalid_chapter_index: "章节索引没有通过服务端校验。",
  book_exists: "这本书已经存在。",
  book_in_trash: "这本书在回收站里，请到回收站恢复。",
  library_changed: "选中的书里有的刚被移走或放回。列表已经更新，请核对后再试。",
  progress_changed: "有书刚有了新的阅读进度。列表已经更新，请重新点「标为未读」。",
  too_many_tags: "每本书最多 20 个标签，这些书会超出：",
  invalid_group_name: "分组的名字要 1–20 个字，不能叫「全部」或「未分组」。",
  group_exists: "已经有这个分组了。",
  group_missing: "这个分组刚被删除，分组已重新读取。",
  too_many_groups: "最多 50 个分组。",
  people_changed: "名单刚在别的页面改过，已重新读取，请再做一次。",
  book_changed: "这本书刚在别的页面改过，没有保存。请刷新页面后再试。",
  upgrading: "归藏正在升级，请过一分钟再试。",
  previous_changed: "这个旧版本已经变化或到期，没有回退。请关闭后重新选择。",
  invalid_title: "书名不能为空，且不能超过 200 字。",
  invalid_author: "作者不能超过 100 字。",
  invalid_intro: "简介不能超过 5000 字。",
  invalid_tags: "最多 20 个标签，每个不超过 20 字。",
  unsupported_image: "封面只支持 JPEG、PNG、GIF 或 WebP 图片。",
  cover_too_large: "封面不能超过 5 MB。",
  invalid_name: "名称不能为空，且不能超过 50 字。",
  invalid_key: "密钥不能为空，不能含空格，且不能超过 200 字。",
  invalid_query: "关键词不能为空，且不能超过 200 字。",
  invalid_scopes: "权限无法识别，请刷新页面后再试。",
  not_permitted: "这个访问令牌没有这项权限。",
  token_revoked: "这个访问令牌已撤销。",
  token_not_viewable: "这个访问令牌创建时没有保存明文，无法再次查看书源。",
  unauthorized: "登录已失效，请重新登录。",
  ai_not_configured: "部署没有配置 AI。",
  ai_disabled: "AI 已在设置中关闭。",
  ai_unavailable: "AI 调用失败。",
};

export function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    const text = errorText[error.code] ?? `请求失败：${error.code}`;
    return error.details?.length ? `${text}\n${error.details.join("\n")}` : text;
  }
  // 非接口错误（网络中断、脚本异常）的原文对所有者没有用，只写到控制台。
  console.error(error);
  return "出了意外错误，请刷新页面后重试。";
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

/** 24 小时制本地日期时间，例如「2026-11-26 15:37」。 */
export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
