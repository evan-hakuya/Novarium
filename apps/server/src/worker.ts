import { drizzle } from "drizzle-orm/d1";
import { createBindingAiClient, createGatewayAiClient } from "./ai";
import { createApi, type AppDeps } from "./app";
import { cleanupScrapeCache, cleanupStaleUploads } from "./cleanup";
import * as schema from "./db/schema";
import { cleanupExpired } from "./trash";
import { createR2Storage } from "./storage/r2";

/** 可选的 secret：没有写进 wrangler.jsonc，所以生成的 Env 类型里没有。 */
type OptionalSecrets = { CLOUDFLARE_ACCOUNT_ID?: string; CLOUDFLARE_ANALYTICS_TOKEN?: string; AI_GATEWAY_API_KEY?: string };

function createDeps(env: Env & OptionalSecrets): AppDeps {
  const db = drizzle(env.DB, { schema });
  return {
    runtime: "cloudflare",
    db,
    storage: createR2Storage(env.BOOKS),
    ai: env.AI ? createBindingAiClient(env.AI) : null,
    gateway: env.AI_GATEWAY_API_KEY ? createGatewayAiClient({ apiKey: env.AI_GATEWAY_API_KEY }) : null,
    usage: {
      databaseBytes: async () => (await env.DB.prepare("select 1").run()).meta.size_after ?? null,
      analytics:
        env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_ANALYTICS_TOKEN
          ? { accountId: env.CLOUDFLARE_ACCOUNT_ID, token: env.CLOUDFLARE_ANALYTICS_TOKEN }
          : null,
    },
    ownerPassword: env.OWNER_PASSWORD || undefined,
    // D1 的 batch 在一个事务中执行。
    batch: async (queries) => {
      await db.batch(queries);
    },
    // Cloudflare 在边缘写入的真实来源 IP，客户端无法伪造。
    clientIp: (c) => c.req.header("cf-connecting-ip"),
  };
}

// Cloudflare Workers 入口。`/api/*` 由 Worker 处理，其余路径由静态资源（SPA）处理。
const api = createApi((c) => createDeps(c.env as Env));

export default {
  fetch(request, env, ctx) {
    return api.fetch(request, env, ctx);
  },
  // Cron Trigger：定时清理到期的回收站与上一版、孤立文件，以及过期的刮削缓存。
  scheduled(_controller, env, ctx) {
    const deps = createDeps(env);
    // 先清理到期的记录，它们的文件随后一起删除；失败时不影响其余清理。
    ctx.waitUntil(cleanupExpired(deps).catch((error) => console.error(JSON.stringify({ message: "expired cleanup failed", error: String(error) }))).then(() => cleanupStaleUploads(deps)));
    ctx.waitUntil(cleanupScrapeCache(deps));
  },
} satisfies ExportedHandler<Env>;
