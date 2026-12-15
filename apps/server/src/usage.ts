import { Hono } from "hono";
import { eq } from "drizzle-orm";
import type { AppDeps, Runtime } from "./app";
import { settings } from "./db/schema";
import { ScrapeError, type ScrapeErrorKind, type ScrapeQuota } from "./scrape";
import { getDaoSearchSource } from "./scrape-routes";
import { keyKind } from "./storage/keys";

// 设置页的「用量」：本项目占用的存储，加上 Cloudflare 账户分析（GraphQL）中的调用量。

type Env = { Variables: { deps: AppDeps } };

export type UsagePlan = "free" | "paid";
const PLAN_KEY = "usage_plan";
const GRAPHQL_URL = "https://api.cloudflare.com/client/v4/graphql";
const ANALYTICS_TIMEOUT_MS = 10_000;

/** 账户分析查询失败的类别；message 是给所有者看的中文说明。 */
export class AnalyticsError extends Error {
  constructor(
    readonly kind: "auth" | "account" | "timeout" | "unavailable",
    message: string,
  ) {
    super(message);
    this.name = "AnalyticsError";
  }
}

/** 部署相关的用量来源，由入口文件注入。 */
export interface UsageDeps {
  /** 数据库占用的字节数；取不到时为 null。 */
  databaseBytes(): Promise<number | null>;
  /** 数据目录所在磁盘的空间；只有 Docker 部署有。 */
  disk?(): Promise<{ free: number; total: number }>;
  /** 有 Account Analytics:Read 权限的令牌；没有配置时为 null。 */
  analytics: { accountId: string; token: string } | null;
}

/** 账户分析中的调用量。免费额度按账户计算，所以是整个账户的合计。 */
export interface CloudUsage {
  aiNeuronsToday: number;
  d1?: { readToday: number; readMonth: number; writeToday: number; writeMonth: number };
  workers?: { today: number; month: number };
  r2?: { classAMonth: number; classBMonth: number };
}

type Group = { sum: Record<string, number>; dimensions: Record<string, string> };

