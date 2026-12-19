/** 一处搜索结果。body 的 start、end 是匹配在章节正文中的位置；title 只说明章节标题匹配。 */
export type SearchHit =
  | { order: number; kind: "title" }
  | { order: number; kind: "body"; start: number; end: number; before: string; after: string };

/** 结果最多列出的条数，常用字会在整本书中匹配上万次。 */
export const MAX_SEARCH_HITS = 500;

const SNIPPET_CHARS = 20;

/** [at, end) 碰到注脚标签本身（搜「note」等）：不算命中，否则跳转、替换会切坏标签（#367）。 */
function onTag(text: string, at: number, end: number) {
  if (!text.includes("note>")) return false;
  for (const m of text.matchAll(/<\/?note>/g)) if (at < m.index + m[0].length && end > m.index) return true;
  return false;
}

/** 摘要里的注脚写成「〔注：…〕」，截断处半截的标签去掉（#367）。 */
const snippet = (s: string) =>
  s.includes("<") || s.includes(">")
    ? s.replace(/<note>/g, "〔注：").replace(/<\/note>/g, "〕").replace(/^(?:\/?note|ote|te|e)?>/, "").replace(/<\/?(?:n(?:o(?:te?)?)?)?$/, "")
    : s;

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
      if (onTag(text, at, end)) continue;
      // 摘要只取匹配所在行的前后文字。
      const lineStart = text.lastIndexOf("\n", at - 1) + 1;
      const newline = text.indexOf("\n", end);
      const lineEnd = newline < 0 ? text.length : newline;
      add({
        order: c.order,
        kind: "body",
        start: at,
        end,
        before: snippet(text.slice(Math.max(lineStart, at - SNIPPET_CHARS), at).trimStart()),
        after: snippet(text.slice(end, Math.min(lineEnd, end + SNIPPET_CHARS)).trimEnd()),
      });
    }
  }
  return { hits, total };
}

/**
 * text 中 at 处的 query 是否已是一个 replacement 的一部分（替换词含查找词时，如「他」→「他们」中的「他们」）。
 * 这样的命中再替换会叠成「他们们」，查找替换跳过它们（#262）。
 */
export function insideReplacement(text: string, at: number, query: string, replacement: string): boolean {
  for (let k = replacement.indexOf(query); k >= 0; k = replacement.indexOf(query, k + 1)) {
    if (at - k >= 0 && text.startsWith(replacement, at - k)) return true;
  }
  return false;
}

/** 把 line 中的 query 换成 replacement，跳过已是 replacement 一部分的那些；与 searchChapters 一样不重叠地从左往右找。 */
export function replaceOutside(line: string, query: string, replacement: string): string {
  let out = "";
  let from = 0;
  for (let at = line.indexOf(query); at >= 0; at = line.indexOf(query, at + query.length)) {
    if (insideReplacement(line, at, query, replacement) || onTag(line, at, at + query.length)) continue;
    out += line.slice(from, at) + replacement;
    from = at + query.length;
  }
  return out + line.slice(from);
}
