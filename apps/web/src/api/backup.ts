import type { ProcessOptions } from "@novarium/core";
import { ApiError, randomId, request, type BookDetail } from "./books";

export const backupQueryKey = ["backup"] as const;

export interface BackupBook {
  id: string;
  title: string;
  /** 原稿与正文的字节数。 */
  size: number;
  /** 上次备份后新增、修改或恢复进来的。 */
  changed: boolean;
}

export interface BackupInfo {
  /** 服务端读取列表的时间，备份完成后作为「上次备份」。 */
  now: number;
  lastAt: number | null;
  books: BackupBook[];
  /** 仍在回收站里的书的 ID：恢复时跳过，要到回收站恢复。 */
  trashed: string[];
}

export const fetchBackupInfo = () => request<BackupInfo>("/api/admin/backup");

export const saveLastBackup = (at: number, ids: string[]) =>
  request<{ ok: true }>("/api/admin/backup", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ at, ids }) });

async function fetchBytes(path: string, signal: AbortSignal, type = ""): Promise<Uint8Array> {
  const res = await fetch(path, { signal });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(res.status, body?.error ?? `http_${res.status}`);
  }
  if (!(res.headers.get("content-type") ?? "").startsWith(type)) throw new ApiError(502, "bad_response");
  return new Uint8Array(await res.arrayBuffer());
}

/** 一个版本的整份正文。换过版本后读旧版本会失败。 */
export const fetchVersionText = (id: string, versionId: string, signal: AbortSignal) => fetchBytes(`/api/admin/books/${id}/versions/${versionId}/text`, signal);

export interface BookFiles {
  record: BookDetail;
  original: Uint8Array;
  text: Uint8Array;
  cover: Uint8Array | null;
}

/** 读取一本书的全部内容。只有服务端明确回答没有这本书（已被删除）时才返回 null，其他情况都抛错，不能悄悄漏掉。 */
export async function fetchBookFiles(id: string, signal: AbortSignal): Promise<BookFiles | null> {
  const base = `/api/admin/books/${id}`;
  const record = await request<BookDetail | null>(`${base}?log=1`, { signal }).catch((error: unknown) => {
    if (error instanceof ApiError && error.code === "not_found") return "deleted" as const;
    throw error;
  });
  if (record === "deleted") return null;
  // 回应断在中途或被代理换成别的页面时，状态仍可能是 200。
  if (record?.book?.id !== id || !record.version?.id || !Array.isArray(record.chapters)) throw new ApiError(502, "bad_response");
  const original = await fetchBytes(`${base}/original`, signal);
  const cover = record.book.coverKey
    ? await fetchBytes(`${base}/cover?v=${record.book.coverKey.split("/").pop()}`, signal, "image/").catch((error: unknown) => {
        throw error instanceof ApiError && error.code === "not_found" ? new ApiError(404, "cover_missing") : error;
      })
    : null;
  // 正文最后读：期间保存了新版本的话，读取失败，不会混入新旧两版。
  const text = await fetchVersionText(id, record.version.id, signal);
  if (original.length !== record.book.originalSize || text.length !== record.version.textSize || cover?.length === 0) throw new ApiError(500, "file_damaged");
  return { record, original, text, cover };
}

/** 把一本书写入书库。文件先上传，最后一步一次写入全部记录；书已经在书库中时不改动它。 */
export async function restoreBookFiles({ record, original, text, cover }: BookFiles, signal: AbortSignal) {
  const base = `/api/admin/books/${record.book.id}`;
  // 每次都用新的 ID，不会改写另一个页面正在恢复的同一本书。
  const [versionId, originalUploadId, coverUploadId] = [randomId(), randomId(), randomId()];
  const put = (path: string, body: Uint8Array) => request(path, { method: "PUT", body: body as Uint8Array<ArrayBuffer>, signal });
  try {
    await put(`${base}/restore/original/${originalUploadId}`, original);
    await put(`${base}/versions/${versionId}/text`, text);
    if (cover) await put(`${base}/restore/cover/${coverUploadId}`, cover);
    const saved = await request<{ id: string } | null>("/api/admin/books/restore", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ record, versionId, originalUploadId, ...(cover && { coverUploadId }) }),
      signal,
    });
    // 代理可能用 200 返回别的页面，那样并没有写入。
    if (saved?.id !== record.book.id) throw new ApiError(502, "bad_response");
  } catch (error) {
    // 上一次已经写入、只是没收到回应：接着恢复下一本。
    if (error instanceof ApiError && error.code === "book_exists") return;
    throw error;
  }
}

/** 备份里的 novarium.json。 */
export interface BackupManifest {
  format: "novarium-backup";
  version: 1;
  createdAt: string;
  books: { id: string; title: string }[];
  /** 默认整理选项，含过滤词表。 */
  processOptions: ProcessOptions;
}
