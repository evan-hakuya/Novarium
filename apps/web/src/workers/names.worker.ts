/// <reference lib="webworker" />
import { findAliasPairs, type AliasPair } from "@/lib/alias-pairs";
import { findMoreNames } from "@/lib/more-names";
import { findPartialNames, type PartialName } from "@/lib/partial-names";
import { countJoined, countNames, countNear, countRanks, findNameCandidates, type NameCandidate } from "@/lib/names";

// 在 Web Worker 里扫整本正文：几百万字要一两秒，不能卡住页面。每次请求用一个新的 Worker（见 lib/people.ts）。
export interface NamesRequest {
  text: ArrayBuffer;
  chapters: { byteOffset: number; byteLength: number }[];
  /** 找候选词，最多这么多个。 */
  limit?: number;
  /** 找全书统计漏掉的词，最多 limit 个：people 是已经认出的名字，asked 是判断过的词。 */
  more?: { people: string[]; asked: string[]; limit: number };
  /** 统计每个人（一组名字）在每章出现几次。 */
  people?: string[][];
  /** 找这些名字连写的全名，以及姓加排行的叫法。 */
  joined?: string[];
  /** 数这些人各在几段、两两同在几段；others 是其余的名字。 */
  near?: { people: string[][]; others: string[] };
  /** 挑出可能是同一个人的配对，最多 limit 对；和不完整的叫法，最多 partials 个。 */
  aliases?: { people: string[][]; limit: number; partials: number };
}

export interface NamesResponse {
  candidates: NameCandidate[];
  more: NameCandidate[];
  counts: number[][];
  joined: Record<string, number[]>;
  ranks: Record<string, number[]>;
  near: Record<string, number[]>;
  aliases: AliasPair[];
  partials: PartialName[];
}

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = ({ data }: MessageEvent<NamesRequest>) => {
  const decoder = new TextDecoder();
  const chapters = data.chapters.map((c) => decoder.decode(new Uint8Array(data.text, c.byteOffset, c.byteLength)));
  const response: NamesResponse = {
    candidates: data.limit ? findNameCandidates(chapters.join("\n"), data.limit) : [],
    more: data.more ? findMoreNames(chapters.join("\n"), data.more.people, data.more.asked, data.more.limit) : [],
    counts: data.people ? countNames(chapters, data.people) : [],
    joined: data.joined ? countJoined(chapters, data.joined) : {},
    ranks: data.joined ? countRanks(chapters) : {},
    near: data.near ? countNear(chapters, data.near.people, data.near.others) : {},
    aliases: data.aliases ? findAliasPairs(chapters, data.aliases.people, data.aliases.limit) : [],
    partials: data.aliases ? findPartialNames(chapters, data.aliases.people, data.aliases.partials) : [],
  };
  scope.postMessage(response);
};
