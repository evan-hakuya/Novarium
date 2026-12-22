import { crc32 as nodeCrc32 } from "node:zlib";
import { describe, expect, it } from "vitest";
import { utf8 } from "./test-helpers";
import { crc32, createZipWriter, findCentralDirectory, openZip, parseCentralDirectory } from "./zip";

const concat = (parts: Uint8Array[]) => new Uint8Array(parts.flatMap((p) => [...p]));

describe("createZipWriter", () => {
  it("写出的 zip 能读回原样：可压缩的、压不动的、空的和中文名的", async () => {
    const random = crypto.getRandomValues(new Uint8Array(5000));
    const files: [string, Uint8Array][] = [["书/正文", utf8("一样的句子。".repeat(500))], ["cover", random], ["empty", new Uint8Array()]];
    const zip = createZipWriter();
    const parts: Uint8Array[] = [];
    for (const [name, data] of files) parts.push(...(await zip.add(name, data)));
    parts.push(...zip.finish());
    const bytes = concat(parts);
    const opened = openZip(bytes);
    for (const [name, data] of files) expect(await opened.read(name)).toEqual(data);
    const { offset, size } = findCentralDirectory(bytes);
    const entries = parseCentralDirectory(bytes.subarray(offset, offset + size));
    expect(entries.map((e) => e.method)).toEqual([8, 0, 0]);
    expect(entries.map((e) => e.crc)).toEqual(files.map(([, data]) => nodeCrc32(data)));
  });

  it("crc32 与标准值一致", () => {
    expect(crc32(utf8("123456789"))).toBe(0xcbf43926);
  });
});
