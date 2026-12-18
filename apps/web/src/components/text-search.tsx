import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDownIcon, ChevronUpIcon, ListIcon, SearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { searchChapters, type SearchHit } from "@/lib/search";
import { useBarHeight } from "@/lib/phone-bar";
import { cn } from "@/lib/utils";

/**
 * 全文搜索章节标题与正文。按回车或「搜索」后才查找（整本书解码一次较慢，不随输入实时查找）。
 * 章节或正文变了（例如重新整理）时自动按原搜索词重新查找。
 * 传入 replace 时（编辑模式）宽屏整块是 display: contents，排进父元素里：父元素要是有定位的 flex-wrap 容器
 * （吸顶的编辑工具栏），结果浮层挂在它底下；替换栏与结果导航用 order-last 占它的最后一行（#255）。
 * 传入 replace 时可以替换：「替换」只换选中的那一处，「全部替换」把每一处各记成一条正文修改（#254）。
 */
/** 「全部替换」超过这么多处先确认（#287）。 */
const REPLACE_ALL_CONFIRM = 50;

export function TextSearch({
  chapters,
  textOf,
  onJump,
  replace,
  before,
  scope = "",
}: {
  chapters: readonly { order: number; title: string }[];
  /** 放在搜索框前面，与它同一行（如搜索范围切换，#356）。 */
  before?: ReactNode;
  /** 搜索范围的标识（如「本章」时的章节序号）：换了范围，刚全部替换过的那一对词可以再按（#356）。 */
  scope?: string;
  /** 传入稳定的函数，否则每次渲染都会重新搜索。 */
  textOf: (order: number) => string;
  /** keepFocus：从「上一处 / 下一处」或「替换并查找下一个」跳转，焦点留在按钮上。 */
  onJump: (hit: SearchHit, keepFocus?: boolean) => void;
  replace?: {
    /** 返回是否已替换（达到上限等时为 false）。 */
    onReplace: (hit: SearchHit, query: string, replacement: string) => boolean;
    /** 返回是否已替换（达到上限等时为 false）。 */
    onReplaceAll: (query: string, replacement: string) => boolean;
    /** 这一处能否替换（前言等合成标题不能）。 */
    canReplace: (hit: SearchHit, query: string, replacement: string) => boolean;
    /** 这一处已是替换词的一部分（替换词含查找词时），不再替换（#262）。 */
    isOwn: (hit: SearchHit, query: string, replacement: string) => boolean;
    disabled?: boolean;
  };
}) {
  const [replacement, setReplacement] = useState("");
  const hintId = useId();
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [active, setActive] = useState<number>();
  const [open, setOpen] = useState(true);
  // 替换后等结果刷新，再从这个序号往后找第一处可替换的：「替换并查找下一个」跳过去（#243），「替换」只记下，
  // 「下一处」从那里接着走（#262）。
  const [next, setNext] = useState<{ index: number; jump: boolean }>();
  const [resume, setResume] = useState<number>();
  const [jumpTo, setJumpTo] = useState<SearchHit>();
  // 刚做完「全部替换」：结果变成 0 时不说「没有找到」，已替换由工具栏状态说（#248、#255）。
  const [replacedAll, setReplacedAll] = useState<string>();
  // 刚「全部替换」过的这一对词：再按没有可换的（剩下的可能是前言这类不能替换的标题），换了词才能再按（#262）。
  const [replacedPair, setReplacedPair] = useState<string>();
  // 处数多时先确认：改动散在全书，不容易察觉（#287）。
  const [confirmAll, setConfirmAll] = useState(false);
  const pair = `${scope}\n${submitted}\n${replacement}`;
  const result = useMemo(() => (submitted ? searchChapters(chapters, textOf, submitted) : null), [chapters, textOf, submitted]);
  // 替换词含查找词（如「他」→「他们」）时，已是替换词一部分的命中不再替换，否则会叠成「他们们」（#262）。
  const growing = !!replace && !!submitted && replacement !== submitted && replacement.includes(submitted);
  const isOwn = replace?.isOwn;
  const own = useMemo(
    () => new Set(growing && result && isOwn ? result.hits.flatMap((h, i) => (isOwn(h, submitted, replacement) ? [i] : [])) : []),
    // isOwn 每次渲染新建，判断只取决于正文（随 chapters 一起变）与这几项。
    [growing, result, chapters, submitted, replacement],
  );
  // 还能替换的处数；结果超过列出的上限时，没列出的按可替换算。
  const replaceable = result ? result.total - own.size : 0;
  const replaceAll = () => {
    if (!replace?.onReplaceAll(submitted, replacement)) return;
    setReplacedAll(submitted);
    setReplacedPair(pair);
  };
  // 只数列出的、会被替换的结果；超过列出上限时写「以上」。
  const chapterCount = confirmAll && result ? new Set(result.hits.filter((_, i) => !own.has(i)).map((h) => h.order)).size : 0;
  // 重新整理后自动重新搜索，原来选中的行号指向别的结果。
  const [shownResult, setShownResult] = useState(result);
  if (shownResult !== result) {
    setShownResult(result);
    setActive(undefined);
    setResume(undefined);
    if (next !== undefined && result?.hits.length) {
      // 从 next.index 往后找第一处可替换的，到末尾绕回开头；全都不能替换时停在原处。
      const n = result.hits.length;
      // own 已按这份新结果算好（同一次渲染中 useMemo 先于这里执行）。
      let i = next.index % n;
      for (let step = 0; step < n && own.has(i); step++) i = (i + 1) % n;
      if (next.jump) {
        setActive(i);
        setJumpTo(result.hits[i]);
      } else setResume(i);
    }
    setNext(undefined);
  }
  useEffect(() => {
    if (!jumpTo) return;
    onJump(jumpTo, true);
    setJumpTo(undefined);
  }, [jumpTo, onJump]);
  // 跳到第 i 处并收起列表；越界时绕回另一头。
  const go = (i: number, keepFocus = false) => {
    const hits = result?.hits;
    if (!hits?.length) return;
    const k = (i + hits.length) % hits.length;
    setActive(k);
    setResume(undefined);
    setOpen(false);
    onJump(hits[k]!, keepFocus);
  };
  const hit = active === undefined ? undefined : result?.hits[active];
  const ownHit = active !== undefined && own.has(active);
  const blocked = !!replace && !!hit && !ownHit && !replace.canReplace(hit, submitted, replacement);
  // 还没选中一处时：「替换并查找下一个」先跳到第一处可替换的，「替换」写明要先选一处（#270）。
  // 从接着走的位置往后找列出的结果中第一处能替换的（跳过已是替换词一部分的、前言这类不能换的）；没有时为 -1。
  const firstReplaceable = (() => {
    const hits = replace && !hit && result ? result.hits : [];
    for (let step = 0; step < hits.length; step++) {
      const i = ((resume ?? 0) + step) % hits.length;
      if (!own.has(i) && replace!.canReplace(hits[i]!, submitted, replacement)) return i;
    }
    return -1;
  })();
  const pickFirst = !!replace && !replace.disabled && firstReplaceable >= 0;
  const replaceNextDisabled = !replace || replace.disabled || (pickFirst ? false : !hit || blocked || ownHit || replacement === submitted);
  const replaceNext = () => {
    floatFocus.current = "replace";
    if (pickFirst) return go(firstReplaceable, true);
    if (!replace!.onReplace(hit!, submitted, replacement)) return;
    // 换完这一处就从结果中消失，下一处顶到同一个序号；替换词里还含查找词时，这一处仍在但已不可替换，会被跳过。
    setNext({ index: active!, jump: true });
    setActive(undefined);
  };
  // 手机上选中一处后，第几处、上一处/下一处与「替换并查找下一个」浮在屏幕底部：逐处看长章节时不用滚回工具栏（#278）。
  // 「替换并查找下一个」等结果刷新时 active 暂时为空，栏不卸载，焦点不丢。
  const floating = !!replace && (active !== undefined || !!next?.jump) && !open;
  const floatRef = useRef<HTMLDivElement>(null);
  useBarHeight(floatRef, floating, "--replace-bar-h");
  // 在行内点了「下一处」等，浮动栏出现、行内这一排在手机上隐藏：焦点跟到浮动栏里同一个按钮，不掉到 body。
  const floatFocus = useRef<string | null>(null);
  useEffect(() => {
    const want = floatFocus.current;
    floatFocus.current = null;
    if (!floating || !want) return;
    const el = document.activeElement as HTMLElement | null;
    if (el && el !== document.body && el.offsetParent) return;
    floatRef.current?.querySelector<HTMLElement>(`[data-float="${want}"]`)?.focus();
  }, [floating]);
  const position = result && active !== undefined
    ? `第 ${(active + 1).toLocaleString()} / ${result.hits.length.toLocaleString()} 处${result.total > result.hits.length ? `（共 ${result.total.toLocaleString()} 处）` : ""}`
    : "";
  const goPrev = () => {
    floatFocus.current = "prev";
    go((active ?? resume ?? 0) - 1, true);
  };
  const goNext = () => {
    floatFocus.current = "next";
    go(active === undefined ? (resume ?? 0) : active + 1, true);
  };
  const mark = (s: string) => <mark className="rounded-sm bg-amber-200 px-0.5 text-foreground dark:bg-amber-500/40">{s}</mark>;

  return (
    // 结果浮在下方，不把正文往下推（#241）；Esc 或「×」收起，再按「搜索」重新打开。
    <div
      className={cn("relative flex flex-col gap-2", replace && "md:contents")}
      onKeyDown={(e) => {
        // 只在结果浮层开着时拦下 Esc，不吞掉外层（如对话框）的 Esc。
        if (e.key === "Escape" && result && open && result.hits.length > 0) {
          e.stopPropagation();
          setOpen(false);
        }
      }}
    >
      {/* 结果浮层挂在整块搜索的底下，不盖住替换栏；编辑时宽屏整块拆进吸顶工具栏，替换栏和结果导航占第二行，
          浮层挂在工具栏底下（#255）。 */}
      {/* 宽屏至少放得下最窄的搜索框（160px）和「搜索」：放不下时工具栏换行，不让右边的按钮组压住「搜索」（#278）。 */}
      <div className="min-w-0 flex-1 md:min-w-60">
        <form
          role="search"
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setSubmitted(query.trim());
            setNext(undefined);
            setResume(undefined);
            setReplacedAll(undefined);
            // 重新搜索（如撤销了全部替换后）可以再全部替换。
            setReplacedPair(undefined);
            setOpen(true);
          }}
        >
          {before}
          <Input
            type="search"
            aria-label="搜索章节标题和正文"
            placeholder="搜索章节标题和正文"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              // 清空输入框（含搜索框自带的清除按钮）时收起结果。
              if (!e.target.value) setSubmitted("");
            }}
            // 编辑时宽屏工具栏挤，留出能看清搜索词的宽度（#274）。
            className="max-w-sm min-w-40 pointer-coarse:h-11"
          />
          <Button type="submit" variant="outline" className="pointer-coarse:h-11" disabled={!query.trim()}>
            <SearchIcon aria-hidden />
            搜索
          </Button>
        </form>
        {result && open && result.hits.length > 0 && (
          <div className="absolute inset-x-0 top-full z-30 mt-1 max-w-xl rounded-xl border bg-popover text-sm text-popover-foreground shadow-lg">
            <button
              type="button"
              aria-label="收起搜索结果"
              onClick={() => setOpen(false)}
              className="absolute top-1.5 right-1.5 flex size-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted pointer-coarse:size-11"
            >
              <XIcon aria-hidden className="size-4" />
            </button>
            <p aria-live="polite" className="border-b px-3 py-2 pr-10 text-muted-foreground">
              {`找到 ${result.total.toLocaleString()} 处${result.total > result.hits.length ? `，只列出前 ${result.hits.length} 处` : ""}`}
            </p>
            {result.hits.length > 0 && (
              <ol className="max-h-60 overflow-y-auto py-1">
                {result.hits.map((hit, i) => {
                  const title = chapters[hit.order]?.title ?? `#${hit.order}`;
                  return (
                    <li key={i}>
                      <button
                        type="button"
                        // 跳过去后收起列表，不盖住正文中标出的这一处（#248）。
                        onClick={() => go(i)}
                        className={cn("flex w-full flex-col px-3 py-1.5 text-left hover:bg-muted pointer-coarse:py-3", active === i && "bg-muted")}
                      >
                        <span className="truncate text-xs text-muted-foreground">
                          {hit.kind === "title"
                            ? title.split(submitted).map((part, k) => (
                                <Fragment key={k}>
                                  {k > 0 && mark(submitted)}
                                  {part}
                                </Fragment>
                              ))
                            : title}
                          {hit.kind === "title" && " · 章节标题"}
                        </span>
                        {hit.kind === "body" && (
                          <span className="truncate">
                            {hit.before}
                            {mark(submitted)}
                            {hit.after}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        )}
      </div>
      {/* 这一行有内容时才渲染，免得空行多占间距、打开结果列表时下方跳动。 */}
      {result && ((replace && result.total > 0) || blocked || !(open && result.hits.length > 0) && !(result.total === 0 && replacedAll === submitted)) && (
        <div className="flex flex-col gap-1 md:order-last md:basis-full">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {/* 替换栏只在有搜索结果时出现；机制说明在编辑提示的「?」里（#242）。 */}
            {replace && result.total > 0 && (
              <>
                <Input
                  aria-label="替换为"
                  aria-describedby={blocked || ownHit || pickFirst ? hintId : undefined}
                  placeholder="替换为（可留空）"
                  value={replacement}
                  onChange={(e) => setReplacement(e.target.value)}
                  // 手机上输入框独占一行，按钮在下一行铺满，不挤在右边窄列里（#270）。
                  className="min-w-40 flex-1 max-md:basis-full md:max-w-64 pointer-coarse:h-11"
                />
                {/* 逐处审核靠它，放第一位、做主按钮（#278）。 */}
                <Button className={cn("pointer-coarse:h-11 max-md:flex-1", floating && "max-md:hidden")} disabled={replaceNextDisabled} onClick={replaceNext}>
                  替换并查找下一个
                </Button>
                <Button
                  variant="outline"
                  className="pointer-coarse:h-11 max-md:flex-1"
                  aria-describedby={pickFirst ? hintId : undefined}
                  disabled={replace.disabled || !hit || blocked || ownHit || replacement === submitted}
                  onClick={() => {
                    if (replace.onReplace(hit!, submitted, replacement)) setNext({ index: active!, jump: false });
                    setActive(undefined);
                  }}
                >
                  替换
                </Button>
                <Button
                  variant="outline"
                  className="pointer-coarse:h-11 max-md:flex-1"
                  disabled={replace.disabled || replacement === submitted || replaceable === 0 || replacedPair === pair}
                  onClick={() => (replaceable > REPLACE_ALL_CONFIRM ? setConfirmAll(true) : replaceAll())}
                >
                  全部替换（{replaceable.toLocaleString()} 处）
                </Button>
              </>
            )}
            {/* 全部替换后结果为 0 时不再说什么：工具栏状态已写明（#255）。 */}
            {!(open && result.hits.length > 0) && !(result.total === 0 && replacedAll === submitted) && (
              // 结果列表收起时的一行：第几处、上一处/下一处、展开列表；不盖住正文（#248）。
              <div className={cn("flex min-h-9 flex-wrap items-center gap-1 text-sm text-muted-foreground", floating && "max-md:hidden")}>
                <p aria-live="polite" className="mr-1">
                  {result.total === 0
                    ? `没有找到「${submitted}」`
                    : active === undefined
                      ? `找到 ${result.total.toLocaleString()} 处`
                      : // 超过列出的上限时只能逐处走前 hits.length 处，分母用它，另写总数。
                        position}
                </p>
                {result.hits.length > 0 && (
                  <>
                    <Button size="icon-sm" variant="ghost" className="pointer-coarse:size-11" aria-label="上一处" onClick={goPrev}>
                      <ChevronUpIcon aria-hidden />
                    </Button>
                    <Button size="icon-sm" variant="ghost" className="pointer-coarse:size-11" aria-label="下一处" onClick={goNext}>
                      <ChevronDownIcon aria-hidden />
                    </Button>
                    <Button size="sm" variant="ghost" className="pointer-coarse:h-11" onClick={() => setOpen(true)}>
                      <ListIcon aria-hidden />
                      结果列表
                    </Button>
                  </>
                )}
              </div>
            )}
          </div>
          {replace && (blocked || ownHit || pickFirst || (growing && replaceable === 0 && result.total > 0)) && (
            <p id={hintId} className="text-xs text-muted-foreground">
              {pickFirst
                ? "先选一处再替换：点结果中的一处，或按「替换并查找下一个」跳到第一处。"
                : blocked
                  ? "选中的这一处是没有标题行的章节（如前言），或替换后标题为空，不能替换。"
                  : growing && replaceable === 0
                    ? `剩下的 ${result.total.toLocaleString()} 处都已是「${replacement}」的一部分，不再替换。`
                    : `这一处已是「${replacement}」的一部分，不再替换。`}
            </p>
          )}
        </div>
      )}
      {floating && (
        <div
          ref={floatRef}
          role="group"
          aria-label="逐处替换"
          className="fixed inset-x-0 bottom-[var(--phone-bar-h,0px)] z-20 flex items-center gap-1 border-t bg-background px-4 pt-2 pb-[max(0.5rem,calc(env(safe-area-inset-bottom)-var(--phone-bar-h,0px)))] text-sm text-muted-foreground md:hidden"
        >
          <span className="mr-auto tabular-nums">{position}</span>
          <Button size="icon" variant="ghost" className="size-11" aria-label="上一处" data-float="prev" onClick={goPrev}>
            <ChevronUpIcon aria-hidden />
          </Button>
          <Button size="icon" variant="ghost" className="size-11" aria-label="下一处" data-float="next" onClick={goNext}>
            <ChevronDownIcon aria-hidden />
          </Button>
          <Button className="h-11" data-float="replace" disabled={replaceNextDisabled} onClick={replaceNext}>
            替换并查找下一个
          </Button>
        </div>
      )}
      {replace && result && (
        <ConfirmDialog
          open={confirmAll}
          onOpenChange={setConfirmAll}
          title={replacement ? `把「${submitted}」全部替换为「${replacement}」？` : `删除全部「${submitted}」？`}
          description={`共 ${replaceable.toLocaleString()} 处，分布在 ${chapterCount.toLocaleString()} 章${result.hits.length < result.total ? "以上" : ""}。每处各记一条正文修改，可以一步撤销。`}
          confirmLabel={`全部替换（${replaceable.toLocaleString()} 处）`}
          onConfirm={() => {
            setConfirmAll(false);
            replaceAll();
          }}
        />
      )}
    </div>
  );
}
