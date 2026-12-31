import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { sql } from "drizzle-orm";
import { getCookie } from "hono/cookie";
import type { AiClient, GatewayClient } from "./ai";
import { createAiRoutes } from "./ai-routes";
import { createAiMetadataRoutes } from "./ai-metadata";
import { createAiLineRoutes } from "./ai-lines";
import {
  SESSION_COOKIE,
  clearSessionCookie,
  createSessionValue,
  isValidSession,
  requireOwner,
  setSessionCookie,
  verifyPassword,
} from "./auth";
import { errorMessages } from "./db/guarded-batch";
import { createBackupRoutes } from "./backup";
import { createBookRoutes, type BatchQuery } from "./books";
import type { Db } from "./db";
import { checkLoginBlock, clearLoginFailures, recordLoginFailure } from "./login-limit";
import { createTrashRoutes } from "./trash";
import { createMetadataRoutes } from "./metadata";
import { createPeopleRoutes } from "./people";
import { createReadingRoutes } from "./reading";
import { createStatsRoutes } from "./stats";
import { createGroupRoutes } from "./groups";
import { createLibraryBatchRoutes } from "./library-batch";
import { createNoteIconRoutes, NOTE_ICON_BASE } from "./notes";
import { COVER_BASE, createCoverRoutes, createImageRoutes, createSourceRoutes, IMAGE_BASE, IMPORT_BASE, SOURCE_BASE } from "./source";
import { createScrapeRoutes } from "./scrape-routes";
import { createSettingsRoutes } from "./settings";
import type { StorageProvider } from "./storage/types";
import { findTokenSession, openInEditor, tokenSessionAllows } from "./token-session";
import { createImportRoutes, createTokenRoutes, requireAccessToken } from "./tokens";
import { createUsageRoutes, type UsageDeps } from "./usage";

export type Runtime = "cloudflare" | "node";

export interface AppDeps {
  runtime: Runtime;
  db: Db;
  storage: StorageProvider;
  /** Workers AI 客户端；部署没有配置 AI 时为 null（ADR 0007）。 */
  ai: AiClient | null;
  /** Vercel AI Gateway 客户端，只用于章节复核；没有设置 AI_GATEWAY_API_KEY 时为 null（#338）。 */
  gateway?: GatewayClient | null;
  /** 调用刮削源等外部服务用的 fetch。不提供时用全局 fetch；测试注入假的响应。 */
  fetch?: typeof fetch;
  /** 设置页「用量」的数据来源。 */
  usage: UsageDeps;
  // 部署时设置的所有者密码；未设置时无法登录。
  ownerPassword: string | undefined;
  /** 原子地执行一组写入：全部成功或全部不生效。 */
  batch(queries: [BatchQuery, ...BatchQuery[]]): Promise<void>;
  /** 请求的来源 IP，用于限制登录尝试。取不到时返回 undefined。 */
  clientIp(c: Context): string | undefined;
}

type Env = { Variables: { deps: AppDeps } };

