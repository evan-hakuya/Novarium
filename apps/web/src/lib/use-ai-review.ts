import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AI_LINE_PROMPT_VERSION, AI_LINES_PER_RUN, AI_QUOTA_PERCENT_PER_LINE, type ProcessOptions } from "@novarium/core";
import { describeAiFailure, reviewLines, useAiLines, type LineQuestion } from "@/api/ai";
import { ApiError } from "@/api/books";
import { cacheScope, deleteCachedResults, deleteExpiredResults, hashBytes, loadCachedResults, saveCachedResults } from "@/lib/ai-cache";
import { aiFixCount, autoApply, reviewAiLines, undoAllAiFixes, unjudgedCandidates, type AiResult, type ReviewScope } from "@/lib/ai-review";
import type { Preview } from "@/lib/use-process-preview";

/** 题目只写每行前 50 字，多发一些留给服务端截断。 */
const clip = (s: string) => [...s].slice(0, 100).join("");

/** Workers AI 偶尔返回 internal error 或容量不足：每批最多再试两次。额度用完与未开启不重试。 */
const RETRY_DELAYS_MS = [1000, 3000];
/** 服务要求等待（Vercel 限流）时，每批最多等这么多次。 */
const RATE_LIMIT_WAITS = 3;
/** Vercel 上判断 1 行的花费（美元）：实测每行约 170 个输入 token，Liquid 每百万 0.042 美元（docs/agents/workers-ai.md）。 */
const GATEWAY_USD_PER_LINE = 170 * 0.042e-6;
/** Vercel 免费档每月的额度（美元）。 */
const GATEWAY_FREE_USD = 5;

/** 可以取消的等待：取消时立即结束。 */
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });

async function reviewWithRetry(questions: LineQuestion[], signal: AbortSignal, onWait: (seconds: number | null) => void) {
  for (let attempt = 0, waits = 0; ; ) {
    try {
      return await reviewLines(questions, signal);
    } catch (e) {
      const retryable = e instanceof ApiError && e.code === "ai_unavailable" && e.kind !== "quota";
      const wait = retryable ? e.retryAfterSeconds : undefined;
      if (wait !== undefined && waits < RATE_LIMIT_WAITS && !signal.aborted) {
        waits++;
        onWait(wait);
        // 多批同时被限流时错开最多 2 秒重发，免得一起再撞上限流。
        await sleep(wait * 1000 + Math.random() * 2000, signal);
        onWait(null);
        continue;
      }
      const delay = RETRY_DELAYS_MS[attempt++];
      if (!retryable || delay === undefined || signal.aborted) throw e;
      await sleep(delay, signal);
    }
  }
}

export interface AiReviewProgress {
  done: number;
  total: number;
  /** 正在按服务的要求等待的秒数（限流）；没有等待时为 null。 */
  waitSeconds: number | null;
}

/**
 * 整理预览中的 AI 复核章节（ADR 0007）：只在所有者确认后调用，每批的行数由服务决定（Workers AI 64、Vercel 128），可取消；
 * 结果缓存在浏览器，置信度不低于 0.8 的不一致判断直接采用为行级修正。
 */
