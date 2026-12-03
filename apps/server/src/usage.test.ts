import { describe, expect, it } from "vitest";
import { coverKey, originalKey, versionTextKey } from "./storage/keys";
import { createTestApp, ownerCookieHeader } from "./test-app";
import { AnalyticsError, fetchCloudUsage, r2Class } from "./usage";

const ID = "00000000-0000-4000-8000-000000000001";
const config = { accountId: "acc", token: "secret-token" };

function graphql(accounts: unknown, capture?: (init: RequestInit) => void): typeof fetch {
  return async (_url, init) => {
    capture?.(init!);
    return Response.json({ data: { viewer: { accounts: [accounts] } }, errors: null });
  };
}

describe("用量", () => {
  it("按原稿、正文、封面统计本项目的存储；默认免费版；没有令牌时不查账户分析", async () => {
    const app = createTestApp();
    const { storage } = app.deps;
    await storage.put(originalKey(ID), new Uint8Array(10));
    await storage.put(`books/${ID}/originals/up`, new Uint8Array(5));
    await storage.put(versionTextKey(ID, ID), new Uint8Array(7));
    await storage.put(coverKey(ID, "c"), new Uint8Array(3));
    const res = await app.fetchApi("/api/admin/usage", { headers: { cookie: await ownerCookieHeader() } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      runtime: "node",
      plan: "free",
      storage: { database: 4096, original: 15, text: 7, cover: 3, other: 0, disk: null },
      analytics: { configured: false },
      scrape: null,
    });
  });

  it("填写了刮削密钥时带上 DaoSearch 当天点数；查询失败只返回错误类型", async () => {
    const responses = [
      Response.json({ data: { used: 12, limit: 1000, remaining: 988, resets_at: "2026-12-04T00:00:00Z" } }),
      Response.json({ error: { code: "invalid_key" } }, { status: 401 }),
    ];
    const app = createTestApp({ fetch: (async () => responses.shift()!) as typeof fetch });
    const cookie = await ownerCookieHeader();
    await app.fetchApi("/api/admin/settings/scrape", {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ key: "ds_test_key_abcdef" }),
    });
    const get = async () =>
      ((await (await app.fetchApi("/api/admin/usage", { headers: { cookie } })).json()) as { scrape: unknown }).scrape;
    expect(await get()).toEqual({ quota: { remaining: 988, limit: 1000, resetsAt: "2026-12-04T00:00:00Z" } });
    expect(await get()).toEqual({ error: "invalid_key" });
  });

  it("保存层级，只接受 free 与 paid", async () => {
    const app = createTestApp();
    const cookie = await ownerCookieHeader();
    const put = (plan: unknown) =>
      app.fetchApi("/api/admin/settings/usage-plan", {
        method: "PUT",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ plan }),
      });
    expect((await put("enterprise")).status).toBe(400);
    expect((await put("paid")).status).toBe(200);
    const res = await app.fetchApi("/api/admin/usage", { headers: { cookie } });
    expect(((await res.json()) as { plan: string }).plan).toBe("paid");
  });

  it("Docker 部署只查 AI；令牌只放在请求头，不返回给网页", async () => {
    let init: RequestInit | undefined;
    const app = createTestApp({
      analytics: config,
      fetch: graphql({ ai: [{ sum: { totalNeurons: 12.5 }, dimensions: { date: "x" } }] }, (i) => (init = i)),
    });
    const res = await app.fetchApi("/api/admin/usage", { headers: { cookie: await ownerCookieHeader() } });
    const text = await res.text();
    expect(JSON.parse(text).analytics).toEqual({ configured: true, data: { aiNeuronsToday: 12.5 } });
    expect(text).not.toContain("secret-token");
    expect(new Headers(init!.headers).get("authorization")).toBe("Bearer secret-token");
    expect(String(init!.body)).not.toContain("d1Analytics");
  });

  it("账户分析出错时仍返回存储用量，并带上错误", async () => {
    const app = createTestApp({
      analytics: config,
      fetch: async () => Response.json({ data: null, errors: [{ message: "not authorized" }] }),
    });
    const res = await app.fetchApi("/api/admin/usage", { headers: { cookie: await ownerCookieHeader() } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { analytics: unknown }).analytics).toEqual({
      configured: true,
      error: "分析令牌无效或没有「帐户分析：读取」权限。",
    });
  });

  it.each([
    ["HTTP 403", async () => new Response("forbidden", { status: 403 }), "auth"],
    ["HTTP 500 且不是 JSON", async () => new Response("<html>", { status: 500 }), "unavailable"],
    ["找不到账户", async () => Response.json({ data: { viewer: { accounts: [] } }, errors: null }), "account"],
    ["网络错误", async () => Promise.reject(new TypeError("fetch failed")), "unavailable"],
    ["超时", async () => Promise.reject(new DOMException("timed out", "TimeoutError")), "timeout"],
  ] as [string, typeof fetch, string][])("账户分析失败归类：%s", async (_name, fetchFn, kind) => {
    const error = await fetchCloudUsage(config, "node", new Date(), fetchFn).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AnalyticsError);
    expect((error as AnalyticsError).kind).toBe(kind);
  });

  it("Cloudflare 部署汇总当天与本月的 D1、Workers 与 R2 调用", async () => {
    const usage = await fetchCloudUsage(
      config,
      "cloudflare",
      new Date("2026-12-03T10:00:00Z"),
      graphql({
        ai: [{ sum: { totalNeurons: 1 }, dimensions: { date: "2026-12-03" } }],
        d1: [
          { sum: { rowsRead: 100, rowsWritten: 10 }, dimensions: { date: "2026-12-03" } },
          { sum: { rowsRead: 50, rowsWritten: 5 }, dimensions: { date: "2026-12-01" } },
        ],
        workers: [
          { sum: { requests: 7 }, dimensions: { date: "2026-12-03" } },
          { sum: { requests: 3 }, dimensions: { date: "2026-12-02" } },
        ],
        r2: [
          { sum: { requests: 4 }, dimensions: { actionType: "PutObject" } },
          { sum: { requests: 9 }, dimensions: { actionType: "GetObject" } },
          { sum: { requests: 2 }, dimensions: { actionType: "HeadObject" } },
          { sum: { requests: 6 }, dimensions: { actionType: "DeleteObject" } },
        ],
      }),
    );
    expect(usage).toEqual({
      aiNeuronsToday: 1,
      d1: { readToday: 100, readMonth: 150, writeToday: 10, writeMonth: 15 },
      workers: { today: 7, month: 10 },
      r2: { classAMonth: 4, classBMonth: 11 },
    });
  });

  it("R2 操作的计费类别", () => {
    expect(r2Class("ListObjects")).toBe("classAMonth");
    expect(r2Class("GetObject")).toBe("classBMonth");
    expect(r2Class("UsageSummary")).toBe("classBMonth");
    expect(r2Class("AbortMultipartUpload")).toBeNull();
  });
});
