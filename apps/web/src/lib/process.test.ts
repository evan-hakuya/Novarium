import { afterEach, describe, expect, it, vi } from "vitest";
import { createProcessWorker, locateChapter, SUPERSEDED, volumeChange, volumeNames, WORKER_STALE } from "./process";

describe("locateChapter", () => {
  const list = (...titles: string[]) => titles.map((title) => ({ title }));
  it("finds the saved chapter by title when reprocessing shifts the order", () => {
    const saved = list("前言", "一", "二", "三");
    expect(locateChapter(saved, list("前言", "公告", "一", "二", "三"), 2)).toBe(3);
    expect(locateChapter(saved, saved, 0)).toBe(0);
  });
  it("takes the nearest of equal titles, and does not guess when there is none", () => {
    expect(locateChapter(list("一", "二", "一"), list("一", "二", "公告", "一"), 2)).toBe(3);
    expect(locateChapter(list("一", "二"), list("一", "贰"), 1)).toBeUndefined();
    expect(locateChapter(list("一"), list("一"), 9)).toBeUndefined();
  });
});

describe("volumeNames", () => {
  it("counts runs of adjacent chapters, skipping chapters without a volume", () => {
    const v = (...names: (string | null)[]) => names.map((volume) => ({ volume }));
    expect(volumeNames(v(null, "风起", "风起", "云涌", null, "风起"))).toEqual(["风起", "云涌", "风起"]);
    expect(volumeNames(v(null, null))).toEqual([]);
  });
});

describe("volumeChange", () => {
  it("shows both counts when either side has volumes and flags renamed volumes", () => {
    expect(volumeChange([], ["风起", "云涌"])).toEqual({ before: " · 0 卷", after: " · 2 卷", renamed: false });
    expect(volumeChange(["风起"], ["风起"])).toEqual({ before: " · 1 卷", after: " · 1 卷", renamed: false });
    expect(volumeChange(["风起"], ["云涌"])).toMatchObject({ renamed: true });
    expect(volumeChange([], [])).toEqual({ before: "", after: "", renamed: false });
  });
});

describe("createProcessWorker", () => {
  /** 假 Worker：记下收到的请求，由测试决定何时回复。 */
  class FakeWorker {
    static all: FakeWorker[] = [];
    requests: { bytes?: ArrayBuffer; options: unknown }[] = [];
    terminated = false;
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: ((e: { message: string }) => void) | null = null;
    constructor() {
      FakeWorker.all.push(this);
    }
    postMessage(request: { bytes?: ArrayBuffer; options: unknown }) {
      this.requests.push(request);
    }
    terminate() {
      this.terminated = true;
    }
    reply() {
      this.onmessage!({ data: { ok: true, text: new ArrayBuffer(0), chapters: [], candidates: [], orphans: { textEdits: [], lineOverrides: [] }, epub: null } });
    }
  }
  vi.stubGlobal("Worker", FakeWorker);
  afterEach(() => {
    FakeWorker.all = [];
  });
  const opts = (n: number) => ({ n }) as never;

  it("sends the manuscript once, runs one job at a time and keeps only the latest queued one", async () => {
    const pw = createProcessWorker();
    const bytes = new ArrayBuffer(4);
    const first = pw.process(bytes, opts(1));
    const second = pw.process(bytes, opts(2));
    const third = pw.process(bytes, opts(3));
    const w = FakeWorker.all[0]!;
    expect(w.requests.map((r) => r.options)).toEqual([opts(1)]);
    expect(w.requests[0]!.bytes).not.toBe(bytes);
    await expect(second).rejects.toThrow(SUPERSEDED);
    w.reply();
    await first;
    expect(w.requests.map((r) => [r.options, !!r.bytes])).toEqual([
      [opts(1), true],
      [opts(3), false],
    ]);
    w.reply();
    await third;
    expect(FakeWorker.all).toHaveLength(1);
  });

  it("fails pending jobs on a worker error and starts a fresh worker that gets the manuscript again", async () => {
    const pw = createProcessWorker();
    const bytes = new ArrayBuffer(4);
    const running = pw.process(bytes, opts(1));
    FakeWorker.all[0]!.onerror!({ message: "" });
    await expect(running).rejects.toThrow(WORKER_STALE);
    expect(FakeWorker.all[0]!.terminated).toBe(true);
    void pw.process(bytes, opts(2));
    expect(FakeWorker.all[1]!.requests[0]!.bytes).toBeDefined();
  });
});
