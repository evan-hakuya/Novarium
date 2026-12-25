import type { Context, Next } from "hono";
import { getCookie } from "hono/cookie";
import { and, eq } from "drizzle-orm";
import type { AppDeps } from "./app";
import { createTokenSessionValue, equalBytes, readTokenSession, setSessionCookie, TOKEN_SESSION_COOKIE } from "./auth";
import { accessTokens, readingSpots, type TokenScope } from "./db/schema";
import { findActiveToken, hashToken } from "./tokens";

// 从阅读客户端打开本章网页时，用访问令牌换一个受限会话，直接进入编辑页（ADR 0016）。

declare module "hono" {
  interface ContextVariableMap {
    /** 请求来自受限会话：路由据此不给出或不接受只属于所有者的内容。 */
    restricted?: boolean;
  }
}

type Env = { Variables: { deps: AppDeps } };

/**
 * 写进轻悦时光章节地址的凭证：它打开网页时不带请求头。由访问令牌的哈希派生，不能反推令牌，但能换来受限会话，要和令牌一样保密。
 * 没有编辑权限的令牌也写：以后勾上权限，不用再更新目录。
 */
export const createEditKey = async (tokenId: string, tokenHash: string) => `${tokenId}.${await hashToken(`edit-key:${tokenHash}`)}`;

const findToken = async (db: AppDeps["db"], id: string) => {
  const row = await db.select().from(accessTokens).where(eq(accessTokens.id, id)).get();
  return row && !row.revokedAt ? row : null;
};

async function findByEditKey(db: AppDeps["db"], key: string | undefined) {
  const row = key && (await findToken(db, key.split(".")[0]!));
  if (!row) return null;
  const encoder = new TextEncoder();
  return equalBytes(encoder.encode(await createEditKey(row.id, row.tokenHash)), encoder.encode(key)) ? row : null;
}

/**
 * 章节或卷地址当作网页打开时，跳到这一章的编辑页。阅读客户端取正文时不带 Accept，网页打开时带 text/html。
 * 放在访问令牌检查之前：没有凭证的浏览器也跳过去，由编辑页要求登录；跳转本身不透露书的内容。
 */
export async function openInEditor(c: Context<Env>, next: Next) {
  if (!c.req.header("accept")?.includes("text/html")) return next();
  const { db, ownerPassword } = c.get("deps");
  const bearer = /^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1];
  const byHeader = await findActiveToken(db, bearer);
  const token = byHeader ?? (await findByEditKey(db, c.req.query("k")));
  const session = ownerPassword && token && canEdit(token.scopes);
  if (session) {
    setSessionCookie(c, await createTokenSessionValue(ownerPassword, token.id), TOKEN_SESSION_COOKIE);
  }
  c.header("cache-control", "no-store");
  c.header("referrer-policy", "no-referrer");
  const book = `/books/${encodeURIComponent(c.req.param("bookId")!)}`;
  // 只能改书籍信息的令牌进不了编辑页，去书详情页。
  if (session && !token.scopes.includes("edit")) return c.redirect(book);
  // at 是正在读的位置，由编辑页解释（#436）：阅读写在地址里；轻悦时光（用 k 打开）的地址是固定的，用它翻页时报的。
  const at = c.req.query("at") ?? (session && !byHeader ? await savedSpot(db, token.id, c.req.param("bookId")!) : undefined);
  // 卷条目的 order 就是这一卷第一章的 order。
  return c.redirect(`${book}/reprocess?edit=true&chapter=${Number(c.req.param("order"))}${at ? `&at=${encodeURIComponent(at)}` : ""}`);
}

/** 查不到（包括表还没迁移时）就从本章开头打开。 */
const savedSpot = async (db: AppDeps["db"], tokenId: string, bookId: string) => {
  try {
    return (await db.select().from(readingSpots).where(and(eq(readingSpots.tokenId, tokenId), eq(readingSpots.bookId, bookId))).get())?.at;
  } catch {
    return undefined;
  }
};

const canEdit = (scopes: TokenScope[]) => scopes.includes("edit") || scopes.includes("metadata");

/** 当前请求的受限会话；没有编辑类权限的令牌不算。 */
export async function findTokenSession(c: Context<Env>): Promise<{ scopes: TokenScope[] } | null> {
  const { db, ownerPassword } = c.get("deps");
  const id = ownerPassword && (await readTokenSession(ownerPassword, getCookie(c, TOKEN_SESSION_COOKIE)));
  const row = id && (await findToken(db, id));
  return row && canEdit(row.scopes) ? { scopes: row.scopes } : null;
}

// 回退不开放：先回退再保存会丢掉所有者新换的原稿。
// 受限会话能用的所有者 API；没列出的一律拒绝。scope 为 null 时有任何一项编辑权限就行。
const ALLOWED: [method: string, path: RegExp, scope: TokenScope | null][] = [
  ["GET", /^\/books\/[0-9a-f-]{36}(\/(chapters\/\d+|cover))?$/, null],
  ["GET", /^\/settings\/(process-options|ai)$/, null],
  ["GET", /^\/settings\/scrape$/, "metadata"],
  ["GET", /^\/books\/[0-9a-f-]{36}\/original$/, "edit"],
  ["PUT", /^\/books\/[0-9a-f-]{36}\/versions\/[^/]+\/text$/, "edit"],
  ["POST", /^\/books\/[0-9a-f-]{36}\/versions$/, "edit"],
  ["POST", /^\/ai\/lines$/, "edit"],
  ["PATCH", /^\/books\/[0-9a-f-]{36}$/, "metadata"],
  ["PUT", /^\/books\/[0-9a-f-]{36}\/cover$/, "metadata"],
  ["DELETE", /^\/books\/[0-9a-f-]{36}\/cover$/, "metadata"],
  ["POST", /^\/books\/[0-9a-f-]{36}\/scrape$/, "metadata"],
  ["GET", /^\/scrape\/(search|search\/status|books)$/, "metadata"],
];

/** 受限会话能不能做这个请求；没有受限会话时为 null。 */
export async function tokenSessionAllows(c: Context<Env>): Promise<boolean | null> {
  const session = await findTokenSession(c);
  if (!session) return null;
  c.set("restricted", true);
  const path = c.req.path.replace(/^\/api\/admin/, "");
  return ALLOWED.some(([method, pattern, scope]) => method === c.req.method && pattern.test(path) && (!scope || session.scopes.includes(scope)));
}