/** 查询本月（UTC）的调用量。Docker 部署只查 Workers AI。 */
export async function fetchCloudUsage(
  config: { accountId: string; token: string },
  runtime: Runtime,
  now: Date,
  fetchFn: typeof fetch = fetch,
): Promise<CloudUsage> {
  const today = now.toISOString().slice(0, 10);
  const month = `${today.slice(0, 8)}01`;
  const cloudflare = runtime === "cloudflare";
  const datasets = [
    "ai:aiInferenceAdaptiveGroups(limit:100,filter:{date_geq:$today}){sum{totalNeurons} dimensions{date}}",
    ...(cloudflare
      ? [
          "d1:d1AnalyticsAdaptiveGroups(limit:100,filter:{date_geq:$month}){sum{rowsRead rowsWritten} dimensions{date}}",
          "workers:workersInvocationsAdaptive(limit:100,filter:{date_geq:$month}){sum{requests} dimensions{date}}",
          "r2:r2OperationsAdaptiveGroups(limit:100,filter:{date_geq:$month}){sum{requests} dimensions{actionType}}",
        ]
      : []),
  ];
  const query = `query($account:String!,$today:Date!,$month:Date!){viewer{accounts(filter:{accountTag:$account}){${datasets.join(" ")}}}}`;
  let res: Response;
  try {
    res = await fetchFn(GRAPHQL_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
      body: JSON.stringify({ query, variables: { account: config.accountId, today, month } }),
      signal: AbortSignal.timeout(ANALYTICS_TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"))
      throw new AnalyticsError("timeout", "账户分析查询超时，请稍后刷新。");
    throw new AnalyticsError("unavailable", "无法连接 Cloudflare 账户分析，请稍后刷新。");
  }
  const body = (await res.json().catch(() => null)) as {
    data?: { viewer?: { accounts?: Record<string, Group[] | undefined>[] } };
    errors?: { message: string }[] | null;
  } | null;
  const upstream = body?.errors?.[0]?.message ?? `HTTP ${res.status}`;
  if (res.status === 401 || res.status === 403 || /authoriz|authenticat|permission/i.test(body?.errors?.[0]?.message ?? ""))
    throw new AnalyticsError("auth", "分析令牌无效或没有「帐户分析：读取」权限。");
  if (!res.ok || body?.errors?.length || !body?.data)
    throw new AnalyticsError("unavailable", `Cloudflare 账户分析暂时不可用（${upstream}），请稍后刷新。`);
  const account = body?.data?.viewer?.accounts?.[0];
  if (!account) throw new AnalyticsError("account", "找不到这个 Cloudflare 账户，请检查 CLOUDFLARE_ACCOUNT_ID。");

  const total = (groups: Group[] | undefined, field: string, onlyToday = false) =>
    (groups ?? []).reduce((n, g) => (onlyToday && g.dimensions.date !== today ? n : n + (g.sum[field] ?? 0)), 0);
  const usage: CloudUsage = { aiNeuronsToday: total(account.ai, "totalNeurons") };
  if (cloudflare) {
    usage.d1 = {
      readToday: total(account.d1, "rowsRead", true),
      readMonth: total(account.d1, "rowsRead"),
      writeToday: total(account.d1, "rowsWritten", true),
      writeMonth: total(account.d1, "rowsWritten"),
    };
    usage.workers = { today: total(account.workers, "requests", true), month: total(account.workers, "requests") };
    const r2 = { classAMonth: 0, classBMonth: 0 };
    for (const g of account.r2 ?? []) {
      const kind = r2Class(g.dimensions.actionType ?? "");
      if (kind) r2[kind] += g.sum.requests ?? 0;
    }
    usage.r2 = r2;
  }
  return usage;
}

/** R2 操作的计费类别：读类为 B 类，删除与中止上传免费，其余为 A 类。 */
export function r2Class(action: string): "classAMonth" | "classBMonth" | null {
  if (/^(Delete|Abort)/.test(action)) return null;
  if (/^(Get|Head)|^UsageSummary$/.test(action)) return "classBMonth";
  return "classAMonth";
}

async function getPlan(db: AppDeps["db"]): Promise<UsagePlan> {
  const row = await db.select().from(settings).where(eq(settings.key, PLAN_KEY)).get();
  return row?.value === "paid" ? "paid" : "free";
}

// 挂在 /api/admin 下，受 session 保护。令牌只在服务端使用，不返回给网页。
export function createUsageRoutes() {
  const app = new Hono<Env>();

  app.get("/usage", async (c) => {
    const { db, storage, runtime, usage, fetch: fetchFn } = c.get("deps");
    const files = { original: 0, text: 0, cover: 0, other: 0 };
    for await (const object of storage.list("books/")) files[keyKind(object.key)] += object.size;
    // 两个外部查询并行，耗时取较慢的一个。
    const analyticsTask = (async (): Promise<{ configured: boolean; data?: CloudUsage; error?: string }> => {
      if (!usage.analytics) return { configured: false };
      try {
        return { configured: true, data: await fetchCloudUsage(usage.analytics, runtime, new Date(), fetchFn) };
      } catch (error) {
        console.error(JSON.stringify({ message: "usage analytics failed", error: String(error) }));
        const message = error instanceof AnalyticsError ? error.message : "账户分析查询失败，请稍后刷新。";
        return { configured: true, error: message };
      }
    })();
    // 刮削源的当天点数；DaoSearch 的 /limits/me 不消耗点数。没有密钥时为 null。
    const scrapeTask = (async (): Promise<{ quota: ScrapeQuota } | { error: ScrapeErrorKind } | null> => {
      const source = await getDaoSearchSource(c.get("deps"));
      if (!source) return null;
      try {
        return { quota: await source.check() };
      } catch (error) {
        if (!(error instanceof ScrapeError)) throw error;
        console.warn(JSON.stringify({ message: "usage scrape quota failed", kind: error.kind }));
        return { error: error.kind };
      }
    })();
    const [analytics, scrape] = await Promise.all([analyticsTask, scrapeTask]);
    return c.json({
      runtime,
      plan: await getPlan(db),
      storage: { database: await usage.databaseBytes(), ...files, disk: (await usage.disk?.()) ?? null },
      analytics,
      scrape,
    });
  });

  app.put("/settings/usage-plan", async (c) => {
    const body = await c.req.json().catch(() => null);
    const plan = body?.plan;
    if (plan !== "free" && plan !== "paid") return c.json({ error: "invalid_plan" }, 400);
    const now = new Date();
    await c
      .get("deps")
      .db.insert(settings)
      .values({ key: PLAN_KEY, value: plan, updatedAt: now })
      .onConflictDoUpdate({ target: settings.key, set: { value: plan, updatedAt: now } });
    return c.json({ plan });
  });

  return app;
}