// 两个部署目标共用的 API。平台相关的依赖由入口文件注入。
export function createApi(getDeps: (c: { env: unknown }) => AppDeps) {
  const api = new Hono<Env>().basePath("/api");

  api.use(async (c, next) => {
    c.set("deps", getDeps(c));
    await next();
  });

  api.get("/health", async (c) => {
    const { runtime, db, storage } = c.get("deps");
    const checks = {
      db: await check(async () => {
        await db.run(sql`select 1`);
      }),
      storage: await check(async () => {
        await storage.exists("health-check");
      }),
    };
    const ok = checks.db === "ok" && checks.storage === "ok";
    return c.json({ ok, runtime, checks }, ok ? 200 : 503);
  });

  api.get("/auth/session", async (c) => {
    const { ownerPassword } = c.get("deps");
    const authenticated = !!ownerPassword && (await isValidSession(ownerPassword, getCookie(c, SESSION_COOKIE)));
    // 从阅读客户端打开网页换来的会话只有一部分权限；所有者会话没有 scopes。
    const scopes = authenticated ? null : (await findTokenSession(c))?.scopes;
    return c.json({ authenticated: authenticated || !!scopes, configured: !!ownerPassword, ...(scopes && { scopes }) });
  });

  api.post("/auth/login", async (c) => {
    const { ownerPassword, db, clientIp } = c.get("deps");
    if (!ownerPassword) return c.json({ error: "owner_password_not_configured" }, 503);
    const ip = clientIp(c) ?? "unknown";
    const block = await checkLoginBlock(db, ip);
    if (block) {
      console.warn(JSON.stringify({ message: "login rate limited", ip, ...block }));
      c.header("retry-after", String(block.retryAfterSeconds));
      return c.json({ error: "too_many_attempts", retryAfterSeconds: block.retryAfterSeconds }, 429);
    }
    const body = await c.req.json().catch(() => null);
    const password = typeof body?.password === "string" ? body.password : "";
    if (!(await verifyPassword(ownerPassword, password))) {
      await recordLoginFailure(db, ip);
      console.warn(JSON.stringify({ message: "login failed", ip }));
      return c.json({ error: "invalid_password" }, 401);
    }
    await clearLoginFailures(db, ip);
    setSessionCookie(c, await createSessionValue(ownerPassword));
    return c.json({ authenticated: true });
  });

  api.post("/auth/logout", (c) => {
    clearSessionCookie(c);
    return c.json({ authenticated: false });
  });

  // 所有者 API 都挂在 /api/admin 下。
  api.use("/admin/*", requireOwner<Env>((c) => c.get("deps").ownerPassword, tokenSessionAllows));
  api.route("/admin", createBookRoutes());
  api.route("/admin", createMetadataRoutes());
  api.route("/admin", createTrashRoutes());
  api.route("/admin", createReadingRoutes());
  api.route("/admin", createPeopleRoutes());
  api.route("/admin", createLibraryBatchRoutes());
  api.route("/admin", createGroupRoutes());
  api.route("/admin", createStatsRoutes());
  api.route("/admin", createTokenRoutes());
  api.route("/admin", createSettingsRoutes());
  api.route("/admin", createAiRoutes());
  api.route("/admin", createAiMetadataRoutes());
  api.route("/admin", createAiLineRoutes());
  api.route("/admin", createScrapeRoutes());
  api.route("/admin", createUsageRoutes());
  api.route("/admin", createBackupRoutes());

  // 阅读客户端用的书源 API，凭访问令牌访问。
  const sourcePath = SOURCE_BASE.slice("/api".length);
  api.get(`${sourcePath}/books/:bookId/:kind{chapters|volumes}/:order{[0-9]+}`, openInEditor);
  api.use(`${sourcePath}/*`, requireAccessToken());
  api.route(sourcePath, createSourceRoutes());
  api.route(IMPORT_BASE.slice("/api".length), createImportRoutes());
  api.route(COVER_BASE.slice("/api".length), createCoverRoutes());
  api.route(IMAGE_BASE.slice("/api".length), createImageRoutes());
  api.route(NOTE_ICON_BASE.slice("/api".length), createNoteIconRoutes());

  api.notFound((c) => c.json({ error: "not_found" }, 404));
  api.onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse();
    console.error(error);
    // 部署先发布代码、再执行迁移，中间几秒新表还不存在。批次是事务，这时什么都没有写入，请所有者稍后再试。
    if (/no such (table|column)/.test(errorMessages(error))) return c.json({ error: "upgrading" }, 503);
    return c.json({ error: "internal_error" }, 500);
  });

  return api;
}

async function check(fn: () => Promise<void>): Promise<"ok" | "error"> {
  try {
    await fn();
    return "ok";
  } catch (error) {
    console.error(JSON.stringify({ message: "health check failed", error: String(error) }));
    return "error";
  }
}
