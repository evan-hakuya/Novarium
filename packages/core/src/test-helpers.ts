import iconv from "iconv-lite";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const utf8 = (s: string) => encoder.encode(s);
export const encodeAs = (s: string, encoding: string) => new Uint8Array(iconv.encode(s, encoding));

/** 按章节的字节范围从整理后正文中读出章节正文，模拟服务端的 Range 读取。 */
export function readChapter(text: string, chapter: { byteOffset: number; byteLength: number }): string {
  const bytes = utf8(text);
  return decoder.decode(bytes.subarray(chapter.byteOffset, chapter.byteOffset + chapter.byteLength));
}

// 一段足够长的中文正文，给编码检测提供统计特征。
export const SAMPLE_PROSE =
  "夜色渐深，城门外的长街上只剩下几盏摇晃的灯笼。少年背着行囊，踩着湿漉漉的青石板，一步一步走向远处的客栈。" +
  "掌柜抬头看了他一眼，又低下头去拨弄算盘，仿佛这样的旅人每天都要见上好几回。";

async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** 最小的 zip 写入器：CRC 写 0（读取器不校验）。mimetype 不压缩，其余 deflate。 */
export async function zip(files: Record<string, string | Uint8Array | undefined>): Promise<Uint8Array> {
  const locals: number[] = [];
  const central: number[] = [];
  let count = 0;
  for (const [name, content] of Object.entries(files)) {
    if (content === undefined) continue; // 测试用：去掉某个文件
    const raw = typeof content === "string" ? utf8(content) : content;
    const method = name === "mimetype" ? 0 : 8;
    const data = method ? await deflate(raw) : raw;
    const nameBytes = utf8(name);
    const header = (size: number) => new DataView(new ArrayBuffer(size));
    const local = header(30);
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(8, method, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, raw.length, true);
    local.setUint16(26, nameBytes.length, true);
    const dir = header(46);
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(10, method, true);
    dir.setUint32(20, data.length, true);
    dir.setUint32(24, raw.length, true);
    dir.setUint16(28, nameBytes.length, true);
    dir.setUint32(42, locals.length, true);
    locals.push(...new Uint8Array(local.buffer), ...nameBytes, ...data);
    central.push(...new Uint8Array(dir.buffer), ...nameBytes);
    count++;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, count, true);
  end.setUint16(10, count, true);
  end.setUint32(12, central.length, true);
  end.setUint32(16, locals.length, true);
  return new Uint8Array([...locals, ...central, ...new Uint8Array(end.buffer)]);
}
