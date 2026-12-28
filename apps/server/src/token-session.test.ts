import { beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { readingSpots } from "./db/schema";
import { addBook, createTestApp, ownerCookieHeader } from "./test-app";

const BOOK = "11111111-1111-4111-8111-111111111111";
const HTML = "text/html,application/xhtml+xml,*/*;q=0.8";

describe("访问令牌的权限", () => {
  let app: ReturnType<typeof createTestApp>;
  let owner: Record<string, string>;

  const send = (path: string, method: string, body: unknown, headers = owner) =>
    app.fetchApi(path, { method, headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) });

  async function createToken(scopes?: string[]) {
    const res = await send("/api/admin/tokens", "POST", { name: "手机", scopes });
    const { token, bookSource, importUrl } = (await res.json()) as { token: { id: string; scopes: string[] }; bookSource: { header: string }; importUrl: string };
    return { ...token, headers: JSON.parse(bookSource.header) as Record<string, string>, importUrl };
  }
  /** 轻悦时光写进章节地址的凭证。 */
  const editKey = async (importUrl: string) => {
    const html = await (await app.fetchApi(`${importUrl}/qysg.html`)).text();
    return /"editKey":"([^"]+)"/.exec(html)![1]!;
  };
  const open = (path: string, headers: Record<string, string> = {}) => app.fetchApi(path, { headers: { accept: HTML, ...headers }, redirect: "manual" });
  const cookieOf = (res: Response) => ({ cookie: (res.headers.get("set-cookie") ?? "").split(";")[0]! });
  async function tokenSession(scopes: string[]) {
    const token = await createToken(scopes);
    const session = cookieOf(await open(`/api/source/books/${BOOK}/chapters/1`, token.headers));
    return { token, session };
  }

  beforeEach(async () => {
    app = createTestApp();
    owner = { cookie: await ownerCookieHeader() };
    await addBook(app.deps, BOOK, "试读", "无名氏", [["第一章", "甲", "第一卷"], ["第二章", "乙", "第二卷"]]);
  });

  it("默认只有记录阅读进度；可以创建时勾选、之后再改；未知权限被拒绝", async () => {
    expect((await createToken()).scopes).toEqual(["progress"]);
    const token = await createToken(["edit", "progress", "edit"]);
    expect(token.scopes).toEqual(["progress", "edit"]);
    expect((await send(`/api/admin/tokens/${token.id}/scopes`, "PUT", { scopes: [] })).status).toBe(200);
    const list = (await (await app.fetchApi("/api/admin/tokens", { headers: owner })).json()) as { tokens: { id: string; scopes: string[] }[] };
    expect(list.tokens.find((t) => t.id === token.id)!.scopes).toEqual([]);
    expect((await send("/api/admin/tokens", "POST", { name: "手机", scopes: ["admin"] })).status).toBe(400);
    expect((await send(`/api/admin/tokens/${token.id}/scopes`, "PUT", { scopes: "edit" })).status).toBe(400);
    expect((await send("/api/admin/tokens/none/scopes", "PUT", { scopes: [] })).status).toBe(404);
  });

  it("没有记录阅读进度的权限时，上报照常成功但不写入", async () => {
    const reading = async () => ((await (await app.fetchApi(`/api/admin/books/${BOOK}`, { headers: owner })).json()) as { reading: unknown }).reading;
    const report = async (scopes: string[]) => (await send(`/api/source/books/${BOOK}/progress`, "POST", { order: 1, title: "第二章" }, (await createToken(scopes)).headers)).status;
    expect(await report(["edit"])).toBe(200);
    expect(await reading()).toBeNull();
    expect(await report(["progress"])).toBe(200);
    expect(await reading()).not.toBeNull();
  });

  it("只有能编辑正文的令牌，书源里才有自定义按钮", async () => {
    const button = async (scopes: string[]) => {
      const [source] = (await (await app.fetchApi((await createToken(scopes)).importUrl)).json()) as { customButton: boolean }[];
      return source!.customButton;
    };
    expect([await button(["progress", "metadata"]), await button(["edit"])]).toEqual([false, true]);
  });

  it("章节和卷地址当网页打开时跳到编辑页；取正文不受影响", async () => {
    const { headers } = await createToken(["edit"]);
    for (const kind of ["chapters", "volumes"]) {
      const res = await open(`/api/source/books/${BOOK}/${kind}/1`, headers);
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe(`/books/${BOOK}/reprocess?edit=true&chapter=1`);
    }
    // 正在读的位置原样带过去（#436）。
    const at = "c12-第二章 & 三";
    const spot = await open(`/api/source/books/${BOOK}/chapters/1?at=${encodeURIComponent(at)}`, headers);
    expect(new URL(spot.headers.get("location")!, "http://x").searchParams.get("at")).toBe(at);
    const text = await app.fetchApi(`/api/source/books/${BOOK}/chapters/1`, { headers });
    expect(((await text.json()) as { content: string }).content).toContain("乙");
    // 没有凭证也跳转，但不给会话。
    const anonymous = await open(`/api/source/books/${BOOK}/chapters/1`);
    expect(anonymous.status).toBe(302);
    expect(anonymous.headers.get("set-cookie")).toBeNull();
    expect((await app.fetchApi(`/api/source/books/${BOOK}/chapters/1`)).status).toBe(401);
  });

  it("翻页时报的位置，打开同一本书的网页时带上；只对这个令牌有效，删除令牌时一起删", async () => {
    const token = await createToken(["edit"]);
    const spot = (body: unknown, headers = token.headers, book = BOOK) => send(`/api/source/books/${book}/spot`, "POST", body, headers);
    const at = async (key: string, book = BOOK) => new URL((await open(`/api/source/books/${book}/chapters/1${key && `?k=${key}`}`)).headers.get("location")!, "http://x").searchParams.get("at");
    const key = await editKey(token.importUrl);
    expect(await at(key)).toBeNull();
    await spot({ at: "r0.1_0.1-第二章" });
    expect((await spot({ at: "r0.2_0.1-第二章 & 三" })).status).toBe(200);
    expect(await at(key)).toBe("r0.2_0.1-第二章 & 三");
    // 阅读带请求头打开，位置写在地址里；没写就从本章开头看，不用另一个客户端的位置。
    expect((await open(`/api/source/books/${BOOK}/chapters/1`, token.headers)).headers.get("location")).not.toContain("at=");
    // 没有凭证、别的令牌、别的书都没有位置。
    expect([await at(""), await at(await editKey((await createToken(["edit"])).importUrl)), await at(key, crypto.randomUUID())]).toEqual([null, null, null]);
    for (const body of [null, {}, { at: 1 }, { at: "长".repeat(501) }]) expect((await spot(body)).status).toBe(400);
    expect((await spot({ at: "r0.1_0.1-x" }, { cookie: "" })).status).toBe(401);
    const readOnly = await createToken(["progress"]);
    expect((await spot({ at: "r0.1_0.1-x" }, readOnly.headers)).status).toBe(200);
    expect(await app.deps.db.select().from(readingSpots)).toHaveLength(1);
    await app.fetchApi(`/api/admin/tokens/${token.id}`, { method: "DELETE", headers: owner });
    expect(await app.deps.db.select().from(readingSpots)).toHaveLength(0);
    // 迁移还没执行时照常跳转，也能删除令牌。
    app.deps.db.run(sql`drop table reading_spots`);
    const early = await createToken(["edit"]);
    expect(await at(await editKey(early.importUrl))).toBeNull();
    expect((await app.fetchApi(`/api/admin/tokens/${early.id}`, { method: "DELETE", headers: owner })).status).toBe(200);
  });

  it("章节地址里的凭证能换会话，地址里不留；篡改、没有编辑类权限或已撤销时不给；只能改书籍信息时去书详情页", async () => {
    const token = await createToken(["edit"]);
    const key = await editKey(token.importUrl);
    expect(key).not.toContain("nvr_");
    const path = `/api/source/books/${BOOK}/chapters/0?k=`;
    const res = await open(path + key);
    expect(res.headers.get("location")).not.toContain("k=");
    expect(res.headers.get("set-cookie")).toMatch(/^novarium_token_session=.*HttpOnly/);
    expect((await open(path + key.slice(0, -1) + (key.endsWith("0") ? "1" : "0"))).headers.get("set-cookie")).toBeNull();
    await send(`/api/admin/tokens/${token.id}/scopes`, "PUT", { scopes: ["progress"] });
    expect((await open(path + key)).headers.get("set-cookie")).toBeNull();
    await send(`/api/admin/tokens/${token.id}/scopes`, "PUT", { scopes: ["metadata"] });
    const metadata = await open(path + key);
    expect([metadata.headers.get("location"), metadata.headers.has("set-cookie")]).toEqual([`/books/${BOOK}`, true]);
    await send(`/api/admin/tokens/${token.id}/scopes`, "PUT", { scopes: ["edit"] });
    expect((await open(path + key)).headers.get("set-cookie")).not.toBeNull();
    await send(`/api/admin/tokens/${token.id}/revoke`, "POST", {});
    expect((await open(path + key)).headers.get("set-cookie")).toBeNull();
  });

  it("受限会话只能用权限对应的接口", async () => {
    const id = crypto.randomUUID();
    const status = async (method: string, path: string, headers: Record<string, string>) => (await app.fetchApi(`/api/admin${path}`, { method, headers, ...(method !== "GET" && { body: "{}" }) })).status;
    const read = [["GET", `/books/${BOOK}`], ["GET", `/books/${BOOK}/chapters/0`], ["GET", "/settings/process-options"], ["GET", "/settings/ai"]] as const;
    const edit = [["GET", `/books/${BOOK}/original`], ["PUT", `/books/${BOOK}/versions/${id}/text`], ["POST", `/books/${BOOK}/versions`], ["POST", "/ai/lines"]] as const;
    const metadata = [["GET", "/settings/scrape"], ["PATCH", `/books/${BOOK}`], ["PUT", `/books/${BOOK}/cover`], ["DELETE", `/books/${BOOK}/cover`], ["POST", `/books/${BOOK}/scrape`], ["GET", "/scrape/search"], ["GET", "/scrape/search/status"], ["GET", "/scrape/books"]] as const;
    const never = [
      ["GET", "/books"], ["GET", "/books/duplicates"], ["POST", "/books"], ["POST", "/books/batch"], ["POST", "/books/restore"], ["DELETE", `/books/${BOOK}`],
      ["PUT", `/books/${BOOK}/original`], ["PUT", `/books/${BOOK}/originals/${id}`], ["PUT", `/books/${BOOK}/reading`], ["GET", `/books/${BOOK}/people`], ["PUT", `/books/${BOOK}/people`], ["PUT", `/books/${BOOK}/people/counts`], ["POST", "/ai/names"], ["GET", `/books/${BOOK}/text`], ["GET", `/books/${BOOK}/previous`], ["POST", `/books/${BOOK}/previous`],
      ["GET", "/trash"], ["DELETE", `/trash/${BOOK}`], ["GET", "/backup"], ["PUT", "/backup"], ["GET", "/tokens"], ["POST", "/tokens"], ["GET", "/stats"], ["GET", "/usage"],
      ["PUT", "/settings/ai"], ["POST", "/settings/ai/check"], ["PUT", "/settings/scrape"], ["DELETE", "/settings/scrape"], ["PUT", "/settings/process-options"], ["POST", "/ai/metadata"],
    ] as const;
    for (const [scope, own, other] of [["edit", edit, metadata], ["metadata", metadata, edit]] as const) {
      const { session } = await tokenSession([scope]);
      for (const [m, p] of [...read, ...own]) expect([m, p, await status(m, p, session)]).not.toEqual([m, p, 403]);
      for (const [m, p] of [...other, ...never]) expect([m, p, await status(m, p, session)]).toEqual([m, p, 403]);
    }
  });

  it("受限会话不能替换原稿，也看不到阅读记录和刮削密钥的提示", async () => {
    const { token, session } = await tokenSession(["progress", "edit", "metadata"]);
    await send(`/api/source/books/${BOOK}/progress`, "POST", { order: 1, title: "第二章" }, token.headers);
    await send("/api/admin/settings/scrape", "PUT", { key: "abcd-secret-key-wxyz" });
    const get = async (path: string, headers: Record<string, string>) => (await app.fetchApi(`/api/admin${path}`, { headers })).json() as Promise<Record<string, unknown>>;
    expect((await get(`/books/${BOOK}?log=1`, owner)).readingLog).toHaveLength(1);
    const book = await get(`/books/${BOOK}?log=1`, session);
    expect([book.reading, book.readingLog]).toEqual([null, undefined]);
    expect((await get("/settings/scrape", owner)).keyHint).not.toBeNull();
    expect((await get("/settings/scrape", session)).keyHint).toBeNull();
    const { options } = await get("/settings/process-options", owner);
    const body = { versionId: crypto.randomUUID(), options, chapters: [], original: { uploadId: crypto.randomUUID(), name: "a.txt" } };
    expect((await send(`/api/admin/books/${BOOK}/versions`, "POST", body, session)).status).toBe(403);
  });

  it("scopes 列还没迁移时，阅读客户端照常读书和上报进度", async () => {
    const { headers } = await createToken();
    app.deps.db.run(sql`alter table access_tokens drop column scopes`);
    expect((await app.fetchApi(`/api/source/books/${BOOK}/chapters/0`, { headers })).status).toBe(200);
    expect((await send(`/api/source/books/${BOOK}/progress`, "POST", { order: 1, title: "第二章" }, headers)).status).toBe(200);
    expect((await app.fetchApi(`/api/source/books/${BOOK}/chapters/0`, { headers: { Authorization: "Bearer nvr_wrong" } })).status).toBe(401);
  });

  it("会话查询给出权限；改权限、撤销或删除后立即失效", async () => {
    const info = async (headers: Record<string, string>) => (await app.fetchApi("/api/auth/session", { headers })).json();
    const { token, session } = await tokenSession(["progress", "edit"]);
    expect(await info(session)).toEqual({ authenticated: true, configured: true, scopes: ["progress", "edit"] });
    expect(await info(owner)).toEqual({ authenticated: true, configured: true });
    await send(`/api/admin/tokens/${token.id}/scopes`, "PUT", { scopes: ["progress"] });
    expect(await info(session)).toEqual({ authenticated: false, configured: true });
    expect((await app.fetchApi(`/api/admin/books/${BOOK}`, { headers: session })).status).toBe(401);
    await send(`/api/admin/tokens/${token.id}/scopes`, "PUT", { scopes: ["edit"] });
    expect((await app.fetchApi(`/api/admin/books/${BOOK}`, { headers: session })).status).toBe(200);
    await app.fetchApi(`/api/admin/tokens/${token.id}`, { method: "DELETE", headers: owner });
    expect((await app.fetchApi(`/api/admin/books/${BOOK}`, { headers: session })).status).toBe(401);
  });

  it("伪造的受限会话无效，也不能当作所有者会话", async () => {
    const { session } = await tokenSession(["edit"]);
    const value = session.cookie.split("=")[1]!;
    const get = async (cookie: string) => (await app.fetchApi(`/api/admin/books/${BOOK}`, { headers: { cookie } })).status;
    expect(await get(`novarium_token_session=${value.slice(0, -2)}00`)).toBe(401);
    expect(await get(`novarium_session=${value}`)).toBe(401);
    expect(await get(`novarium_session=${value.split(".").slice(1).join(".")}`)).toBe(401);
  });
});
