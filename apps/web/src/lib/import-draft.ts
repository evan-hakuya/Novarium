import type { ProcessOptions } from "@novarium/core";
import { manualEntries } from "@/lib/manual-edits";

// 导入页未导入的手动修改草稿（#287）：刷新或手机切走被系统回收后，同一份原稿再打开时可以恢复。
// 按原稿 SHA-256 存整套整理选项（手动修改也在里面）；导入、放弃或确认离开时删除，7 天后过期。
// 单独一个库，不动 AI 缓存库的版本。

const DB_NAME = "novarium-drafts";
const STORE = "drafts";
export const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface ImportDraft {
  hash: string;
  options: ProcessOptions;
  at: number;
}

/** 能拿来恢复的草稿：没过期，而且确实有手动修改。 */
export function usableDraft(draft: ImportDraft | undefined, now: number): ImportDraft | undefined {
  if (!draft || now - draft.at >= DRAFT_TTL_MS) return undefined;
  return manualEntries(draft.options).length > 0 ? draft : undefined;
}

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "hash" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  opening.catch(() => (opening = null));
  return opening;
}

async function inStore<T>(mode: IDBTransactionMode, use: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open();
  const tx = db.transaction(STORE, mode);
  const req = use(tx.objectStore(STORE));
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  return req ? req.result : undefined;
}

export const loadDraft = (hash: string) => inStore<ImportDraft>("readonly", (s) => s.get(hash));

/** 存这份原稿的草稿，顺手删掉过期的其他草稿。 */
export const saveDraft = (draft: ImportDraft) =>
  inStore("readwrite", (s) => {
    s.put(draft);
    const all = s.getAll();
    all.onsuccess = () => {
      for (const d of all.result as ImportDraft[]) if (draft.at - d.at >= DRAFT_TTL_MS) s.delete(d.hash);
    };
  });

export const deleteDraft = (hash: string) => inStore("readwrite", (s) => s.delete(hash));
