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
  /** EPUB 原稿的目录信息（ADR 0010）；TXT 为 null。 */
  epub: VersionDraft["epub"];
}

/** Worker 脚本加载不到：多半是页面打开后部署了新版本，旧脚本已被替换。 */
export const WORKER_STALE = "网页已更新到新版本，请刷新页面后再试。";

/** 等待 Worker 回复的一次整理。 */
interface Job {
  bytes: ArrayBuffer;
  options: ProcessOptions;
  /** 把原稿转移给 Worker，不复制；调用方之后不能再用这个缓冲区。 */
  transfer: boolean;
  resolve: (v: ProcessedVersion) => void;
  reject: (e: Error) => void;
}

/** 新的整理把排队中的旧整理挤掉；调用方只采用最近一次的结果，可以忽略这个错误。 */
export const SUPERSEDED = "superseded";

/**
 * 常驻的整理 Worker：同一份原稿（同一个 ArrayBuffer）只发送一次，Worker 复用解码与清洗结果（#235）。
 * 同一时间只交给 Worker 一次整理；整理期间再来的请求只保留最新一个，免得连续改选项时排队等过时的结果。
 * Worker 出错（如脚本加载不到）时，等待中的整理全部失败，下次整理换一个新 Worker。用完调用 terminate。
 */
export function createProcessWorker() {
  let worker: Worker | null = null;
  let sent: ArrayBuffer | null = null;
  let running: Job | null = null;
  let queued: Job | null = null;

  function terminate(error = new Error("worker terminated")) {
    worker?.terminate();
    worker = null;
    sent = null;
    running?.reject(error);
    queued?.reject(error);
    running = queued = null;
  }

  function start(): Worker {
    const w = new Worker(new URL("../workers/process.worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (event: MessageEvent<ProcessResponse>) => {
      const data = event.data;
      const job = running;
      running = null;
      if (data.ok) {
        job?.resolve({ text: new Uint8Array(data.text), chapters: data.chapters, candidates: data.candidates, orphans: data.orphans, epub: data.epub });
      }
      else job?.reject(new Error(data.error));
      const next = queued;
      queued = null;
      if (next) send(next);
    };
    // 脚本加载失败的事件没有 message；Worker 内的整理错误走 onmessage。
    w.onerror = (event) => terminate(new Error(event.message || WORKER_STALE));
    return w;
  }

  function send(job: Job) {
    worker ??= start();
    const request: ProcessRequest = { options: job.options };
    // Worker 会接管传入的缓冲区；不转移时发送一份副本，调用方的原稿保持可用。
    if (sent !== job.bytes) request.bytes = job.transfer ? job.bytes : job.bytes.slice(0);
    try {
      worker.postMessage(request, request.bytes ? [request.bytes] : []);
    } catch (error) {
      job.reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    sent = job.bytes;
    running = job;
  }

  function process(bytes: ArrayBuffer, options: ProcessOptions, transfer = false): Promise<ProcessedVersion> {
    return new Promise<ProcessedVersion>((resolve, reject) => {
      const job = { bytes, options, transfer, resolve, reject };
      if (!running) return send(job);
      queued?.reject(new Error(SUPERSEDED));
      queued = job;
    });
  }

  return { process, terminate: () => terminate() };
}

/** 在一个新的 Web Worker 中整理一份原稿，完成后结束它。原稿转移给 Worker，调用方之后不能再用这个缓冲区。 */
export function processInWorker(bytes: ArrayBuffer, options: ProcessOptions): Promise<ProcessedVersion> {
  const w = createProcessWorker();
  return w.process(bytes, options, true).finally(w.terminate);
}

const decoder = new TextDecoder();

/** 按章节的字节范围从版本正文中读出章节正文。 */
export function chapterText(text: Uint8Array, chapter: ChapterDraft): string {
  return decoder.decode(text.subarray(chapter.byteOffset, chapter.byteOffset + chapter.byteLength));
}

/**
 * 已保存版本的第 order 章在重新整理后的位置：章节规则更新过时，序号可能错开，所以按章节名找，同名时取最近的。
 * 找不到时返回 undefined，不去猜（#425）。
 */
export function locateChapter(saved: readonly { title: string }[], next: readonly { title: string }[], order: number): number | undefined {
  const title = saved[order]?.title;
  let found: number | undefined;
  next.forEach((c, i) => {
    if (c.title === title && (found === undefined || Math.abs(i - order) < Math.abs(found - order))) found = i;
  });
  return found;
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