export function useAiReview({
  bytes,
  preview,
  processing,
  onChangeOptions,
}: {
  bytes: ArrayBuffer | null;
  preview: Preview | null;
  processing: boolean;
  onChangeOptions: (next: ProcessOptions) => void;
}) {
  const lines = useAiLines();
  // 浏览器缓存按模型区分：换模型后旧结果不再使用。
  const model = lines?.model ?? null;
  const [hash, setHash] = useState<string | null>(null);
  const [results, setResults] = useState<Map<string, AiResult>>(new Map());
  const [progress, setProgress] = useState<AiReviewProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const latest = useRef(preview);
  latest.current = preview;
  const currentHash = useRef(hash);
  currentHash.current = hash;
  const currentModel = useRef(model);
  currentModel.current = model;

  // 换原稿时计算哈希并读出缓存的结果；每次打开整理页清理一次过期缓存。
  useEffect(() => {
    void deleteExpiredResults().catch(() => {});
  }, []);
  useEffect(() => {
    let stale = false;
    setHash(null);
    setResults(new Map());
    setError(null);
    if (!bytes || !model) return;
    void (async () => {
      const h = await hashBytes(bytes);
      if (stale) return;
      setHash(h);
      const cached = await loadCachedResults(cacheScope(h, model, AI_LINE_PROMPT_VERSION)).catch(() => new Map<string, AiResult>());
      if (!stale) setResults(cached);
    })();
    return () => {
      stale = true;
      abort.current?.abort();
    };
  }, [bytes, model]);

  // 新到的结果中，置信度高的不一致判断直接采用。整理进行中时等待最新预览。
  useEffect(() => {
    if (!preview || processing || results.size === 0) return;
    const next = autoApply(preview.version.candidates, preview.options, results);
    if (next) onChangeOptions(next);
  }, [preview, processing, results, onChangeOptions]);

  const items = useMemo(
    () => (preview ? reviewAiLines(preview.version.candidates, preview.version.chapters, preview.options, results) : []),
    [preview, results],
  );
  const unjudged = useMemo(
    () => (preview ? unjudgedCandidates(preview.version.candidates, preview.options, results) : []),
    [preview, results],
  );
  const unjudgedSuspicious = useMemo(() => unjudged.filter((c) => c.suspicious), [unjudged]);

  const selectBatch = useCallback(
    (scope: ReviewScope) => {
      const pool = scope === "suspicious" ? unjudgedSuspicious : unjudged;
      return { pool, batch: pool.slice(0, AI_LINES_PER_RUN) };
    },
    [unjudged, unjudgedSuspicious],
  );

  const confirmText = useCallback(
    (scope: ReviewScope): string | null => {
      const { pool, batch } = selectBatch(scope);
      if (batch.length === 0) return null;
      const what = scope === "suspicious" ? "可疑行" : "候选行";
      const more = pool.length > batch.length ? `（共 ${pool.length} 行未判断，单次最多 ${AI_LINES_PER_RUN} 行，其余可以再次复核）` : "";
      if (lines?.service === "vercel") {
        const usd = batch.length * GATEWAY_USD_PER_LINE;
        const percent = Math.max(0.01, (usd / GATEWAY_FREE_USD) * 100).toFixed(2);
        return `AI 复核 ${batch.length} 个${what}${more}，预计花费约 $${usd.toFixed(4)}，占每月 $${GATEWAY_FREE_USD} 免费额度约 ${percent}%。这些行及其上下文会发送到 Vercel AI Gateway（${lines.model}）处理。`;
      }
      const percent = Math.max(0.1, batch.length * AI_QUOTA_PERCENT_PER_LINE).toFixed(1);
      return `AI 复核 ${batch.length} 个${what}${more}，预计占用每日免费额度约 ${percent}%。这些行及其上下文会发送到 Cloudflare 处理。`;
    },
    [selectBatch, lines],
  );

  const start = useCallback(async (scope: ReviewScope) => {
    if (!preview || !hash || progress || !lines) return;
    const { batch } = selectBatch(scope);
    if (batch.length === 0) return;

    const controller = new AbortController();
    abort.current = controller;
    setError(null);
    setProgress({ done: 0, total: batch.length, waitSeconds: null });
    const cacheKey = cacheScope(hash, lines.model, AI_LINE_PROMPT_VERSION);
    const chunks: (typeof batch)[] = [];
    for (let i = 0; i < batch.length; i += lines.batchSize) chunks.push(batch.slice(i, i + lines.batchSize));
    let done = 0;
    // 正在等待限流的批次与各自的秒数：显示最长的，全部等完才清空。
    const waiting = new Map<number, number>();
    const runChunk = async (chunk: typeof batch, index: number) => {
      // 取消后不再发送没开始的批次。
      if (controller.signal.aborted) return;
      const got = await reviewWithRetry(
        chunk.map((c) => ({ id: c.id, prev: clip(c.prev), line: clip(c.text), next: clip(c.next), gap: c.gap })),
        controller.signal,
        (seconds) => {
          if (seconds === null) waiting.delete(index);
          else waiting.set(index, seconds);
          const waitSeconds = waiting.size ? Math.max(...waiting.values()) : null;
          setProgress((p) => p && { ...p, waitSeconds });
        },
      );
      const fresh = new Map(Object.entries(got));
      await saveCachedResults(cacheKey, hash, fresh).catch(() => {});
      // 换了原稿或模型时，旧结果只留在缓存里。
      if (currentHash.current !== hash || currentModel.current !== lines.model) return;
      setResults((prev) => new Map([...prev, ...fresh]));
      done += chunk.length;
      setProgress((p) => p && { ...p, done });
    };
    try {
      if (lines.service === "vercel") {
        // Vercel 免费档每分钟 5 次请求：640 行的 5 批同时发出；一批失败时其他批的结果照常保留。
        const failed = (await Promise.allSettled(chunks.map(runChunk))).find((r) => r.status === "rejected");
        if (failed) throw failed.reason;
      } else {
        for (const [i, chunk] of chunks.entries()) await runChunk(chunk, i);
      }
    } catch (e) {
      // 取消时正在进行的一批被中止，不算失败。
      if (!controller.signal.aborted) setError(describeAiFailure(e));
    } finally {
      abort.current = null;
      setProgress(null);
    }
  }, [preview, hash, progress, selectBatch, lines]);

  const cancel = useCallback(() => abort.current?.abort(), []);

  const undoAll = useCallback(() => {
    const current = latest.current;
    if (current) onChangeOptions(undoAllAiFixes(current.options));
  }, [onChangeOptions]);

  /** 整理完成后删除这份原稿的缓存。 */
  const clearCache = useCallback(async () => {
    if (hash) await deleteCachedResults(hash).catch(() => {});
  }, [hash]);

  return {
    available: !!lines,
    items,
    pendingCount: items.filter((i) => i.status === "pending").length,
    fixedCount: preview ? aiFixCount(preview.options) : 0,
    unjudgedCount: unjudged.length,
    unjudgedSuspiciousCount: unjudgedSuspicious.length,
    ready: !!hash,
    progress,
    error,
    confirmText,
    start,
    cancel,
    undoAll,
    clearCache,
  };
}

export type AiReview = ReturnType<typeof useAiReview>;
