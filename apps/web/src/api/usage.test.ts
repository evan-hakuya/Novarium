import { describe, expect, it } from "vitest";
import { ANALYTICS_TOKEN_URL, usageGroups, workerSettingsUrl, type Usage } from "./usage";

const cloud: Usage = {
  runtime: "cloudflare",
  plan: "free",
  storage: { database: 1000, original: 10, text: 20, cover: 5, other: 0, disk: null },
  analytics: {
    configured: true,
    data: {
      aiNeuronsToday: 12.6,
      d1: { readToday: 1, readMonth: 2, writeToday: 3, writeMonth: 4 },
      workers: { today: 5, month: 6 },
      r2: { classAMonth: 7, classBMonth: 8 },
    },
  },
  scrape: { quota: { remaining: 900, limit: 1000, resetsAt: null } },
};

/** 每组写成「组名: { 项: [已用, 额度] }」。 */
const pick = (usage: Usage, plan: "free" | "paid") =>
  Object.fromEntries(
    usageGroups(usage, plan).map((g) => [g.title, g.error ?? Object.fromEntries(g.meters.map((m) => [m.label, [m.used, m.limit]]))]),
  );

describe("令牌引导链接", () => {
  it("令牌模板链接预填「帐户分析：读取」", () => {
    const url = new URL(ANALYTICS_TOKEN_URL);
    expect(url.searchParams.get("to")).toBe("/:account/api-tokens");
    expect(JSON.parse(url.searchParams.get("permissionGroupKeys")!)).toEqual([{ key: "account_analytics", type: "read" }]);
  });

  it("workers.dev 地址链接到本 Worker 的设置页，其他地址链接到概览", () => {
    expect(workerSettingsUrl("novarium.someone.workers.dev")).toBe(
      "https://dash.cloudflare.com/?to=/:account/workers/services/view/novarium/production/settings",
    );
    expect(workerSettingsUrl("books.example.com")).toBe("https://dash.cloudflare.com/?to=/:account/workers-and-pages");
  });
});

describe("usageGroups", () => {
  it("免费版按服务分组，D1 与 Workers 按天统计", () => {
    expect(pick(cloud, "free")).toEqual({
      "D1 数据库": { 存储: [1000, 500 * 1024 ** 2], 读取行数: [1, 5_000_000], 写入行数: [3, 100_000] },
      "R2 存储": { 书库文件: [35, 10 * 1024 ** 3], "A 类操作": [7, 1_000_000], "B 类操作": [8, 10_000_000] },
      Workers: { 请求: [5, 100_000] },
      "Workers AI": { Neurons: [13, 10_000] },
      DaoSearch: { 点数: [100, 1000] },
    });
    expect(usageGroups(cloud, "free").map((g) => g.title)).toEqual(["D1 数据库", "R2 存储", "Workers", "Workers AI", "DaoSearch"]);
  });

  it("付费版按月统计 D1 与 Workers", () => {
    const groups = pick(cloud, "paid") as Record<string, Record<string, unknown>>;
    expect(groups["D1 数据库"]).toEqual({ 存储: [1000, 10 * 1024 ** 3], 读取行数: [2, 25_000_000_000], 写入行数: [4, 50_000_000] });
    expect(groups.Workers).toEqual({ 请求: [6, 10_000_000] });
  });

  it("Docker 部署显示本地存储；没有账户分析与刮削密钥时只有这一组", () => {
    const docker: Usage = {
      runtime: "node",
      plan: "free",
      storage: { database: 100, original: 1, text: 2, cover: 3, other: 4, disk: { free: 30, total: 100 } },
      analytics: { configured: false },
      scrape: null,
    };
    expect(pick(docker, "free")).toEqual({ 本地存储: { 数据库文件: [100, null], 书库文件: [10, null], 磁盘: [70, 100] } });
  });

  it("没有账户分析时 Cloudflare 只显示存储；刮削查询失败显示原因", () => {
    const bare: Usage = { ...cloud, analytics: { configured: false }, scrape: { error: "invalid_key" } };
    expect(pick(bare, "free")).toEqual({
      "D1 数据库": { 存储: [1000, 500 * 1024 ** 2] },
      "R2 存储": { 书库文件: [35, 10 * 1024 ** 3] },
      DaoSearch: "密钥无效或已撤销，请在 DaoSearch 账号页检查",
    });
  });

  it("DaoSearch 没有返回点数时仍显示这一组", () => {
    const none: Usage = { ...cloud, scrape: { quota: { remaining: null, limit: null, resetsAt: null } } };
    expect(pick(none, "free").DaoSearch).toBe("DaoSearch 没有返回点数");
  });
});
