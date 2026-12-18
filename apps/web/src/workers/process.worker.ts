/// <reference lib="webworker" />
import {
  createProcessor,
  findCandidateLines,
  type CandidateLine,
  type ChapterDraft,
  type ProcessOptions,
  type VersionDraft,
} from "@novarium/core";

// 在 Web Worker 中整理原稿，避免大文件阻塞页面。Worker 记住最近一份原稿，同一份原稿再次整理时不用重新发送和清洗（#235）。
// 页面一次只发一个请求（见 createProcessWorker），回复按顺序对应。
export interface ProcessRequest {
  /** 换了原稿时才发送；没有时用上一份原稿。 */
  bytes?: ArrayBuffer;
  options: ProcessOptions;
}

export type ProcessResponse =
  | { ok: true; text: ArrayBuffer; chapters: ChapterDraft[]; candidates: CandidateLine[]; orphans: VersionDraft["orphans"]; epub: VersionDraft["epub"] }
  | { ok: false; error: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
let processor: ReturnType<typeof createProcessor> | undefined;

scope.onmessage = async (event: MessageEvent<ProcessRequest>) => {
  const { bytes, options } = event.data;
  if (bytes) processor = createProcessor(new Uint8Array(bytes));
  try {
    if (!processor) throw new Error("no manuscript");
    const draft = await processor(options);
    // AI 复核的候选行也在 Worker 中找出，避免在页面上再扫一遍正文。按 EPUB 目录分章时没有候选行（ADR 0010）。
    const candidates = draft.epub?.byToc ? [] : findCandidateLines(draft.text, options, draft.chapters);
    const text = new TextEncoder().encode(draft.text).buffer as ArrayBuffer;
    const response: ProcessResponse = { ok: true, text, chapters: draft.chapters, candidates, orphans: draft.orphans, epub: draft.epub };
    scope.postMessage(response, [text]);
  } catch (error) {
    const response: ProcessResponse = { ok: false, error: error instanceof Error ? error.message : String(error) };
    scope.postMessage(response);
  }
};
