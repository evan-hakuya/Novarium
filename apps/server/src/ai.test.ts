import { beforeEach, describe, expect, it } from "vitest";
import { AiError, createAiClient, createBindingAiClient, createGatewayAiClient, createRestAiClient, gatewayRetryAfter, GATEWAY_URL, type AiClient } from "./ai";
import { createTestApp, ownerCookieHeader } from "./test-app";

const okClef = { answers: { q: { choice: "yes", confidence: 0.9 } }, usage: { input_tokens: 20 } };

function restFetch(status: number, body: unknown, seen: { url?: string; init?: RequestInit } = {}): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    seen.url = url;
    seen.init = init;
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

async function kindOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AiError) return error.kind;
    throw error;
  }
  throw new Error("expected AiError");
}

describe("Workers AI 客户端", () => {
  it("没有绑定也没有账户 ID 与令牌时不创建客户端", () => {
    expect(createAiClient({})).toBeNull();
    expect(createAiClient({ accountId: "acc" })).toBeNull();
    expect(createAiClient({ accountId: "acc", token: "t" })?.mode).toBe("rest");
    expect(createAiClient({ binding: { run: async () => okClef } })?.mode).toBe("binding");
  });

  it("REST：带令牌请求模型地址，返回 result", async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const client = createRestAiClient({ accountId: "acc", token: "secret", fetch: restFetch(200, { success: true, result: okClef, errors: [] }, seen) });
    expect(await client.run("clef-2", { state: "x" })).toEqual(okClef);
    expect(seen.url).toBe("https://api.cloudflare.com/client/v4/accounts/acc/ai/run/@cf/cloudflare/clef-2");
    expect((seen.init?.headers as Record<string, string>).authorization).toBe("Bearer secret");
    expect(JSON.parse(String(seen.init?.body))).toEqual({ state: "x" });
  });

  it("REST：额度用完、容量不足、超时、其他错误分别归类", async () => {
    const fail = (status: number, code: number) =>
      createRestAiClient({ accountId: "a", token: "t", fetch: restFetch(status, { success: false, errors: [{ code, message: "m" }] }) }).run("clef-2", {});
    expect(await kindOf(fail(429, 3036))).toBe("quota");
    expect(await kindOf(fail(429, 3040))).toBe("busy");
    expect(await kindOf(fail(408, 3007))).toBe("timeout");
    expect(await kindOf(fail(403, 5035))).toBe("unavailable");
    expect(await kindOf(fail(401, 10000))).toBe("unavailable");
  });

  it("REST：请求超时与网络错误", async () => {
    const hang = (async (_url: string, init?: RequestInit) =>
      new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)))) as typeof fetch;
    expect(await kindOf(createRestAiClient({ accountId: "a", token: "t", fetch: hang, timeoutMs: 10 }).run("clef-2", {}))).toBe("timeout");
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    expect(await kindOf(createRestAiClient({ accountId: "a", token: "t", fetch: down }).run("clef-2", {}))).toBe("unavailable");
  });

  it("绑定：按错误文字中的错误码归类，并有超时", async () => {
    const throwing = (message: string) => createBindingAiClient({ run: async () => Promise.reject(new Error(message)) });
    expect(await kindOf(throwing("3036: You have used up your daily free allocation of 10,000 neurons.").run("clef-2", {}))).toBe("quota");
    // 2026-12-17 绑定实测：额度用完时返回 4006。
    expect(await kindOf(throwing("4006: you have used up your daily free allocation of 10,000 neurons").run("clef-2", {}))).toBe("quota");
    expect(await kindOf(throwing("InferenceUpstreamError: 3040: Capacity temporarily exceeded").run("clef-2", {}))).toBe("busy");
    expect(await kindOf(throwing("boom").run("clef-2", {}))).toBe("unavailable");
    const slow = createBindingAiClient({ run: () => new Promise(() => {}) }, 10);
    expect(await kindOf(slow.run("clef-2", {}))).toBe("timeout");
  });

  it("绑定：模型名带 @cf/cloudflare/ 前缀", async () => {
    let model = "";
    await createBindingAiClient({ run: async (m) => ((model = m), okClef) }).run("clairic", {});
    expect(model).toBe("@cf/cloudflare/clairic");
  });
});

