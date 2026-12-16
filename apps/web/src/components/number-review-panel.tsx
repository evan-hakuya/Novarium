import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { NumberAnomaly, ProcessOptions } from "@novarium/core";
import { ChevronDownIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  fixAiLines,
  ignoreAiLines,
  LINE_KIND_TEXT,
  unfixAiLines,
  unignoreAiLines,
  type AiReviewItem,
} from "@/lib/ai-review";
import {
  ANOMALY_KINDS,
  canFix,
  countPending,
  excerpt,
  isAiItem,
  isAdvisory,
  itemKind,
  seamMarks,
  seamRuns,
  type ReviewItem,
  type ReviewKind,
  type ReviewStatus,
} from "@/lib/number-review";
import { cn } from "@/lib/utils";

/** 待处理；已处理（已修复、已忽略、无需处理）；全部。 */
type Tab = "pending" | "done" | "all";
type KindTab = ReviewKind | "all";

const TABS: { value: Tab; label: string }[] = [
  { value: "pending", label: "待处理" },
  { value: "done", label: "已处理" },
  { value: "all", label: "全部" },
];

const inTab = (tab: Tab, item: ReviewItem) => tab === "all" || (tab === "pending") === (item.status === "pending");

const STATUS_TEXT: Record<ReviewStatus, string> = {
  pending: "待处理",
  noAction: "无需处理",
  ignored: "已忽略",
  fixed: "已修复",
};

/** 每种异常的处理方式，显示在每条待处理的异常下面。 */
const UNFIXABLE_HELP = "无法自动修复，多半来自原稿本身；确认无误后可以忽略。";
const KIND_HELP: Record<ReviewKind, string> = {
  outOfOrder: "修复：连同其后的番外等无序号章节，移到同一分卷中按序号应在的位置。",
  missing: UNFIXABLE_HELP,
  duplicate: UNFIXABLE_HELP,
  numberTypo: "修复：把标题中的序号改为前后两章之间空出的那个；连续几章一起写错时依次改正。",
  sectionReset: "序号重新从 1 开始，视为新的分卷，分卷内单独检查。",
  aiLine: "修复：按 AI 的判断修正这一行。",
  notice: "修复：这一行单独成章、不带序号，标为作者公告；忽略则保持规则的结果。",
};

/** 一次最多渲染的条数；全选与批量操作仍作用于标签页中的全部异常。 */
const MAX_RENDERED = 300;

/** 标签行放不下时横向滚动，不撑宽页面。 */
const TAB_ROW =
  "flex max-w-full justify-start overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden pointer-coarse:h-11!";
/** 触屏上行内按钮的可点区域不小于 44px。 */
const TOUCH = "pointer-coarse:h-11 pointer-coarse:px-3";

const without = (list: string[], keys: ReadonlySet<string>) => list.filter((k) => !keys.has(k));
const union = (list: string[], keys: Iterable<string>) => [...new Set([...list, ...keys])];

/**
 * 章节异常的逐条处理：章节序号异常（修复即移动乱序章节）与 AI 复核结果（修复即按 AI 的判断修正这一行），
 * 可以修复、忽略、撤销，支持勾选后批量操作。系统已自动处理的分卷边界显示「无需处理」。
 */
