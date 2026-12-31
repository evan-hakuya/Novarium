import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import * as schema from "./db/schema";
import { versionTextKey } from "./storage/keys";
import { addBook, createTestApp, ownerCookieHeader } from "./test-app";

const [A, B, C] = ["1", "2", "3"].map((n) => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`) as [string, string, string];
type App = ReturnType<typeof createTestApp>;

let app: App;
let cookie: string;
const call = async (path: string, method = "GET", json?: unknown, to: App = app) => {
  const res = await to.fetchApi(`/api/admin${path}`, { method, headers: { cookie, "content-type": "application/json" }, body: json === undefined ? undefined : JSON.stringify(json) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
const names = async (to: App = app) => ((await call("/groups", "GET", undefined, to)).body.groups as { name: string }[]).map((g) => g.name);
const create = async (name: string) => (await call("/groups", "POST", { name })).body.id as string;
const move = (ids: string[], to: { groupId?: string | null; groupName?: string }) => call("/books/batch", "POST", { ids, action: "group", ...to });
/** 每本书所在分组的名字。 */
const placed = async (to: App = app) => {
  const [{ groups }, { books }] = await Promise.all(["/groups", "/books"].map(async (p) => (await call(p, "GET", undefined, to)).body)) as [Record<string, any>, Record<string, any>];
  return Object.fromEntries(books.map((b: { title: string; groupId: string | null }) => [b.title, groups.find((g: { id: string }) => g.id === b.groupId)?.name ?? null]));
};

beforeEach(async () => {
  app = createTestApp();
  cookie = await ownerCookieHeader();
  for (const [id, title] of [[A, "甲"], [B, "乙"], [C, "丙"]] as const) await addBook(app.deps, id, title, "", [["第一章", "一"]]);
  await app.deps.db.update(schema.books).set({ updatedAt: new Date(1000) });
});

describe("书库分组", () => {
  it("新建、改名、排序；名字不能重复、过长或用固定的名字", async () => {
    const [a, b] = [await create(" 准备看 "), await create("搁置")];
    expect(await names()).toEqual(["准备看", "搁置"]);
    for (const name of ["", "  ", "全部", "未分组", "长".repeat(21), 3]) expect((await call("/groups", "POST", { name })).body.error).toBe("invalid_group_name");
    expect(await call("/groups", "POST", { name: "搁置" })).toMatchObject({ status: 409, body: { error: "group_exists" } });
    expect(await call(`/groups/${a}`, "PATCH", { name: "搁置" })).toMatchObject({ status: 409, body: { error: "group_exists" } });
    expect((await call(`/groups/${a}`, "PATCH", { name: "想看" })).status).toBe(200);
    expect((await call(`/groups/${A}`, "PATCH", { name: "别的" })).status).toBe(404);
    // 别的页面刚新建的没列在顺序里，留在最后。
    await create("新来的");
    expect((await call("/groups/order", "PUT", { ids: [b, "不存在", a] })).status).toBe(200);
    expect(await names()).toEqual(["搁置", "想看", "新来的"]);
    await create("最后");
    expect((await names()).at(-1)).toBe("最后");
  });

  it("从备份恢复后超过 50 个分组，仍可以排序", async () => {
    await app.deps.db.insert(schema.libraryGroups).values(Array.from({ length: 60 }, (_, i) => ({ id: `g${i}`, name: `分组${i}`, ord: i })));
    const ids = Array.from({ length: 59 }, (_, i) => `g${58 - i}`);
    expect((await call("/groups/order", "PUT", { ids })).status).toBe(200);
    // 没列出的 g59 仍在最后。
    expect(await names()).toEqual([...ids.map((id) => `分组${id.slice(1)}`), "分组59"]);
    expect((await call("/groups", "POST", { name: "再来一个" })).body.error).toBe("too_many_groups");
  });

  it("移到分组：换组、移出、新建并移入；不改更新时间，失败时都不改", async () => {
    const a = await create("准备看");
    expect((await move([A, B], { groupId: a })).status).toBe(200);
    expect((await move([B, C], { groupName: "搁置" })).status).toBe(200);
    expect(await placed()).toEqual({ 甲: "准备看", 乙: "搁置", 丙: "搁置" });
    expect((await move([C], { groupId: null })).status).toBe(200);
    expect(await placed()).toEqual({ 甲: "准备看", 乙: "搁置", 丙: null });
    expect((await call(`/books/${A}`)).body.group).toEqual({ id: a, name: "准备看", ord: 0 });
    expect((await call(`/books/${C}`)).body.group).toBeNull();
    expect((await call("/books")).body.books.every((x: { updatedAt: string }) => Date.parse(x.updatedAt) === 1000)).toBe(true);

    expect(await move([A], { groupName: "搁置" })).toMatchObject({ status: 409, body: { error: "group_exists" } });
    expect(await move([A], { groupName: "全部" })).toMatchObject({ status: 400, body: { error: "invalid_group_name" } });
    expect(await move([A], { groupId: B })).toMatchObject({ status: 404, body: { error: "group_missing" } });
    expect(await move([A], {})).toMatchObject({ status: 400 });
    // 有书已经不在：分组也不建。
    expect(await move([A, crypto.randomUUID()], { groupName: "新组" })).toMatchObject({ status: 409, body: { error: "library_changed" } });
    expect(await names()).toEqual(["准备看", "搁置"]);
    expect((await placed())["甲"]).toBe("准备看");
  });

  it("最多 50 个分组", async () => {
    await app.deps.db.insert(schema.libraryGroups).values(Array.from({ length: 50 }, (_, i) => ({ id: `g${i}`, name: `组${i}`, ord: i })));
    expect((await call("/groups", "POST", { name: "再加" })).body.error).toBe("too_many_groups");
    expect((await move([A], { groupName: "再加" })).body.error).toBe("too_many_groups");
  });

  it("删除分组：书回到未分组；回收站的书放回来还在原来的分组，分组已删就是未分组；彻底删除时清掉", async () => {
    const [a, b] = [await create("准备看"), await create("搁置")];
    await move([A, B], { groupId: a });
    await move([C], { groupId: b });
    for (const id of [B, C]) await call(`/books/${id}`, "DELETE");
    expect((await call(`/groups/${a}`, "DELETE")).status).toBe(200);
    for (const id of [B, C]) await call(`/trash/${id}/restore`, "POST");
    expect(await placed()).toEqual({ 甲: null, 乙: null, 丙: "搁置" });
    await call(`/books/${C}`, "DELETE");
    await call(`/trash/${C}`, "DELETE");
    expect(await app.deps.db.select().from(schema.bookGroups)).toEqual([]);
  });

  /** 把 A 从 app 恢复到 target。 */
  const restore = async (target: App, record: Record<string, any>) => {
    const [versionId, uploadId] = [crypto.randomUUID(), crypto.randomUUID()];
    await target.deps.storage.put(versionTextKey(A, versionId), new TextEncoder().encode("一"));
    const put = await target.fetchApi(`/api/admin/books/${A}/restore/original/${uploadId}`, { method: "PUT", headers: { cookie, "content-length": "1" }, body: "x" });
    expect(put.status).toBe(201);
    return (await call("/books/restore", "POST", { record, versionId, originalUploadId: uploadId }, target)).status;
  };

  it("备份恢复：按名字放回，没有就新建并保留顺序；无效的分组丢弃", async () => {
    await create("第一");
    await move([A], { groupName: "第二" });
    const record = (await call(`/books/${A}?log=1`)).body;
    expect(record.group).toMatchObject({ name: "第二", ord: 1 });

    const empty = createTestApp();
    expect(await restore(empty, record)).toBe(201);
    expect(await placed(empty)).toEqual({ 甲: "第二" });
    expect(await empty.deps.db.select({ ord: schema.libraryGroups.ord }).from(schema.libraryGroups)).toEqual([{ ord: 1 }]);

    const same = createTestApp();
    await call("/groups", "POST", { name: "第二" }, same);
    expect(await restore(same, record)).toBe(201);
    expect(await names(same)).toEqual(["第二"]);
    expect(await placed(same)).toEqual({ 甲: "第二" });

    const bad = createTestApp();
    expect(await restore(bad, { ...record, group: { name: "全部", ord: 0 } })).toBe(201);
    expect(await names(bad)).toEqual([]);
  });

  it("迁移还没执行时：书库、书详情、恢复与彻底删除照常，分组为空", async () => {
    await move([A], { groupName: "准备看" });
    const record = (await call(`/books/${A}?log=1`)).body;
    const old = createTestApp();
    for (const table of ["library_groups", "book_groups"]) await old.deps.db.run(sql.raw(`drop table ${table}`));
    expect(await restore(old, record)).toBe(201);
    expect(await placed(old)).toEqual({ 甲: null });
    expect((await call(`/books/${A}`, "GET", undefined, old)).body.group).toBeNull();
    await call(`/books/${A}`, "DELETE", undefined, old);
    expect((await call(`/trash/${A}`, "DELETE", undefined, old)).status).toBe(200);
  });
});
