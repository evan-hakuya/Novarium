import { createContext, Fragment, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { imageLinePath, MAX_TEXT_EDIT_LENGTH, type TitleKind } from "@novarium/core";
import { ArrowLeftIcon, ChevronRightIcon, ChevronsUpDownIcon, ChevronUpIcon, ChevronDownIcon, FoldVerticalIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RowMenu, type MenuAction } from "@/components/row-menu";
import { EpubImage, ImageSourceContext, useWithImages } from "@/lib/epub-images";
import { Note, noteAt, noteCount, withNotes } from "@/components/note";
import { foldRange, paragraphs } from "@/lib/number-review";
import { cn } from "@/lib/utils";

const NOTE_CLOSE = "</note>".length;

export interface ChapterItem {
  order: number;
  title: string;
  byteLength: number;
  /** 所属卷名；没有卷时为 null 或不提供。 */
  volume?: string | null;
  notice: boolean;
}

/** 局域网 HTTP 没有异步剪贴板时用浏览器复制命令。自己写入文字：触屏上点按钮时选区可能已被清掉，命令仍会返回成功。 */
function copyByCommand(text: string): boolean {
  let written = false;
  const onCopy = (e: ClipboardEvent) => {
    e.preventDefault();
    e.clipboardData?.setData("text/plain", text);
    written = !!e.clipboardData;
  };
  document.addEventListener("copy", onCopy);
  const ok = document.execCommand("copy");
  document.removeEventListener("copy", onCopy);
  return ok && written;
}

/** 正文区域自己滚动（宽屏两栏）；窄屏一栏时由页面滚动。 */
const scrollsItself = (el: Element) => getComputedStyle(el).overflowY === "auto";

/** 窄屏正文的吸底工具栏通过此上下文返回章节列表。 */
const BackToListContext = createContext<(() => void) | null>(null);

/**
 * 左侧章节列表、右侧章节正文。正文由调用方按章节渲染。
 * 窄屏（md 以下）只显示一栏：先显示列表，选中章节后显示正文，「章节列表」返回按钮回到列表。
 * 窄屏正文由页面滚动；列表限高，几百章时不把后面的内容推出页面。
 * 章节有所属卷时，列表按卷分组：卷名行可以展开、收起这一卷的章节，开始时全部展开。
 * 打开或跳转到收起的卷中的章节时，这一卷自动展开。
 * 传入 selected 与 onSelect 时由调用方控制当前章节；flagged 中的章节（挡住导入的异常）用琥珀色警告图标标出，
 * noted 中的章节（只供参考的异常，如缺号）用中性的提示图标标出。
 * revealKey 每变一次（例如从异常面板跳转），就滚入视口并聚焦目标：
 * 宽屏总是滚到正文（有 [data-highlight] 时滚到高亮行，否则滚到章节标题）；
 * 窄屏按 revealTarget 决定停在章节列表（"list"）还是打开正文（"content"）。
 * 传入 rowActions 时（编辑模式），章节行与卷名行带菜单（见 RowMenu）；index 是章节下标，卷名行为这一卷的第一章。
 */
export function ChapterBrowser({
  chapters,
  renderContent,
  renderBefore,
  selected: controlled,
  onSelect,
  flagged,
  noted,
  revealKey,
  revealTarget = "content",
  revealFocus = true,
  rowActions,
}: {
  chapters: ChapterItem[];
  renderContent: (chapter: ChapterItem) => ReactNode;
  /** 章节标题上方的内容，例如对照时的上一章结尾（#327）。 */
  renderBefore?: (chapter: ChapterItem) => ReactNode;
  selected?: number;
  onSelect?: (order: number) => void;
  flagged?: ReadonlySet<number>;
  noted?: ReadonlySet<number>;
  revealKey?: number;
  /** 窄屏外部跳转时的目标："list" 停在章节列表并聚焦该章；"content" 打开正文（用于正文高亮行）。 */
  revealTarget?: "list" | "content";
  /** 跳转后是否把焦点移到正文；从「上一处 / 下一处」跳时为 false，焦点留在按钮上可以连着按（#248）。 */
  revealFocus?: boolean;
  rowActions?: (row: { kind: "chapter" | "volume"; index: number }) => MenuAction[];
}) {
  const [own, setOwn] = useState(0);
  const selected = controlled ?? own;
  const select = onSelect ?? setOwn;
  const current = chapters[selected];
  // groups：每章所属卷的第一章下标，没有卷时为 null（卷名可能重复，用第一章下标区分卷）。volumes：每卷的章数与是否含异常章节。
  const { groups, volumes } = useMemo(() => {
    const starts: (number | null)[] = [];
    const info = new Map<number, { count: number; flagged: boolean; noted: boolean }>();
    chapters.forEach((c, i) => {
      const g = !c.volume ? null : c.volume === chapters[i - 1]?.volume ? starts[i - 1]! : i;
      starts.push(g);
      if (g === null) return;
      const v = info.get(g) ?? { count: 0, flagged: false, noted: false };
      info.set(g, { count: v.count + 1, flagged: v.flagged || !!flagged?.has(c.order), noted: v.noted || !!noted?.has(c.order) });
    });
    return { groups: starts, volumes: info };
  }, [chapters, flagged, noted]);
  const [collapsed, setCollapsed] = useState<ReadonlySet<number>>(new Set());
  // 重新整理后卷的划分可能变了，全部重新展开。
  const [shownChapters, setShownChapters] = useState(chapters);
  if (shownChapters !== chapters) {
    setShownChapters(chapters);
    setCollapsed(new Set());
  }
  // 换章或外部跳转时展开当前章所在的卷。在渲染中更新，使下面的 effect 滚动列表时这一章已经显示。
  const [opened, setOpened] = useState(`${selected}:${revealKey}`);
  if (opened !== `${selected}:${revealKey}`) {
    setOpened(`${selected}:${revealKey}`);
    const g = groups[selected];
    if (g != null && collapsed.has(g)) setCollapsed(without(collapsed, g));
  }
  const toggle = (g: number) => setCollapsed((prev) => (prev.has(g) ? without(prev, g) : new Set(prev).add(g)));
  const listRef = useRef<HTMLOListElement>(null);
  const articleRef = useRef<HTMLElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // 窄屏当前显示正文还是列表；宽屏两栏都显示，不受它影响。
  const [reading, setReading] = useState(false);
  const shown = useRef({ selected, reading });

  // 换章（含外部跳转）：正文从头开始，列表滚到这一章。首次渲染不滚动，避免页面跳动。
  useEffect(() => {
    if (shown.current.selected === selected) return;
    shown.current.selected = selected;
    listRef.current?.querySelector(`[data-order="${selected}"]`)?.scrollIntoView({ block: "nearest" });
    articleRef.current?.scrollTo({ top: 0 });
  }, [selected]);

  // 打开页面就在某一章时（从角色页或阅读客户端来），列表也滚到这一章。只滚列表，不滚页面。
  useEffect(() => {
    const list = listRef.current;
    const item = list?.querySelector(`[data-order="${shown.current.selected}"]`);
    if (list && item) list.scrollTop += item.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientHeight / 2;
  }, []);

  // 窄屏切换栏后，把页面滚到正文开头，或滚回列表中的当前章。
  useEffect(() => {
    if (shown.current.reading === reading) return;
    shown.current.reading = reading;
    if (!articleRef.current || scrollsItself(articleRef.current)) return;
    if (reading) articleRef.current?.scrollIntoView({ block: "start" });
    else listRef.current?.querySelector(`[data-order="${selected}"]`)?.scrollIntoView({ block: "center" });
  }, [reading, selected]);

  // 外部跳转：窄屏按 revealTarget 切到列表或正文，可见后再滚动并聚焦，跳到当前章时也有反馈。
  const reveal = useRef({ seen: revealKey, pending: false });
  useEffect(() => {
    const article = articleRef.current;
    if (!article) return;
    const desktop = scrollsItself(article);
    const wantReading = revealTarget === "content";
    if (revealKey !== reveal.current.seen) {
      reveal.current = { seen: revealKey, pending: true };
      if (!desktop) setReading(wantReading);
    }
    if (!reveal.current.pending) return;
    if (!desktop && reading !== wantReading) return;
    reveal.current.pending = false;
    if (!desktop && !wantReading) {
      const item = listRef.current?.querySelector<HTMLElement>(`[data-order="${selected}"]`);
      item?.scrollIntoView({ block: "center" });
      item?.focus({ preventScroll: true });
      return;
    }
    const landed = article.querySelector<HTMLElement>("[data-landed]");
    if (landed) {
      // 从阅读客户端过来（#436）：这一段是客户端里一页的开头，放在靠上四分之一处，要改的多半在它下面。
      if (desktop) {
        rootRef.current?.scrollIntoView({ block: "start" });
        listRef.current?.querySelector(`[data-order="${selected}"]`)?.scrollIntoView({ block: "nearest" });
        article.scrollTop += landed.getBoundingClientRect().top - article.getBoundingClientRect().top - article.clientHeight / 4;
      } else window.scrollBy(0, landed.getBoundingClientRect().top - innerHeight / 4);
      landed.focus({ preventScroll: true });
      return;
    }
    const mark = article.querySelector<HTMLElement>("[data-highlight]");
    if (mark) {
      const box = article.getBoundingClientRect();
      // 宽屏编辑时吸顶工具栏盖住视口顶部这一截（#255）。
      const topEdge = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--edit-bar-h")) || 0;
      if (desktop && box.top < innerHeight && box.bottom > topEdge) {
        // 宽屏正文栏已在视口里：只滚正文栏，不滚窗口，吸顶的编辑工具栏不跟着跳（#248）。
        const at = mark.getBoundingClientRect();
        article.scrollTo({ top: article.scrollTop + at.top - box.top - article.clientHeight / 2 });
        // 正文栏只露出一部分时，高亮处可能仍在视口外：再让窗口滚最少的距离。
        const after = mark.getBoundingClientRect();
        if (after.top < topEdge || after.bottom > innerHeight) mark.scrollIntoView({ block: "nearest" });
      } else mark.scrollIntoView({ block: "center" });
      // 编辑模式下高亮在段落按钮里，焦点给这一段，按 Enter 就能改它。
      if (revealFocus) (mark.closest<HTMLElement>("[data-line]") ?? mark).focus({ preventScroll: true });
      return;
    }
    // 宽屏正文自己滚动：跳到已选中的章节时 selected 不变，要在这里把正文滚回开头。
    if (desktop) {
      article.scrollTo({ top: 0 });
      // 打开页面就跳到某一章时，selected 没有变过，列表要在这里滚到这一章。
      listRef.current?.querySelector(`[data-order="${selected}"]`)?.scrollIntoView({ block: "nearest" });
      rootRef.current?.scrollIntoView({ block: "start" });
    } else article.scrollIntoView({ block: "start" });
    if (revealFocus) headingRef.current?.focus({ preventScroll: true });
  }, [revealKey, reading, revealTarget, revealFocus, selected]);

  return (
    <div
      ref={rootRef}
      // 宽屏编辑时吸顶工具栏的高度写在 --edit-bar-h，滚到这里时停在它下方（#255）。
      className="scroll-mt-4 rounded-xl border md:scroll-mt-[calc(var(--edit-bar-h,0px)+1rem)] md:grid md:h-[70svh] md:grid-cols-[minmax(10rem,16rem)_1fr] md:overflow-hidden"
    >
      {/* relative 作为包含块，避免内部 sr-only 绝对定位节点溢出并撑长整页滚动高度。 */}
      <ol ref={listRef} className={cn("relative max-h-[60svh] overflow-y-auto py-2 text-sm md:max-h-none md:border-r", reading && "max-md:hidden")}>
        {chapters.map((c, i) => {
          const hidden = groups[i] != null && collapsed.has(groups[i]!);
          if (hidden && groups[i] !== i) return null;
          return (
          <li key={c.order}>
            {groups[i] === i &&
              withMenu(
                rowActions && c.volume!,
                () => rowActions!({ kind: "volume", index: i }),
              <VolumeRow
                title={c.volume!}
                count={volumes.get(i)!.count}
                flagged={volumes.get(i)!.flagged}
                noted={volumes.get(i)!.noted}
                open={!collapsed.has(i)}
                onToggle={() => toggle(i)}
              />,
              )}
            {!hidden &&
              withMenu(
                rowActions && c.title,
                () => rowActions!({ kind: "chapter", index: i }),
              <button
                type="button"
                data-order={c.order}
                onClick={() => {
                  select(c.order);
                  setReading(true);
                }}
                className={cn(
                  "flex w-full items-baseline justify-between gap-2 px-3 py-1.5 text-left hover:bg-muted pointer-coarse:py-3",
                  c.volume && "pl-8",
                  c.order === selected && "bg-muted font-medium",
                  flagged?.has(c.order) && "text-amber-700 dark:text-amber-400",
                )}
              >
                <span className="truncate">
                  {flagged?.has(c.order) && <WarningMark label="序号异常" />}
                  {!flagged?.has(c.order) && noted?.has(c.order) && <InfoMark />}
                  {c.title}
                </span>
                {c.byteLength === 0 && <span className="shrink-0 text-xs text-muted-foreground">空</span>}
                {c.notice && <span className="shrink-0 text-xs text-muted-foreground">作者公告</span>}
              </button>,
              )}
          </li>
          );
        })}
      </ol>
      {/* relative 作为包含块：对照视图里的 sr-only 状态行等绝对定位节点留在滚动框内，展开正文后不撑长整页（#352）。 */}
      <article
        ref={articleRef}
        data-chapter-scroll
        className={cn(
          "relative scroll-mt-4 px-4 pt-4 md:overflow-y-auto md:px-6 md:pt-6 [&:has([data-chapter-footer])>[data-fallback-back]]:hidden",
          // 手机编辑时停在吸顶小栏下方，标题不被盖住（#425）。
          rowActions && "max-md:scroll-mt-[var(--phone-edit-bar-h,3.5rem)]",
          !reading && "max-md:hidden",
        )}
      >
        {/* 正文加载中或出错时没有吸底工具栏，用此按钮返回章节列表；有吸底工具栏时由 CSS 隐藏。 */}
        <Button data-fallback-back variant="ghost" size="sm" className="-ml-2 mb-2 pointer-coarse:h-11 md:hidden" onClick={() => setReading(false)}>
          <ArrowLeftIcon aria-hidden />
          章节列表
        </Button>
        <BackToListContext.Provider value={() => setReading(false)}>
          {current && (
            <>
              {renderBefore?.(current)}
              <h2 ref={headingRef} tabIndex={-1} className="mb-4 font-heading text-xl font-semibold outline-none">
                {current.title}
              </h2>
              {renderContent(current)}
            </>
          )}
        </BackToListContext.Provider>
      </article>
    </div>
  );
}

/** 有菜单时（label 不为空）把一行包进 RowMenu。 */
const withMenu = (label: string | undefined, actions: () => MenuAction[], row: ReactNode) =>
  label ? (
    <RowMenu label={label} actions={actions}>
      {row}
    </RowMenu>
  ) : (
    row
  );

const without = (set: ReadonlySet<number>, value: number) => new Set([...set].filter((s) => s !== value));

/** 异常提示：屏幕上显示警告图标，读屏软件读出 label。 */
const WarningMark = ({ label }: { label: string }) => (
  <>
    <TriangleAlertIcon aria-hidden className="mr-1 inline size-3.5 align-[-2px]" />
    <span className="sr-only">{label}</span>
  </>
);

/** 只供参考的异常：中性颜色，不用警告符号。 */
const InfoMark = () => (
  <>
    <InfoIcon aria-hidden className="mr-1 inline size-3.5 align-[-2px] text-muted-foreground" />
    <span className="sr-only">供参考</span>
  </>
);

/** 章节列表中的卷名行：点击展开或收起这一卷的章节。收起时如果卷内有异常章节，仍显示提示。 */
function VolumeRow({
  title,
  count,
  flagged,
  noted,
  open,
  onToggle,
}: {
  title: string;
  count: number;
  flagged: boolean;
  noted: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className={cn(
        "flex w-full items-center gap-1 px-2 pt-3 pb-1.5 text-left text-base font-semibold hover:bg-muted pointer-coarse:py-3",
        flagged && !open && "text-amber-700 dark:text-amber-400",
      )}
    >
      <ChevronRightIcon aria-hidden className={cn("size-4 shrink-0 transition-transform", open && "rotate-90")} />
      <span className="truncate">
        {flagged && !open && <WarningMark label="含序号异常" />}
        {!flagged && noted && !open && <InfoMark />}
        {title}
      </span>
      <span className="ml-auto shrink-0 text-xs font-normal text-muted-foreground">{count} 章</span>
    </button>
  );
}

/** 每页显示的大约字数。章节正则没匹配到时，一章可能有整本书那么长，一次渲染会让页面卡住。 */
const PAGE_CHARS = 20_000;

/** 把正文切成页，尽量在换行处断开。返回每页的起始下标。 */
function pageStarts(text: string): number[] {
  const starts = [0];
  while (text.length - starts.at(-1)! > PAGE_CHARS) {
    const from = starts.at(-1)!;
    const cut = text.lastIndexOf("\n", from + PAGE_CHARS);
    starts.push(cut > from ? cut + 1 : from + PAGE_CHARS);
  }
  return starts;
}

/** 在正文中找到去掉首尾空白后等于 line 的那一行，返回它的位置与所在页（starts 见 pageStarts）；找不到时为 null。 */
export function locateLine(text: string, line: string, starts = pageStarts(text)): { start: number; end: number; page: number } | null {
  if (!line) return null;
  for (let at = text.indexOf(line); at >= 0; at = text.indexOf(line, at + 1)) {
    const lineStart = text.lastIndexOf("\n", at) + 1;
    const newline = text.indexOf("\n", at);
    if (text.slice(lineStart, newline < 0 ? text.length : newline).trim() !== line) continue;
    const page = starts.filter((s) => s <= lineStart).length - 1;
    return { start: at, end: at + line.length, page };
  }
  return null;
}

/**
 * 章节正文，分页显示。传入 highlight 时，打开它所在的页并用 <mark data-highlight> 标出它：
 * 字符串表示整行文字，{ start, end } 表示正文中的位置（搜索结果）。
 * 调用方要在每次跳转时换 key 重新挂载，使初始页指向高亮行。
 * 传入 onEditLine 时进入编辑模式（ADR 0008）：每段可以点击修改，line 是这一段去掉首尾空白后的文字，
 * k 是它在本章正文中第几次出现（从 0 开始）。编辑模式下选中正文中的文字时显示工具条，设为章节等交给 onSetSelection。
 */
export function ChapterText({
  text,
  highlight,
  onEditLine,
  onSetSelection,
  editDisabled,
  edited,
  onUndo,
  undoToken,
  onCompare,
  landing,
  onLandingSeen,
}: {
  text: string;
  highlight?: string | { start: number; end: number };
  /** 编辑模式下打开时落到的一段，标黄后淡出（#436）；离开这一段时调用 onLandingSeen。 */
  landing?: { start: number; end: number };
  onLandingSeen?: () => void;
  /** 本章有序号异常时，底栏给出「对照前后文」开关（默认关），打开后由调用方显示对照（#329）。 */
  onCompare?: () => void;
  /** 编辑模式下手动改过的段（去掉首尾空白后的文字），一直标出（#268）。 */
  edited?: ReadonlySet<string>;
  /** 自动保存后在这一段旁给出撤销（#269）。 */
  onUndo?: () => void;
  /** 撤销栈的当前状态：变了（又做了一步或撤销过）就不再给这一段的撤销，免得退掉别的操作。 */
  undoToken?: unknown;
  onEditLine?: (line: string, k: number, next: string, auto?: boolean) => void;
  onSetSelection?: SetSelection;
  /** 重新整理期间暂停编辑。 */
  editDisabled?: boolean;
}) {
  const backToList = useContext(BackToListContext);
  const withImages = useWithImages();
  const starts = useMemo(() => pageStarts(text), [text]);
  const hit = useMemo(() => {
    if (!highlight) return null;
    if (typeof highlight === "string") return locateLine(text, highlight, starts);
    return { ...highlight, page: starts.filter((s) => s <= highlight.start).length - 1 };
  }, [text, highlight, starts]);
  const [page, setPage] = useState(() => hit?.page ?? (landing ? starts.filter((s) => s <= landing.start).length - 1 : 0));
  const topRef = useRef<HTMLDivElement>(null);
  // 换章时回到第一页。在渲染中重置，不在 effect 中，否则首次挂载也会把高亮行所在的页改回第一页。
  // 编辑模式下正文变化是刚改过一段，留在这一页。
  const [shownText, setShownText] = useState(text);
  if (shownText !== text) {
    setShownText(text);
    if (!onEditLine) setPage(0);
  }

  const current = Math.min(page, starts.length - 1);
  const pageStart = starts[current]!;
  const pageEnd = starts[current + 1] ?? text.length;
  const body = text.slice(pageStart, pageEnd);
  const marked = hit && hit.start >= pageStart && hit.end <= pageEnd;
  // 本章前几页已有几个注，注脚接着编号。
  const base = useMemo(() => noteCount(text.slice(0, pageStart)), [text, pageStart]);
  const inNote = marked && hit ? noteAt(text, hit.start) : null;
  const pages = starts.length;
  const go = (p: number) => {
    setPage(p);
    // 宽屏正文区域自己滚动；窄屏由页面滚动，滚回正文开头。
    const scroller = topRef.current?.closest("[data-chapter-scroll]");
    if (!scroller) return;
    if (scrollsItself(scroller)) scroller.scrollTo({ top: 0 });
    else scroller.scrollIntoView({ block: "start" });
  };

  // 固定在正文区域底部的工具栏，滚动到任何位置都能翻页或在窄屏返回章节列表。
  // --phone-bar-h：手机导入页底栏的高度，工具栏停在它上方。
  const footer = (
    <div
      data-chapter-footer
      className="sticky bottom-[calc(var(--phone-bar-h,0px)+var(--replace-bar-h,0px))] -mx-4 flex flex-wrap items-center justify-between gap-2 border-t bg-background/95 px-4 py-2 text-sm text-muted-foreground backdrop-blur md:-mx-6 md:px-6"
    >
      <div className="flex items-center gap-2">
        {backToList && (
          <Button variant="ghost" size="sm" className="-ml-2 pointer-coarse:h-11 md:hidden" onClick={backToList}>
            <ArrowLeftIcon aria-hidden />
            章节列表
          </Button>
        )}
        <span>本章 {text.length.toLocaleString()} 字</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {onCompare && <CompareToggle pressed={false} onClick={onCompare} />}
        {pages > 1 && (
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" className="pointer-coarse:h-11" disabled={current === 0} onClick={() => go(current - 1)}>
              上一页
            </Button>
            <span>
              第 {current + 1} / {pages} 页
            </span>
            <Button size="sm" variant="outline" className="pointer-coarse:h-11" disabled={current === pages - 1} onClick={() => go(current + 1)}>
              下一页
            </Button>
          </div>
        )}
      </div>
    </div>
  );

  if (!text && !onEditLine) {
    return (
      <div>
        <div className="pb-6 text-muted-foreground">（本章没有正文）</div>
        {footer}
      </div>
    );
  }

  if (onEditLine) {
    return (
      <div ref={topRef}>
        <EditableText
          text={text}
          pageStart={pageStart}
          pageEnd={pageEnd}
          highlight={marked && hit ? hit : undefined}
          onEditLine={onEditLine}
          onSetSelection={onSetSelection}
          disabled={editDisabled}
          edited={edited}
          onUndo={onUndo}
          undoToken={undoToken}
          landing={landing}
          onLandingSeen={onLandingSeen}
        />
        {footer}
      </div>
    );
  }

  return (
    <div ref={topRef}>
      <div className="whitespace-pre-wrap pb-6 leading-8">
        {marked && inNote ? (
          // 搜索命中在注释里：标记标黄、气泡打开并标出命中的字（#367）。
          <>
            {withImages(text.slice(pageStart, inNote.start), base)}
            <Note
              // 跳到另一处注释里的命中时重新挂载，气泡重新打开。
              key={hit.start}
              n={base + noteCount(text.slice(pageStart, inNote.start)) + 1}
              note={text.slice(inNote.inner, inNote.end - NOTE_CLOSE)}
              hit={{ start: hit.start - inNote.inner, end: hit.end - inNote.inner }}
            />
            {withImages(text.slice(inNote.end, pageEnd), base + noteCount(text.slice(pageStart, inNote.end)))}
          </>
        ) : marked ? (
          <>
            {withImages(text.slice(pageStart, hit.start), base)}
            <mark data-highlight tabIndex={-1} className="md:scroll-mt-[calc(var(--edit-bar-h,0px)+1rem)] rounded-sm bg-amber-200 px-0.5 text-foreground outline-none dark:bg-amber-500/40">
              {withNotes(text.slice(hit.start, hit.end), base + noteCount(text.slice(pageStart, hit.start)))}
            </mark>
            {withImages(text.slice(hit.end, pageEnd), base + noteCount(text.slice(pageStart, hit.end)))}
          </>
        ) : (
          withImages(body, base)
        )}
      </div>
      {footer}
    </div>
  );
}

/** 对照前后文（#327）：邻章先显示几段，每次「加载更多」再多几段；本章中间每次展开多少段。 */
const CONTEXT_FIRST = 3;
const CONTEXT_STEP = 10;
const MIDDLE_STEP = 200;

/**
 * 对照时的邻章：标题上方是上一章的结尾，正文下方是下一章的开头，用浅色底与本章区分，像 diff 的上下文。
 * 上一章往上加载更多时，保持接缝在屏幕上的位置不动。
 */
export function NeighbourText({
  side,
  title,
  text,
  onOpen,
}: {
  side: "before" | "after";
  title: string;
  text: string;
  /** 打开这一章，同样对照它的前后文。 */
  onOpen: () => void;
}) {
  const paras = useMemo(() => paragraphs(text), [text]);
  const [count, setCount] = useState(CONTEXT_FIRST);
  const shown = side === "before" ? paras.slice(Math.max(0, paras.length - count)) : paras.slice(0, count);
  const rest = paras.length - shown.length;
  const ref = useRef<HTMLElement>(null);
  const anchor = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (anchor.current === null || !ref.current) return;
    // 上方多了几段，把滚动位置下移同样的高度，接缝不跟着往下跑。
    const delta = ref.current.getBoundingClientRect().bottom - anchor.current;
    anchor.current = null;
    const scroller = ref.current.closest("[data-chapter-scroll]");
    if (scroller && scrollsItself(scroller)) scroller.scrollTop += delta;
    else window.scrollBy(0, delta);
  }, [count]);
  const more = rest > 0 && (
    <button
      type="button"
      className="flex w-full items-center justify-center gap-1 rounded-md py-1.5 text-xs font-medium text-sky-800 hover:bg-sky-100 dark:text-sky-300 dark:hover:bg-sky-900/50 pointer-coarse:py-3"
      onClick={() => {
        if (side === "before") anchor.current = ref.current?.getBoundingClientRect().bottom ?? null;
        setCount((c) => c + CONTEXT_STEP);
      }}
    >
      {side === "before" ? <ChevronUpIcon aria-hidden className="size-3.5" /> : <ChevronDownIcon aria-hidden className="size-3.5" />}
      加载更多（还有 {rest} 段）
    </button>
  );
  const label = side === "before" ? "上一章结尾" : "下一章开头";
  const loaded = count > CONTEXT_FIRST ? `已加载${side === "before" ? "上一章" : "下一章"} ${shown.length} 段` : "";
  return (
    <section
      ref={ref}
      aria-label={`${label}：${title}`}
      className={cn("flex flex-col gap-1 rounded-lg bg-sky-50 px-4 py-3 dark:bg-sky-950/40", side === "before" ? "mb-6" : "mt-2 mb-6")}
    >
      <p className="text-xs text-sky-800 dark:text-sky-300">
        {label} ·{" "}
        <button type="button" className="font-medium underline-offset-2 hover:underline pointer-coarse:py-2" onClick={onOpen}>
          {title}
        </button>
      </p>
      {side === "before" && more}
      {shown.length > 0 ? (
        <div className="whitespace-pre-wrap leading-8 text-foreground/90">{withNotes(shown.join("\n"), side === "before" ? noteCount(paras.slice(0, paras.length - shown.length).join("\n")) : 0)}</div>
      ) : (
        <p className="text-sm text-muted-foreground">（没有正文）</p>
      )}
      {side === "after" && more}
      <p role="status" className="sr-only">
        {loaded}
      </p>
    </section>
  );
}

