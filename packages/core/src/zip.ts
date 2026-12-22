// zip 的读取与写入。读取：解析末尾文件目录、解压单个条目，按字节进、按字节出，服务端用 Range 读取时复用（ADR 0010）。
// 写入：逐个加入条目，给备份用（ADR 0012）。
// shortcut: 不支持 ZIP64，zip 最大 4 GB、65,534 个条目；书库大到要分批备份仍不够用时再支持。

export type ZipEntry = {
  name: string;
  /** 0 = 不压缩，8 = deflate */
  method: number;
  compressedSize: number;
  size: number;
  crc: number;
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
      crc: v.getUint32(i + 16, true),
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

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** 逐个写入条目。add 与 finish 返回要依次接到文件末尾的字节，调用方自己保存，写过的内容不留在内存里。 */
export function createZipWriter() {
  const encoder = new TextEncoder();
  const directory: Uint8Array[] = [];
  let offset = 0;
  let directorySize = 0;
  return {
    async add(name: string, data: Uint8Array): Promise<Uint8Array[]> {
      const packed = await deflate(data);
      // EPUB 与图片本来就压缩过，再压缩变大时原样存放。
      const method = packed.length < data.length ? 8 : 0;
      const body = method ? packed : data;
      const nameBytes = encoder.encode(name);
      const local = new Uint8Array(LOCAL_HEADER_SIZE + nameBytes.length);
      if (offset + local.length + body.length > 0xffffffff || directory.length >= 0xfffe) throw new ZipError("zip 超过 4 GB");
      // 本地文件头与文件目录中相同的一段：版本、UTF-8 标志、压缩方式、时间（1980-01-01）、校验和、大小、名称长度。
      const common = new Uint8Array(26);
      const v = view(common);
      v.setUint16(0, 20, true);
      v.setUint16(2, 0x800, true);
      v.setUint16(4, method, true);
      v.setUint16(8, 0x21, true);
      v.setUint32(10, crc32(data), true);
      v.setUint32(14, body.length, true);
      v.setUint32(18, data.length, true);
      v.setUint16(22, nameBytes.length, true);
      view(local).setUint32(0, LOCAL_SIGNATURE, true);
      local.set(common, 4);
      local.set(nameBytes, LOCAL_HEADER_SIZE);
      const entry = new Uint8Array(46 + nameBytes.length);
      view(entry).setUint32(0, CENTRAL_SIGNATURE, true);
      view(entry).setUint16(4, 20, true);
      entry.set(common, 6);
      view(entry).setUint32(42, offset, true);
      entry.set(nameBytes, 46);
      directory.push(entry);
      directorySize += entry.length;
      offset += local.length + body.length;
      return [local, body];
    },
    finish(): Uint8Array[] {
      const end = new Uint8Array(22);
      const v = view(end);
      v.setUint32(0, EOCD_SIGNATURE, true);
      v.setUint16(8, directory.length, true);
      v.setUint16(10, directory.length, true);
      v.setUint32(12, directorySize, true);
      v.setUint32(16, offset, true);
      return [...directory, end];
    },
  };
}
