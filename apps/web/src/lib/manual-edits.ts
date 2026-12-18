import { addTextEdit, addTextEdits, parseLineOverrideKey, setLineKind, type ChapterDraft, type LineKind, type ProcessOptions, type TextEdit } from "@novarium/core";
import { LINE_KIND_TEXT } from "@/lib/ai-review";
import { chapterText, type ProcessedVersion } from "@/lib/process";
import { insideReplacement, replaceOutside, type SearchHit } from "@/lib/search";

// 整理预览中的手动修改（ADR 0008）：把页面上的一段对应到整理选项中的一条正文修改，列出失效的手动修改。

const decoder = new TextDecoder();

/** 「手动修改已达上限」：条数或合计字节数到了上限，这次修改没有记录。 */
export const EDIT_LIMIT_TEXT = "手动修改已达上限";

/**
 * 把一章正文中的一段改为 next，返回新的整理选项；达到上限时返回 null。
 * line 是这一段去掉首尾空白后的文字，k 是它在本章正文中第几次出现（从 0 开始）。
 */
export function editParagraph(
  options: ProcessOptions,
  version: Pick<ProcessedVersion, "text">,
  chapter: Pick<ChapterDraft, "byteOffset">,
  line: string,
  k: number,
  next: string,
): ProcessOptions | null {
  // 正文修改按全书定位：加上本章之前同文字的行数。
  const before = decoder.decode(version.text.subarray(0, chapter.byteOffset)).split("\n");
  const occurrence = before.filter((l) => l.trim() === line).length + k;
  return addTextEdit(options, decoder.decode(version.text), { line, occurrence, text: next });
}

/** 整理后正文中的一行：去掉首尾空白后的文字与它是全书第几次出现（从 0 开始）。 */
export interface LineRef {
  line: string;
  occurrence: number;
}

/** end 之前最后一个非空行等于 title 时返回它的下标。 */
function titleBefore(lines: readonly string[], end: number, title: string): number | null {
  let j = end - 1;
  while (j >= 0 && !lines[j]!.trim()) j--;
  return j >= 0 && lines[j]!.trim() === title ? j : null;
}

const occurrenceAt = (lines: readonly string[], index: number) => {
  const t = lines[index]!.trim();
  return lines.slice(0, index).filter((l) => l.trim() === t).length;
};

/**
 * 章节列表中一行对应的标题行：kind 为 chapter 时是这一章的标题行，为 volume 时是卷名行（chapter 须是这一卷的第一章）。
 * 没有标题行（前言、无标题的全文）时为 null；以卷名为标题的卷首章节只能在卷名行上修改，作为章节时也为 null。
 */
export function titleLineOf(version: Pick<ProcessedVersion, "text">, chapter: ChapterDraft, kind: "chapter" | "volume"): LineRef | null {
  // byteOffset 是正文第一行的开头，切出的最后一段是空串；空章节在全书末尾时，最后一段就是标题行。
  const lines = decoder.decode(version.text.subarray(0, chapter.byteOffset)).split("\n");
  const t = titleBefore(lines, lines.length, chapter.title);
  if (t === null) return null;
  const volumeHead = chapter.title === chapter.volume;
  if (kind === "chapter") return volumeHead ? null : { line: chapter.title, occurrence: occurrenceAt(lines, t) };
  if (!chapter.volume) return null;
  const v = volumeHead ? t : titleBefore(lines, t, chapter.volume);
  return v === null ? null : { line: chapter.volume, occurrence: occurrenceAt(lines, v) };
}

/**
 * 把 at 这一行改成 parts 各行（一条正文修改），再把第 which 行设为 kind（一条手动行级修正）。
 * 重命名与「选中一行中的一部分设为章节」都用它，两条修改一起记录。达到上限时返回 null。
 */
function replaceAndSet(options: ProcessOptions, text: string, at: LineRef, parts: string[], which: number, kind: LineKind) {
  const target = parts[which]!;
  if (parts.length === 1 && target === at.line) return setLineKind(options, at.line, at.occurrence, kind);
  const edited = addTextEdit(options, text, { line: at.line, occurrence: at.occurrence, text: parts.join("\n") });
  if (!edited) return null;
  const lines = text.split("\n");
  let index = -1;
  for (let seen = 0, i = 0; i < lines.length && index < 0; i++) if (lines[i]!.trim() === at.line && seen++ === at.occurrence) index = i;
  const occurrence = lines.slice(0, index).filter((l) => l.trim() === target).length + parts.slice(0, which).filter((p) => p === target).length;
  return setLineKind(edited, target, occurrence, kind);
}

