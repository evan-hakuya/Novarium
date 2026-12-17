import { useQuery } from "@tanstack/react-query";
import type { LineKind } from "@novarium/core";
import { ApiError, request } from "./books";

/** AI 复核的状态（ADR 0007）。configured：部署配置了 AI；enabled：所有者开启了 AI。 */
export interface AiStatus {
  configured: boolean;
  /** Workers AI 的调用方式；没有配置 Workers AI 时为 null。 */
  mode: "binding" | "rest" | null;
  /** 是否配置了 Vercel AI Gateway。 */
  gateway: boolean;
  enabled: boolean;
  /** 元数据识别只用 Workers AI。 */
  metadata: boolean;
  /** 章节复核实际用的服务：所有者分配的；没分配时配置了 Vercel AI Gateway 就用它（#338、#342）。 */
  lines: { service: AiProvider; model: string; batchSize: number } | null;
}

export const aiStatusQueryKey = ["settings", "ai"] as const;

export const fetchAiStatus = () => request<AiStatus>("/api/admin/settings/ai");

export type AiProvider = "workers-ai" | "vercel";

/** 保存 AI 开关；lines 是章节复核分配给的服务商，不写时不改。 */
export const saveAiSettings = (body: { enabled: boolean; lines?: AiProvider }) =>
  request<AiStatus>("/api/admin/settings/ai", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** 测试一个服务商的连接。 */
export const checkAi = (service: AiProvider) =>
  request<{ ok: true; mode: AiStatus["mode"] }>("/api/admin/settings/ai/check", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ service }),
  });

/** AI 识别元数据的结果。null 表示 AI 没有给出建议。 */
export interface MetadataSuggestion {
  title: string | null;
  author: string | null;
  intro: string | null;
}

export const suggestMetadata = (fileName: string, head: string) =>
  request<{ suggestion: MetadataSuggestion }>("/api/admin/ai/metadata", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ fileName, head }),
  }).then((r) => r.suggestion);

/** AI 复核章节的一题。 */
export interface LineQuestion {
  id: string;
  prev: string;
  line: string;
  next: string;
  gap: boolean;
}

export const reviewLines = (questions: LineQuestion[], signal?: AbortSignal) =>
  request<{ results: Record<string, { kind: LineKind; confidence: number }> }>("/api/admin/ai/lines", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ questions }),
    signal,
  }).then((r) => r.results);

/** 整理页用：AI 已开启时，返回章节复核用的服务；没有时返回 null。 */
export function useAiLines(): AiStatus["lines"] {
  const status = useQuery({ queryKey: aiStatusQueryKey, queryFn: fetchAiStatus, staleTime: 60_000 });
  return status.data?.enabled ? status.data.lines : null;
}

/** 整理页用：AI 已开启且配置了 Workers AI 时才显示「AI 识别元数据」。 */
export function useAiMetadataAvailable(): boolean {
  const status = useQuery({ queryKey: aiStatusQueryKey, queryFn: fetchAiStatus, staleTime: 60_000 });
  return !!status.data?.enabled && status.data.metadata;
}

/** AI 调用失败时的提示。整理不受影响，只用规则继续。 */
export const AI_FALLBACK_TEXT = "AI 不可用，已只用规则识别";

const kindText: Record<string, string> = {
  quota: "今日免费额度已用完",
  busy: "AI 服务繁忙或限流",
  timeout: "请求超时",
  unavailable: "调用失败",
};

/** AI 请求失败的原因，例如「今日免费额度已用完」。 */
export function aiFailureReason(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "ai_unavailable") return kindText[error.kind ?? ""] ?? kindText.unavailable;
    if (error.code === "ai_disabled") return "AI 已在设置中关闭";
    if (error.code === "ai_not_configured") return "部署没有配置 AI";
  }
  return kindText.unavailable;
}

/** 整理页的提示文字，例如「AI 不可用，已只用规则识别（今日免费额度已用完）」。 */
export const describeAiFailure = (error: unknown) => `${AI_FALLBACK_TEXT}（${aiFailureReason(error)}）`;
