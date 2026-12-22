import { request } from "./books";

/** 回收站里的书（ADR 0013）。 */
export interface TrashedBook {
  id: string;
  title: string;
  author: string;
  coverKey: string | null;
  chapterCount: number;
  /** 原稿与保留的正文占用的字节数。 */
  size: number;
  deletedAt: string;
  expiresAt: string;
}

export const trashQueryKey = ["trash"] as const;
export const fetchTrash = () => request<{ books: TrashedBook[] }>("/api/admin/trash").then((r) => r.books);
export const restoreTrashed = (id: string) => request<{ id: string }>(`/api/admin/trash/${id}/restore`, { method: "POST" });
export const purgeTrashed = (id: string) => request<{ deleted: true }>(`/api/admin/trash/${id}`, { method: "DELETE" });
export const trashedCoverUrl = (book: TrashedBook) => (book.coverKey ? `/api/admin/trash/${book.id}/cover` : null);

/** 可以回退的上一版。 */
export interface PreviousVersion {
  versionId: string;
  processedAt: string;
  chapterCount: number;
  volumeCount: number;
  textSize: number;
  originalName: string;
  expiresAt: string;
}

/** 放在 ["books", id] 之下：保存新版本或回退后随书一起重新读取。 */
export const previousQueryKey = (bookId: string) => ["books", bookId, "previous"] as const;
export const fetchPrevious = (bookId: string) =>
  request<{ previous: PreviousVersion | null }>(`/api/admin/books/${bookId}/previous`).then((r) => r.previous);
/** 与当前版本互换；versionId 是确认时看到的上一版。 */
export const rollbackVersion = (bookId: string, versionId: string) =>
  request<{ versionId: string }>(`/api/admin/books/${bookId}/previous`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ versionId }),
  });