/** 重命名章节或卷：改标题行的文字，并记一条同类别的手动修正，新标题不符合章节规则时仍是标题。 */
export const renameTitle = (options: ProcessOptions, version: Pick<ProcessedVersion, "text">, at: LineRef, kind: LineKind, name: string) =>
  replaceAndSet(options, decoder.decode(version.text), at, [name.trim()], 0, kind);

/**
 * 这一处已是替换词的一部分（替换词含查找词，如「他」→「他们」中的「他们」）：再换会叠成「他们们」，不替换（#262）。
 * 标题中的结果看整个标题：换完没有变化即是。
 */
export function ownHit(version: Pick<ProcessedVersion, "text" | "chapters">, hit: SearchHit, query: string, replacement: string): boolean {
  const chapter = version.chapters[hit.order];
  if (!chapter || replacement === query || !replacement.includes(query)) return false;
  if (hit.kind === "title") return replaceOutside(chapter.title, query, replacement) === chapter.title;
  return insideReplacement(chapterText(version.text, chapter), hit.start, query, replacement);
}

/** 这一处能否「替换」：不能已是替换词的一部分；标题中的结果要有标题行（前言等合成标题没有），替换后标题不能为空。 */
export function canReplaceHit(version: Pick<ProcessedVersion, "text" | "chapters">, hit: SearchHit, query: string, replacement: string): boolean {
  const chapter = version.chapters[hit.order];
  if (!chapter || ownHit(version, hit, query, replacement)) return false;
  if (hit.kind === "body") return true;
  if (!replaceOutside(chapter.title, query, replacement).trim()) return false;
  return titleLineOf(version, chapter, chapter.title === chapter.volume ? "volume" : "chapter") !== null;
}

/**
 * 查找替换的「替换」：把一处搜索结果中的 query 换成 replacement，记成一条正文修改（标题中的结果按重命名记录）。
 * 达到上限时返回 null；这一处不能替换时（已是替换词的一部分、前言等没有标题行的章节，或替换后标题为空）返回 undefined。
 */
export function replaceHit(
  options: ProcessOptions,
  version: Pick<ProcessedVersion, "text" | "chapters">,
  hit: SearchHit,
  query: string,
  replacement: string,
): ProcessOptions | null | undefined {
  const chapter = version.chapters[hit.order];
  if (!chapter || ownHit(version, hit, query, replacement)) return undefined;
  if (hit.kind === "title") {
    const volumeHead = chapter.title === chapter.volume;
    const at = titleLineOf(version, chapter, volumeHead ? "volume" : "chapter");
    const name = replaceOutside(chapter.title, query, replacement).trim();
    if (!at || !name) return undefined;
    return renameTitle(options, version, at, volumeHead ? "volume" : chapter.notice ? "notice" : "chapter", name);
  }
  const text = chapterText(version.text, chapter);
  const lineStart = text.lastIndexOf("\n", hit.start - 1) + 1;
  const newline = text.indexOf("\n", hit.end);
  const raw = text.slice(lineStart, newline < 0 ? text.length : newline);
  const line = raw.trim();
  const k = text.slice(0, lineStart).split("\n").filter((l) => l.trim() === line).length;
  const next = raw.slice(0, hit.start - lineStart) + replacement + raw.slice(hit.end - lineStart);
  return editParagraph(options, version, chapter, line, k, next.trim());
}

/**
 * 查找替换的「全部替换」：把搜索能找到的每一行（章节正文与章节标题）各记成一条正文修改，标题按重命名记录。
 * 一次性操作，不记替换规则，所以不会让已有的手动修改失效（#254）。没有标题行的章节（如前言）的标题不换。
 * 从全书末尾往前记：前面的行没动过，每条按原文的「第 N 次出现」定位都准。达到上限时返回 null，一处也不记。
 * onlyChapter 是章节序号时只换这一章（搜索范围为「本章」，#356）。
 */