describe("Vercel AI Gateway 客户端", () => {
  const gwFetch = (status: number, body: unknown, headers: Record<string, string> = {}, seen?: { url?: string; body?: unknown; auth?: string | null }) =>
    (async (url: string | URL | Request, init?: RequestInit) => {
      if (seen) Object.assign(seen, { url: String(url), body: JSON.parse(String(init?.body)), auth: new Headers(init?.headers).get("authorization") });
      return new Response(JSON.stringify(body), { status, headers });
    }) as typeof fetch;

  it("把模型写进请求体，原样返回回答", async () => {
    const seen: { url?: string; body?: unknown; auth?: string | null } = {};
    const client = createGatewayAiClient({ apiKey: "vk", fetch: gwFetch(200, okClef, {}, seen) });
    expect(await client.run("liquid/d1.3-ultra", { state: "x" })).toEqual(okClef);
    expect(seen).toEqual({ url: GATEWAY_URL, body: { model: "liquid/d1.3-ultra", state: "x" }, auth: "Bearer vk" });
  });

  it("429 归为 busy 并带等待秒数；402 归为 quota", async () => {
    const limited = createGatewayAiClient({ apiKey: "vk", fetch: gwFetch(429, { error: { message: "limit of 5 requests per minute reached. Retry after 11s." } }) });
    await expect(limited.run("m", {})).rejects.toMatchObject({ kind: "busy", retryAfterSeconds: 11 });
    const header = createGatewayAiClient({ apiKey: "vk", fetch: gwFetch(429, {}, { "retry-after": "7" }) });
    await expect(header.run("m", {})).rejects.toMatchObject({ kind: "busy", retryAfterSeconds: 7 });
    const broke = createGatewayAiClient({ apiKey: "vk", fetch: gwFetch(402, { error: { message: "insufficient funds" } }) });
    await expect(broke.run("m", {})).rejects.toMatchObject({ kind: "quota" });
    const odd = createGatewayAiClient({ apiKey: "vk", fetch: gwFetch(200, { nothing: true }) });
    await expect(odd.run("m", {})).rejects.toMatchObject({ kind: "unavailable" });
  });

  it("等待秒数：头优先，其次错误文字，都没有时 60 秒", () => {
    expect(gatewayRetryAfter("3", "Retry after 50s")).toBe(3);
    expect(gatewayRetryAfter(null, "Retry after 50s")).toBe(50);
    expect(gatewayRetryAfter(null, undefined)).toBe(60);
    expect(gatewayRetryAfter("soon", undefined)).toBe(60);
    expect(gatewayRetryAfter("Wed, 21 Oct 2026 07:28:00 GMT", "Retry after 9s")).toBe(9);
    expect(gatewayRetryAfter("86400", undefined)).toBe(120);
  });

  it("超时、408/504 归为 timeout；401/403 与网络异常归为 unavailable", async () => {
    const hang = (() => new Promise<Response>((_, reject) => setTimeout(() => reject(new DOMException("t", "TimeoutError")), 5))) as typeof fetch;
    await expect(createGatewayAiClient({ apiKey: "vk", fetch: hang }).run("m", {})).rejects.toMatchObject({ kind: "timeout" });
    for (const [status, kind] of [[408, "timeout"], [504, "timeout"], [401, "unavailable"], [403, "unavailable"]] as const) {
      await expect(createGatewayAiClient({ apiKey: "vk", fetch: gwFetch(status, {}) }).run("m", {})).rejects.toMatchObject({ kind });
    }
    const offline = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    await expect(createGatewayAiClient({ apiKey: "vk", fetch: offline }).run("m", {})).rejects.toMatchObject({ kind: "unavailable" });
  });
});

