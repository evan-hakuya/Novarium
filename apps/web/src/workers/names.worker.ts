/// <reference lib="webworker" />
import { countJoined, countNames, findNameCandidates, type NameCandidate } from "@/lib/names";

// 在 Web Worker 里扫整本正文：几百万字要一两秒，不能卡住页面。每次请求用一个新的 Worker（见 lib/people.ts）。
export interface NamesRequest {
  text: ArrayBuffer;
  chapters: { byteOffset: number; byteLength: number }[];
  /** 找候选词，最多这么多个。 */
  limit?: number;
  /** 统计每个人（一组名字）在每章出现几次。 */
  people?: string[][];
  /** 找这些名字连写的全名。 */
  joined?: string[];
}

export interface NamesResponse {
  candidates: NameCandidate[];
  counts: number[][];
  joined: Record<string, number[]>;
}

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = ({ data }: MessageEvent<NamesRequest>) => {
  const decoder = new TextDecoder();
  const chapters = data.chapters.map((c) => decoder.decode(new Uint8Array(data.text, c.byteOffset, c.byteLength)));
  const response: NamesResponse = {
    candidates: data.limit ? findNameCandidates(chapters.join("\n"), data.limit) : [],
    counts: data.people ? countNames(chapters, data.people) : [],
    joined: data.joined ? countJoined(chapters, data.joined) : {},
  };
  scope.postMessage(response);
};