export function replaceAll(
  options: ProcessOptions,
  version: Pick<ProcessedVersion, "text" | "chapters">,
  query: string,
  replacement: string,
  onlyChapter?: number,
): ProcessOptions | null {
  const text = decoder.decode(version.text);
  const trimmed = text.split("\n").map((l) => l.trim());
  const targets = new Map<number, LineKind | undefined>();
  let newlines = 0;
  let pos = 0;
  for (const chapter of version.chapters) {
    // 本章正文第一行在全书中的行号：数 byteOffset 之前的换行（UTF-8 中换行字节不会出现在多字节字符里）。
    for (; pos < chapter.byteOffset; pos++) if (version.text[pos] === 10) newlines++;
    if (onlyChapter !== undefined && chapter.order !== onlyChapter) continue;
    chapterText(version.text, chapter)
      .split("\n")
      .forEach((l, j) => l.includes(query) && targets.set(newlines + j, undefined));
    if (!chapter.title.includes(query)) continue;
    // 标题行是正文第一行之前最后一个非空行（同 titleLineOf）；空章节在全书末尾且没有换行结尾时，就是最后一行。
    let t = chapter.byteOffset >= version.text.length ? newlines : newlines - 1;
    while (t >= 0 && !trimmed[t]) t--;
    if (t < 0 || trimmed[t] !== chapter.title) continue;
    targets.set(t, chapter.title === chapter.volume ? "volume" : chapter.notice ? "notice" : "chapter");
  }
  // 每行在全书中是第几次出现（原文），以及换完后的文字。
  const seen = new Map<string, number>();
  const occurrence = trimmed.map((l) => {
    const n = seen.get(l) ?? 0;
    seen.set(l, n + 1);
    return n;
  });
  const changed = new Map<number, string>();
  for (const [index, kind] of targets) {
    const to = replaceOutside(trimmed[index]!, query, replacement).trim();
    // 换完没有变化的不记；标题换完为空时不换，和「替换」一致。
    if (to !== trimmed[index] && (to || !kind)) changed.set(index, to);
  }
  // 一处也换不了（如只命中前言这类合成标题）时不记成一步。
  if (changed.size === 0) return options;
  const order = [...changed.keys()].sort((a, b) => b - a);
  let next = addTextEdits(
    options,
    text,
    order.map((i) => ({ line: trimmed[i]!, occurrence: occurrence[i]!, text: changed.get(i)! })),
  );
  // 标题按重命名记录：再把改后的标题行设为原来的类别，次序按换完后的全书数。
  const counts = new Map<string, number>();
  const titles: { to: string; occurrence: number; kind: LineKind }[] = [];
  trimmed.forEach((l, i) => {
    const to = changed.get(i) ?? l;
    const n = counts.get(to) ?? 0;
    counts.set(to, n + 1);
    const kind = targets.get(i);
    if (kind && changed.has(i)) titles.push({ to, occurrence: n, kind });
  });
  for (const t of titles) if (next) next = setLineKind(next, t.to, t.occurrence, t.kind);
  return next;
}

/**
 * 把正文中选中的文字设为 kind。raw 是选中文字所在的那一行（未去空白），k 是它在本章正文中第几次出现，
 * [start, end) 是选中部分在 raw 中的位置。选中整行时只设类别；选中一部分时先把这一行拆开，再设选中的那部分。
 */
export function setSelectionKind(
  options: ProcessOptions,
  version: Pick<ProcessedVersion, "text">,
  chapter: Pick<ChapterDraft, "byteOffset">,
  raw: string,
  k: number,
  start: number,
  end: number,
  kind: LineKind,
): ProcessOptions | null {
  const line = raw.trim();
  const before = decoder.decode(version.text.subarray(0, chapter.byteOffset)).split("\n");
  const at = { line, occurrence: before.filter((l) => l.trim() === line).length + k };
  const head = raw.slice(0, start).trim();
  const parts = [head, raw.slice(start, end).trim(), raw.slice(end).trim()].filter(Boolean);
  return replaceAndSet(options, decoder.decode(version.text), at, parts, head ? 1 : 0, kind);
}

