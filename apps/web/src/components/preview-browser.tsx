import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  manualEditBytes,
  MAX_MANUAL_EDIT_BYTES,
  MAX_REPLACE_RULES,
  MAX_TEXT_EDITS,
  NOTICE_WORDS,
  setLineKind, type ProcessOptions, type TitleKind } from "@novarium/core";
import { Link } from "@tanstack/react-router";
import { ChevronLeftIcon, ChevronRightIcon, CircleHelpIcon, HistoryIcon, PencilIcon, Redo2Icon, TriangleAlertIcon, Undo2Icon } from "lucide-react";
import { Popover } from "radix-ui";
import { ChapterBrowser, ChapterText, FoldedText, NeighbourText } from "@/components/chapter-browser";
import { NumberReviewPanel } from "@/components/number-review-panel";
import { STEPS } from "@/components/process-options-form";
import { TextSearch } from "@/components/text-search";
import type { MenuAction } from "@/components/row-menu";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { Tip } from "@/components/ui/tooltip";
import { useCan } from "@/lib/use-can";
import { cn } from "@/lib/utils";
import { useBarHeight } from "@/lib/phone-bar";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { LINE_KIND_TEXT, type AiReviewItem } from "@/lib/ai-review";
import {
  canReplaceHit,
  ownHit,
  chapterOfLine,
  EDIT_LIMIT_TEXT,
  editParagraph,
  manualEntries,
  manualStep,
  orphanEdits,
  quote,
  removeOrphans,
  redoStep,
  renameTitle,
  replaceAll,
  replaceHit,
  setSelectionKind,
  titleLineOf,
  undoStep,
  type LineRef,
  type ManualStep,
} from "@/lib/manual-edits";
import { isAdvisory, isAiItem, pendingOrders, reviewNumbers } from "@/lib/number-review";
import { chapterText, type ProcessedVersion } from "@/lib/process";

// 会让手动修改失效的整理选项，失效说明用这些名称写出原因（#263）。
const OPTION_LABELS: Partial<Record<keyof ProcessOptions, string>> = {
  ...Object.fromEntries(STEPS.map((s) => [s.key, s.label])),
  specialStart: "强制分段的行首文本",
  filterWords: "过滤词表",
  filterMaxLineLength: "过滤阈值",
  chapterPattern: "本书的章节正则",
  chapterPatternMode: "只用本书正则",
  numberFixes: "章节异常的修复",
  replaceRules: "替换规则",
};

/** 失效说明（#orphan-edits）滚到眼前并聚焦。 */
export const showOrphanPanel = () => {
  const h = document.getElementById("orphan-edits");
  h?.scrollIntoView({ block: "start" });
  h?.focus({ preventScroll: true });
};

/** 页面底部与步骤栏里的「还有 N 处失效的手动修改」：和失效区同色（琥珀），点了去失效说明（#276、#282）。 */
export function StaleLink({ count, onClick = showOrphanPanel }: { count: number; onClick?: () => void }) {
  return (
    <button type="button" className="text-amber-700 underline underline-offset-2 pointer-coarse:py-1 dark:text-amber-400" onClick={onClick}>
      还有 {count} 处失效的手动修改
    </button>
  );
}

const NO_AI_ITEMS: AiReviewItem[] = [];

/** 撤销栈最多保留的步数（ADR 0008）。 */
const MAX_UNDO = 100;

/** 标题的最长字数：再长就不像标题了，也接近行级修正 key 的长度上限。 */
const MAX_TITLE_INPUT = 100;

/**
 * 浏览本地整理结果：章节序号异常的处理与章节正文。
 * 修复会改变正文顺序，由调用方重新整理（onChangeOptions）；忽略只改记录（onPatchOptions）。
 */
