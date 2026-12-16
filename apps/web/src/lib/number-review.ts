import {
  findNumberAnomalies,
  isFixable,
  needsNoAction,
  parseFixKey,
  renumberTitle,
  type NumberAnomaly,
  type NumberedChapter,
  type ProcessOptions,
} from "@novarium/core";
import type { AiReviewItem } from "@/lib/ai-review";

/** 一条章节序号异常的处理状态。 */
export type ReviewStatus = "pending" | "noAction" | "ignored" | "fixed";

export type NumberReviewItem =
  | { key: string; status: "pending" | "noAction" | "ignored"; anomaly: NumberAnomaly }
  /**
   * 已修复的乱序或序号笔误；修复后它不再是异常。title 是修复前的标题，number 是修复后的序号，
   * order 是这一章在修复后的阅读顺序，找不到时为 null。
   */
  | { key: string; status: "fixed"; kind: "outOfOrder" | "numberTypo"; number: number; title: string; order: number | null };

/** 异常面板中的一条：章节序号异常或 AI 复核结果。 */
export type ReviewItem = NumberReviewItem | AiReviewItem;

export const isAiItem = (item: ReviewItem): item is AiReviewItem => "ai" in item;

/** 把当前预览的异常与整理选项中的修复、忽略记录合在一起，得到每条异常的处理状态。 */
export function reviewNumbers(
  chapters: readonly NumberedChapter[],
  options: Pick<ProcessOptions, "numberIgnores" | "numberFixes">,
): NumberReviewItem[] {
  const anomalies = findNumberAnomalies(chapters);
  const ignored = new Set(options.numberIgnores);
  const items: NumberReviewItem[] = anomalies.map((anomaly) => ({
    key: anomaly.key,
    anomaly,
    status: needsNoAction(anomaly) ? "noAction" : ignored.has(anomaly.key) ? "ignored" : "pending",
  }));
  const current = new Set(anomalies.map((a) => a.key));
  for (const key of options.numberFixes) {
    const parsed = parseFixKey(key);
    if (!parsed || current.has(key)) continue;
    // 序号笔误的 key 记的是改正后的序号，修复后标题也已改写为这个序号。
    const title = parsed.kind === "numberTypo" ? renumberTitle(parsed.title, parsed.number) : parsed.title;
    const chapter = chapters.find((c) => c.number === parsed.number && c.title === title);
    if (chapter) items.push({ key, status: "fixed", kind: parsed.kind, number: parsed.number, title: parsed.title, order: chapter.order });
  }
  return items;
}

/** 只提示、不挡住导入的异常：缺号、重复编号与序号笔误多来自原稿本身。 */
export const isAdvisory = (item: ReviewItem) =>
  !isAiItem(item) &&
  item.status !== "fixed" &&
  (item.anomaly.kind === "missing" || item.anomaly.kind === "duplicate" || item.anomaly.kind === "numberTypo");

/** 挡住导入与保存的条数：待处理的乱序与 AI 复核结果。 */
export const countPending = (items: readonly ReviewItem[]) =>
  items.filter((i) => i.status === "pending" && !isAdvisory(i)).length;

/** 对照前后文（#325）：异常涉及的章节。缺号没有章节，只标出缺口所在的接缝。 */
export function seamMarks(a: NumberAnomaly): { orders: number[]; gapAfter: number | null } {
  if (a.kind === "duplicate") return { orders: a.orders, gapAfter: null };
  if (a.kind === "missing") return { orders: [], gapAfter: a.after };
  return { orders: [a.order], gapAfter: null };
}

/**
 * 对照前后文要列出的章节：异常涉及的章节（缺号是缺口两侧）各带前后一章，相连的合成一段，按阅读顺序。
 * 重复编号的几章离得远时分成几段，不把中间的章节都列出来。
 */
export function seamRuns(a: NumberAnomaly, chapterCount: number): number[][] {
  const { orders, gapAfter } = seamMarks(a);
  const centers = gapAfter === null ? orders : [gapAfter, gapAfter + 1];
  const all = [...new Set(centers.flatMap((o) => [o - 1, o, o + 1]))]
    .filter((o) => o >= 0 && o < chapterCount)
    .sort((x, y) => x - y);
  const runs: number[][] = [];
  for (const o of all) {
    const last = runs.at(-1);
    if (last && last.at(-1) === o - 1) last.push(o);
    else runs.push([o]);
  }
  return runs;
}

/** 正文开头与结尾各 size 个字，空白合成一个空格；正文不比两段长时 tail 为空，head 就是全文。length 是不计空白的字数。 */
export function excerpt(text: string, size = 80): { head: string; tail: string; length: number } {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = [...flat];
  const length = [...text.replace(/\s/g, "")].length;
  if (chars.length <= size * 2) return { head: flat, tail: "", length };
  return { head: chars.slice(0, size).join("").trimEnd(), tail: chars.slice(-size).join("").trimStart(), length };
}

export type ReviewKind = NumberAnomaly["kind"] | AiReviewItem["ai"]["kind"];

/** 异常类型，按显示顺序排列。 */
export const ANOMALY_KINDS: { kind: ReviewKind; label: string }[] = [
  { kind: "outOfOrder", label: "乱序" },
  { kind: "missing", label: "缺号" },
  { kind: "duplicate", label: "重复编号" },
  { kind: "numberTypo", label: "序号笔误" },
  { kind: "sectionReset", label: "分卷边界" },
  { kind: "aiLine", label: "AI 复核" },
  { kind: "notice", label: "作者公告" },
];

/** 一条异常的类型。 */
export const itemKind = (item: ReviewItem): ReviewKind =>
  isAiItem(item) ? item.ai.kind : item.status === "fixed" ? item.kind : item.anomaly.kind;

/** 可以修复：乱序与序号笔误，以及待处理的 AI 复核结果。 */
export const canFix = (item: ReviewItem) => item.status === "pending" && (isAiItem(item) || isFixable(item.anomaly));

/** 章节列表中要标出的章节：还待处理的异常所在的章节。 */
export function pendingOrders(items: readonly ReviewItem[]): Set<number> {
  const orders = new Set<number>();
  for (const item of items) {
    if (item.status !== "pending") continue;
    if (isAiItem(item)) {
      if (item.ai.order !== null) orders.add(item.ai.order);
      continue;
    }
    const a = item.anomaly;
    if (a.kind === "missing") orders.add(a.after);
    else if (a.kind === "duplicate") a.orders.forEach((o) => orders.add(o));
    else orders.add(a.order);
  }
  return orders;
}