/** 失效的手动修改中的一条：显示的文字与还原它之后的整理选项。keys 是它包含的各条修改在「修改记录」中的 key。 */
export interface OrphanEdit {
  key: string;
  keys: string[];
  text: string;
  remove: (options: ProcessOptions) => ProcessOptions;
}

export const quote = (s: string) => `「${s.length > 30 ? `${s.slice(0, 30)}…` : s}」`;

/** 「全部还原」：去掉全部失效的手动修改。 */
export const removeOrphans = (options: ProcessOptions, list: OrphanEdit[]) => list.reduce((o, x) => x.remove(o), options);

export function orphanEdits(options: ProcessOptions, orphans: ProcessedVersion["orphans"]): OrphanEdit[] {
  // 同一行接连改了几次（后一条改的是前一条写出的文字）时合成一条：第一条失效，后面的也跟着失效（#263）。
  const chains: { indexes: number[]; edits: TextEdit[] }[] = [];
  for (const i of orphans.textEdits) {
    const edit = options.textEdits[i];
    if (!edit) continue;
    // shortcut: 只比文字不比 occurrence，两条无关的失效修改碰巧首尾相接时会合成一条、一起还原；误合并真出现再按行号判断。
    const chain = chains.find((c) => c.edits.at(-1)!.text.split("\n").some((p) => p.trim() === edit.line));
    if (chain) {
      chain.indexes.push(i);
      chain.edits.push(edit);
    } else chains.push({ indexes: [i], edits: [edit] });
  }
  const edits = chains.map(({ indexes, edits: chain }) => {
    const first = chain[0]!;
    const last = chain.at(-1)!.text.trim();
    return {
      key: `text:${indexes[0]}`,
      keys: indexes.map((i) => `text:${i}`),
      text: (last ? `把 ${quote(first.line)} 改为 ${quote(last)}` : `删除 ${quote(first.line)}`) + (chain.length > 1 ? `（连续修改 ${chain.length} 次）` : ""),
      remove: (o: ProcessOptions) => ({ ...o, textEdits: o.textEdits.filter((e) => !chain.includes(e)) }),
    };
  });
  const overrides = orphans.lineOverrides.flatMap((key) => {
    const p = parseLineOverrideKey(key);
    if (!p) return [];
    return [
      {
        key: `line:${key}`,
        keys: [`line:${key}`],
        text: `把 ${quote(p.text)} 设为${LINE_KIND_TEXT[p.kind]}`,
        remove: (o: ProcessOptions) => ({ ...o, lineOverrides: o.lineOverrides.filter((k) => k !== key) }),
      },
    ];
  });
  return [...edits, ...overrides];
}

/** 失效的手动修改条数；不为 0 时挡住保存。 */
export const orphanCount = (version: Pick<ProcessedVersion, "orphans"> | undefined) =>
  version ? version.orphans.textEdits.length + version.orphans.lineOverrides.length : 0;

/** 撤销与重做涉及的整理选项：一次手动修改只会改这几项（addTextEdit 还会改行级修正与忽略记录的行标识）。 */
const STEP_KEYS = ["textEdits", "replaceRules", "lineOverrides", "lineIgnores"] as const;
type StepKey = (typeof STEP_KEYS)[number];

/** 一步手动修改：这几项改动前后的值。正文修改与替换规则按对象引用比较，两步之间不会复制它们。 */
/** other：这一步顺带改的其他整理选项（如「恢复刚才的整理选项」，#276），撤销、重做时整项改回。 */
export type ManualStep = { [K in StepKey]: { before: ProcessOptions[K]; after: ProcessOptions[K] } } & {
  other?: { before: Partial<ProcessOptions>; after: Partial<ProcessOptions> };
};

export const manualStep = (before: ProcessOptions, after: ProcessOptions): ManualStep => {
  const step = Object.fromEntries(STEP_KEYS.map((k) => [k, { before: before[k], after: after[k] }])) as unknown as ManualStep;
  const changed = (Object.keys(after) as (keyof ProcessOptions)[]).filter((k) => !(STEP_KEYS as readonly string[]).includes(k) && before[k] !== after[k]);
  if (changed.length) step.other = { before: Object.fromEntries(changed.map((k) => [k, before[k]])), after: Object.fromEntries(changed.map((k) => [k, after[k]])) };
  return step;
};

