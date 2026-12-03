import { request } from "./books";

export type UsagePlan = "free" | "paid";

/** 设置页「用量」。storage 只算本项目；analytics 是整个 Cloudflare 账户的调用量。 */
export interface Usage {
  runtime: "cloudflare" | "node";
  plan: UsagePlan;
  storage: {
    database: number | null;
    original: number;
    text: number;
    cover: number;
    other: number;
    disk: { free: number; total: number } | null;
  };
  analytics: {
    configured: boolean;
    error?: string;
    data?: {
      aiNeuronsToday: number;
      d1?: { readToday: number; readMonth: number; writeToday: number; writeMonth: number };
      workers?: { today: number; month: number };
      r2?: { classAMonth: number; classBMonth: number };
    };
  };
}

export const usageQueryKey = ["settings", "usage"] as const;

export const fetchUsage = () => request<Usage>("/api/admin/usage");

export const saveUsagePlan = (plan: UsagePlan) =>
  request<{ plan: UsagePlan }>("/api/admin/settings/usage-plan", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ plan }),
  }).then((r) => r.plan);

/** 额度整理自的官方文档与日期。界面上注明以官方文档为准。 */
export const LIMITS_AS_OF = "2026 年 11 月";
export const PRICING_URL = "https://developers.cloudflare.com/workers/platform/pricing/";

/** 官方「API 令牌模板链接」：创建账户令牌，预填名称与「帐户分析：读取」权限。 */
export const ANALYTICS_TOKEN_URL =
  "https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=" +
  encodeURIComponent(JSON.stringify([{ key: "account_analytics", type: "read" }])) +
  "&name=" +
  encodeURIComponent("Novarium Usage");

/** 本 Worker 的设置页。只有 workers.dev 地址能看出 Worker 名，其他地址打开 Workers 概览。 */
export function workerSettingsUrl(hostname: string): string {
  // shortcut: 预览地址（<版本>-<worker>.<子域>.workers.dev）会解析出错误的名字，如果要支持，改由服务端返回 Worker 名。
  const match = /^([a-z0-9-]+)\.[a-z0-9-]+\.workers\.dev$/i.exec(hostname);
  return match
    ? `https://dash.cloudflare.com/?to=/:account/workers/services/view/${match[1]}/production/settings`
    : "https://dash.cloudflare.com/?to=/:account/workers-and-pages";
}

const GB = 1024 ** 3;
const MB = 1024 ** 2;

export interface Meter {
  label: string;
  used: number;
  /** 额度；null 表示没有额度（只显示占用）。 */
  limit: number | null;
  unit: "bytes" | "count";
  /** 统计周期与超出后的结果。 */
  note: string;
}

/** 按层级把用量排成「已用 / 额度」。额度抄自官方文档，可能过时。 */
export function usageMeters(usage: Usage, plan: UsagePlan): Meter[] {
  const free = plan === "free";
  const over = free ? "超出后当天无法使用" : "超出部分按量计费";
  const { storage, analytics } = usage;
  const files = storage.original + storage.text + storage.cover + storage.other;
  const meters: Meter[] = [];
  if (usage.runtime === "cloudflare") {
    if (storage.database !== null)
      meters.push(
        free
          ? { label: "D1 数据库", used: storage.database, limit: 500 * MB, unit: "bytes", note: "单个数据库上限，超出后无法写入" }
          : { label: "D1 数据库", used: storage.database, limit: 10 * GB, unit: "bytes", note: "单个数据库上限，不能扩容，超出后无法写入" },
      );
    meters.push({ label: "R2 书库文件", used: files, limit: 10 * GB, unit: "bytes", note: "每月免费 10 GB，超出部分按量计费" });
  } else {
    if (storage.database !== null) meters.push({ label: "数据库文件", used: storage.database, limit: null, unit: "bytes", note: "含 WAL" });
    meters.push({ label: "书库文件", used: files, limit: null, unit: "bytes", note: "DATA_DIR 中的原稿、正文与封面" });
    if (storage.disk)
      meters.push({ label: "磁盘", used: storage.disk.total - storage.disk.free, limit: storage.disk.total, unit: "bytes", note: "数据目录所在磁盘" });
  }
  const data = analytics.data;
  if (!data) return meters;
  meters.push({ label: "Workers AI", used: Math.round(data.aiNeuronsToday), limit: 10_000, unit: "count", note: `今天的 Neurons，UTC 0 点重置；${over}` });
  if (data.d1)
    meters.push(
      free
        ? { label: "D1 读取行数", used: data.d1.readToday, limit: 5_000_000, unit: "count", note: `今天，UTC 0 点重置；${over}` }
        : { label: "D1 读取行数", used: data.d1.readMonth, limit: 25_000_000_000, unit: "count", note: `本月；${over}` },
      free
        ? { label: "D1 写入行数", used: data.d1.writeToday, limit: 100_000, unit: "count", note: `今天，UTC 0 点重置；${over}` }
        : { label: "D1 写入行数", used: data.d1.writeMonth, limit: 50_000_000, unit: "count", note: `本月；${over}` },
    );
  if (data.workers)
    meters.push(
      free
        ? { label: "Workers 请求", used: data.workers.today, limit: 100_000, unit: "count", note: `今天，UTC 0 点重置；${over}` }
        : { label: "Workers 请求", used: data.workers.month, limit: 10_000_000, unit: "count", note: `本月；${over}` },
    );
  if (data.r2)
    meters.push(
      { label: "R2 A 类操作", used: data.r2.classAMonth, limit: 1_000_000, unit: "count", note: "本月写入、列表；超出部分按量计费" },
      { label: "R2 B 类操作", used: data.r2.classBMonth, limit: 10_000_000, unit: "count", note: "本月读取；超出部分按量计费" },
    );
  return meters;
}
