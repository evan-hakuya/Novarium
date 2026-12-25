import { Hono, type Context, type MiddlewareHandler } from "hono";
import { desc, eq, sql } from "drizzle-orm";
import type { AppDeps } from "./app";
import { errorMessages } from "./db/guarded-batch";
import { accessTokens, readingSpots, TOKEN_SCOPES, type TokenScope } from "./db/schema";
import { qysgHtml } from "./qysg";
import { beforeMigration } from "./reading";
import { createEditKey } from "./token-session";
import { buildBookSource, IMPORT_BASE } from "./source";

type Env = { Variables: { deps: AppDeps } };
/** 书源 API 的请求带着访问令牌的权限。 */
export type SourceEnv = { Variables: { deps: AppDeps; scopes: TokenScope[]; tokenId: string } };

// 访问令牌的明文形如 `nvr_<43 位 base64url>`。
const TOKEN_PREFIX = "nvr_";
/** 最近使用时间的写入间隔，避免每次读章节都写库。 */
const LAST_USED_RESOLUTION_MS = 60 * 60 * 1000;

export function generateToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const b64 = btoa(String.fromCharCode(...bytes));
  return TOKEN_PREFIX + b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** 客户端访问本服务用的地址。反向代理后面时按 X-Forwarded-* 还原。 */
export function publicOrigin(c: Context): string {
  const url = new URL(c.req.url);
  const proto = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim();
  const host = c.req.header("x-forwarded-host")?.split(",")[0]?.trim();
  return `${proto || url.protocol.replace(":", "")}://${host || url.host}`;
}

const DEFAULT_SCOPES: TokenScope[] = ["progress"];

/** 按固定顺序去重；含未知权限时返回 null。 */
function parseScopes(value: unknown): TokenScope[] | null {
  if (!Array.isArray(value) || value.some((s) => !TOKEN_SCOPES.includes(s))) return null;
  return TOKEN_SCOPES.filter((s) => value.includes(s));
}

/** 一个访问令牌的书源：书源 JSON 与网络导入地址。 */
async function bookSourceFor(c: Context<Env>, token: string, { name, scopes }: { name: string; scopes: TokenScope[] }) {
  const origin = publicOrigin(c);
  return {
    bookSource: buildBookSource({ origin, token, name, editable: scopes.includes("edit") }),
    importUrl: `${origin}${IMPORT_BASE}/${token}`,
  };
}

/** 按明文查找访问令牌；不存在或已撤销时返回 null。 */
export async function findActiveToken(db: AppDeps["db"], token: string | undefined) {
  if (!token || !token.startsWith(TOKEN_PREFIX)) return null;
  const fields = { id: accessTokens.id, name: accessTokens.name, lastUsedAt: accessTokens.lastUsedAt, revokedAt: accessTokens.revokedAt };
  const byHash = eq(accessTokens.tokenHash, await hashToken(token));
  try {
    // 带上表名：D1 把不存在的 "scopes" 当成字符串，不报缺列。
    const scopes = sql<TokenScope[]>`access_tokens.scopes`.mapWith(accessTokens.scopes);
    const row = await db.select({ ...fields, scopes }).from(accessTokens).where(byHash).get();
    return row && !row.revokedAt ? row : null;
  } catch (error) {
    // 部署先发代码、后跑迁移：scopes 列还不存在时按默认权限处理，阅读客户端不中断。
    if (!/no such column/.test(errorMessages(error))) throw error;
    const row = await db.select(fields).from(accessTokens).where(byHash).get();
    return row && !row.revokedAt ? { ...row, scopes: DEFAULT_SCOPES } : null;
  }
}