/**
 * 把一步手动修改从 from 改回 to，套在当前的整理选项上：只去掉这一步加的、补回这一步删的，
 * 之后的其他改动（异常处理、AI 修正、别的手动修改）保留。撤销是 (after → before)，重做是 (before → after)。
 * 正文修改与替换规则按顺序套用，补回的条目插回它在目标中的位置，不追加到末尾。
 * shortcut: 这一步之后加的 AI 修正与忽略记录按改后的文字记录，撤销后可能指向别的行或失效；需要时再按行标识改写。
 */
function shift(options: ProcessOptions, step: ManualStep, dir: "before" | "after"): ProcessOptions {
  const from = dir === "before" ? "after" : "before";
  const next = { ...options };
  for (const k of STEP_KEYS) {
    const a: readonly unknown[] = step[k][from];
    const b: readonly unknown[] = step[k][dir];
    const current = options[k] as readonly unknown[];
    // 之后没有别的改动（正常的后进先出撤销与重做）：直接还原。
    if (current === a) {
      (next as Record<StepKey, readonly unknown[]>)[k] = b;
      continue;
    }
    const removed = new Set(a.filter((x) => !b.includes(x)));
    const out = current.filter((x) => !removed.has(x));
    b.forEach((x, i) => {
      if (out.includes(x)) return;
      // 插在目标中它前面最近的、仍在结果里的那一条之后。
      let j = i - 1;
      while (j >= 0 && !out.includes(b[j])) j--;
      out.splice(j < 0 ? 0 : out.indexOf(b[j]) + 1, 0, x);
    });
    (next as Record<StepKey, unknown[]>)[k] = out;
  }
  return step.other ? { ...next, ...step.other[dir] } : next;
}

export const undoStep = (options: ProcessOptions, step: ManualStep) => shift(options, step, "before");
export const redoStep = (options: ProcessOptions, step: ManualStep) => shift(options, step, "after");

/** 改动处与前后各 context 字：去掉两边相同的部分，只留不同的一段；前后过长时用「…」截断。 */
export function diffSnippet(beforeText: string, afterText: string, context = 12) {
  // 按码点切，不把扩展区汉字或 emoji 的代理对切开。
  const before = Array.from(beforeText);
  const after = Array.from(afterText);
  let p = 0;
  while (p < before.length && p < after.length && before[p] === after[p]) p++;
  let s = 0;
  while (s < before.length - p && s < after.length - p && before[before.length - 1 - s] === after[after.length - 1 - s]) s++;
  const head = before.slice(0, p);
  const tail = before.slice(before.length - s);
  return {
    head: (head.length > context ? "…" : "") + head.slice(-context).join(""),
    removed: before.slice(p, before.length - s).join(""),
    added: after.slice(p, after.length - s).join(""),
    tail: tail.slice(0, context).join("") + (tail.length > context ? "…" : ""),
  };
}

/** 「修改记录」中的一条（一次操作）：文字、改动处、要跳到的行（没有时不能跳转）与还原这一条后的整理选项。 */
export interface ManualEntry {
  key: string;
  kind: "结构修改" | "正文修改" | "替换规则";
  text: string;
  /** 正文修改的改动处，显示时标出删去和加上的文字。 */
  diff?: ReturnType<typeof diffSnippet>;
  /** 要跳到的行与它是全书第几次出现；没有时不能跳转。 */
  line: { text: string; occurrence: number } | null;
  remove: (options: ProcessOptions) => ProcessOptions;
}

/**
 * 每次操作一条：重命名、「选中一部分设为章节」由一条正文修改和指向改后文字的结构修改组成，合成一条显示，
 * 还原时一起去掉（ADR 0008）。
 */