/** 「对照前后文」开关：正常阅读时在有序号异常的章节底栏（未按下），对照时在对照底栏（按下，再点回到整章）。 */
function CompareToggle({ pressed, onClick }: { pressed: boolean; onClick: () => void }) {
  return (
    <Button size="sm" variant={pressed ? "default" : "outline"} aria-pressed={pressed} className="pointer-coarse:h-11" onClick={onClick}>
      <FoldVerticalIcon aria-hidden />
      对照前后文
    </Button>
  );
}

/** 对照时的本章：只显示开头与结尾几段，中间折叠成一行，点开后显示（很长时分几次展开）。 */
export function FoldedText({ text, after, onExit }: { text: string; after?: ReactNode; onExit: () => void }) {
  const paras = useMemo(() => paragraphs(text), [text]);
  const [open, setOpen] = useState(0);
  const { headEnd, tailStart } = foldRange(paras.length, open);
  const hidden = tailStart - headEnd;
  const hiddenChars = useMemo(() => paras.slice(headEnd, tailStart).reduce((n, p) => n + p.trim().length, 0), [paras, headEnd, tailStart]);
  const step = Math.min(hidden, MIDDLE_STEP);
  const backToList = useContext(BackToListContext);
  return (
    <div>
      {paras.length === 0 && <p className="pb-6 text-muted-foreground">（本章没有正文）</p>}
      <div className="whitespace-pre-wrap leading-8">{withNotes(paras.slice(0, headEnd).join("\n"))}</div>
      {hidden > 0 && (
        <button
          type="button"
          className="my-3 flex w-full items-center justify-center gap-2 rounded-md border border-dashed bg-muted/50 py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:py-3"
          onClick={() => setOpen((n) => n + step)}
        >
          <ChevronsUpDownIcon aria-hidden className="size-4" />
          {step === hidden ? `展开中间 ${hidden} 段` : `展开 ${step} 段（中间还有 ${hidden} 段）`}
          <span className="text-xs">约 {hiddenChars.toLocaleString("zh-CN")} 字</span>
        </button>
      )}
      <div className="whitespace-pre-wrap leading-8">{withNotes(paras.slice(tailStart).join("\n"), noteCount(paras.slice(0, tailStart).join("\n")))}</div>
      <div className="mt-6">{after}</div>
      <div data-chapter-footer className="sticky bottom-[var(--phone-bar-h,0px)] -mx-4 flex items-center justify-between gap-2 border-t bg-background/95 px-4 py-2 text-sm text-muted-foreground backdrop-blur md:-mx-6 md:px-6">
        <div className="flex items-center gap-2">
          {backToList && (
            <Button variant="ghost" size="sm" className="-ml-2 pointer-coarse:h-11 md:hidden" onClick={backToList}>
              <ArrowLeftIcon aria-hidden />
              章节列表
            </Button>
          )}
          <span>本章 {text.length.toLocaleString()} 字</span>
        </div>
        <CompareToggle pressed onClick={onExit} />
      </div>
    </div>
  );
}