// 所有者管理访问令牌。挂在 /api/admin 下，受 session 保护。
export function createTokenRoutes() {
  const app = new Hono<Env>();

  app.get("/tokens", async (c) => {
    const { db } = c.get("deps");
    const rows = await db
      .select({
        id: accessTokens.id,
        name: accessTokens.name,
        scopes: accessTokens.scopes,
        createdAt: accessTokens.createdAt,
        lastUsedAt: accessTokens.lastUsedAt,
        revokedAt: accessTokens.revokedAt,
        viewable: sql<number>`${accessTokens.token} is not null`,
      })
      .from(accessTokens)
      // 同一毫秒创建的令牌按插入顺序排列。
      .orderBy(desc(accessTokens.createdAt), desc(sql`rowid`));
    return c.json({ tokens: rows.map((row) => ({ ...row, viewable: !!row.viewable })) });
  });

  app.post("/tokens", async (c) => {
    const { db } = c.get("deps");
    const body = await c.req.json().catch(() => null);
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 50) return c.json({ error: "invalid_name" }, 400);
    // 不写 scopes 时是默认权限（记录阅读进度）。
    const scopes = body.scopes === undefined ? DEFAULT_SCOPES : parseScopes(body.scopes);
    if (!scopes) return c.json({ error: "invalid_scopes" }, 400);
    const token = generateToken();
    const row = {
      id: crypto.randomUUID(),
      name,
      scopes,
      token,
      tokenHash: await hashToken(token),
      createdAt: new Date(),
    };
    await db.insert(accessTokens).values(row);
    return c.json(
      {
        token: { id: row.id, name, scopes, createdAt: row.createdAt, lastUsedAt: null, revokedAt: null, viewable: true },
        ...(await bookSourceFor(c, token, row)),
      },
      201,
    );
  });

  app.get("/tokens/:id/book-source", async (c) => {
    const { db } = c.get("deps");
    const row = await db.select().from(accessTokens).where(eq(accessTokens.id, c.req.param("id"))).get();
    if (!row) return c.json({ error: "not_found" }, 404);
    if (row.revokedAt) return c.json({ error: "token_revoked" }, 409);
    if (!row.token) return c.json({ error: "token_not_viewable" }, 409);
    return c.json(await bookSourceFor(c, row.token, row));
  });

  // 权限在每次请求时读取，改完立即生效；只有阅读里的自定义按钮写在书源里，要重新导入才会出现或消失。
  app.put("/tokens/:id/scopes", async (c) => {
    const { db } = c.get("deps");
    const scopes = parseScopes((await c.req.json().catch(() => null))?.scopes);
    if (!scopes) return c.json({ error: "invalid_scopes" }, 400);
    const updated = await db
      .update(accessTokens)
      .set({ scopes })
      .where(eq(accessTokens.id, c.req.param("id")))
      .returning({ id: accessTokens.id });
    if (updated.length === 0) return c.json({ error: "not_found" }, 404);
    return c.json({ scopes });
  });

  app.post("/tokens/:id/revoke", async (c) => {
    const { db } = c.get("deps");
    const id = c.req.param("id");
    const row = await db
      .select({ revokedAt: accessTokens.revokedAt })
      .from(accessTokens)
      .where(eq(accessTokens.id, id))
      .get();
    if (!row) return c.json({ error: "not_found" }, 404);
    if (!row.revokedAt) await db.update(accessTokens).set({ revokedAt: new Date() }).where(eq(accessTokens.id, id));
    return c.json({ revoked: true });
  });

  // 删除记录。未撤销的令牌删除后同样立即失效。
  app.delete("/tokens/:id", async (c) => {
    const { db } = c.get("deps");
    const deleted = await db
      .delete(accessTokens)
      .where(eq(accessTokens.id, c.req.param("id")))
      .returning({ id: accessTokens.id });
    if (deleted.length === 0) return c.json({ error: "not_found" }, 404);
    await db.delete(readingSpots).where(eq(readingSpots.tokenId, deleted[0]!.id)).catch(beforeMigration);
    return c.json({ deleted: true });
  });

  return app;
}

/**
 * 网络导入：阅读客户端从这个地址下载书源。访问令牌在路径中，因为导入请求无法自带请求头。
 * 只有导入用到这个地址；读书的请求仍然只在请求头中带访问令牌。
 */
export function createImportRoutes() {
  const app = new Hono<Env>();
  app.get("/:token/:file?", async (c) => {
    const token = c.req.param("token");
    const file = c.req.param("file");
    if (file && file !== "qysg.json" && file !== "qysg.html") return c.json({ error: "not_found" }, 404);
    const row = await findActiveToken(c.get("deps").db, token);
    if (!row) return c.json({ error: "not_found" }, 404);
    c.header("cache-control", "no-store");
    if (file) {
      const origin = new URL(publicOrigin(c)).origin;
      c.header("referrer-policy", "no-referrer");
      if (file === "qysg.html") return c.html(qysgHtml(origin, token, await createEditKey(row.id, await hashToken(token))));
      return c.json([{
        bookSourceUrl: `${origin}/qysg`,
        bookSourceName: `Novarium 归藏（${row.name}）`,
        bookSourceGroup: "Novarium",
        author: "Novarium",
        enabled: true,
        enabledExplore: true,
        help: false,
        login: true,
        eventListener: true,
        html: `${origin}${IMPORT_BASE}/${token}/qysg.html`,
      }]);
    }
    return c.json([(await bookSourceFor(c, token, row)).bookSource]);
  });
  return app;
}

// 书源 API 的鉴权：请求头 `Authorization: Bearer <访问令牌>`。
export function requireAccessToken(): MiddlewareHandler<SourceEnv> {
  return async (c, next) => {
    const match = /^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "");
    const { db } = c.get("deps");
    const row = await findActiveToken(db, match?.[1]);
    if (!row) return c.json({ error: "unauthorized" }, 401);
    const now = Date.now();
    if (!row.lastUsedAt || now - row.lastUsedAt.getTime() > LAST_USED_RESOLUTION_MS) {
      await db.update(accessTokens).set({ lastUsedAt: new Date(now) }).where(eq(accessTokens.id, row.id));
    }
    c.set("scopes", row.scopes);
    c.set("tokenId", row.id);
    await next();
  };
}
