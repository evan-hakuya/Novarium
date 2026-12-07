// 手动修改（ADR 0008）：替换规则与按行定位的正文修改。只看整理后的正文，结构修改见 line-review.ts。

import { lineId, lineIds, lineOverrideKey, manualOverrideKey, parseLineOverrideKey, type LineKind } from "./line-review";
import {
  manualEditBytes,
  MAX_MANUAL_EDIT_BYTES,
  MAX_NUMBER_REVIEWS,
  MAX_REVIEW_KEY_LENGTH,
  MAX_REPLACE_RULE_LENGTH,
  MAX_REPLACE_RULES,
  MAX_TEXT_EDITS,
  type ProcessOptions,
  type ReplaceRule,
  type TextEdit,
} from "./options";

/** 按顺序执行替换规则。用 split/join：替换词中的「$&」等不会被当作替换模式。 */
export function applyReplaceRules(text: string, rules: readonly ReplaceRule[]): string {
  for (const { find, replace } of rules) text = text.split(find).join(replace);
  return text;
}

/**
 * 记录一条替换规则（查找替换的「全部替换」）。查找词为空、任一边超过长度上限或含换行时抛出（输入框应先挡住）；
 * 达到上限（条数或合计字节数）时返回 null。
 */
export function addReplaceRule(options: ProcessOptions, rule: ReplaceRule): ProcessOptions | null {
  const side = (s: string) => s.length <= MAX_REPLACE_RULE_LENGTH && !s.includes("\n");
  if (!rule.find || !side(rule.find) || !side(rule.replace)) throw new Error("invalid replace rule");
  // 完全相同的规则再记一条没有作用，只占上限。
  if (options.replaceRules.some((r) => r.find === rule.find && r.replace === rule.replace)) return options;
  if (options.replaceRules.length >= MAX_REPLACE_RULES) return null;
  const next = { ...options, replaceRules: [...options.replaceRules, { find: rule.find, replace: rule.replace }] };
  return manualEditBytes(next) > MAX_MANUAL_EDIT_BYTES ? null : next;
}

/** 第 occurrence 次出现（从 0 开始）、去掉首尾空白后为 line 的那一行；找不到时为 -1。 */
function findLine(trimmed: readonly string[], line: string, occurrence: number): number {
  let i = -1;
  for (let seen = 0; seen <= occurrence; seen++) {
    i = trimmed.indexOf(line, i + 1);
    if (i < 0) return -1;
  }
  return i;
}

/**
 * 第 at 行改为 text 后替换上去的行：每行沿用原行的缩进；原文按空行分段时，拆出的行之间也隔一个空行。
 * text 为空时删除这一行，前面已是空行（或在开头）时连同后面的空行一起删，不留下两个空行。
 */
function replacement(lines: readonly string[], at: number, text: string): { removed: number; added: string[] } {
  const parts = text
    .split("\n")
    .map((p) => p.trim())
    .filter(Boolean);
  const blankAfter = at + 1 < lines.length && !lines[at + 1]!.trim();
  if (parts.length === 0) return { removed: blankAfter && (at === 0 || !lines[at - 1]!.trim()) ? 2 : 1, added: [] };
  const lead = /^\s*/.exec(lines[at]!)![0];
  return { removed: 1, added: parts.flatMap((p, i) => (i > 0 && blankAfter ? ["", lead + p] : [lead + p])) };
}

/**
 * 按顺序套用正文修改：每条按前面的修改套用后的正文定位，所以同一行可以改了再改。
 * 返回修改后的正文与找不到那一行的修改（失效的手动修改）的下标。
 * 已知局限：前面一条失效后，后面按「第 N 次出现」定位的修改可能落到另一处同文字的行上，不会报失效。
 */
export function applyTextEdits(text: string, edits: readonly TextEdit[]): { text: string; orphans: number[] } {
  if (edits.length === 0) return { text, orphans: [] };
  const lines = text.split("\n");
  const trimmed = lines.map((l) => l.trim());
  const orphans: number[] = [];
  // shortcut: 每条修改都从头找一遍那一行；52 万行的书套用 5000 条约 3 秒、50 条约 0.1 秒。单次整理常超过 2 秒时改成按文字建索引（ADR 0008）。
  edits.forEach((edit, i) => {
    const at = findLine(trimmed, edit.line, edit.occurrence);
    if (at < 0) return void orphans.push(i);
    const { removed, added } = replacement(lines, at, edit.text);
    lines.splice(at, removed, ...added);
    trimmed.splice(at, removed, ...added.map((l) => l.trim()));
  });
  return { text: lines.join("\n"), orphans };
}