/** 把选中的文字设为 kind：raw 是所在的那一行（未去空白），k 是这一行在本章正文中第几次出现，[start, end) 是选中部分在 raw 中的位置。 */
export type SetSelection = (raw: string, k: number, start: number, end: number, kind: TitleKind) => void;

const SELECTION_KINDS: [TitleKind, string][] = [
  ["chapter", "设为章节"],
  ["volume", "设为分卷"],
  ["notice", "设为作者公告"],
];
/** 选中的文字超过这么多字时不能设为标题：再长就不像标题了，也接近行级修正 key 的长度上限。 */
const MAX_SELECTION_TITLE = 100;

/**
 * 编辑模式下的一页正文：每段是一个按钮，点击后变成输入框。
 * 「保存」、Enter 或点到别处保存，「取消」或 Esc 取消，Shift+Enter 换行（拆成多段），留空保存删除这一段。
 * 选中一段中的文字时显示工具条（设为章节等、复制）。
 */
function EditableText({
  text,
  pageStart,
  pageEnd,
  highlight,
  onEditLine,
  onSetSelection,
  disabled,
  edited,
  onUndo,
  undoToken,
  landing,
  onLandingSeen,
}: {
  text: string;
  pageStart: number;
  pageEnd: number;
  /** 要标出的文字在 text 中的位置（搜索结果、跳转的行），编辑模式下也标出（#243）。 */
  highlight?: { start: number; end: number };
  onEditLine: (line: string, k: number, next: string, auto?: boolean) => void;
  onSetSelection?: SetSelection;
  disabled?: boolean;
  edited?: ReadonlySet<string>;
  onUndo?: () => void;
  undoToken?: unknown;
  landing?: { start: number; end: number };
  onLandingSeen?: () => void;
}) {
  const lines = useMemo(() => text.slice(pageStart, pageEnd).split("\n"), [text, pageStart, pageEnd]);
  // 每段在 text 中的起点，用来把高亮位置换算到段内。
  const lineStarts = useMemo(() => {
    let at = pageStart;
    return lines.map((l) => {
      const s = at;
      at += l.length + 1;
      return s;
    });
  }, [lines, pageStart]);
  const isLanded = (i: number) => !!landing && landing.start >= lineStarts[i]! && landing.start <= lineStarts[i]! + lines[i]!.length;
  const imageSource = useContext(ImageSourceContext);
  const withMark = (line: string, i: number) => {
    const s = lineStarts[i]!;
    // 搜索命中插图路径时保留原文，便于核对替换位置。
    if (!highlight || highlight.start < s || highlight.end > s + line.length) {
      const path = imageLinePath(line);
      if (path && imageSource) return <EpubImage path={path} line={line} source={imageSource} />;
      return withNotes(line, 0, true);
    }
    let [a, b] = [highlight.start - s, highlight.end - s];
    // 命中在注释里时标出整个标记。
    const inNote = noteAt(line, a);
    if (inNote) [a, b] = [inNote.start, inNote.end];
    return (
      <>
        {withNotes(line.slice(0, a), 0, true)}
        <mark data-highlight className="md:scroll-mt-[calc(var(--edit-bar-h,0px)+1rem)] rounded-sm bg-amber-200 px-0.5 text-foreground dark:bg-amber-500/40">
          {withNotes(line.slice(a, b), 0, true)}
        </mark>
        {withNotes(line.slice(b), 0, true)}
      </>
    );
  };
  const [editing, setEditing] = useState<{ index: number; draft: string } | null>(null);
  // 刚保存的一段：整理期间先显示新文字（#235）。整理完成时正文更新、它随之清掉；整理失败或没有发起整理时不再显示。
  const [saved, setSaved] = useState<{ index: number; pageStart: number; draft: string; line: string; auto: boolean; token?: unknown } | null>(null);
  // 整理完成后在刚改的一段旁短暂显示「已记录」（#242）。
  const [recorded, setRecorded] = useState<{ index: number; pageStart: number; draft: string; line: string; auto: boolean; token?: unknown } | null>(null);
  const [wasDisabled, setWasDisabled] = useState(disabled);
  if (wasDisabled !== disabled) {
    setWasDisabled(disabled);
    if (!disabled) {
      // 整理完成时记下撤销栈：这一步之后再有变化，就不再给这一段的撤销（#269）。
      if (saved) setRecorded({ ...saved, token: undoToken });
      setSaved(null);
    }
  }
  useEffect(() => {
    if (!recorded) return;
    // 自动保存的提示带撤销，多留一会儿（#269）。
    const timer = setTimeout(() => setRecorded(null), recorded.auto ? 6000 : 2000);
    return () => clearTimeout(timer);
  }, [recorded]);
  // 只在这一段确实是刚存的文字时显示：整理失败、删除或拆段后行号对不上时不显示。
  const isRecorded = (i: number) =>
    !!recorded && !recorded.auto && recorded.index === i && recorded.pageStart === pageStart && lines[i]!.trim() === recorded.draft.trim().split("\n")[0]!.trim();
  // 点到别处自动保存时，在这一段旁写明并给出撤销，不用去顶栏找（#269）。删除的一段已不在，写在它原来的位置上（下一段之前）。
  // 状态栏已经播报，这里不再用 role="status"。
  const autoNote = (i: number, at: "before" | "after") => {
    if (!recorded?.auto || recorded.pageStart !== pageStart || recorded.index !== i || recorded.token !== undoToken) return null;
    const deleted = !recorded.draft.trim();
    if (at !== (deleted ? "before" : "after")) return null;
    // 整理失败时正文没变：改过的段文字对不上、删掉的段还在，就不显示。
    const now = lines[i]?.trim();
    if (deleted ? now === recorded.line : now !== recorded.draft.trim().split("\n")[0]!.trim()) return null;
    return (
      <p data-auto-saved className="mb-1 flex items-center gap-2 text-xs text-muted-foreground">
        {deleted ? "已自动删除一段" : "已自动保存这一段"}
        {onUndo && (
          <Button
            size="xs"
            variant="outline"
            className="pointer-coarse:h-11"
            disabled={disabled}
            onClick={() => {
              setRecorded(null);
              onUndo();
            }}
          >
            撤销
          </Button>
        )}
      </p>
    );
  };
  // 保存或取消后输入框卸载时还可能触发 blur；用 ref 保证一次编辑只处理一次。
  const open = useRef<number | null>(null);
  // 保存或取消后把焦点还给这一段，键盘与读屏用户不用从页面开头重新找起。
  const refocus = useRef<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  // 段落输入框：读它的选区来「设为章节」等（#256）；选区变了要重新渲染。
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [, setSelectTick] = useState(0);
  // 选中文字工具条里「复制」之后短暂显示「已复制」（#260）。
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(copiedTimer.current), []);
  // 正在按工具条：手机上点下去时选区可能先被清掉，这时保留工具条与选中的位置，点击照常生效。
  const pressingToolbar = useRef(false);
  // 正在按「保存」「取消」：触屏上 preventDefault 拦不住失焦，失焦时看到它就不按保存处理，交给按钮的点击。
  const pressingButtons = useRef(false);
  const pressButton = (e: PointerEvent) => {
    e.preventDefault();
    pressingButtons.current = true;
  };
  const releaseButton = () => {
    pressingButtons.current = false;
  };
  useEffect(() => {
    if (refocus.current === null) return;
    box.current?.querySelector<HTMLElement>(`[data-line="${refocus.current}"]`)?.focus();
    refocus.current = null;
  });
  // 打开输入框时把它连同保存按钮滚进视口；scroll-mb 留出手机上正文吸底栏和步骤栏两层的高度，按钮不被盖住（#241）。
  const editingIndex = editing?.index;
  useEffect(() => {
    if (editingIndex === undefined) return;
    box.current?.querySelector(`[data-edit-line="${editingIndex}"]`)?.scrollIntoView({ block: "nearest" });
  }, [editingIndex]);
  // 正文中选中的文字：工具条的位置（相对 box）与所在的段；跨段或选在被分页切开的段上时 target 为 null。
  const [selection, setSelectionState] = useState<{
    top: number;
    left: number;
    text: string;
    target: { index: number; start: number; end: number } | null;
  } | null>(null);
  useEffect(() => {
    const update = () => {
      if (pressingToolbar.current) return;
      const s = document.getSelection();
      const root = box.current;
      // 在修改中的输入框里选文字不算。
      if (!s || s.isCollapsed || !s.rangeCount || !root || document.activeElement instanceof HTMLTextAreaElement) return setSelectionState(null);
      const r = s.getRangeAt(0);
      if (!root.contains(r.commonAncestorContainer)) return setSelectionState(null);
      const lineOf = (n: Node) => (n instanceof Element ? n : n.parentElement)?.closest<HTMLElement>("[data-line]") ?? null;
      const el = lineOf(r.startContainer);
      let target = null;
      if (el && el === lineOf(r.endContainer)) {
        const pre = document.createRange();
        pre.selectNodeContents(el);
        pre.setEnd(r.startContainer, r.startOffset);
        const start = pre.toString().length;
        target = { index: Number(el.dataset.line), start, end: start + r.toString().length };
      }
      const rect = r.getBoundingClientRect();
      const base = root.getBoundingClientRect();
      setSelectionState({ top: rect.bottom - base.top + 6, left: Math.max(0, rect.left - base.left), text: s.toString(), target });
    };
    document.addEventListener("selectionchange", update);
    return () => document.removeEventListener("selectionchange", update);
  }, []);
  // 重新整理后各段的位置可能变了，关掉打开着的输入框，免得改到别的段。
  const [shownText, setShownText] = useState(text);
  if (shownText !== text) {
    setShownText(text);
    setEditing(null);
    setSaved(null);
    setSelectionState(null);
  }

  if (!text) return <div className="pb-6 text-muted-foreground">（本章没有正文）</div>;

  // 一段超过一页时被从中间切开，这两截不能单独修改。
  const partial = (i: number) =>
    (i === 0 && pageStart > 0 && text[pageStart - 1] !== "\n") || (i === lines.length - 1 && pageEnd < text.length && text[pageEnd - 1] !== "\n");
  const start = (index: number) => {
    // 拖选文字后松开鼠标也会触发 click，这时是要选文字，不是修改这一段。
    if (disabled || !document.getSelection()?.isCollapsed) return;
    // 换成输入框时这一段被卸载，不触发 onBlur，要自己清掉，否则之后的跳转会回到这里。
    if (isLanded(index)) onLandingSeen?.();
    open.current = index;
    setEditing({ index, draft: lines[index]!.trim() });
  };
  const finish = (save: boolean, keepFocus = true) => {
    if (!editing || open.current !== editing.index) return;
    open.current = null;
    if (keepFocus) refocus.current = editing.index;
    setEditing(null);
    const line = lines[editing.index]!.trim();
    if (!save || editing.draft.trim() === line) return;
    setSaved({ ...editing, pageStart, line, auto: !keepFocus });
    // keepFocus 为 false 即焦点已离开编辑框（点到别处）：告诉调用方这是自动保存（#260）。
    onEditLine(line, kOf(editing.index), editing.draft, !keepFocus);
  };
  // 这一段在本章正文中第几次出现。
  const kOf = (index: number) => {
    const line = lines[index]!.trim();
    return [...text.slice(0, pageStart).split("\n"), ...lines.slice(0, index)].filter((l) => l.trim() === line).length;
  };

  const setSelection = (kind: TitleKind) => {
    const target = selection?.target;
    if (!target || disabled) return;
    pressingToolbar.current = false;
    setSelectionState(null);
    document.getSelection()?.removeAllRanges();
    onSetSelection?.(lines[target.index]!, kOf(target.index), target.start, target.end, kind);
  };
  const selectedImage = selection?.target && imageLinePath(lines[selection.target.index]!);
  const tooLong = !!selection && !selectedImage && selection.text.trim().length > MAX_SELECTION_TITLE;
  // 按原行判断，修改路径或清空标签时也隐藏标题操作。
  const editingImage = editing && imageLinePath(lines[editing.index]!);
  // 段落输入框里设为标题（#256）：键盘也能用。没选文字时设整段，选了一部分时拆出这部分；只按原文定位，改过文字要先保存。
  const editTitle = (() => {
    if (!editing || editingImage) return null;
    const raw = lines[editing.index]!;
    if (editing.draft !== raw.trim()) return { error: "先保存修改，再设为标题" };
    const el = textarea.current;
    const lead = raw.length - raw.trimStart().length;
    const selected = !!el && el.selectionStart !== el.selectionEnd;
    const [s, e] = selected ? [el.selectionStart, el.selectionEnd] : [0, editing.draft.length];
    const picked = editing.draft.slice(s, e);
    if (!picked.trim()) return { error: "选中的只有空白" };
    // 没选文字时整段太长（多数正文段落）：只禁用按钮，不提示，免得每次打开一段都读一遍错误。
    if (picked.trim().length > MAX_SELECTION_TITLE) return selected ? { error: `超过 ${MAX_SELECTION_TITLE} 字，不能设为标题` } : null;
    return { raw, start: lead + s, end: lead + e };
  })();
  const setEditingAs = (kind: TitleKind) => {
    if (!editing || !editTitle || "error" in editTitle || disabled) return;
    open.current = null;
    refocus.current = editing.index;
    setEditing(null);
    onSetSelection?.(editTitle.raw, kOf(editing.index), editTitle.start, editTitle.end, kind);
  };
  // 手机软键盘没有 Shift+Enter：触屏上回车也保存，拆段用「拆段」按钮，不再按回车悄悄拆成两段（#285）。
  const touch = matchMedia("(pointer: coarse)").matches;
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      finish(false);
      // Safari 在输入法上屏后才触发 keydown，此时 isComposing 为 false、keyCode 为 229。
    } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
      e.preventDefault();
      finish(true);
    }
  };

  return (
    <div ref={box} data-editing className="relative mb-6 leading-8">
      {lines.map((line, i) => (
        <Fragment key={i}>
          {autoNote(i, "before")}
          {/* 空行保留为段距：去掉后段落挤在一起（所有者决定，#298 之后改回）。 */}
          {!line.trim() ? (
            <div className="h-8" aria-hidden />
          ) : editing?.index === i ? (
            <div
              key={i}
              data-edit-line={i}
              // 切到别的窗口或标签页时也会失焦，这时不保存，回来后接着改；焦点离开这一块（点到页面别处）才保存，焦点留在点到的地方。
              // 用 Tab 移到下面的按钮不算离开，键盘也能按「设为章节」等（#256）。
              onKeyDown={(e) => {
                // 焦点在下面的按钮上时 Esc 也取消（输入框里的 Esc 由它自己处理，这里再调一次没有作用）。
                if (e.key !== "Escape") return;
                e.preventDefault();
                finish(false);
              }}
              onBlur={(e) => {
                if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                if (!pressingButtons.current && document.hasFocus()) finish(true, false);
              }}
              className="-mx-2 my-1 flex scroll-mt-16 scroll-mb-40 flex-col gap-1 rounded-md border border-primary/40 bg-primary/5 px-2 py-1.5"
            >
              <textarea
                ref={textarea}
                autoFocus
                onSelect={() => setSelectTick((n) => n + 1)}
                aria-label="修改这一段"
                enterKeyHint="done"
                aria-describedby="edit-paragraph-hint"
                maxLength={MAX_TEXT_EDIT_LENGTH}
                value={editing.draft}
                onChange={(e) => setEditing({ index: i, draft: e.target.value })}
                onKeyDown={onKeyDown}
                className="field-sizing-content min-h-16 w-full resize-none rounded-md border bg-background px-2 py-1 leading-8 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
                // 输入框里的文字去掉了段首空白，用首行缩进补回，打开时文字不往左跳（#274）。
                // shortcut: 全角空格算 1 字宽，其余空白按半角空格约 0.3 字宽估算，Tab 不按制表位展开；遇到 Tab 缩进的原稿再改。
                style={{ textIndent: `${[...(lines[i]!.match(/^\s*/)?.[0] ?? "")].reduce((w, c) => w + (c === "\u3000" ? 1 : 0.3), 0)}em` }}
              />
              <div className="flex flex-wrap items-center gap-2">
                {/* 按下时不让输入框失焦：失焦会按「保存」处理，点「取消」就来不及了。 */}
                <Button
                  size="sm"
                  className="pointer-coarse:h-11"
                  onPointerDown={pressButton}
                  onPointerCancel={releaseButton}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    releaseButton();
                    finish(true);
                  }}
                >
                  保存
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="pointer-coarse:h-11"
                  onPointerDown={pressButton}
                  onPointerCancel={releaseButton}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    releaseButton();
                    finish(false);
                  }}
                >
                  取消
                </Button>
                {touch && (
                  // 在光标处插入换行，保存时拆成两段。
                  <Button
                    size="sm"
                    variant="outline"
                    className="pointer-coarse:h-11"
                    onPointerDown={pressButton}
                    onPointerCancel={releaseButton}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      releaseButton();
                      const el = textarea.current;
                      if (!el) return;
                      const at = el.selectionStart;
                      // 程序插入绕过 maxLength：到上限时不插，免得保存时被拒。
                      if (editing.draft.length - (el.selectionEnd - at) >= MAX_TEXT_EDIT_LENGTH) return;
                      setEditing({ index: i, draft: `${editing.draft.slice(0, at)}\n${editing.draft.slice(el.selectionEnd)}` });
                      requestAnimationFrame(() => {
                        el.focus();
                        el.setSelectionRange(at + 1, at + 1);
                      });
                    }}
                  >
                    拆段
                  </Button>
                )}
                {onSetSelection && !editingImage &&
                  SELECTION_KINDS.map(([kind, label]) => (
                    <Button
                      key={kind}
                      size="sm"
                      variant="ghost"
                      className="pointer-coarse:h-11 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                      // 用 aria-disabled 而不是 disabled：点到它时不让输入框失焦保存，键盘也能停在它上面读到原因（#256）。
                      aria-disabled={!editTitle || "error" in editTitle || disabled || undefined}
                      aria-describedby="edit-paragraph-hint"
                      title="没选文字时设整段，选了一部分时拆出这部分"
                      onPointerDown={pressButton}
                      onPointerCancel={releaseButton}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        releaseButton();
                        setEditingAs(kind);
                      }}
                    >
                      {label}
                    </Button>
                  ))}
                <span id="edit-paragraph-hint" className="min-w-0 flex-1 text-xs leading-5 text-muted-foreground">
                  {touch ? "回车保存 · 「拆段」在光标处分成两段" : "Enter 保存 · Shift+Enter 拆段 · Esc 取消"} · 清空即删除
                  {/* 字数接近上限（80%）时才显示（#260）。 */}
                  {editing.draft.length >= MAX_TEXT_EDIT_LENGTH * 0.8 &&
                    ` · ${editing.draft.length.toLocaleString()}/${MAX_TEXT_EDIT_LENGTH.toLocaleString()} 字`}
                  {editTitle && "error" in editTitle && ` · ${editTitle.error}`}
                </span>
              </div>
            </div>
          ) : partial(i) ? (
            <div key={i} className="whitespace-pre-wrap">
              {withNotes(line, 0, true)}
            </div>
          ) : (
            <div
              key={i}
              role="button"
              tabIndex={0}
              data-line={i}
              // 重新整理期间用 aria-disabled 而不是 disabled：保住焦点，整理完可以接着按 Enter 修改。
              aria-disabled={disabled || undefined}
              onClick={() => start(i)}
              onKeyDown={(e) => {
                // 一按键盘就恢复焦点环。
                if (isLanded(i)) onLandingSeen?.();
                if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
                e.preventDefault();
                start(i);
              }}
              // shortcut: 按文字认出改过的段，同文字的其他段也会标出；真有误标再按出现次序认。
              data-landed={isLanded(i) || undefined}
              onBlur={isLanded(i) ? onLandingSeen : undefined}
              data-edited={edited?.has(line.trim()) || undefined}
              // 读屏也知道改过；不放进名字，名字仍是这一段的文字（#268）。
              aria-description={edited?.has(line.trim()) ? "已修改" : undefined}
              className="-mx-2 mb-1 block cursor-text rounded-md bg-muted/35 px-2 text-left whitespace-pre-wrap outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring aria-disabled:cursor-wait data-landed:animate-landed data-landed:ring-0 data-edited:shadow-[inset_3px_0_0_var(--color-primary)] has-[img]:flow-root [&_img]:max-h-[240px]"
            >
              {disabled && saved?.index === i && saved.pageStart === pageStart ? (
                <span className="text-muted-foreground">
                  {withNotes(saved.draft.trim(), 0, true) || (
                    <>
                      <span className="line-through">{withNotes(line, 0, true)}</span>
                      <span className="ml-2 text-xs">（删除）</span>
                    </>
                  )}
                  <span className="ml-2 text-xs">整理中…</span>
                </span>
              ) : (
                <>
                  {withMark(line, i)}
                  {isRecorded(i) && (
                    <span aria-hidden className="ml-2 rounded-sm bg-primary/10 px-1.5 py-0.5 align-middle text-xs text-primary">
                      已记录
                    </span>
                  )}
                </>
              )}
            </div>
          )}
          {autoNote(i, "after")}
        </Fragment>
      ))}
      {selection && onSetSelection && (
        // 按下工具条时不让选区消失（鼠标）；触屏上选区仍可能被清掉，由 pressingToolbar 保住工具条直到点击结束。
        <div
          role="toolbar"
          aria-label="选中的文字"
          style={{ top: selection.top, left: selection.left }}
          onMouseDown={(e) => e.preventDefault()}
          onPointerDown={() => {
            pressingToolbar.current = true;
          }}
          onPointerUp={() => {
            // 触屏的 click 在松手之后才到；稍后放开，期间选区的变化不关掉工具条。
            setTimeout(() => {
              pressingToolbar.current = false;
              if (document.getSelection()?.isCollapsed) setSelectionState(null);
            }, 400);
          }}
          className="absolute z-10 flex max-w-[calc(100%-1rem)] flex-wrap items-center gap-1 rounded-md border bg-popover p-1 text-sm leading-5 text-popover-foreground shadow-md"
        >
          {!selectedImage && SELECTION_KINDS.map(([kind, label]) => (
            <Button
              key={kind}
              size="xs"
              variant="ghost"
              className="pointer-coarse:h-11"
              disabled={!selection.target || !selection.text.trim() || tooLong || disabled}
              onClick={() => setSelection(kind)}
            >
              {label}
            </Button>
          ))}
          <Button
            size="xs"
            variant="ghost"
            className="pointer-coarse:h-11"
            onClick={async () => {
              const ok = navigator.clipboard
                ? await navigator.clipboard.writeText(selection.text).then(() => true, () => false)
                : copyByCommand(selection.text);
              // 复制失败（如没有剪贴板权限）时不显示「已复制」。
              clearTimeout(copiedTimer.current);
              setCopied(ok);
              if (ok) copiedTimer.current = window.setTimeout(() => setCopied(false), 1500);
            }}
          >
            {copied ? "已复制" : "复制"}
          </Button>
          {!selection.target && <span className="px-1 text-xs text-muted-foreground">只能选择一行中的文字</span>}
          {selection.target && tooLong && (
            <span className="px-1 text-xs text-muted-foreground">超过 {MAX_SELECTION_TITLE} 字，不能设为标题</span>
          )}
        </div>
      )}
    </div>
  );
}
