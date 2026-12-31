import { describe, expect, it } from "vitest";
import { batchClashes, batchStatus, MAX_BATCH_FILES, splitBatchFiles } from "./batch-import";

describe("批量导入", () => {
  it("只收 TXT 与 EPUB、单个不超过 100 MB、最多 50 本，其余列出原因", () => {
    const txt = (name: string, size = 10) => ({ name, size });
    const files = [txt("甲.txt"), txt("乙.TXT"), txt("丙.epub"), txt("封面.jpg"), txt("大.txt", 101 * 1024 * 1024)];
    const { accepted, rejected } = splitBatchFiles(files);
    expect(accepted.map((f) => f.name)).toEqual(["甲.txt", "乙.TXT", "丙.epub"]);
    expect(rejected.map((r) => r.name)).toEqual(["封面.jpg", "大.txt"]);
    expect(rejected[0]!.reason).toBe("不是 TXT 或 EPUB 文件");

    const many = Array.from({ length: MAX_BATCH_FILES + 2 }, (_, i) => txt(`${i}.txt`));
    const split = splitBatchFiles(many);
    expect(split.accepted).toHaveLength(MAX_BATCH_FILES);
    expect(split.rejected).toEqual([
      { name: "50.txt", reason: "超过一次 50 本的上限" },
      { name: "51.txt", reason: "超过一次 50 本的上限" },
    ]);
  });

  it("整理完的书：先看异常，再看书名，再看重名", () => {
    const done = { phase: "done" as const, title: "书", duplicates: [], importAnyway: false, summary: { chapters: 3, volumes: 0, pending: 0, bytes: 9 } };
    const dup = [{ id: "x", title: "书", author: "", originalName: "书.txt", chapterCount: 3, createdAt: "", updatedAt: "" }];
    expect(batchStatus(done)).toBe("可导入");
    expect(batchStatus({ ...done, summary: { ...done.summary, pending: 1 }, title: "" })).toBe("需检查");
    expect(batchStatus({ ...done, title: " " })).toBe("缺书名");
    expect(batchStatus({ ...done, duplicates: dup })).toBe("重名");
    expect(batchStatus({ ...done, duplicates: dup, importAnyway: true })).toBe("可导入");
    expect(batchStatus({ ...done, phase: "waiting" })).toBe("等待");
    expect(batchStatus({ ...done, phase: "failed" })).toBe("失败");
    expect(batchStatus(done, true)).toBe("重名");
    expect(batchStatus({ ...done, importAnyway: true }, true)).toBe("可导入");
  });

  it("本批里书名相同的，只有第一本不算重名，不看作者", () => {
    const book = (key: number, title: string, author = "") => ({ key, title, author });
    expect(batchClashes([book(0, "甲"), book(1, " 甲 "), book(2, "甲", "某人"), book(3, ""), book(4, "")])).toEqual(new Set([1, 2]));
  });
});
