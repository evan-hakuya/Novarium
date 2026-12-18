import { findCentralDirectory, inflateEntry, localHeaderLength, parseCentralDirectory, ZIP_TAIL_SIZE, ZipError } from "@novarium/core/zip";
import type { StorageProvider } from "./storage/types";

/** 单张插图解压后的上限：防止压缩炸弹撑爆 Worker 内存。 */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const LOCAL_HEADER_SIZE = 30;

async function readRange(storage: StorageProvider, key: string, offset: number, length: number): Promise<Uint8Array> {
  const stream = await storage.get(key, { offset, length });
  if (!stream) throw new ZipError("原稿不存在");
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  if (bytes.length !== length) throw new ZipError("zip 文件不完整");
  return bytes;
}

/**
 * 按 Range 从存储里的 EPUB 原稿取出一个条目：读末尾目录、文件目录、本地头和数据，不读整个文件（ADR 0010）。
 * 条目不存在或超过 MAX_IMAGE_BYTES 时返回 null；原稿不是 zip（TXT）或已损坏时抛 ZipError。
 */
export async function readEpubEntry(storage: StorageProvider, key: string, name: string): Promise<Uint8Array | null> {
  const size = await storage.size(key);
  if (size === null) throw new ZipError("原稿不存在");
  const tailLength = Math.min(size, ZIP_TAIL_SIZE);
  const dir = findCentralDirectory(await readRange(storage, key, size - tailLength, tailLength));
  if (dir.offset + dir.size > size) throw new ZipError("zip 文件不完整");
  const entry = parseCentralDirectory(await readRange(storage, key, dir.offset, dir.size)).find((e) => e.name === name);
  if (!entry || entry.size > MAX_IMAGE_BYTES || entry.compressedSize > MAX_IMAGE_BYTES) return null;
  if (entry.localOffset + LOCAL_HEADER_SIZE > size) throw new ZipError("zip 文件不完整");
  const start = entry.localOffset + localHeaderLength(await readRange(storage, key, entry.localOffset, LOCAL_HEADER_SIZE));
  if (start + entry.compressedSize > size) throw new ZipError("zip 文件不完整");
  const data = entry.compressedSize ? await readRange(storage, key, start, entry.compressedSize) : new Uint8Array();
  return inflateEntry(entry, data);
}