export function PreviewBrowser({
  version,
  options,
  onChangeOptions,
  onPatchOptions,
  aiItems = NO_AI_ITEMS,
  aiAvailable = false,
  toolbar,
  disabled,
  editable = false,
  initialEditing = false,
  initialChapter,
  initialSpot,
  onEditingChange,
  exitFocus,
  saveAction,
  applyLabel = "导入这本书",
}: {
  version: ProcessedVersion;
  options: ProcessOptions;
  onChangeOptions: (next: ProcessOptions) => void;
  onPatchOptions: (next: ProcessOptions) => void;
  /** AI 复核结果，与章节序号异常一起显示。 */
  aiItems?: AiReviewItem[];
  /** AI 复核是否已开启。未开启时提示正文中独立请假条/公告短行的存在。 */
  aiAvailable?: boolean;
  toolbar?: ReactNode;
  disabled?: boolean;
  /** 显示「编辑」开关（ADR 0008）；批量导入不支持编辑。 */
  editable?: boolean;
  /** 打开时就进入编辑模式（书详情页的「编辑」入口）。 */
  initialEditing?: boolean;
  /** 打开时直接到这一章的正文（从阅读客户端过来，#425）。 */
  initialChapter?: number;
  /** initialChapter 里要落到的一段，短暂标出（#436）；没有时停在本章开头。 */
  initialSpot?: () => { start: number; end: number } | null;
  /** 编辑开关变化时通知调用方，用来收起整理选项（#243）。 */
  onEditingChange?: (editing: boolean) => void;
  /**
   * 手机上保存不在编辑栏里时传入（导入页）：手机编辑时状态后面提示「退出编辑后…」，退出编辑后焦点落到它返回的按钮（#285）。
   */
  exitFocus?: () => HTMLElement | null | undefined;
  /** 页面的保存动作（如「保存为新版本」），编辑时放进编辑工具栏，滚到哪里都够得着（#249）。 */
  saveAction?: ReactNode;
  /** 让修改生效的动作名，写在退出编辑后的提示里（#268）。 */
  applyLabel?: string;
}) {
  const can = useCan();
  // 只在打开时用一次：之后重新整理，不再跳回去。
  const [arrival] = useState(initialChapter);
  // 位置只对打开时的正文有效；离开那一段后不再标出。
  const [landing, setLanding] = useState(() => {
    const spot = arrival === undefined ? null : initialSpot?.();
    return spot ? { ...spot, version } : null;
  });
  const arriving = useRef(arrival !== undefined);
  const [selected, setSelected] = useState(arrival ?? 0);
  const [reveal, setReveal] = useState(0);
  const [editing, setEditing] = useState(editable && initialEditing);
  useEffect(() => {
    onEditingChange?.(editing);
    // 预览卸载（如换了文件）时告诉调用方已经不在编辑，别让整理选项一直收着。
    return () => onEditingChange?.(false);
  }, [editing, onEditingChange]);
  // 「修改记录」抽屉。
  const [historyOpen, setHistoryOpen] = useState(false);
  // 从「查看用量」打开时，用量不到 80% 也写出来；关掉抽屉就不再显示（#269）。
  const [usageAsked, setUsageAsked] = useState(false);
  // 从抽屉跳转时，关闭抽屉不把焦点还给「修改记录」按钮，焦点留给跳到的那一段。
  const jumpingFromHistory = useRef(false);
  // 编辑工具栏上固定位置的状态：刚做了什么、整理中、达到上限（#241）。读屏会读出变化。
  // find：刚设为标题的那一行，状态旁给「查看」跳过去（#263）。
  const [status, setStatus] = useState<{ text: string; error?: boolean; find?: string; limit?: boolean } | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const phoneBarRef = useRef<HTMLDivElement>(null);
  useBarHeight(toolbarRef, editing, "--edit-bar-h");
  useBarHeight(phoneBarRef, editing, "--phone-edit-bar-h");
  // 提示按指针类型写：触屏上没有右键和快捷键（#242）。
  const touch = matchMedia("(pointer: coarse)").matches;
  const mac = /Mac/.test(navigator.platform);
  // 正在重命名的章节或卷。
  const [renaming, setRenaming] = useState<{ at: LineRef; kind: TitleKind; name: string } | null>(null);
  // 本页的撤销与重做（ADR 0008）：刷新或离开页面后清空。每步只记手动修改相关的几项，撤销时不动之后的异常处理与 AI 修正。
  const [history, setHistory] = useState<{ past: ManualStep[]; future: ManualStep[] }>({ past: [], future: [] });
  /** 记录一次手动修改（一步，可撤销）；达到上限时提示，不记录。 */
  const apply = (next: ProcessOptions | null, done: string, find?: string): boolean => {
    if (!next) {
      setStatus({ text: `${EDIT_LIMIT_TEXT}，这次修改没有记录。`, error: true, limit: true });
      return false;
    }
    // 没有变化（如全部替换一处也换不了）不记成一步。
    if (next === options) return false;
    setStatus({ text: done, find });
    setHistory((h) => ({ past: [...h.past, manualStep(options, next)].slice(-MAX_UNDO), future: [] }));
    onChangeOptions(next);
    return true;
  };
  const canUndo = editing && !disabled && history.past.length > 0;
  const canRedo = editing && !disabled && history.future.length > 0;
  const undo = () => {
    const step = history.past.at(-1);
    if (!step || !canUndo) return;
    setStatus({ text: "已撤销上一步" });
    setHistory((h) => ({ past: h.past.slice(0, -1), future: [...h.future, step] }));
    onChangeOptions(undoStep(options, step));
  };
  const redo = () => {
    const step = history.future.at(-1);
    if (!step || !canRedo) return;
    setStatus({ text: "已重做" });
    setHistory((h) => ({ past: [...h.past, step], future: h.future.slice(0, -1) }));
    onChangeOptions(redoStep(options, step));
  };
  // Ctrl/⌘+Z 撤销，Ctrl/⌘+Shift+Z 或 Ctrl+Y 重做；在输入框里时交给输入框自己的撤销。
  const keys = useRef({ undo, redo });
  keys.current = { undo, redo };
  useEffect(() => {
    if (!editing) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      // Ctrl/⌘+F 聚焦搜索框，Ctrl/⌘+H 聚焦「替换为」（没有搜索结果时聚焦搜索框）；只在编辑模式下接管（#260）。
      const key = e.key.toLowerCase();
      // 有弹窗（修改记录、重命名、确认框）时交给浏览器：焦点移不到弹窗后面。
      const dialogOpen = !!document.querySelector('[role="dialog"], [role="alertdialog"]');
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (key === "f" || key === "h") && !dialogOpen) {
        const box = toolbarRef.current;
        const search = box?.querySelector<HTMLInputElement>('input[type="search"]');
        const replace = box?.querySelector<HTMLInputElement>('input[aria-label="替换为"]');
        const target = key === "h" ? (replace ?? search) : search;
        if (!target) return;
        e.preventDefault();
        target.focus();
        target.select();
        return;
      }
      const t = e.target as HTMLElement | null;
      if (!(e.ctrlKey || e.metaKey) || e.altKey || t?.closest("input, textarea, [contenteditable]")) return;
      if (key === "z" && !e.shiftKey) keys.current.undo();
      else if ((key === "z" && e.shiftKey) || (key === "y" && !e.metaKey)) keys.current.redo();
      else return;
      e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [editing]);
  const entries = useMemo(() => manualEntries(options), [options]);
  // 改过的段一直标出；工具栏可以按章节顺序逐处跳过去（#268）。同一章内按修改的先后，最新的在前。
  const edited = useMemo(() => new Set(options.textEdits.flatMap((e) => e.text.split("\n").map((p) => p.trim()).filter(Boolean))), [options.textEdits]);
  const editStops = useMemo(() => {
    if (!editing) return [];
    const stops = entries.flatMap((e) => {
      const order = e.line ? chapterOfLine(version, e.line.text, e.line.occurrence) : null;
      return order === null ? [] : [{ line: e.line!, order }];
    });
    return stops.sort((a, b) => a.order - b.order);
  }, [editing, entries, version]);
  const [editStop, setEditStop] = useState(-1);
  // 修改增减或重新进入编辑后从头数起，旧下标不再指向原来那一处。
  const [stopsFor, setStopsFor] = useState(editStops);
  if (stopsFor !== editStops) {
    setStopsFor(editStops);
    setEditStop(-1);
  }
  // 修改记录逐条写出所在章节；只在抽屉打开时算。
  const entryChapters = useMemo(
    () => (historyOpen ? entries.map((e) => (e.line ? chapterOfLine(version, e.line.text, e.line.occurrence) : null)) : []),
    [historyOpen, entries, version],
  );
  // 用量（0–1）取三项中最高的；到 80% 才在抽屉里显示（#260）。
  const usage = historyOpen
    ? Math.max(options.textEdits.length / MAX_TEXT_EDITS, options.replaceRules.length / MAX_REPLACE_RULES, manualEditBytes(options) / MAX_MANUAL_EDIT_BYTES)
    : 0;
  const nearLimit = usage >= 0.8 || usageAsked;
  const usageFull = usage >= 1;
  const jumpToLine = (line: { text: string; occurrence: number }) => {
    const order = chapterOfLine(version, line.text, line.occurrence);
    if (order === null) return;
    setSelected(order);
    setTarget({ order, line: line.text });
    setReveal((n) => n + 1);
  };
  const rowActions = ({ kind, index }: { kind: "chapter" | "volume"; index: number }): MenuAction[] => {
    const chapter = version.chapters[index]!;
    const at = titleLineOf(version, chapter, kind);
    const off = !at || !!disabled;
    // 写明改了哪一行、结果去了哪里（#260）。
    const name = kind === "volume" ? chapter.volume! : chapter.title;
    const done = (to: TitleKind | "body") =>
      to !== "body"
        ? `已把「${name}」设为${LINE_KIND_TEXT[to]}`
        : kind === "volume"
          ? `已取消分卷「${name}」`
          : index > 0
            ? `已把「${name}」并入上一章`
            : `已取消分章「${name}」`;
    const set = (to: TitleKind | "body") => apply(setLineKind(options, at!.line, at!.occurrence, to), done(to));
    const rename = (titleKind: TitleKind) => setRenaming({ at: at!, kind: titleKind, name: at!.line });
    if (kind === "volume") {
      return [
        { label: "重命名", disabled: off, onSelect: () => rename("volume") },
        { label: "取消分卷", disabled: off, onSelect: () => set("body") },
      ];
    }
    return [
      { label: "重命名", disabled: off, onSelect: () => rename(chapter.notice ? "notice" : "chapter") },
      { label: "取消分章（并入上一章）", disabled: off, onSelect: () => set("body") },
      // 作者公告章节给出反向的操作，不放一个灰掉的「设为作者公告」（#274）。
      chapter.notice
        ? { label: "设为章节", disabled: off, onSelect: () => set("chapter") }
        : { label: "设为作者公告", disabled: off, onSelect: () => set("notice") },
      { label: "设为分卷", disabled: off, onSelect: () => set("volume") },
    ];
  };
  // 最近一次跳转要高亮的行或搜索结果；只在跳转到的那一章显示，换章后不再显示。
  // open：没有高亮时，窄屏也直接打开正文（搜索命中章节标题）。
  // keepFocus：从「上一处 / 下一处」跳转，焦点留在按钮上。
  /** 跳转目标；seam 为真时正文对照前后文（从章节序号异常跳来，#327）。 */
  const [target, setTarget] = useState<{ order: number; line?: string | { start: number; end: number }; open?: boolean; keepFocus?: boolean; seam?: boolean } | undefined>(
    arrival === undefined ? undefined : { order: arrival, open: true },
  );
  const textOf = useCallback((order: number) => chapterText(version.text, version.chapters[order]!), [version]);
  // 搜索范围：全书，或只搜当前选中的章（#356）；跟着选中的章走，换章后按原搜索词重新查找。
  const [searchScope, setSearchScope] = useState<"book" | "chapter">("book");
  const scopedChapters = useMemo(
    () => (searchScope === "book" ? version.chapters : version.chapters.filter((c) => c.order === selected)),
    [searchScope, version.chapters, selected],
  );
  // 编辑模式下正常显示整章，对照只用于阅读。
  const seamAt = (order: number) => !editing && target?.seam === true && target.order === order;
  const openSeam = (order: number) => {
    setSelected(order);
    setTarget({ order, seam: true });
    setReveal((n) => n + 1);
  };
  // 重新整理后搜索结果的位置指向旧正文，不再高亮。
  const [shownVersion, setShownVersion] = useState(version);
  if (shownVersion !== version) {
    setShownVersion(version);
    setTarget(undefined);
  }
  const items = useMemo(() => [...reviewNumbers(version.chapters, options), ...aiItems], [version.chapters, options, aiItems]);
  const pendingCount = items.filter((i) => i.status === "pending").length;
  // 挡住导入的异常所在章节标为警告，只供参考的标为提示。
  const flagged = useMemo(() => pendingOrders(items.filter((i) => !isAdvisory(i))), [items]);
  const noted = useMemo(() => pendingOrders(items.filter(isAdvisory)), [items]);
  // 有待处理的序号异常的章节，底栏给出「对照前后文」开关（#329）。
  const comparable = useMemo(() => pendingOrders(items.filter((i) => !isAiItem(i))), [items]);
  const orphans = useMemo(() => orphanEdits(options, version.orphans), [options, version.orphans]);
  const staleKeys = useMemo(() => new Set(orphans.flatMap((o) => o.keys)), [orphans]);
  // 最近一次没有失效修改的整理选项（options 与 version 同步，由调用方传入整理这一版所用的选项）。
  // 改了某项选项让手动修改失效时，说明是哪一项，并可以只把这几项改回去（#263）。
  const [lastGood, setLastGood] = useState(options);
  if (orphans.length === 0 && !disabled && lastGood !== options) setLastGood(options);
  const culprits = orphans.length > 0 ? (Object.keys(OPTION_LABELS) as (keyof ProcessOptions)[]).filter((k) => JSON.stringify(lastGood[k]) !== JSON.stringify(options[k])) : [];
  // 走撤销栈：改回的选项记在这一步里，撤销时一起改回去（#276）。
  const restoreOptions = () => apply({ ...options, ...Object.fromEntries(culprits.map((k) => [k, lastGood[k]])) }, `已恢复整理选项${undoHint}`);
  // 撤销只在编辑模式下有入口；不在编辑时不说「可撤销」。
  const undoHint = editing ? "，可撤销" : "";
  // 失效说明在工具栏上方，宽屏吸顶时可能已滚出视野；工具栏里的提醒点「查看」滚回去（#254）。
  const orphansRef = useRef<HTMLHeadingElement>(null);
  // 「编辑说明」弹层：关掉时焦点已在弹层外别处，就不还给「?」。
  const helpRef = useRef<HTMLDivElement>(null);
  const leaveNoteCount = useMemo(
    () =>
      aiAvailable
        ? 0
        : version.candidates.filter((c) => c.rule === "body" && c.suspicious && NOTICE_WORDS.test(c.text)).length,
    [aiAvailable, version.candidates],
  );

  // 重新整理后章节可能变少，越界时回到第一章。
  useEffect(() => {
    if (selected >= version.chapters.length) setSelected(0);
  }, [version.chapters.length, selected]);

  // 进入编辑模式（含从书详情页的「编辑」进来）时，把编辑区滚到视口顶部。
  // 调用方在收到 onEditingChange 后才收起上方的整理选项；等它渲染完（两帧）再滚，免得滚好后上方变短、编辑区往上跳。
  useEffect(() => {
    if (!editing) return;
    let frame = requestAnimationFrame(() => {
      // 手机上滚到吸顶小栏（它在工具栏上方），宽屏滚到工具栏；隐藏的那个没有 offsetParent。
      frame = requestAnimationFrame(() => {
        if (arriving.current) {
          arriving.current = false;
          setReveal((n) => n + 1);
        } else (phoneBarRef.current?.offsetParent ? phoneBarRef : toolbarRef).current?.scrollIntoView({ block: "start" });
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [editing]);
  // 操作失败（如达到上限）优先显示，不被失效提醒盖掉。
  // 失效挡住保存：宽屏把提醒放在变灰的保存按钮旁边，不放到状态行（#286）。
  const staleNotice = !disabled && orphans.length > 0 && !status?.error;
  const statusText = staleNotice ? (
    <span role="alert" className="flex min-w-0 items-center gap-1 text-xs text-amber-700 dark:text-amber-400">
      <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
      {/* 工具栏里只写一短行，完整说明在上方的失效区；长了会把宽屏工具栏撑乱（#263、#277）。 */}
      <span className="whitespace-nowrap">{orphans.length} 处失效</span>
      <Button
        size="xs"
        variant="outline"
        className="pointer-coarse:h-11"
        onClick={() => {
          orphansRef.current?.scrollIntoView({ block: "start" });
          orphansRef.current?.focus();
        }}
      >
        查看
      </Button>
    </span>
  ) : (
    // 上限错误是操作失败，用 alert 读出来，不截断；其余状态用 polite 的 status。
    <span
      role={status?.error ? "alert" : "status"}
      aria-label="编辑状态"
      aria-live={status?.error ? undefined : "polite"}
      title={status?.text}
      // 宽屏单独占工具栏下方一行，不挤按钮（#284）。
      className={cn("min-w-0 text-xs text-muted-foreground", status?.error ? "text-destructive" : "md:line-clamp-1")}
    >
      {disabled
        ? "整理中…"
        : status?.text}
    </span>
  );
  // 上限错误给出下一步：打开修改记录看用量、还原用不着的修改（#269）。
  const stepEdit = (step: 1 | -1) => {
    const n = editStops.length;
    const i = editStop < 0 ? (step > 0 ? 0 : n - 1) : (((editStop + step) % n) + n) % n;
    setEditStop(i);
    jumpToLine(editStops[i]!.line);
  };
  const statusLimit = !disabled && status?.limit ? (
    <Button size="xs" variant="outline" className="shrink-0 pointer-coarse:h-11"
      onClick={() => {
        setUsageAsked(true);
        setHistoryOpen(true);
      }}
    >
      查看用量
    </Button>
  ) : null;
  const statusFind = !disabled && status?.find && !orphans.length ? (
    // shortcut: 跳到这段文字第一次出现的位置，同一行出现多次时可能不是刚设的那一处；真遇到再带上 occurrence。
    <Button size="xs" variant="outline" className="pointer-coarse:h-11" onClick={() => jumpToLine({ text: status.find!, occurrence: 0 })}>
      查看
    </Button>
  ) : null;
  // 手机上撤销、重做放在吸顶小栏，宽屏放在编辑工具栏里；同一时间只显示一组。
  // 宽屏带文字、与工具栏其他按钮同高；触屏放大到 44px（#250）。
  const undoRedo = (size: "default" | "icon") => {
    const touch = size === "icon" ? "pointer-coarse:size-11" : "pointer-coarse:h-11";
    return (
      <>
        <Button variant="outline" size={size} className={touch} aria-label="撤销上一步" title="撤销（Ctrl+Z）" disabled={!canUndo} onClick={undo}>
          <Undo2Icon aria-hidden />
          {size === "default" && "撤销"}
        </Button>
        <Button variant="outline" size={size} className={touch} aria-label="重做上一步" title="重做（Ctrl+Shift+Z）" disabled={!canRedo} onClick={redo}>
          <Redo2Icon aria-hidden />
          {size === "default" && "重做"}
        </Button>
      </>
    );
  };

  const editToggle = (className?: string | false) => (
    <Button
      variant={editing ? "default" : "outline"}
      className={cn("pointer-coarse:h-11", className)}
      aria-pressed={editing}
      // 读屏名字跟着看得见的文字走（WCAG 2.5.3），按下状态由 aria-pressed 表达（#285）。
      data-edit-toggle
      onClick={() => {
        setEditing(!editing);
        setStatus(null);
        // 对照只用于阅读：进入编辑就退出对照，退出编辑后不再冒出来（#327）。
        if (target?.seam) setTarget(undefined);
        // 手机上开关在工具栏与吸顶小栏之间换位置：焦点跟到看得见的那个，键盘和读屏不用从头找（#256）。
        // 只在焦点真的丢了（落在 body 或隐藏的元素上）时才移，不抢走之后已经放到别处的焦点。
        // 手机导入页退出编辑：步骤栏要等调用方收到 onEditingChange 后才回来，两帧后把焦点交给下一步（#285）。
        const refocus = () => {
          const active = document.activeElement as HTMLElement | null;
          if (active && active !== document.body && active.offsetParent) return;
          [...document.querySelectorAll<HTMLElement>("[data-edit-toggle]")].find((el) => el.offsetParent)?.focus({ preventScroll: true });
        };
        const exit = editing && exitFocus;
        if (exit && phoneBarRef.current?.offsetParent)
          return void requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              const el = exit();
              if (el?.offsetParent) el.focus();
              else refocus();
            }),
          );
        requestAnimationFrame(refocus);
      }}
    >
      <PencilIcon aria-hidden />
      {/* 编辑时写动作，第一次来也知道点它退出（#260）。 */}
      {/* 「完成编辑」像是已经保存；修改要导入或保存后才生效（#268）。 */}
      {editing ? "退出编辑" : "编辑"}
    </Button>
  );

  return (
    <div className="flex flex-col gap-4">
      {orphans.length > 0 && (
        <section aria-labelledby="orphan-edits" className="flex flex-col gap-2 rounded-lg border border-amber-500/50 p-3 text-sm">
          <h3 id="orphan-edits" ref={orphansRef} tabIndex={-1} className="flex scroll-mt-2 items-center gap-1.5 font-medium text-amber-700 outline-none dark:text-amber-400">
            <TriangleAlertIcon aria-hidden className="size-4" />
            失效的手动修改 {orphans.length} 处
          </h3>
          <p className="text-xs text-muted-foreground">
            {culprits.length > 0
              ? `改了「${culprits.map((k) => OPTION_LABELS[k]).join("」「")}」后，找不到这些修改原来指向的那一行。改回去，修改就会恢复；也可以放弃这些修改${editing ? "（可以撤销）" : ""}。`
              : `找不到这些修改原来指向的那一行（整理选项、替换规则或原稿改过）。放弃后才能保存${editing ? "（可以撤销）" : ""}，需要时在正文中重新修改。`}
          </p>
          <div className="flex flex-wrap gap-2">
            {culprits.length > 0 && (
              <Button size="sm" className="pointer-coarse:h-11" disabled={disabled} onClick={restoreOptions}>
                恢复刚才的整理选项
              </Button>
            )}
            {orphans.length > 1 && (
              <Button size="sm" variant="outline" className="pointer-coarse:h-11" disabled={disabled} onClick={() => apply(removeOrphans(options, orphans), `已放弃 ${orphans.length} 处失效的修改${undoHint}`)}>
                全部放弃
              </Button>
            )}
          </div>
          <ul className="flex flex-col gap-1">
            {orphans.map((o) => (
              <li key={o.key} className="flex items-center justify-between gap-3">
                <span className="min-w-0 break-all">{o.text}</span>
                <Button size="xs" variant="outline" className="pointer-coarse:h-11" disabled={disabled} onClick={() => apply(o.remove(options), `已放弃一处失效的修改${undoHint}`)}>
                  放弃这条修改
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {/* 编辑时异常面板收成一行，编辑器上方的高度不随处理异常或修改而变（#243）。 */}
      {editing ? (
        // 手机上没有待处理时不显示这一行，给正文腾地方（#249）。
        <p className={cn("flex min-h-9 items-center rounded-lg border px-3 py-1.5 text-sm text-muted-foreground", pendingCount === 0 && "max-md:hidden")}>
          章节异常：{pendingCount > 0 ? `${pendingCount} 条待处理` : "没有待处理"}。退出编辑后查看和处理。
        </p>
      ) : (
      <NumberReviewPanel
        items={items}
        chapterTitle={(order) => version.chapters[order]?.title ?? `#${order}`}
        onJump={(order, line) => {
          setSelected(order);
          // 序号异常（不带行）对照前后文；AI 复核结果高亮那一行。
          setTarget({ order, line, seam: !line });
          setReveal((n) => n + 1);
        }}
        options={options}
        onChangeOptions={onChangeOptions}
        onPatchOptions={onPatchOptions}
        toolbar={toolbar}
        note={
          leaveNoteCount > 0 && can("owner") ? (
            <p className="text-xs text-muted-foreground">
              正文中发现 {leaveNoteCount} 处疑似请假条或作者公告短行，未开启 AI 功能时会保留在正文中；可在
              <Link to="/settings" className="underline underline-offset-2 hover:text-foreground">
                设置
              </Link>
              中开启 AI 功能，将其拆分为作者公告章节。
            </p>
          ) : undefined
        }
        disabled={disabled}
      />
      )}
      {editing && (
        // 手机上编辑开关、修改记录、状态、撤销、重做与保存并成一条吸顶小栏：看章节列表和看正文时都在眼前，
        // 正文前面少占一行（#249、#256）。进入编辑时滚到这里。
        <div ref={phoneBarRef} className="sticky top-0 z-20 -mx-6 -my-2 flex min-h-12 flex-wrap items-center gap-1 border-b bg-background/95 px-6 py-1.5 backdrop-blur md:hidden">
          {editToggle()}
          <Button variant="outline" size="icon" className="w-auto gap-1 px-2 pointer-coarse:h-11" aria-label={`修改记录 (${entries.length})`} onClick={() => setHistoryOpen(true)}>
            <HistoryIcon aria-hidden />
            {/* 只有图标和数字看不懂，写出「记录」（#268）。 */}
            记录 {entries.length}
          </Button>
          {/* 普通状态最多两行；错误和失效提醒不截断。失效提醒换到第二行整行显示，不把「查看」和撤销挤出屏幕（#277）。 */}
          <div className={cn("min-w-0 flex-1", !(status?.error || orphans.length) && "line-clamp-2", orphans.length > 0 && !disabled && !status?.error && "order-last basis-full")}>
            {statusText}
            {/* 改完一段后也一直提示，不被状态盖掉；放在状态外，不进读屏的状态播报（#285）。 */}
            {!disabled && !status?.error && !orphans.length && exitFocus && entries.length > 0 && (
              <span data-exit-hint className="text-xs text-muted-foreground">
                {status?.text && " · "}退出编辑后{applyLabel}
              </span>
            )}
          </div>
          {statusFind}
          {statusLimit}
          {undoRedo("icon")}
          {saveAction}
        </div>
      )}
      {/* 编辑工具栏：编辑开关、搜索替换、撤销重做与状态。编辑时在宽屏吸顶，进入编辑时滚到这里（#241）。 */}
      <div
        ref={toolbarRef}
        className={cn("flex scroll-mt-2 flex-wrap items-start gap-2", editing && "md:sticky md:top-0 md:z-20 md:-mx-2 md:border-b md:bg-background md:px-2 md:py-2")}
      >
        {editable && editToggle(editing && "max-md:hidden")}
        {/* 「修改记录」和逐处看修改的上一处/下一处是一个分段按钮，不和搜索的上一处/下一处混（#278）。 */}
        {/* 手机上拆开排（编辑时这两个都不在这里），不多出一个空的弹性项。 */}
        <div className="flex max-md:contents">
          {editable && (editing || entries.length > 0) && (
            <Button variant="outline" className={cn("pointer-coarse:h-11", editing && "max-md:hidden", editing && editStops.length > 0 && "md:rounded-r-none")} onClick={() => setHistoryOpen(true)}>
              <HistoryIcon aria-hidden />
              修改记录 ({entries.length})
            </Button>
          )}
          {editing && editStops.length > 0 && (
            <div role="group" aria-label="逐处查看修改" className="flex max-md:hidden">
              {/* 写出位置、用左右箭头，和搜索的上下箭头一眼分开（#284）。「位置」数的是能跳到的地方，和修改记录的条数口径不同。 */}
              <Button variant="outline" size="icon" aria-label="前一处修改" title="前一处修改" className="-ml-px rounded-none" onClick={() => stepEdit(-1)}>
                <ChevronLeftIcon aria-hidden />
              </Button>
              <span className="-ml-px inline-flex h-8 items-center border-y border-input px-2 text-xs whitespace-nowrap tabular-nums text-muted-foreground pointer-coarse:h-11">
                位置 {editStop >= 0 && editStop < editStops.length ? editStop + 1 : "–"}/{editStops.length}
              </span>
              <Button variant="outline" size="icon" aria-label="后一处修改" title="后一处修改" className="-ml-px rounded-l-none" onClick={() => stepEdit(1)}>
                <ChevronRightIcon aria-hidden />
              </Button>
            </div>
          )}
        </div>
        {!editing && editable && entries.length > 0 && (
          // 和按钮同高、在这一行里居中：工具栏顶部对齐，搜索下方出现状态行时这行字不跟着下沉。
          <p className="flex h-8 items-center text-xs whitespace-nowrap text-muted-foreground pointer-coarse:h-11">
            {entries.length} 条修改，{applyLabel}后生效
          </p>
        )}
        {/* 宽屏编辑时用竖线分出三组：编辑与修改记录、查找替换、撤销与保存（#270）。 */}
        {editing && <div aria-hidden className="h-6 w-px self-center bg-border max-md:hidden" />}
        {/* 手机上搜索独占一行，不和编辑开关挤在一起；编辑时宽屏拆进工具栏，替换栏占第二行（#255）。 */}
        <div className={cn("min-w-0 flex-1 max-md:basis-full", editing && "md:contents")}>
          <TextSearch
            chapters={scopedChapters}
            textOf={textOf}
            scope={searchScope === "chapter" ? String(selected) : "*"}
            before={
              <span className="shrink-0">
                <Segmented
                  label="搜索范围"
                  options={[
                    { value: "book", label: "全书" },
                    // 悬停「本章」写明是哪一章。
                    {
                      value: "chapter",
                      label: (
                        <Tip text={`本章：${version.chapters[selected]?.title ?? ""}`}>
                          <span>本章</span>
                        </Tip>
                      ),
                    },
                  ]}
                  value={searchScope}
                  onChange={setSearchScope}
                />
              </span>
            }
            onJump={(hit, keepFocus) => {
              setSelected(hit.order);
              setTarget({ order: hit.order, line: hit.kind === "body" ? { start: hit.start, end: hit.end } : undefined, open: true, keepFocus });
              setReveal((n) => n + 1);
            }}
            replace={
              editing
                ? {
                    disabled,
                    canReplace: (hit, query, replacement) => canReplaceHit(version, hit, query, replacement),
                    isOwn: (hit, query, replacement) => ownHit(version, hit, query, replacement),
                    onReplace: (hit, query, replacement) => {
                      const next = replaceHit(options, version, hit, query, replacement);
                      return next !== undefined && apply(next, "已替换 1 处");
                    },
                    // 一次性：每处各记一条正文修改，一步撤销（#254）。
                    onReplaceAll: (query, replacement) =>
                      apply(
                        replaceAll(options, version, query, replacement, searchScope === "chapter" ? selected : undefined),
                        replacement ? `已全部替换「${query}」为「${replacement}」` : `已全部删除「${query}」`,
                      ),
                  }
                : undefined
            }
          />
        </div>
        {editing && (
          // 整组不被压窄：放不下时换到下一行，不压到搜索上（#277）。
          <div className="flex shrink-0 items-center gap-2 max-md:hidden">
            <div aria-hidden className="h-6 w-px bg-border" />
            {undoRedo("default")}
            {staleNotice && statusText}
            {saveAction}
          </div>
        )}
        {editing && (
          // 状态单独一行放在最下（替换栏之后），固定高度，出现和消失时工具栏不跳（#284）。
          <div className="order-last flex min-h-6 basis-full items-center gap-2 max-md:hidden">
            {!staleNotice && statusText}
            {statusFind}
            {statusLimit}
          </div>
        )}
      </div>
      {editing && (
        // 只留一行动作提示；机制说明收进「?」（#242）。
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          <p>
            {touch
              ? "点一段修改 · 选中文字可设为标题 · 点章节旁的「⋯」打开菜单"
              : "点一段修改；选中文字可设为章节、分卷或作者公告；章节列表中右键或点「⋯」重命名、取消分章。"}
          </p>
          <Popover.Root>
            <Popover.Trigger asChild>
              <Button variant="ghost" size="icon" className="size-7 shrink-0 pointer-coarse:size-11" aria-label="编辑说明">
                <CircleHelpIcon aria-hidden />
              </Button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                // 关掉后焦点已经去了别处（如刚按 Ctrl+F 到搜索框）就不抢回「?」。
                ref={helpRef}
                onCloseAutoFocus={(e) => {
                  const el = document.activeElement;
                  if (el && el !== document.body && !helpRef.current?.contains(el)) e.preventDefault();
                }}
                align="start"
                sideOffset={4}
                collisionPadding={8}
                className="z-50 flex max-w-sm flex-col gap-2 rounded-xl border bg-popover p-3 text-sm text-popover-foreground shadow-lg"
              >
                <p>每次修改后会重新整理预览。导入这本书或保存为新版本之后，修改才生效。</p>
                <p>
                  撤销、重做最多 {MAX_UNDO} 步，刷新页面后清空{touch ? "" : "（Ctrl+Z、Ctrl+Shift+Z）"}。每一处修改都在「修改记录」中，可以逐条还原。
                </p>
                <p>
                  「替换」只改选中的一处，替换后整段为空时会删除这一段。「全部替换」把现在找到的每一处都改掉，撤销一次就全部退回。
                  {/* macOS 上 ⌘H 是系统的「隐藏」，页面收不到，只写 ⌘F。 */}
                  {!touch && (mac ? "⌘F 跳到搜索框。" : "Ctrl+F 跳到搜索框，Ctrl+H 跳到「替换为」。")}
                </p>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>
      )}
      <ChapterBrowser
        chapters={version.chapters}
        selected={selected}
        onSelect={(order) => {
          setSelected(order);
          // 从列表打开别的章节后，再切回来也不再停在高亮行所在的页；在列表点当前章也退出对照（#327）。
          if (order !== selected || target?.seam) setTarget(undefined);
        }}
        flagged={flagged}
        noted={noted}
        revealKey={reveal}
        revealTarget={target?.line || target?.open || target?.seam ? "content" : "list"}
        revealFocus={!target?.keepFocus}
        rowActions={editing ? rowActions : undefined}
        renderBefore={(c) => {
          if (!seamAt(c.order) || c.order === 0) return null;
          const prev = version.chapters[c.order - 1]!;
          return <NeighbourText key={`before:${c.order}:${reveal}`} side="before" title={prev.title} text={textOf(prev.order)} onOpen={() => openSeam(prev.order)} />;
        }}
        renderContent={(c) =>
          seamAt(c.order) ? (
            <FoldedText
              key={`${c.order}:${reveal}`}
              text={textOf(c.order)}
              onExit={() => {
                // 按钮随对照卸载：走一次跳转，滚回章首并把焦点给标题。
                setTarget({ order: c.order, open: true });
                setReveal((n) => n + 1);
              }}
              after={
                c.order + 1 < version.chapters.length && (
                  <NeighbourText
                    side="after"
                    title={version.chapters[c.order + 1]!.title}
                    text={textOf(c.order + 1)}
                    onOpen={() => openSeam(c.order + 1)}
                  />
                )
              }
            />
          ) : (
          // 每次跳转换 key 重新挂载，让正文打开高亮行所在的页。
          <ChapterText
            key={`${c.order}:${reveal}`}
            text={textOf(c.order)}
            highlight={target?.order === c.order ? target.line : undefined}
            landing={landing?.version === version && c.order === arrival ? landing : undefined}
            onLandingSeen={() => setLanding(null)}
            onCompare={!editing && comparable.has(c.order) ? () => openSeam(c.order) : undefined}
            editDisabled={disabled}
            edited={edited}
            onUndo={canUndo ? undo : undefined}
            undoToken={history}
            onEditLine={
              editing
                ? (line, k, next, auto) => {
                    const title = version.chapters[c.order]!.title;
                    // 点到编辑框外自动保存时写明，误点也知道改了、可以撤销（#260）。
                    const done = auto
                      ? `已自动${next.trim() ? "保存" : "删除"}「${title}」中的一段，可撤销`
                      : `${next.trim() ? "已修改" : "已删除"}「${title}」中的一段`;
                    apply(editParagraph(options, version, version.chapters[c.order]!, line, k, next), done);
                  }
                : undefined
            }
            onSetSelection={
              editing
                ? (raw, k, start, end, kind) => {
                    // 写明设了哪一行；它离开了当前章，给「查看」跳过去（#263）。
                    const picked = raw.slice(start, end).trim();
                    apply(setSelectionKind(options, version, version.chapters[c.order]!, raw, k, start, end, kind), `已把${quote(picked)}设为${LINE_KIND_TEXT[kind]}`, picked);
                  }
                : undefined
            }
          />
          )
        }
      />
      {/* 修改记录：每次操作一条，显示改动处，可以跳转和还原（#243）。宽屏从右侧滑出，窄屏占满。 */}
      <Dialog
        open={historyOpen}
        onOpenChange={(open) => {
          setHistoryOpen(open);
          if (!open) setUsageAsked(false);
        }}
      >
        <DialogContent
          onCloseAutoFocus={(e) => {
            if (!jumpingFromHistory.current) return;
            jumpingFromHistory.current = false;
            e.preventDefault();
          }}
          className="top-0 right-0 left-auto h-dvh max-h-none w-full max-w-md translate-x-0 translate-y-0 rounded-none border-y-0 border-r-0">
          <DialogTitle>修改记录</DialogTitle>
          <DialogDescription>
            共 {entries.length.toLocaleString()} 条修改
            {/* 用量平时不显示，接近上限（80%）时才写出来（#260）。 */}
            {nearLimit && (
              <span className="block text-amber-700 dark:text-amber-400">
                {usageFull ? "已达上限" : usage < 0.8 ? "这次修改会超出上限" : "接近上限"}：正文修改 {options.textEdits.length.toLocaleString()} / {MAX_TEXT_EDITS.toLocaleString()} · 替换规则{" "}
                {options.replaceRules.length.toLocaleString()} / {MAX_REPLACE_RULES.toLocaleString()} · 合计{" "}
                {Math.ceil(manualEditBytes(options) / 1000).toLocaleString()} / {(MAX_MANUAL_EDIT_BYTES / 1000).toLocaleString()} KB
              </span>
            )}
          </DialogDescription>
          {entries.length === 0 ? (
            <p className="text-sm text-muted-foreground">还没有手动修改。在正文或章节列表中修改后，这里逐条列出。</p>
          ) : (
            <ul aria-label="修改记录" className="flex flex-col text-sm">
              {entries.map((e, i) => (
                <li key={e.key} className="flex flex-col gap-1.5 border-b py-2.5 last:border-b-0">
                  <span className="text-xs text-muted-foreground">
                    {e.kind}
                    {entryChapters[i] != null && ` · ${version.chapters[entryChapters[i]!]?.title ?? ""}`}
                    {staleKeys.has(e.key) && <span className="ml-2 font-medium text-amber-700 dark:text-amber-400">失效：找不到这一行，在失效说明中处理</span>}
                  </span>
                  {e.diff ? (
                    // 只显示改动处和前后几个字：删去的划线，加上的高亮；读屏读完整的修改说明。
                    <span className="break-all whitespace-pre-wrap">
                      <span className="sr-only">{e.text}</span>
                      <span aria-hidden>
                        {e.diff.head}
                        {e.diff.removed && <del className="bg-destructive/10 text-red-800 decoration-destructive/60 dark:text-red-300">{e.diff.removed}</del>}
                        {e.diff.added && <ins className="bg-emerald-500/15 text-emerald-800 no-underline dark:text-emerald-300">{e.diff.added}</ins>}
                        {e.diff.tail}
                      </span>
                    </span>
                  ) : (
                    <span className="break-all">{e.text}</span>
                  )}
                  <div className="flex gap-1">
                    {/* 失效的修改找不到那一行，「跳转」没有去处；改为回到失效说明（#276）。 */}
                    {staleKeys.has(e.key) ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        className="pointer-coarse:h-11"
                        onClick={() => {
                          jumpingFromHistory.current = true;
                          setHistoryOpen(false);
                          requestAnimationFrame(() => {
                            orphansRef.current?.scrollIntoView({ block: "start" });
                            orphansRef.current?.focus();
                          });
                        }}
                      >
                        查看失效说明
                      </Button>
                    ) : e.line && (
                      <Button
                        size="xs"
                        variant="ghost"
                        className="pointer-coarse:h-11"
                        onClick={() => {
                          jumpingFromHistory.current = true;
                          setHistoryOpen(false);
                          jumpToLine(e.line!);
                        }}
                      >
                        跳转
                      </Button>
                    )}
                    {/* 失效的那条和失效区说法一致：放弃（#282）。 */}
                    <Button size="xs" variant="outline" className="pointer-coarse:h-11" disabled={disabled} onClick={() => apply(e.remove(options), staleKeys.has(e.key) ? "已放弃一处失效的修改" : "已还原一条修改")}>
                      {staleKeys.has(e.key) ? "放弃" : "还原"}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={!!renaming} onOpenChange={(open) => !open && setRenaming(null)}>
        <DialogContent className="max-w-md">
          <DialogTitle>重命名{renaming?.kind === "volume" ? "分卷" : "章节"}</DialogTitle>
          <DialogDescription>改的是正文里的这一行标题；改了章节号的话，序号检查会按新号来。</DialogDescription>
          {renaming && (
            <form
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                const name = renaming.name.trim();
                if (!name || name === renaming.at.line) return;
                setRenaming(null);
                apply(renameTitle(options, version, renaming.at, renaming.kind, name), `已重命名为「${name}」`);
              }}
            >
              <Input
                autoFocus
                aria-label="新名称"
                maxLength={MAX_TITLE_INPUT}
                value={renaming.name}
                onChange={(e) => setRenaming({ ...renaming, name: e.target.value })}
              />
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" className="pointer-coarse:h-11" onClick={() => setRenaming(null)}>
                  取消
                </Button>
                <Button type="submit" className="pointer-coarse:h-11" disabled={!renaming.name.trim() || renaming.name.trim() === renaming.at.line || disabled}>
                  重命名
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
