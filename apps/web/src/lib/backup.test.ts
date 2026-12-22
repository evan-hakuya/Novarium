import { afterEach, describe, expect, it, vi } from "vitest";
import { createZipWriter, DEFAULT_PROCESS_OPTIONS } from "@novarium/core";
import { fetchBookFiles, type BackupBook, type BookFiles } from "@/api/backup";
import { ApiError } from "@/api/books";
import { BackupFileError, createBackup, failureReason, openBackup } from "./backup";

const enc = new TextEncoder();
const signal = new AbortController().signal;
const book = (id: string): BackupBook => ({ id, title: `书 ${id}`, size: 1, changed: true });
const files = (id: string): BookFiles => ({
  record: { book: { id, title: `书 ${id}` }, version: { id: `v-${id}` }, chapters: [] } as unknown as BookFiles["record"],
  original: enc.encode(`原稿 ${id}`.repeat(100)),
  text: enc.encode(`正文 ${id}`),
  cover: id === "a" ? new Uint8Array([1, 2, 3]) : null,
});

describe("读取一本书", () => {
  afterEach(() => vi.unstubAllGlobals());
  const record = { book: { id: "a", coverKey: null, originalSize: 3 }, version: { id: "v", textSize: 2 }, chapters: [] };
  const read = (answers: Record<string, () => Response>) => {
    vi.stubGlobal("fetch", async (path: string) => answers[path.replace("/api/admin/books/a", "")]!());
    return fetchBookFiles("a", signal);
  };
  const ok = { "": () => Response.json(record), "/original": () => new Response("abc"), "/versions/v/text": () => new Response("de") };

  it("只有服务端回答没有这本书才当作已删除", async () => {
    expect(await read(ok)).toMatchObject({ record, cover: null });
    expect(await read({ ...ok, "": () => Response.json({ error: "not_found" }, { status: 404 }) })).toBeNull();
    // 代理的 404、断在中途的回应、别的页面
    await expect(read({ ...ok, "": () => new Response("Not Found", { status: 404 }) })).rejects.toMatchObject({ code: "http_404" });
    await expect(read({ ...ok, "": () => new Response('{"book":{') })).rejects.toMatchObject({ code: "bad_response" });
    await expect(read({ ...ok, "": () => Response.json({}) })).rejects.toMatchObject({ code: "bad_response" });
  });

  it("文件大小与记录不符时报错", async () => {
    for (const path of ["/original", "/versions/v/text"]) {
      await expect(read({ ...ok, [path]: () => new Response("x") })).rejects.toMatchObject({ code: "file_damaged" });
    }
    expect(failureReason(new ApiError(500, "file_damaged"))).toContain("只备份部分书");
  });
});

describe("备份文件", () => {
  it("中途读取失败后从那本继续，得到的备份完整；期间删除的书不在其中", async () => {
    let broken = true;
    const fetchFiles = vi.fn(async (id: string) => {
      if (id === "b" && broken) throw new TypeError("Failed to fetch");
      return id === "gone" ? null : files(id);
    });
    const backup = createBackup([book("a"), book("b"), book("gone"), book("c")], fetchFiles);
    const progress: string[] = [];
    const run = () => backup.run(DEFAULT_PROCESS_OPTIONS, (p) => progress.push(`${p.done}/${p.total} ${p.title}`), signal);
    await expect(run()).rejects.toThrow("Failed to fetch");
    broken = false;
    const { file, ids } = await run();
    expect(ids).toEqual(["a", "b", "c"]);
    expect(progress).toEqual(["0/4 书 a", "1/4 书 b", "1/4 书 b", "2/4 书 gone", "3/4 书 c"]);
    expect(fetchFiles.mock.calls.filter(([id]) => id === "a")).toHaveLength(1);

    const opened = await openBackup(file);
    expect(opened.manifest.books.map((b) => b.id)).toEqual(["a", "b", "c"]);
    expect(opened.manifest.processOptions).toEqual(DEFAULT_PROCESS_OPTIONS);
    for (const id of ["a", "b", "c"]) expect(await opened.readBook(id)).toEqual(files(id));
  });

  it("取消后不产出文件", async () => {
    const controller = new AbortController();
    const backup = createBackup([book("a")], async (id) => (controller.abort(), files(id)));
    await expect(backup.run(DEFAULT_PROCESS_OPTIONS, () => {}, controller.signal)).rejects.toThrow();
  });

  it("选错、残缺或更新版本的文件说明原因；单本内容损坏只影响那一本", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { file } = await createBackup([book("a"), book("b")], async (id) => files(id)).run(DEFAULT_PROCESS_OPTIONS, () => {}, signal);
    const zipOf = async (manifest: unknown) => {
      const zip = createZipWriter();
      return new Blob([...(await zip.add("novarium.json", enc.encode(JSON.stringify(manifest)))), ...zip.finish()] as Uint8Array<ArrayBuffer>[]);
    };
    const wrong = [new Blob(["不是 zip"]), new Blob([]), file.slice(0, file.size - 100), file.slice(100), await zipOf({ format: "x" }), await zipOf({ format: "novarium-backup", version: 1, books: [{ id: "a", title: "缺文件" }] })];
    for (const blob of wrong) await expect(openBackup(blob)).rejects.toThrow("这不是归藏的备份文件");
    const newer = openBackup(await zipOf({ format: "novarium-backup", version: 2, books: [] }));
    await expect(newer).rejects.toBeInstanceOf(BackupFileError);
    await expect(newer).rejects.toThrow("更新版本");

    // 封面原样存放，改一个字节只有校验和能发现。
    const raw = new Uint8Array(await file.arrayBuffer());
    const at = raw.findIndex((_, i) => raw[i] === 1 && raw[i + 1] === 2 && raw[i + 2] === 3);
    raw[at] = 9;
    const damaged = await openBackup(new Blob([raw]));
    const error = await damaged.readBook("a").catch((e: unknown) => e);
    expect(failureReason(error)).toContain("已损坏");
    expect(await damaged.readBook("b")).toEqual(files("b"));
  });

  it("失败原因分清网络、登录与文件丢失", () => {
    expect(failureReason(new TypeError("x"))).toBe("网络连接中断");
    expect(failureReason(new ApiError(401, "unauthorized"))).toBe("登录已失效，请重新登录");
    expect(failureReason(new ApiError(500, "original_missing"))).toContain("只备份部分书");
  });
});
