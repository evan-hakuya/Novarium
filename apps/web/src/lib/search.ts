/** 一处搜索结果。body 的 start、end 是匹配在章节正文中的位置；title 只说明章节标题匹配。 */
export type SearchHit =
  | { order: number; kind: "title" }
  | { order: number; kind: "body"; start: number; end: number; before: string; after: string };

/** 结果最多列出的条数，常用字会在整本书中匹配上万次。 */
export const MAX_SEARCH_HITS = 500;

const SNIPPET_CHARS = 20;

/**
 * 在章节标题与正文中查找 query（区分大小写的原文匹配）。按章节顺序返回，每章先标题后正文。
 * total 是全部匹配数，hits 最多 limit 条。
 */
export function searchChapters(
  chapters: readonly { order: number; title: string }[],
  textOf: (order: number) => string,
  query: string,
  limit = MAX_SEARCH_HITS,
): { hits: SearchHit[]; total: number } {
  const hits: SearchHit[] = [];
  let total = 0;
  if (!query) return { hits, total };
  const add = (hit: SearchHit) => {
    total++;
    if (hits.length < limit) hits.push(hit);
  };
  for (const c of chapters) {
    if (c.title.includes(query)) add({ order: c.order, kind: "title" });
    const text = textOf(c.order);
    for (let at = text.indexOf(query); at >= 0; at = text.indexOf(query, at + query.length)) {
      const end = at + query.length;
      // 摘要只取匹配所在行的前后文字。
      const lineStart = text.lastIndexOf("\n", at - 1) + 1;
      const newline = text.indexOf("\n", end);
      const lineEnd = newline < 0 ? text.length : newline;
      add({
        order: c.order,
        kind: "body",
        start: at,
        end,
        before: text.slice(Math.max(lineStart, at - SNIPPET_CHARS), at).trimStart(),
        after: text.slice(end, Math.min(lineEnd, end + SNIPPET_CHARS)).trimEnd(),
      });
    }
  }
  return { hits, total };
}
