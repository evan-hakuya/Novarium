import { crc32, createZipWriter, findCentralDirectory, inflateEntry, localHeaderLength, parseCentralDirectory, ZIP_TAIL_SIZE, ZipError, type ProcessOptions } from "@novarium/core";
import { ApiError, describeError } from "@/api/books";
import type { BackupBook, BackupManifest, BookFiles } from "@/api/backup";

// 备份文件（ADR 0012）：
//   novarium.json                    清单与默认整理选项
//   books/<书 ID>/book.json          书目信息、版本与章节索引（GET /api/admin/books/:id?log=1 的返回）
//   books/<书 ID>/original|text|cover 原稿、正文、封面（没有封面时没有这一项）
const MANIFEST = "novarium.json";
const VERSION = 1;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const utf8 = new TextEncoder();
const json = (value: unknown) => utf8.encode(JSON.stringify(value));

export type Progress = { done: number; total: number; title: string };

/**
 * 逐本读取并打包。读取失败时 run 抛错，再次调用 run 会从失败的那本继续；
 * 一本书的文件全部读到后才写进 zip，所以中断不会留下缺文件的书。
 */
export function createBackup(books: BackupBook[], fetchFiles: (id: string, signal: AbortSignal) => Promise<BookFiles | null>) {
  const zip = createZipWriter();
  // 每个条目压缩后立即存成 Blob，浏览器可以把它放到磁盘上，内存里只留正在处理的一本。
  const parts: Blob[] = [];
  const included: BackupManifest["books"] = [];
  const add = async (name: string, data: Uint8Array) => {
    parts.push(new Blob((await zip.add(name, data)) as Uint8Array<ArrayBuffer>[]));
  };
  let next = 0;
  return {
    async run(processOptions: ProcessOptions, onProgress: (p: Progress) => void, signal: AbortSignal): Promise<{ file: Blob; ids: string[] }> {
      for (; next < books.length; next++) {
        const { id, title } = books[next]!;
        onProgress({ done: next, total: books.length, title });
        const files = await fetchFiles(id, signal);
        signal.throwIfAborted();
        if (!files) continue; // 打包期间被删除的书
        const dir = `books/${id}/`;
        await add(`${dir}original`, files.original);
        await add(`${dir}text`, files.text);
        if (files.cover) await add(`${dir}cover`, files.cover);
        await add(`${dir}book.json`, json(files.record));
        included.push({ id, title: files.record.book.title });
      }
      const manifest: BackupManifest = { format: "novarium-backup", version: VERSION, createdAt: new Date().toISOString(), books: included, processOptions };
      await add(MANIFEST, json(manifest));
      signal.throwIfAborted();
      return { file: new Blob([...parts, ...(zip.finish() as Uint8Array<ArrayBuffer>[])], { type: "application/zip" }), ids: included.map((b) => b.id) };
    },
  };
}

/** 选中的文件不能用来恢复，message 直接显示给所有者。 */
export class BackupFileError extends Error {}

const DAMAGED = "这不是归藏的备份文件，或者文件已损坏。没有写入任何内容。";
const bytes = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

/** 打开备份文件：只读文件目录与清单，并确认每本书的文件都在。书的内容在恢复时逐本读取。 */
export async function openBackup(file: Blob) {
  try {
    const dir = findCentralDirectory(await bytes(file.slice(Math.max(0, file.size - ZIP_TAIL_SIZE))));
    const list = parseCentralDirectory(await bytes(file.slice(dir.offset, dir.offset + dir.size)));
    if (list.length !== dir.count) throw new ZipError("zip 文件不完整");
    const entries = new Map(list.map((e) => [e.name, e]));
    const read = async (name: string) => {
      const entry = entries.get(name);
      if (!entry) throw new ZipError(`缺少 ${name}`);
      const start = entry.localOffset + localHeaderLength(await bytes(file.slice(entry.localOffset, entry.localOffset + 30)));
      const data = await inflateEntry(entry, await bytes(file.slice(start, start + entry.compressedSize)));
      if (crc32(data) !== entry.crc) throw new ZipError(`${name} 校验失败`);
      return data;
    };
    const readJson = async (name: string) => JSON.parse(new TextDecoder().decode(await read(name))) as unknown;
    const manifest = (await readJson(MANIFEST)) as BackupManifest;
    if (manifest?.format !== "novarium-backup" || !Array.isArray(manifest.books)) throw new ZipError("不是归藏的备份");
    if (manifest.version > VERSION) throw new BackupFileError("这个备份来自更新版本的归藏，请先更新再恢复。没有写入任何内容。");
    for (const book of manifest.books) {
      // ID 会拼进请求路径，不是 UUID 的可能指向别的接口。
      if (typeof book?.id !== "string" || !UUID.test(book.id) || typeof book.title !== "string") throw new ZipError("清单损坏");
      for (const name of ["book.json", "original", "text"]) if (!entries.has(`books/${book.id}/${name}`)) throw new ZipError("缺少文件");
    }
    return {
      manifest,
      async readBook(id: string): Promise<BookFiles> {
        const record = (await readJson(`books/${id}/book.json`)) as BookFiles["record"];
        if (record?.book?.id !== id || !record.version?.id) throw new ZipError("书目信息与目录不符");
        const cover = entries.has(`books/${id}/cover`) ? await read(`books/${id}/cover`) : null;
        return { record, original: await read(`books/${id}/original`), text: await read(`books/${id}/text`), cover };
      },
    };
  } catch (error) {
    if (error instanceof BackupFileError) throw error;
    console.error(error);
    throw new BackupFileError(DAMAGED);
  }
}
export type OpenedBackup = Awaited<ReturnType<typeof openBackup>>;

/** 备份或恢复中断的原因，接在「《书名》读取失败：」后面，不带句号。 */
export function failureReason(error: unknown): string {
  if (error instanceof ZipError) return error.message === "zip 超过 4 GB" ? "备份超过 4 GB，请放弃后用「只备份部分书」分批下载" : "备份文件中这本书的内容已损坏";
  if (error instanceof SyntaxError) return "备份文件中这本书的内容已损坏";
  if (error instanceof ApiError) {
    const text = describeError(error).replace(/。$/, "");
    return ["original_missing", "text_missing", "cover_missing", "file_damaged"].includes(error.code) ? `${text}。重试仍失败时，可以放弃后用「只备份部分书」跳过它` : text;
  }
  // fetch 的网络错误是 TypeError。
  if (error instanceof TypeError) return "网络连接中断";
  console.error(error);
  return "出了意外错误";
}
