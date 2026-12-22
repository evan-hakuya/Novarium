import type { ProcessOptions } from "@novarium/core";
import { ApiError, request, type BookDetail } from "./books";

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
}

export const fetchBackupInfo = () => request<BackupInfo>("/api/admin/backup");

export const saveLastBackup = (at: number, ids: string[]) =>
  request<{ ok: true }>("/api/admin/backup", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ at, ids }) });

async function fetchBytes(path: string, signal: AbortSignal): Promise<Uint8Array> {
  const res = await fetch(path, { signal });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(res.status, body?.error ?? `http_${res.status}`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

export interface BookFiles {
  record: BookDetail;
  original: Uint8Array;
  text: Uint8Array;
  cover: Uint8Array | null;
}

/** 读取一本书的全部内容。书已被删除时返回 null。 */
export async function fetchBookFiles(id: string, signal: AbortSignal): Promise<BookFiles | null> {
  const base = `/api/admin/books/${id}`;
  const record = await request<BookDetail>(base, { signal }).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  });
  if (!record) return null;
  const original = await fetchBytes(`${base}/original`, signal);
  const cover = record.book.coverKey ? await fetchBytes(`${base}/cover?v=${record.book.coverKey.split("/").pop()}`, signal) : null;
  // 正文最后读：期间保存了新版本的话，这个版本已经删除，读取失败，不会混入新旧两版。
  const text = await fetchBytes(`${base}/versions/${record.version.id}/text`, signal);
  return { record, original, text, cover };
}

/** 把一本书写入书库。文件先上传，最后一步一次写入全部记录；书已经在书库中时不改动它。 */
export async function restoreBookFiles({ record, original, text, cover }: BookFiles, coverUploadId: string, signal: AbortSignal) {
  const id = record.book.id;
  const base = `/api/admin/books/${id}`;
  const put = (path: string, body: Uint8Array) => request(path, { method: "PUT", body: body as Uint8Array<ArrayBuffer>, signal });
  try {
    await put(`${base}/original`, original);
    await put(`${base}/versions/${record.version.id}/text`, text);
    if (cover) await put(`${base}/covers/${coverUploadId}`, cover);
    await request("/api/admin/books/restore", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ record, ...(cover && { coverUploadId }) }),
      signal,
    });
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