export function manualEntries(options: ProcessOptions): ManualEntry[] {
  const manual = options.lineOverrides.flatMap((key) => {
    const p = parseLineOverrideKey(key);
    return p?.manual ? [{ key, ...p }] : [];
  });
  const folded = new Set<string>();
  const edits = options.textEdits.map((edit, i): ManualEntry => {
    const parts = new Set(edit.text.split("\n").map((p) => p.trim()).filter(Boolean));
    const first = [...parts][0];
    const set = manual.find((m) => parts.has(m.text));
    for (const m of manual) if (parts.has(m.text)) folded.add(m.key);
    // 指向改后文字的手动结构修改（拆行后设为章节、重命名）一起还原，否则它们找不到那一行而失效（ADR 0008）。
    const remove = (o: ProcessOptions) => ({
      ...o,
      textEdits: o.textEdits.filter((e) => e !== edit),
      lineOverrides: o.lineOverrides.filter((key) => {
        const p = parseLineOverrideKey(key);
        return !(p?.manual && parts.has(p.text));
      }),
    });
    if (set) {
      // 如实写出会一起还原的两项：改过的文字与设成的类别。单行时通常是重命名，也可能是先改一段、后来把它设为章节。
      return {
        key: `text:${i}`,
        kind: "结构修改",
        text:
          parts.size === 1
            ? `把 ${quote(edit.line)} 改为 ${quote(set.text)} 并设为${LINE_KIND_TEXT[set.kind]}`
            : `从 ${quote(edit.line)} 拆出 ${quote(set.text)} 设为${LINE_KIND_TEXT[set.kind]}`,
        line: { text: set.text, occurrence: set.occurrence },
        remove,
      };
    }
    return {
      key: `text:${i}`,
      kind: "正文修改",
      text: first ? `把 ${quote(edit.line)} 改为 ${quote(edit.text.trim())}` : `删除 ${quote(edit.line)}`,
      diff: diffSnippet(edit.line, edit.text.trim()),
      // shortcut: 不知道改后的文字是第几次出现，跳到全书第一处；同文字的行多时可能跳错，需要时在修改里记下次序。
      line: first ? { text: first, occurrence: 0 } : null,
      remove,
    };
  });
  const structure = manual
    .filter((m) => !folded.has(m.key))
    .map(
      (m): ManualEntry => ({
        key: `line:${m.key}`,
        kind: "结构修改",
        text: `把 ${quote(m.text)} 设为${LINE_KIND_TEXT[m.kind]}`,
        line: { text: m.text, occurrence: m.occurrence },
        remove: (o) => ({ ...o, lineOverrides: o.lineOverrides.filter((k) => k !== m.key) }),
      }),
    );
  const rules = options.replaceRules.map((rule, i): ManualEntry => ({
    key: `rule:${i}`,
    kind: "替换规则",
    text: `全部 ${quote(rule.find)} 替换为 ${rule.replace ? quote(rule.replace) : "空（删除）"}`,
    line: null,
    remove: (o) => ({ ...o, replaceRules: o.replaceRules.filter((r) => r !== rule) }),
  }));
  // 最新的在前（#268）。shortcut: 没有记下操作时间，只在同一类之内按先后倒序，正文修改排在结构修改、替换规则之前；要严格按时间需要在修改里记时间。
  return [...edits.reverse(), ...structure.reverse(), ...rules.reverse()];
}

const decoded = new WeakMap<Uint8Array, string>();

/** 整理后正文中第 occurrence 个去掉首尾空白后等于 line 的行所在的章节（标题行算它开始的那一章）；找不到时为 null。 */
export function chapterOfLine(version: Pick<ProcessedVersion, "text" | "chapters">, line: string, occurrence = 0): number | null {
  // 修改记录逐条查章节时不必每条都解码全书（#268）。
  let text = decoded.get(version.text);
  if (text === undefined) decoded.set(version.text, (text = decoder.decode(version.text)));
  let seen = 0;
  for (let at = text.indexOf(line); at >= 0; at = text.indexOf(line, at + 1)) {
    const start = text.lastIndexOf("\n", at) + 1;
    const newline = text.indexOf("\n", at);
    if (text.slice(start, newline < 0 ? text.length : newline).trim() !== line || seen++ < occurrence) continue;
    const pos = new TextEncoder().encode(text.slice(0, start)).length;
    const c = version.chapters.find((ch) => ch.byteOffset + ch.byteLength >= pos) ?? version.chapters.at(-1);
    return c ? c.order : null;
  }
  return null;
}
