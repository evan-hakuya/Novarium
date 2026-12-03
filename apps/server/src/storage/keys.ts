// 对象存储中的键名。书 ID 与版本 ID 都是 UUID，由 isUuid 校验后才能用于拼接键名。
export const originalKey = (bookId: string) => `books/${bookId}/original`;
/** 替换原稿时上传的新原稿；uploadId 由浏览器生成。 */
export const replacementOriginalKey = (bookId: string, uploadId: string) => `books/${bookId}/originals/${uploadId}`;
/** 封面；uploadId 由服务端生成，每次上传不同，阅读客户端不会读到缓存的旧封面。 */
export const coverKey = (bookId: string, uploadId: string) => `books/${bookId}/covers/${uploadId}`;
/** 一本书当前原稿的键名。 */
export const currentOriginalKey = (book: { id: string; originalKey: string | null }) => book.originalKey ?? originalKey(book.id);
export const versionTextKey = (bookId: string, versionId: string) => `books/${bookId}/versions/${versionId}.txt`;

/** 对象属于哪一类文件，用于统计占用空间。 */
export function keyKind(key: string): "original" | "text" | "cover" | "other" {
  if (/^books\/[^/]+\/(original|originals\/[^/]+)$/.test(key)) return "original";
  if (/^books\/[^/]+\/versions\//.test(key)) return "text";
  if (/^books\/[^/]+\/covers\//.test(key)) return "cover";
  return "other";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isUuid = (s: string) => UUID.test(s);
