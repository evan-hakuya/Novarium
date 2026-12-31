import { Hono } from "hono";
import { asc, count, eq, sql } from "drizzle-orm";
import type { AppDeps } from "./app";
import { errorMessages } from "./db/guarded-batch";
import { bookGroups, libraryGroups } from "./db/schema";
import { beforeMigration } from "./reading";

type Env = { Variables: { deps: AppDeps } };

const MAX_NAME_LENGTH = 20;
const MAX_GROUPS = 50;
/** 标签页里固定的两项，分组不能重名。 */
const RESERVED = ["全部", "未分组"];

/** 去掉首尾空白的分组名；无效时返回 null。 */
export function parseGroupName(value: unknown): string | null {
  const name = typeof value === "string" ? value.trim() : "";
  return name && name.length <= MAX_NAME_LENGTH && !RESERVED.includes(name) ? name : null;
}

/** 新分组排在最后。 */
export const insertGroup = (db: AppDeps["db"], id: string, name: string) =>
  db.insert(libraryGroups).select(sql`select ${id}, ${name}, coalesce(max(ord), -1) + 1 from library_groups`);

export const isFull = async (db: AppDeps["db"]) => (await db.select({ n: count() }).from(libraryGroups).get())!.n >= MAX_GROUPS;

/** 名字被占用时数据库的唯一索引会报错；同时新建两个同名分组也走这里。 */
export const isNameTaken = (error: unknown) => errorMessages(error).includes("UNIQUE constraint failed: library_groups.name");

export const listGroups = (db: AppDeps["db"]) =>
  db.select({ id: libraryGroups.id, name: libraryGroups.name }).from(libraryGroups).orderBy(asc(libraryGroups.ord), asc(libraryGroups.name)).catch(beforeMigration);

/** 书所在的分组；ord 供备份恢复时排回原来的顺序。 */
export async function getGroup(db: AppDeps["db"], bookId: string) {
  const [group = null] = await db
    .select({ id: libraryGroups.id, name: libraryGroups.name, ord: libraryGroups.ord })
    .from(bookGroups)
    .innerJoin(libraryGroups, eq(libraryGroups.id, bookGroups.groupId))
    .where(eq(bookGroups.bookId, bookId))
    .catch(beforeMigration);
  return group;
}

/** 书库的分组。把书移到分组是批量操作（library-batch.ts）。 */
export function createGroupRoutes() {
  const app = new Hono<Env>();

  app.get("/groups", async (c) => c.json({ groups: await listGroups(c.get("deps").db) }));

  app.post("/groups", async (c) => {
    const { db } = c.get("deps");
    const name = parseGroupName(((await c.req.json().catch(() => null)) as { name?: unknown } | null)?.name);
    if (!name) return c.json({ error: "invalid_group_name" }, 400);
    if (await isFull(db)) return c.json({ error: "too_many_groups" }, 400);
    const id = crypto.randomUUID();
    try {
      await insertGroup(db, id, name);
    } catch (error) {
      if (isNameTaken(error)) return c.json({ error: "group_exists" }, 409);
      throw error;
    }
    return c.json({ id, name }, 201);
  });

  // 调整顺序。从备份恢复后可能超过 MAX_GROUPS 个，所以这里不按它限制。没列出的（别的页面刚新建的）留在后面，已删除的忽略。
  app.put("/groups/order", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { ids?: unknown } | null;
    if (!Array.isArray(body?.ids) || body.ids.length > 5000 || !body.ids.every((id) => typeof id === "string")) return c.json({ error: "invalid_body" }, 400);
    const ids = JSON.stringify(body.ids);
    await c.get("deps").db.run(sql`update library_groups set ord = coalesce((select j.key from json_each(${ids}) j where j.value = library_groups.id), ord + ${body.ids.length})`);
    return c.json({ ok: true });
  });

  app.patch("/groups/:id", async (c) => {
    const { db } = c.get("deps");
    const id = c.req.param("id");
    const name = parseGroupName(((await c.req.json().catch(() => null)) as { name?: unknown } | null)?.name);
    if (!name) return c.json({ error: "invalid_group_name" }, 400);
    try {
      const renamed = await db.update(libraryGroups).set({ name }).where(eq(libraryGroups.id, id)).returning({ id: libraryGroups.id });
      return renamed.length > 0 ? c.json({ id, name }) : c.json({ error: "group_missing" }, 404);
    } catch (error) {
      if (isNameTaken(error)) return c.json({ error: "group_exists" }, 409);
      throw error;
    }
  });

  // 删除分组：里面的书（包括回收站里的）回到未分组。
  app.delete("/groups/:id", async (c) => {
    const { db, batch } = c.get("deps");
    const id = c.req.param("id");
    await batch([db.delete(bookGroups).where(eq(bookGroups.groupId, id)), db.delete(libraryGroups).where(eq(libraryGroups.id, id))]);
    return c.json({ deleted: true });
  });

  return app;
}