export function NumberReviewPanel({
  items,
  chapterTitle,
  onJump,
  options,
  onChangeOptions,
  onPatchOptions,
  toolbar,
  note,
  seams,
  disabled,
}: {
  items: ReviewItem[];
  chapterTitle: (order: number) => string;
  /** 跳到章节；line 是要在正文中高亮的一行（AI 条目），不传时跳到章节标题。 */
  onJump: (order: number, line?: string) => void;
  options: ProcessOptions;
  onChangeOptions: (next: ProcessOptions) => void;
  onPatchOptions: (next: ProcessOptions) => void;
  /** 标题右侧的操作区，例如 AI 复核。 */
  toolbar?: ReactNode;
  /** 面板顶部的补充说明（如未开启 AI 时的请假条提示）。 */
  note?: ReactNode;
  /** 章节数与读取一章正文，用于「对照前后文」；不传时不提供对照（书详情页正文在服务端）。 */
  seams?: { count: number; text: (order: number) => string };
  disabled?: boolean;
}) {
  const counts = useMemo(() => {
    const pending = items.filter((i) => i.status === "pending").length;
    return { pending, done: items.length - pending, all: items.length } satisfies Record<Tab, number>;
  }, [items]);
  const [tab, setTab] = useState<Tab>(counts.pending > 0 ? "pending" : "all");
  const [kind, setKind] = useState<KindTab>("all");
  const [checked, setChecked] = useState<Set<string>>(new Set());
  // 一次只展开一条的前后文对照，列表不至于太长。
  const [openSeam, setOpenSeam] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState({ text: "", seq: 0 });
  const rowId = useId();
  // 第一行按处理状态筛选，第二行在其中按异常类型筛选。
  const inStatus = useMemo(() => items.filter((i) => inTab(tab, i)), [items, tab]);
  const kindCounts = useMemo(() => {
    const c = Object.fromEntries(ANOMALY_KINDS.map((k) => [k.kind, 0])) as Record<string, number>;
    for (const item of inStatus) c[itemKind(item)]!++;
    return c;
  }, [inStatus]);
  // 待处理中挡住导入的排在前面，只供参考的排在后面，分两组显示。
  const visible = useMemo(() => {
    const list = kind === "all" ? inStatus : inStatus.filter((i) => itemKind(i) === kind);
    return tab === "pending" ? [...list.filter((i) => !isAdvisory(i)), ...list.filter(isAdvisory)] : list;
  }, [inStatus, kind, tab]);

  // 切换标签页或处理后，只保留仍在当前标签页中的勾选。
  useEffect(() => {
    const keys = new Set(visible.map((i) => i.key));
    setChecked((prev) => new Set([...prev].filter((k) => keys.has(k))));
  }, [visible]);

  const header = (text: string) => (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="font-medium">章节异常：{text}</span>
      {toolbar}
    </div>
  );

  const announce = (verb: string, list: ReviewItem[]) => {
    if (list.length === 0) return;
    const text = list.length === 1 ? `${verb}：${itemLabel(list[0]!, chapterTitle)}` : `${verb} ${list.length} 处异常`;
    setAnnouncement((prev) => ({ text, seq: prev.seq + 1 }));
  };

  // 章节序号异常按 key 记录；AI 复核结果按行记录（见 lib/ai-review.ts）。
  const split = (list: ReviewItem[]) => {
    const ai = list.filter(isAiItem);
    return { numberKeys: list.filter((i) => !isAiItem(i)).map((i) => i.key), ai };
  };
  const apply = (
    list: ReviewItem[],
    number: (o: ProcessOptions, keys: string[]) => ProcessOptions,
    ai: (o: ProcessOptions, items: AiReviewItem[]) => ProcessOptions,
    base = options,
  ) => {
    const parts = split(list);
    let next = parts.numberKeys.length ? number(base, parts.numberKeys) : base;
    if (parts.ai.length) next = ai(next, parts.ai);
    return next;
  };
  // 修复会改变分章，需要重新整理；忽略只改记录。
  const fix = (list: ReviewItem[]) => {
    announce("已修复", list);
    onChangeOptions(
      apply(
        list,
        (o, keys) => ({ ...o, numberFixes: union(o.numberFixes, keys), numberIgnores: without(o.numberIgnores, new Set(keys)) }),
        fixAiLines,
      ),
    );
  };
  const unfixed = (list: ReviewItem[], base = options) =>
    apply(list, (o, keys) => ({ ...o, numberFixes: without(o.numberFixes, new Set(keys)) }), unfixAiLines, base);
  const unignored = (list: ReviewItem[], base = options) =>
    apply(list, (o, keys) => ({ ...o, numberIgnores: without(o.numberIgnores, new Set(keys)) }), unignoreAiLines, base);
  const unfix = (list: ReviewItem[]) => {
    announce("已撤销修复", list);
    onChangeOptions(unfixed(list));
  };
  const ignore = (list: ReviewItem[]) => {
    announce("已忽略", list);
    onPatchOptions(apply(list, (o, keys) => ({ ...o, numberIgnores: union(o.numberIgnores, keys) }), ignoreAiLines));
  };
  const unignore = (list: ReviewItem[]) => {
    announce("已撤销忽略", list);
    onPatchOptions(unignored(list));
  };

  /** 批量撤销：先撤销忽略再撤销修复，合成一次修改，避免两次修改互相覆盖；含已修复的才需要重新整理。 */
  const undo = (list: ReviewItem[]) => {
    announce("已撤销", list);
    const fixed = list.filter((i) => i.status === "fixed");
    const next = unfixed(fixed, unignored(list.filter((i) => i.status === "ignored")));
    (fixed.length > 0 ? onChangeOptions : onPatchOptions)(next);
  };

  const batchable = tab !== "all";
  // 「无需处理」的异常没有操作，不能勾选。
  const checkable = (i: ReviewItem) => i.status !== "noAction";
  const selectable = visible.filter(checkable);
  const selected = selectable.filter((i) => checked.has(i.key));
  const selectedFixable = selected.filter(canFix);
  const allChecked = selectable.length > 0 && selected.length === selectable.length;
  // 待处理分两组，每组一个列表；其他标签页只有一组。index 是行在 visible 中的位置，用于关联勾选框与文字。
  const shown = visible.slice(0, MAX_RENDERED).map((item, index) => ({ item, index }));
  // 展开的那条不在列表里了（切换标签页、已修复）时，列表恢复原来的高度。
  const seamOpen = shown.some(({ item }) => item.key === openSeam && hasSeams(item));
  const blockingCount = tab === "pending" ? visible.filter((i) => !isAdvisory(i)).length : 0;
  const groups = (
    tab === "pending"
      ? [
          { title: `挡住导入，处理完才能继续（${blockingCount}）`, items: shown.filter((r) => !isAdvisory(r.item)) },
          { title: `供参考，不挡住导入（${visible.length - blockingCount}）`, items: shown.filter((r) => isAdvisory(r.item)) },
        ]
      : [{ title: null, items: shown }]
  ).filter((g) => g.items.length > 0);

  const jump = (order: number, line?: string) => (
    <button type="button" className="text-left underline underline-offset-2 hover:text-foreground" onClick={() => onJump(order, line)}>
      {chapterTitle(order)}
    </button>
  );

  return (
    <section className="flex flex-col gap-3 rounded-xl border p-4 text-sm">
      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement.text && <span key={announcement.seq}>{announcement.text}</span>}
      </p>
      {header(items.length === 0 ? "没有发现异常" : pendingSummary(countPending(items), counts.pending))}
      {note}
      {items.length > 0 && (
        <>
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="min-w-0">
        <ScrollableTabsList watchKey={TABS.map((t) => `${t.value}:${counts[t.value]}`).join(",")}>
          {TABS.map((t) => (
            <TabsTrigger key={t.value} value={t.value} className="flex-none">
              {t.label} {counts[t.value]}
            </TabsTrigger>
          ))}
        </ScrollableTabsList>
      </Tabs>
      <Tabs value={kind} onValueChange={(v) => setKind(v as KindTab)} className="min-w-0">
        <ScrollableTabsList
          variant="line"
          watchKey={`${inStatus.length}:${ANOMALY_KINDS.map((k) => `${k.kind}:${kindCounts[k.kind]}`).join(",")}:${kind}`}
        >
          <TabsTrigger value="all" className="flex-none">
            全部类型 {inStatus.length}
          </TabsTrigger>
          {/* 只列出当前状态下有异常的类型；已选中的类型即使变为 0 也保留，避免选中项消失。 */}
          {ANOMALY_KINDS.filter((k) => kindCounts[k.kind]! > 0 || k.kind === kind).map((k) => (
            <TabsTrigger key={k.kind} value={k.kind} className="flex-none">
              {k.label} {kindCounts[k.kind]}
            </TabsTrigger>
          ))}
        </ScrollableTabsList>
      </Tabs>

      {batchable && selectable.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
          <label className="flex items-center gap-2 text-muted-foreground">
            <Checkbox
              aria-label="全选"
              className="pointer-coarse:after:-inset-3.5"
              checked={allChecked ? true : selected.length > 0 ? "indeterminate" : false}
              disabled={disabled}
              onCheckedChange={(v) => setChecked(v === true ? new Set(selectable.map((i) => i.key)) : new Set())}
            />
            {selected.length > 0 ? `已选 ${selected.length} / ${selectable.length}` : `全选（${selectable.length}）`}
          </label>
          <div className="flex gap-2">
            {tab === "pending" && (
              <>
                <Button size="sm" className={TOUCH} disabled={disabled || selectedFixable.length === 0} onClick={() => fix(selectedFixable)}>
                  批量修复{selectedFixable.length > 0 && ` ${selectedFixable.length}`}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className={TOUCH}
                  disabled={disabled || selected.length === 0}
                  onClick={() => ignore(selected)}
                >
                  批量忽略{selected.length > 0 && ` ${selected.length}`}
                </Button>
              </>
            )}
            {tab === "done" && (
              <Button
                size="sm"
                variant="outline"
                className={TOUCH}
                disabled={disabled || selected.length === 0}
                onClick={() => undo(selected)}
              >
                批量撤销{selected.length > 0 && ` ${selected.length}`}
              </Button>
            )}
          </div>
        </div>
      )}

      {visible.length === 0 ? (
        <p className="text-muted-foreground">
          没有{tab === "all" ? "" : TABS.find((t) => t.value === tab)!.label}
          {kind === "all" ? "" : `的${ANOMALY_KINDS.find((k) => k.kind === kind)!.label}`}异常。
        </p>
      ) : (
        <div className={cn("flex flex-col overflow-y-auto", seamOpen ? "max-h-[36rem]" : "max-h-72")}>
          {groups.map((group) => (
            <div key={group.title ?? "all"}>
              {group.title && <p className="pt-2 pb-1 text-xs font-medium text-muted-foreground">{group.title}</p>}
              <ul className="flex flex-col">
                {group.items.map(({ item, index }) => (
                  <li key={item.key} className="flex flex-wrap items-center gap-x-3 border-b py-1.5 last:border-b-0">
                    {batchable && checkable(item) && (
                      <Checkbox
                        aria-labelledby={`${rowId}-${index}`}
                        className="pointer-coarse:after:-inset-3.5"
                        checked={checked.has(item.key)}
                        disabled={disabled}
                        onCheckedChange={(v) =>
                          setChecked((prev) => {
                            const next = new Set(prev);
                            if (v === true) next.add(item.key);
                            else next.delete(item.key);
                            return next;
                          })
                        }
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <span id={`${rowId}-${index}`} className={cn(item.status !== "pending" && "text-muted-foreground")}>
                        <ItemText item={item} jump={jump} />
                      </span>
                      {item.status === "pending" && <p className="text-xs text-muted-foreground">{KIND_HELP[itemKind(item)]}</p>}
                      {seams && hasSeams(item) && (
                        <button
                          type="button"
                          aria-expanded={openSeam === item.key}
                          aria-controls={openSeam === item.key ? `${rowId}-seam-${index}` : undefined}
                          className="mt-0.5 inline-flex items-center gap-0.5 text-xs font-medium text-primary hover:underline pointer-coarse:py-2"
                          onClick={() => setOpenSeam(openSeam === item.key ? null : item.key)}
                        >
                          对照前后文
                          <ChevronDownIcon aria-hidden className={cn("size-3.5 transition-transform motion-reduce:transition-none", openSeam === item.key && "rotate-180")} />
                        </button>
                      )}
                    </div>
                    {tab !== "pending" && (
                      <Badge variant={item.status === "pending" ? (isAdvisory(item) ? "secondary" : "destructive") : "outline"}>
                        {STATUS_TEXT[item.status]}
                      </Badge>
                    )}
                    <div className="flex shrink-0 gap-1">
                      {canFix(item) && (
                        <Button size="xs" className={TOUCH} disabled={disabled} onClick={() => fix([item])}>
                          修复
                        </Button>
                      )}
                      {item.status === "pending" && (
                        <Button size="xs" variant="outline" className={TOUCH} disabled={disabled} onClick={() => ignore([item])}>
                          忽略
                        </Button>
                      )}
                      {item.status === "ignored" && (
                        <Button size="xs" variant="ghost" className={TOUCH} disabled={disabled} onClick={() => unignore([item])}>
                          撤销忽略
                        </Button>
                      )}
                      {item.status === "fixed" && (
                        <Button size="xs" variant="ghost" className={TOUCH} disabled={disabled} onClick={() => unfix([item])}>
                          撤销修复
                        </Button>
                      )}
                    </div>
                    {seams && openSeam === item.key && hasSeams(item) && (
                      <SeamCompare
                        id={`${rowId}-seam-${index}`}
                        anomaly={item.anomaly}
                        seams={seams}
                        chapterTitle={chapterTitle}
                        onJump={onJump}
                      />
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {visible.length > MAX_RENDERED && (
            <p className="py-1.5 text-muted-foreground">另有 {visible.length - MAX_RENDERED} 条未显示，全选与批量操作包含它们。</p>
          )}
        </div>
      )}
        </>
      )}
    </section>
  );
}

/** 有前后文可对照的异常：章节序号异常中，分卷边界之外未修复的那些。 */
const hasSeams = (item: ReviewItem): item is Extract<ReviewItem, { anomaly: NumberAnomaly }> =>
  !isAiItem(item) && item.status !== "fixed" && item.anomaly.kind !== "sectionReset";

/** 对照前后文里标在章节旁的异常名。 */
const MARK_TEXT: Partial<Record<NumberAnomaly["kind"], string>> = { duplicate: "重复编号", outOfOrder: "乱序", numberTypo: "序号笔误" };

/**
 * 对照前后文（#325）：异常涉及的章节带前后各一章，上一章的结尾紧挨着下一章的开头，从上往下读就能看出接缝连不连得上，
 * 分辨是原稿标错了号还是章节放错了位置。
 */
function SeamCompare({
  id,
  anomaly,
  seams,
  chapterTitle,
  onJump,
}: {
  id: string;
  anomaly: NumberAnomaly;
  seams: { count: number; text: (order: number) => string };
  chapterTitle: (order: number) => string;
  onJump: (order: number) => void;
}) {
  const { orders, gapAfter } = seamMarks(anomaly);
  const mark = MARK_TEXT[anomaly.kind];
  const runs = seamRuns(anomaly, seams.count);
  const gapText = anomaly.kind === "missing" ? `缺少第 ${anomaly.from === anomaly.to ? anomaly.from : `${anomaly.from}–${anomaly.to}`} 章` : "";
  return (
    <div id={id} className="mt-2 mb-1 flex basis-full flex-col gap-3 rounded-lg bg-muted/50 p-3 text-sm">
      {runs.map((run, r) => (
        <ol key={run[0]} aria-label={runs.length > 1 ? `第 ${r + 1} 处` : "前后文"} className="flex flex-col">
          {run.map((order, i) => {
            const { head, tail, length } = excerpt(seams.text(order));
            const first = i === 0;
            const last = i === run.length - 1;
            const marked = orders.includes(order);
            return (
              <li key={order} className="flex flex-col gap-1">
                {!first && (
                  // 接缝：上一章的结尾到这里为止。缺号的缺口标在这条接缝上。
                  <div className="flex items-center gap-2 py-1.5 text-xs" aria-hidden={gapAfter !== order - 1}>
                    <span className="h-px flex-1 bg-border" />
                    {gapAfter === order - 1 && (
                      <>
                        <span className="rounded-full border border-dashed border-amber-600/60 px-2 py-0.5 text-amber-700 dark:text-amber-400">{gapText}</span>
                        <span className="h-px flex-1 bg-border" />
                      </>
                    )}
                  </div>
                )}
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <button
                    type="button"
                    className={cn("text-left font-medium underline-offset-2 hover:underline", marked && "text-amber-700 dark:text-amber-400")}
                    onClick={() => onJump(order)}
                  >
                    {chapterTitle(order)}
                    {/* 重复编号的几章标题常常相同，读屏时靠「第 N 处」区分。 */}
                    {marked && orders.length > 1 && <span className="sr-only">（第 {orders.indexOf(order) + 1} 处）</span>}
                  </button>
                  {marked && mark && <span className="text-xs text-amber-700 dark:text-amber-400">{mark}</span>}
                  <span className="text-xs text-muted-foreground tabular-nums">{length.toLocaleString("zh-CN")} 字</span>
                </div>
                {length === 0 ? (
                  <p className="text-muted-foreground">（空章节）</p>
                ) : !tail ? (
                  <p className="leading-relaxed">{head}</p>
                ) : (
                  <>
                    {!first && (
                      <p className="leading-relaxed">
                        <span className="sr-only">开头：</span>
                        {head}
                        <span className="text-muted-foreground">……</span>
                      </p>
                    )}
                    {!first && !last && (
                      <p className="text-center text-xs text-muted-foreground">
                        中间略去约 {(length - [...(head + tail).replace(/\s/g, "")].length).toLocaleString("zh-CN")} 字
                      </p>
                    )}
                    {!last && (
                      <p className="leading-relaxed">
                        <span className="sr-only">结尾：</span>
                        <span className="text-muted-foreground">……</span>
                        {tail}
                      </p>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ol>
      ))}
    </div>
  );
}

/** 读屏播报用的简短异常名称。 */
function itemLabel(item: ReviewItem, chapterTitle: (order: number) => string): string {
  if (isAiItem(item)) return item.ai.text;
  if (item.status === "fixed") return item.order !== null ? chapterTitle(item.order) : item.title;
  const a = item.anomaly;
  if (a.kind === "missing") return `缺少第 ${a.from === a.to ? `${a.from}` : `${a.from}–${a.to}`} 章`;
  if (a.kind === "duplicate") return `第 ${a.number} 章重复编号`;
  return chapterTitle(a.order);
}

/** 面板标题：先说挡住继续的条数，再说只供参考的缺号、重复编号与序号笔误。 */
function pendingSummary(blocking: number, pending: number): string {
  const advisory = pending - blocking;
  if (pending === 0) return "已全部处理";
  const check = advisory > 0 ? `${advisory} 处供参考，不挡住导入` : "";
  if (blocking === 0) return check;
  return `${blocking} 处待处理，处理完才能继续${check && `；另有 ${check}`}`;
}

type Jump = (order: number, line?: string) => ReactNode;

/** 一条异常的文字说明；jump 把章节名渲染成跳转链接。书详情页也用它列出供参考的异常。 */
export function ItemText({ item, jump }: { item: ReviewItem; jump: Jump }) {
  if (isAiItem(item)) return <AiItemText item={item} jump={jump} />;
  if (item.status === "fixed") {
    if (item.kind === "numberTypo") {
      return (
        <>
          序号笔误：「{item.title}」已改为第 {item.number} 章{item.order !== null && <>（{jump(item.order)}）</>}
        </>
      );
    }
    return (
      <>
        乱序：{item.order === null ? item.title : jump(item.order)}（第 {item.number} 章）已移到按序号的位置
      </>
    );
  }
  const a = item.anomaly;
  if (a.kind === "numberTypo") {
    return (
      <>
        序号笔误：{jump(a.order)} 应为第 {a.expected} 章（前一章是第 {a.expected - 1} 章，后一章是第 {a.expected + 1} 章）
      </>
    );
  }
  if (a.kind === "sectionReset") {
    return (
      <>
        分卷边界：{jump(a.order)}（序号从第 {a.previous} 章重置为第 1 章），分卷内单独检查
      </>
    );
  }
  if (a.kind === "missing") {
    const range = a.from === a.to ? `${a.from}` : `${a.from}–${a.to}`;
    return (
      <>
        缺号：缺少第 {range} 章，位于 {jump(a.after)} 之后
      </>
    );
  }
  if (a.kind === "duplicate") {
    return (
      <>
        重复编号：第 {a.number} 章出现 {a.orders.length} 次（
        {a.orders.map((o, i) => (
          <span key={o}>
            {i > 0 && "、"}
            {jump(o)}
          </span>
        ))}
        ）
      </>
    );
  }
  return (
    <>
      乱序：{jump(a.order)}（第 {a.number} 章）不在按序号的位置上
    </>
  );
}

function AiItemText({ item, jump }: { item: AiReviewItem; jump: Jump }) {
  const { ai } = item;
  const line = (
    <>
      「{ai.text}」
      {ai.order !== null && <>（{jump(ai.order, ai.text)}）</>}
    </>
  );
  // 向下取整：0.798 显示为 0.79，不会让未达 0.8 的结果看起来已达标。
  const confidence = ai.confidence === null ? "" : `，置信度 ${(Math.floor(ai.confidence * 100) / 100).toFixed(2)}`;
  const rule = ai.rule ? `规则判为${LINE_KIND_TEXT[ai.rule]}，` : "";
  if (item.status === "fixed") {
    return (
      <>
        <Badge variant="secondary" className="mr-1">
          AI
        </Badge>
        {line} 已设为{LINE_KIND_TEXT[ai.suggested]}
        {confidence && `（${confidence.slice(1)}）`}
      </>
    );
  }
  if (ai.kind === "notice") {
    return (
      <>
        作者公告：{line} {rule}AI 判为作者公告{confidence}
      </>
    );
  }
  return (
    <>
      AI 复核：{line} {rule}AI 判为{LINE_KIND_TEXT[ai.suggested]}
      {confidence}
    </>
  );
}

/** 横向可滚的标签行：内容超出宽度时在可滚方向显示边缘渐隐，提示用户左右滑动。 */
function ScrollableTabsList({
  variant,
  watchKey,
  children,
}: {
  variant?: "default" | "line";
  watchKey: string;
  children: ReactNode;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  const update = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  useLayoutEffect(() => {
    update();
    const el = listRef.current;
    if (!el) return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [update]);

  useLayoutEffect(() => {
    update();
  }, [update, watchKey]);

  const fadeFrom = variant === "line" ? "from-background" : "from-muted";
  return (
    <div
      className={cn("relative w-fit max-w-full overflow-hidden", variant !== "line" && "rounded-lg")}
    >
      <TabsList ref={listRef} variant={variant} className={TAB_ROW} onScroll={update}>
        {children}
      </TabsList>
      {edges.left && (
        <span
          aria-hidden
          data-scroll-hint="left"
          className={cn("pointer-events-none absolute inset-y-0 left-0 w-8 bg-gradient-to-r to-transparent", fadeFrom)}
        />
      )}
      {edges.right && (
        <span
          aria-hidden
          data-scroll-hint="right"
          className={cn("pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l to-transparent", fadeFrom)}
        />
      )}
    </div>
  );
}
