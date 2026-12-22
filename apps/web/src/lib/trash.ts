/** 离到期还剩几天，不足一天按 1 天算。 */
export const daysLeft = (expiresAt: string, now = Date.now()) => Math.max(1, Math.ceil((Date.parse(expiresAt) - now) / (24 * 60 * 60 * 1000)));

/** 刚删除的书：书库页显示一次「已移到回收站」与「撤销」，刷新或离开后不再显示。 */
let justDeleted: { id: string; title: string } | null = null;
export const markJustDeleted = (book: { id: string; title: string }) => {
  justDeleted = book;
};
export const peekJustDeleted = () => justDeleted;
export const clearJustDeleted = () => {
  justDeleted = null;
};
