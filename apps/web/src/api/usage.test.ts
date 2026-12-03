import { describe, expect, it } from "vitest";
import { ANALYTICS_TOKEN_URL, usageMeters, workerSettingsUrl, type Usage } from "./usage";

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
};

const pick = (usage: Usage, plan: "free" | "paid") =>
  Object.fromEntries(usageMeters(usage, plan).map((m) => [m.label, [m.used, m.limit]]));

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

describe("usageMeters", () => {
  it("免费版按天统计 D1 与 Workers", () => {
    expect(pick(cloud, "free")).toEqual({
      "D1 数据库": [1000, 500 * 1024 ** 2],
      "R2 书库文件": [35, 10 * 1024 ** 3],
      "Workers AI": [13, 10_000],
      "D1 读取行数": [1, 5_000_000],
      "D1 写入行数": [3, 100_000],
      "Workers 请求": [5, 100_000],
      "R2 A 类操作": [7, 1_000_000],
      "R2 B 类操作": [8, 10_000_000],
    });
  });

  it("付费版按月统计 D1 与 Workers", () => {
    const meters = pick(cloud, "paid");
    expect(meters["D1 数据库"]).toEqual([1000, 10 * 1024 ** 3]);
    expect(meters["D1 读取行数"]).toEqual([2, 25_000_000_000]);
    expect(meters["D1 写入行数"]).toEqual([4, 50_000_000]);
    expect(meters["Workers 请求"]).toEqual([6, 10_000_000]);
  });

  it("Docker 部署显示文件与磁盘；没有账户分析时不显示调用量", () => {
    const docker: Usage = {
      runtime: "node",
      plan: "free",
      storage: { database: 100, original: 1, text: 2, cover: 3, other: 4, disk: { free: 30, total: 100 } },
      analytics: { configured: false },
    };
    expect(pick(docker, "free")).toEqual({ 数据库文件: [100, null], 书库文件: [10, null], 磁盘: [70, 100] });
  });
});
