import type { CandidateLine, ChapterDraft, ProcessOptions, VersionDraft } from "@novarium/core";
import type { ProcessRequest, ProcessResponse } from "@/workers/process.worker";

export interface ProcessedVersion {
  /** 整理后正文的 UTF-8 字节，即版本文件内容。 */
  text: Uint8Array;
  chapters: ChapterDraft[];
  /** AI 复核的候选行。 */
  candidates: CandidateLine[];
  /** 失效的手动修改（ADR 0008）。 */
  orphans: VersionDraft["orphans"];
}

/** Worker 脚本加载不到：多半是页面打开后部署了新版本，旧脚本已被替换。 */
export const WORKER_STALE = "网页已更新到新版本，请刷新页面后再试。";

/**
 * 常驻的整理 Worker：同一份原稿（同一个 ArrayBuffer）只发送一次，Worker 复用解码与清洗结果（#235）。
 * Worker 出错（如脚本加载不到）时，等待中的整理全部失败，下次整理换一个新 Worker。用完调用 terminate。
 */
export function createProcessWorker() {
  let worker: Worker | null = null;
  let sent: ArrayBuffer | null = null;
  let nextId = 0;
  const pending = new Map<number, { resolve: (v: ProcessedVersion) => void; reject: (e: Error) => void }>();

  function terminate(error = new Error("worker terminated")) {
    worker?.terminate();
    worker = null;
    sent = null;
    for (const p of pending.values()) p.reject(error);
    pending.clear();
  }

  function start(): Worker {
    const w = new Worker(new URL("../workers/process.worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (event: MessageEvent<ProcessResponse>) => {
      const data = event.data;
      const p = pending.get(data.id);
      if (!p) return;
      pending.delete(data.id);
      if (data.ok) p.resolve({ text: new Uint8Array(data.text), chapters: data.chapters, candidates: data.candidates, orphans: data.orphans });
      else p.reject(new Error(data.error));
    };
    // 脚本加载失败的事件没有 message；Worker 内的整理错误走 onmessage。
    w.onerror = (event) => terminate(new Error(event.message || WORKER_STALE));
    return w;
  }

  function process(bytes: ArrayBuffer, options: ProcessOptions): Promise<ProcessedVersion> {
    worker ??= start();
    const id = ++nextId;
    const request: ProcessRequest = { id, options };
    // Worker 会接管传入的缓冲区，所以发送一份副本，调用方的原稿保持可用。
    if (sent !== bytes) request.bytes = bytes.slice(0);
    sent = bytes;
    const result = new Promise<ProcessedVersion>((resolve, reject) => pending.set(id, { resolve, reject }));
    worker.postMessage(request, request.bytes ? [request.bytes] : []);
    return result;
  }

  return { process, terminate: () => terminate() };
}

/** 在一个新的 Web Worker 中整理一份原稿，完成后结束它。 */
export function processInWorker(bytes: ArrayBuffer, options: ProcessOptions): Promise<ProcessedVersion> {
  const w = createProcessWorker();
  return w.process(bytes, options).finally(w.terminate);
}

const decoder = new TextDecoder();

/** 按章节的字节范围从版本正文中读出章节正文。 */
export function chapterText(text: Uint8Array, chapter: ChapterDraft): string {
  return decoder.decode(text.subarray(chapter.byteOffset, chapter.byteOffset + chapter.byteLength));
}

/** 卷名，按出现顺序；相邻章节同名的算一卷，与章节列表的分组一致。 */
export function volumeNames(chapters: readonly { volume?: string | null }[]): string[] {
  return chapters.flatMap((c, i) => (c.volume && c.volume !== chapters[i - 1]?.volume ? [c.volume] : []));
}

/**
 * 重新整理时新旧版本的卷数文字。任一版本有卷就两边都显示（分卷规则可能只改卷、不改章节数）；
 * 卷数相同但卷名不同时 renamed 为 true。
 */
export function volumeChange(before: readonly string[], after: readonly string[]) {
  const show = before.length + after.length > 0;
  return {
    before: show ? ` · ${before.length} 卷` : "",
    after: show ? ` · ${after.length} 卷` : "",
    renamed: before.length === after.length && before.join("\n") !== after.join("\n"),
  };
}