describe("AI 设置", () => {
  let cookie: string;
  const fakeAi = (run: AiClient["run"]): AiClient => ({ mode: "binding", run });

  beforeEach(async () => {
    cookie = await ownerCookieHeader();
  });

  const get = (app: ReturnType<typeof createTestApp>) =>
    app.fetchApi("/api/admin/settings/ai", { headers: { cookie } }).then((r) => r.json() as Promise<{ enabled: boolean }>);
  const put = (app: ReturnType<typeof createTestApp>, body: unknown) =>
    app.fetchApi("/api/admin/settings/ai", { method: "PUT", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
  const check = (app: ReturnType<typeof createTestApp>, body?: unknown) =>
    app.fetchApi("/api/admin/settings/ai/check", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

  it("未配置时显示未配置，不能开启，也不能测试", async () => {
    const app = createTestApp();
    expect(await get(app)).toEqual({ configured: false, mode: null, gateway: false, enabled: false, metadata: false, lines: null });
    expect((await put(app, { enabled: true })).status).toBe(503);
    expect((await check(app)).status).toBe(503);
  });

  it("已配置时默认关闭，可以开启与关闭", async () => {
    const app = createTestApp({ ai: fakeAi(async () => okClef as never) });
    const workers = { service: "workers-ai", model: "clef-2", batchSize: 64 };
    expect(await get(app)).toEqual({ configured: true, mode: "binding", gateway: false, enabled: false, metadata: true, lines: workers });
    expect((await put(app, { enabled: true })).status).toBe(200);
    expect(await get(app)).toEqual({ configured: true, mode: "binding", gateway: false, enabled: true, metadata: true, lines: workers });
    expect((await put(app, { enabled: false })).status).toBe(200);
    expect((await get(app)).enabled).toBe(false);
    expect((await put(app, { enabled: "yes" })).status).toBe(400);
  });

  it("测试连接：成功返回调用方式；额度用完返回 502 与 kind", async () => {
    const ok = createTestApp({ ai: fakeAi(async () => okClef as never) });
    expect(await (await check(ok)).json()).toEqual({ ok: true, mode: "binding" });
    const quota = createTestApp({
      ai: fakeAi(async () => {
        throw new AiError("quota", "3036: used up");
      }),
    });
    const res = await check(quota);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "ai_unavailable", kind: "quota" });
    const odd = createTestApp({ ai: fakeAi(async () => ({}) as never) });
    expect(await (await check(odd)).json()).toEqual({ error: "ai_unavailable", kind: "unavailable" });
  });

  it("配置了 Vercel 时章节复核用 Liquid，每批 128；只有 Vercel 时没有元数据识别", async () => {
    const gateway = { run: async () => okClef as never };
    const both = createTestApp({ ai: fakeAi(async () => okClef as never), gateway });
    expect(await get(both)).toMatchObject({ configured: true, metadata: true, lines: { service: "vercel", model: "liquid/d1.3-ultra", batchSize: 128 } });
    expect(await (await check(both)).json()).toEqual({ ok: true, mode: "binding" });
    const only = createTestApp({ gateway });
    expect(await get(only)).toMatchObject({ configured: true, mode: null, metadata: false, lines: { service: "vercel" } });
    expect((await put(only, { enabled: true })).status).toBe(200);
  });

  it("章节复核可以分配给任一已配置的服务商；没配置的不能选；服务商不再配置时回到默认 (#342)", async () => {
    const gateway = { run: async () => okClef as never };
    const app = createTestApp({ ai: fakeAi(async () => okClef as never), gateway });
    expect((await put(app, { enabled: true, lines: "workers-ai" })).status).toBe(200);
    expect(await get(app)).toMatchObject({ gateway: true, lines: { service: "workers-ai", model: "clef-2" } });
    expect((await put(app, { enabled: true, lines: "openai" })).status).toBe(400);
    // 同一个数据库，部署改了配置：保存的服务商不在时回到默认。
    app.deps.ai = null;
    expect(await get(app)).toMatchObject({ lines: { service: "vercel" } });
    app.deps.ai = fakeAi(async () => okClef as never);
    app.deps.gateway = null;
    expect((await put(app, { enabled: true, lines: "vercel" })).status).toBe(503);
  });

  it("只开开关、没分配时不固定服务商：部署以后加了 Vercel 就改用它 (#342)", async () => {
    const app = createTestApp({ ai: fakeAi(async () => okClef as never) });
    expect((await put(app, { enabled: true })).status).toBe(200);
    app.deps.gateway = { run: async () => okClef as never };
    expect(await get(app)).toMatchObject({ lines: { service: "vercel" } });
  });

  it("测试连接可以只测一个服务商 (#342)", async () => {
    const calls: string[] = [];
    const both = createTestApp({
      ai: fakeAi(async () => (calls.push("workers-ai"), okClef as never)),
      gateway: { run: async () => (calls.push("vercel"), okClef as never) },
    });
    expect(await (await check(both, { service: "vercel" })).json()).toEqual({ ok: true, mode: null });
    expect(calls).toEqual(["vercel"]);
    expect(await (await check(both, { service: "workers-ai" })).json()).toEqual({ ok: true, mode: "binding" });
    expect(calls).toEqual(["vercel", "workers-ai"]);
    expect((await check(both, { service: "x" })).status).toBe(400);
    expect((await check(createTestApp({ ai: fakeAi(async () => okClef as never) }), { service: "vercel" })).status).toBe(503);
  });

  it("需要所有者登录", async () => {
    const app = createTestApp({ ai: fakeAi(async () => okClef as never) });
    expect((await app.fetchApi("/api/admin/settings/ai")).status).toBe(401);
    expect((await app.fetchApi("/api/admin/settings/ai/check", { method: "POST" })).status).toBe(401);
  });
});