/** 结构修改与忽略记录中指向这些行的 key，改为指向新的行标识；新标识为 null（行被删除）时去掉这条。 */
function remapKeys(keys: readonly string[], moved: ReadonlyMap<string, string | null>): string[] {
  const out = keys.flatMap((key) => {
    const p = parseLineOverrideKey(key);
    if (!p || !moved.has(p.id)) return [key];
    const to = moved.get(p.id);
    if (!to) return [];
    const bar = to.indexOf("|");
    const occurrence = Number(to.slice(0, bar));
    const text = to.slice(bar + 1);
    return [p.manual ? manualOverrideKey(p.kind, text, occurrence) : lineOverrideKey(p.kind, text, occurrence)];
  });
  return [...new Set(out)];
}

/**
 * 记录一条正文修改。text 是整理预览中显示的正文（edit 按它定位）。
 * 修改会让一些行的出现次序变化（例如改掉两个同名行中的第一个），行级修正与忽略记录随之改用新的行标识：
 * 先设为章节、再重命名，结构修改仍然有效。删除一行时，指向它的修正一并去掉。
 * 达到上限（条数或总字节数）时返回 null；edit 指向的行不在 text 中时抛出。
 */
export const addTextEdit = (options: ProcessOptions, text: string, edit: TextEdit) => addTextEdits(options, text, [edit]);

/** 按顺序记录多条正文修改（「全部替换」，#254），每条按前面的修改套用后的正文定位；只拆一次全书。上限与出错同 addTextEdit。 */
export function addTextEdits(options: ProcessOptions, text: string, edits: readonly TextEdit[]): ProcessOptions | null {
  if (options.textEdits.length + edits.length > MAX_TEXT_EDITS) return null;
  let next = { ...options, textEdits: [...options.textEdits, ...edits] };
  if (manualEditBytes(next) > MAX_MANUAL_EDIT_BYTES) return null;
  const lines = text.split("\n");
  const trimmed = lines.map((l) => l.trim());
  for (const edit of edits) {
    const at = findLine(trimmed, edit.line, edit.occurrence);
    if (at < 0) throw new Error("edited line not found");
    const { removed, added } = replacement(lines, at, edit.text);
    // 只有文字与被改的旧行或新行相同的行，出现次序才会变；没有记录指向这些文字时不用逐行比对（大书约 0.2 秒，#235）。
    const affected = new Set([...trimmed.slice(at, at + removed), ...added.map((l) => l.trim())]);
    const touches = (key: string) => {
      const id = parseLineOverrideKey(key)?.id;
      return id !== undefined && affected.has(id.slice(id.indexOf("|") + 1));
    };
    if (next.lineOverrides.some(touches) || next.lineIgnores.some(touches)) {
      const after = [...lines];
      after.splice(at, removed, ...added);
      const idsBefore = lineIds(lines);
      const idsAfter = lineIds(after);
      const shift = added.length - removed;
      const moved = new Map<string, string | null>();
      idsBefore.forEach((id, i) => {
        if (!id) return;
        // 被改的那一行对应新文字的第一行；被删的行（含随之删掉的空行）没有对应。
        const j = i < at ? i : i === at ? (added.length ? at : null) : i < at + removed ? null : i + shift;
        const to = j === null ? null : idsAfter[j]!;
        if (to !== id) moved.set(id, to);
      });
      next = { ...next, lineOverrides: remapKeys(next.lineOverrides, moved), lineIgnores: remapKeys(next.lineIgnores, moved) };
    }
    lines.splice(at, removed, ...added);
    trimmed.splice(at, removed, ...added.map((l) => l.trim()));
  }
  return next;
}

/**
 * 结构修改（ADR 0008）：把第 occurrence 次出现的 text 这一行设为 kind，记成手动行级修正，替换这一行上已有的手动修正。
 * 设为 body 即取消分章或取消分卷。达到上限（条数或 key 长度）时返回 null。
 */
export function setLineKind(options: ProcessOptions, text: string, occurrence: number, kind: LineKind): ProcessOptions | null {
  const key = manualOverrideKey(kind, text, occurrence);
  const id = lineId(text, occurrence);
  const kept = options.lineOverrides.filter((k) => {
    const p = parseLineOverrideKey(k);
    return !(p?.manual && p.id === id);
  });
  if (kept.length >= MAX_NUMBER_REVIEWS || key.length > MAX_REVIEW_KEY_LENGTH) return null;
  return { ...options, lineOverrides: [...kept, key] };
}

/** 正文修改产生的行（去掉首尾空白），用于把手动改过的行排除在 AI 复核之外。 */
export const editedLineTexts = (edits: readonly TextEdit[] | undefined) =>
  new Set((edits ?? []).flatMap((e) => e.text.split("\n").map((p) => p.trim())).filter(Boolean));
