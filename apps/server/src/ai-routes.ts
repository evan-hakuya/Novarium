import { Hono, type Context } from "hono";
import { eq } from "drizzle-orm";
import { AI_LINE_BATCH_SIZE } from "@novarium/core/validate";
import { AiError, GATEWAY_BATCH_SIZE, GATEWAY_LINE_MODEL, type AiMode } from "./ai";
import type { AppDeps } from "./app";
import { settings } from "./db/schema";

type Env = { Variables: { deps: AppDeps } };

/** AI 总开关在 settings 表中的键。默认关闭（ADR 0007）。 */
const AI_ENABLED_KEY = "ai_enabled";

/** 章节复核用的服务：配置了 Vercel AI Gateway 时用它，否则用 Workers AI（#338）。 */
export interface LineService {
  service: "workers-ai" | "vercel";
  model: string;
  batchSize: number;
}

export function lineService(deps: AppDeps): LineService | null {
  if (deps.gateway) return { service: "vercel", model: GATEWAY_LINE_MODEL, batchSize: GATEWAY_BATCH_SIZE };
  if (deps.ai) return { service: "workers-ai", model: "clef-2", batchSize: AI_LINE_BATCH_SIZE };
  return null;
}

export interface AiStatus {
  /** 部署是否配置了 AI（Workers AI 或 Vercel AI Gateway）。 */
  configured: boolean;
  /** Workers AI 的调用方式；没有配置 Workers AI 时为 null。 */
  mode: AiMode | null;
  /** 所有者是否开启了 AI。未配置时总是 false。 */
  enabled: boolean;
  /** 元数据识别只用 Workers AI。 */
  metadata: boolean;
  lines: LineService | null;
}

export async function getAiStatus(deps: AppDeps): Promise<AiStatus> {
  const lines = lineService(deps);
  const base = { mode: deps.ai?.mode ?? null, metadata: !!deps.ai, lines };
  if (!lines) return { configured: false, enabled: false, ...base };
  const row = await deps.db.select().from(settings).where(eq(settings.key, AI_ENABLED_KEY)).get();
  return { configured: true, enabled: row?.value === true, ...base };
}

/**
 * 供 AI 功能的路由使用：这项功能没有可用的服务时返回 503 ai_not_configured，未开启返回 409 ai_disabled，
 * 可用时返回 null。
 */
export async function requireAi(c: Context<Env>, feature: "metadata" | "lines"): Promise<Response | null> {
  const status = await getAiStatus(c.get("deps"));
  if (!(feature === "metadata" ? status.metadata : status.lines)) return c.json({ error: "ai_not_configured" }, 503);
  if (!status.enabled) return c.json({ error: "ai_disabled" }, 409);
  return null;
}

/** 把 AiError 转成统一的响应：502 ai_unavailable，带 kind。前端据此提示「AI 不可用，已只用规则识别」。 */
export function aiErrorResponse(c: Context<Env>, error: unknown) {
  if (!(error instanceof AiError)) throw error;
  // 只记录类型与 Cloudflare 或 Vercel 返回的文字，不记录令牌与原稿内容。
  console.warn(JSON.stringify({ message: "ai request failed", kind: error.kind, detail: error.message.slice(0, 200) }));
  const wait = error.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: error.retryAfterSeconds };
  return c.json({ error: "ai_unavailable", kind: error.kind, ...wait }, 502);
}

// AI 设置。挂在 /api/admin 下，受 session 保护。
export function createAiRoutes() {
  const app = new Hono<Env>();

  app.get("/settings/ai", async (c) => c.json(await getAiStatus(c.get("deps"))));

  app.put("/settings/ai", async (c) => {
    const deps = c.get("deps");
    const body = await c.req.json().catch(() => null);
    if (typeof body?.enabled !== "boolean") return c.json({ error: "invalid_body" }, 400);
    if (!lineService(deps)) return c.json({ error: "ai_not_configured" }, 503);
    const now = new Date();
    await deps.db
      .insert(settings)
      .values({ key: AI_ENABLED_KEY, value: body.enabled, updatedAt: now })
      .onConflictDoUpdate({ target: settings.key, set: { value: body.enabled, updatedAt: now } });
    return c.json(await getAiStatus(deps));
  });

  // 测试连接：用一道与原稿无关的小题调用每个配置了的服务，开关关闭时也可以测试。
  app.post("/settings/ai/check", async (c) => {
    const { ai, gateway } = c.get("deps");
    if (!ai && !gateway) return c.json({ error: "ai_not_configured" }, 503);
    const input = {
      state: "第一章 开端",
      questions: {
        q: { type: "choice", instructions: "这一行是不是小说的章节标题？", criteria: { yes: "是章节标题", no: "不是章节标题" } },
      },
    };
    type Answer = { answers?: Record<string, { choice?: string }> };
    try {
      const results = [ai && (await ai.run<Answer>("clef-2", input)), gateway && (await gateway.run<Answer>(GATEWAY_LINE_MODEL, input))];
      if (results.some((r) => r && !r.answers?.q?.choice)) throw new AiError("unavailable", "unexpected decision response");
      return c.json({ ok: true, mode: ai?.mode ?? null });
    } catch (error) {
      return aiErrorResponse(c, error);
    }
  });

  return app;
}
