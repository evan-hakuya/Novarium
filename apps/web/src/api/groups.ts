import { request } from "./books";

/** 书库的分组（GLOSSARY「分组」），按所有者排的顺序。把书移到分组用 batchBooks。 */
export interface LibraryGroup {
  id: string;
  name: string;
}

export const groupsQueryKey = ["groups"] as const;
export const fetchGroups = () => request<{ groups: LibraryGroup[] }>("/api/admin/groups").then((r) => r.groups);

const send = (path: string, method: string, body: unknown) =>
  request(`/api/admin/groups${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export const createGroup = (name: string) => send("", "POST", { name });
export const renameGroup = (id: string, name: string) => send(`/${id}`, "PATCH", { name });
export const orderGroups = (ids: string[]) => send("/order", "PUT", { ids });
/** 只删分组，里面的书回到未分组。 */
export const deleteGroup = (id: string) => request(`/api/admin/groups/${id}`, { method: "DELETE" });
