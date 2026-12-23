import { HTTPException } from "hono/http-exception";
import { sql, type SQL } from "drizzle-orm";
import type { AppDeps } from "../app";
import type { BatchQuery } from "../books";
import { pendingUploads } from "./schema";

/** 读取之后、提交之前，书的状态被另一个请求改了：什么都没有写入。路由不用处理，直接返回 409。 */
export class StateChangedError extends HTTPException {
  constructor(code = "book_changed") {
    super(409, { res: Response.json({ error: code }, { status: 409 }) });
  }
}

/** 错误与它的 cause 的全部说明：drizzle 会把数据库的错误包一层。 */
export const errorMessages = (error: unknown): string => (error instanceof Error ? `${error.message}\n${errorMessages(error.cause)}` : "");

/**
 * 在一个批次里先核对 expected 仍然成立，再执行 queries；不成立时整批回滚并抛 StateChangedError，code 是返回的错误代码。
 * 批次里不能写条件分支，所以第一条语句在条件不成立时向非空列插入 null，让它出错。
 */
export async function guardedBatch({ db, batch }: Pick<AppDeps, "db" | "batch">, expected: SQL, queries: BatchQuery[], code?: string): Promise<void> {
  try {
    await batch([db.insert(pendingUploads).select(sql`select null, 0 where not (${expected})`), ...queries]);
  } catch (error) {
    if (errorMessages(error).includes("NOT NULL constraint failed: pending_uploads.key")) throw new StateChangedError(code);
    throw error;
  }
}
