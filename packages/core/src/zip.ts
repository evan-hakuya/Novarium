// 只读 zip：解析末尾文件目录、解压单个条目。按字节进、按字节出，服务端用 Range 读取时复用（ADR 0010）。
// 不支持 ZIP64：上传上限 100 MB 碰不到它的界限。

export type ZipEntry = {
  name: string;
  /** 0 = 不压缩，8 = deflate */
  method: number;
  compressedSize: number;
  size: number;
  /** 本地文件头在 zip 中的偏移 */
  localOffset: number;
};

export class ZipError extends Error {}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const LOCAL_HEADER_SIZE = 30;
/** 末尾目录记录 22 字节 + 最长 65535 字节的注释：从文件末尾读这么多就一定包含它。 */
export const ZIP_TAIL_SIZE = 22 + 0xffff;

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const utf8 = new TextDecoder();

/** 从 zip 末尾的字节（至多 ZIP_TAIL_SIZE）找出文件目录的位置与大小。 */
export function findCentralDirectory(tail: Uint8Array): { offset: number; size: number; count: number } {
  const v = view(tail);
  for (let i = tail.length - 22; i >= 0; i--) {
    if (v.getUint32(i, true) !== EOCD_SIGNATURE) continue;
    const count = v.getUint16(i + 10, true);
    const size = v.getUint32(i + 12, true);
    const offset = v.getUint32(i + 16, true);
    if (offset === 0xffffffff || size === 0xffffffff || count === 0xffff) throw new ZipError("不支持 ZIP64");
    return { offset, size, count };
  }
  throw new ZipError("不是 zip 文件");
}

/** 解析文件目录的字节，得到全部条目。 */
export function parseCentralDirectory(bytes: Uint8Array): ZipEntry[] {
  const v = view(bytes);
  const entries: ZipEntry[] = [];
  let i = 0;
  while (i + 46 <= bytes.length && v.getUint32(i, true) === CENTRAL_SIGNATURE) {
    const nameLength = v.getUint16(i + 28, true);
    const extraLength = v.getUint16(i + 30, true);
    const commentLength = v.getUint16(i + 32, true);
    entries.push({
      // shortcut: 条目名一律按 UTF-8 解码，不处理旧的 CP437 名；EPUB 的条目名基本是 ASCII 或 UTF-8。
      name: utf8.decode(bytes.subarray(i + 46, i + 46 + nameLength)),
      method: v.getUint16(i + 10, true),
      compressedSize: v.getUint32(i + 20, true),
      size: v.getUint32(i + 24, true),
      localOffset: v.getUint32(i + 42, true),
    });
    i += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** 本地文件头的长度：从 localOffset 起读 30 字节传进来，数据从 localOffset + 返回值开始。 */
export function localHeaderLength(header: Uint8Array): number {
  const v = view(header);
  if (header.length < LOCAL_HEADER_SIZE || v.getUint32(0, true) !== LOCAL_SIGNATURE) throw new ZipError("zip 条目损坏");
  return LOCAL_HEADER_SIZE + v.getUint16(26, true) + v.getUint16(28, true);
}

/** 把条目的压缩数据（compressedSize 字节）还原成原始字节。 */
export async function inflateEntry(entry: ZipEntry, data: Uint8Array): Promise<Uint8Array> {
  if (entry.method === 0) {
    if (data.length !== entry.size) throw new ZipError("zip 条目损坏");
    return data;
  }
  if (entry.method !== 8) throw new ZipError(`不支持的压缩方式 ${entry.method}`);
  let stream: DecompressionStream;
  try {
    stream = new DecompressionStream("deflate-raw");
  } catch {
    throw new ZipError("运行环境不支持 deflate-raw 解压");
  }
  const writer = stream.writable.getWriter();
  // 错误由下面的 read() 抛出；这里吞掉，避免未处理的 rejection。
  writer.write(data as Uint8Array<ArrayBuffer>).catch(() => {});
  writer.close().catch(() => {});
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > entry.size) throw new ZipError("zip 条目损坏");
      chunks.push(value);
    }
  } catch (error) {
    reader.cancel().catch(() => {});
    throw error instanceof ZipError ? error : new ZipError("zip 条目损坏");
  }
  if (length !== entry.size) throw new ZipError("zip 条目损坏");
  const out = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** 整个 zip 已在内存中时的读法（浏览器导入）。 */
export function openZip(bytes: Uint8Array) {
  const { offset, size, count } = findCentralDirectory(bytes.subarray(Math.max(0, bytes.length - ZIP_TAIL_SIZE)));
  if (offset + size > bytes.length) throw new ZipError("zip 文件不完整");
  const list = parseCentralDirectory(bytes.subarray(offset, offset + size));
  if (list.length !== count) throw new ZipError("zip 文件不完整");
  const entries = new Map(list.map((e) => [e.name, e]));
  return {
    async read(name: string): Promise<Uint8Array | null> {
      const entry = entries.get(name);
      if (!entry) return null;
      const start = entry.localOffset + localHeaderLength(bytes.subarray(entry.localOffset, entry.localOffset + LOCAL_HEADER_SIZE));
      if (start + entry.compressedSize > bytes.length) throw new ZipError("zip 文件不完整");
      return inflateEntry(entry, bytes.subarray(start, start + entry.compressedSize));
    },
  };
}
