import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowUp, Check, LoaderCircle, Minus, Trash2, X } from "lucide-react";
import type { BookDescription } from "@/api/books";
import {
  activeSources,
  costText,
  fetchScrapedBook,
  fetchScrapeStatus,
  fetchSearchStatus,
  formatDate,
  formatFacet,
  formatReleased,
  isScrapeNotFound,
  platformName,
  refPlatform,
  SCRAPE_STALE_MS,
  scrapeBookQueryKey,
  scrapeFailureReason,
  scrapeKindText,
  scrapeSearchQueryKey,
  scrapeStatusQueryKey,
  searchScrape,
  sourceNames,
  statusText,
  type ScrapeCandidate,
  type ScrapedBook,
  type ScrapeSelection,
  type ScrapeSourceId,
} from "@/api/scrape";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Tip } from "@/components/ui/tooltip";
import {
  addPicks,
  changedFields,
  clearable,
  initialPreview,
  isEmpty,
  listItemId,
  LISTS,
  previewList,
  previewValue,
  sameValue,
  sourceList,
  sourceValue,
  toSelection,
  usedSources,
  type ListItem,
  type ListName,
  type ListPick,
  type Origin,
  type Preview,
  type SingleField,
} from "@/lib/scrape-preview";
import { cn } from "@/lib/utils";

/** 对比页「现有」一列的值：书详情页取这本书，导入页取导入表单（描述字段为空）。 */
export interface ScrapeTarget extends BookDescription {
  title: string;
  author: string;
  intro: string;
  tags: string[];
  /** 现有封面的地址；没有封面时为 null。 */
  coverUrl: string | null;
  /** 这本书在各刮削源的作品 ID（ADR 0009）。有启用的源时直接读取优先级最高的那部作品，不再搜索（#43）。 */
  scrapes?: { source: ScrapeSourceId; ref: string }[];
}

/** 所有者在对比页确认后调用，写入选定的字段与标签；books 是读到的各源作品（导入页用来填表单）。抛出的错误显示在对比页。 */
export type ScrapeApply = (selection: ScrapeSelection, books: Partial<Record<ScrapeSourceId, ScrapedBook>>) => Promise<void>;

/** DaoSearch 搜索一次 5 点（docs/agents/daosearch.md）。 */
const SEARCH_POINTS = 5;

interface FlowProps {
  target: ScrapeTarget;
  onApply: ScrapeApply;
  onDone: () => void;
  /** 新书（导入页第一次刮削）：预览整列填优先级最高的源的值，左边没有「书上现有」可比（#332）。 */
  fresh?: boolean;
}

/** 刮削对话框（ADR 0006、0009）：同时搜索启用的刮削源，选定作品，逐项勾选后交给 onApply。已刮削过的书直接读取保存的作品。 */
export function ScrapeDialog({
  target,
  onApply,
  fresh,
  open,
  onOpenChange,
}: Omit<FlowProps, "onDone"> & { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        {/* 每次打开都从头开始：已刮削过的书从保存的作品开始，其余从搜索开始。 */}
        {open && <ScrapeFlow target={target} onApply={onApply} fresh={fresh} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function ScrapeFlow({ target, onApply, onDone, fresh }: FlowProps) {
  const status = useQuery({ queryKey: scrapeStatusQueryKey, queryFn: fetchScrapeStatus, staleTime: 60_000 });
  const active = activeSources(status.data);
  // 再次刮削：按保存的作品 ID 读取，先读优先级最高的那个源（DaoSearch 1 点），不搜索。「重新搜索」后切换到搜索。
  const saved = active.flatMap((id) => target.scrapes?.find((s) => s.source === id) ?? []);
  const [rescrape, setRescrape] = useState(true);
  const [query, setQuery] = useState(target.title);
  const [submitted, setSubmitted] = useState<string | null>(null);
  /** 选中的一组：同一本书在各刮削源的候选，按优先级排列。 */
  const [picked, setPicked] = useState<ScrapeCandidate[] | null>(null);
  const queryClient = useQueryClient();
  const search = useQuery({
    queryKey: scrapeSearchQueryKey(submitted ?? "", target.author.trim()),
    queryFn: () => searchScrape(submitted!, target.author.trim()),
    enabled: submitted !== null,
    staleTime: SCRAPE_STALE_MS,
    gcTime: SCRAPE_STALE_MS,
    retry: false,
  });
  // 输入停顿 0.3 秒后查这次搜索是否消耗点数。浏览器已缓存的搜索不发请求，也不消耗点数。
  const [pending, setPending] = useState(query.trim());
  useEffect(() => {
    const timer = setTimeout(() => setPending(query.trim()), 300);
    return () => clearTimeout(timer);
  }, [query]);
  const inBrowser = !!queryClient.getQueryData(scrapeSearchQueryKey(pending, target.author.trim()));
  const searchStatus = useQuery({
    queryKey: ["scrape", "searchStatus", pending],
    queryFn: () => fetchSearchStatus(pending),
    enabled: !!pending && !inBrowser && active.includes("daosearch"),
    staleTime: 0,
    retry: false,
  });
  // 只有 DaoSearch 消耗点数；没有启用它时不提示。
  const searchCost = active.includes("daosearch") ? (inBrowser ? "fresh" : searchStatus.data) : null;
  /** 候选详情的缓存状态：浏览器已读过的详情不再请求。只有 DaoSearch 消耗点数。 */
  const detailCost = (c: ScrapeCandidate) =>
    c.source !== "daosearch" ? undefined : queryClient.getQueryData(scrapeBookQueryKey(c.source, c.ref)) ? "fresh" : c.cached;

  // 刮削源状态读到之前不知道该不该直接读取保存的作品。
  if (status.isPending && target.scrapes?.length) return <DialogTitle>刮削</DialogTitle>;
  if (status.isError) {
    return (
      <>
        <DialogTitle>刮削</DialogTitle>
        <DialogDescription>{scrapeFailureReason(status.error)}</DialogDescription>
      </>
    );
  }
  if (rescrape && saved.length > 0) {
    const group = saved.map(
      (s): ScrapeCandidate => ({
        source: s.source,
        ref: s.ref,
        url: "",
        title: target.title,
        author: target.author,
        coverUrl: null,
        platform: s.source === "daosearch" ? refPlatform(s.ref) : "",
      }),
    );
    return <ScrapeDetail target={target} onApply={onApply} onDone={onDone} fresh={fresh} group={group} rescrape onBack={() => setRescrape(false)} />;
  }
  if (picked) {
    return (
      <ScrapeDetail
        target={target}
        onApply={onApply}
        fresh={fresh}
        group={picked}
        rescrape={picked.some((p) => saved.some((s) => s.source === p.source && s.ref === p.ref))}
        onBack={() => setPicked(null)}
        onDone={onDone}
      />
    );
  }
  // 搜索结果不过期（SCRAPE_STALE_MS），不会在后台重新拉取；isFetching 只在主动搜索或失败后重试时为真。
  const searching = search.isFetching;
  const groups = search.data?.groups;
  const failures = search.data?.failures ?? [];

  return (
    <>
      <DialogTitle>{target.title.trim() ? `刮削：《${target.title.trim()}》` : "刮削"}</DialogTitle>
      <DialogDescription className="sr-only">输入书名、作者或书页链接搜索。</DialogDescription>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const q = query.trim();
          if (!q) return;
          // 同一关键词失败后再次提交时重新请求。
          if (q === submitted && search.isError) void search.refetch();
          else setSubmitted(q);
        }}
      >
        <Input aria-label="搜索关键词" placeholder="书名、作者或书页链接" value={query} maxLength={200} onChange={(e) => setQuery(e.target.value)} />
        <Button type="submit" disabled={searching || !query.trim()}>
          {searching ? "搜索中…" : "搜索"}
        </Button>
      </form>
      {pending === query.trim() && searchCost && <p className="-mt-2 text-xs text-muted-foreground">DaoSearch 搜索：{costText(searchCost, SEARCH_POINTS)}</p>}
      {search.isError && <p className="text-sm text-destructive">{scrapeFailureReason(search.error)}</p>}
      {searching && <Loading>正在搜索…</Loading>}
      {!searching && failures.length > 0 && (
        <p className="text-sm text-destructive">
          {failures.map((f) => `${sourceNames[f.source]}：${scrapeKindText(f.kind)}`).join("；")}。其他刮削源的结果照常显示。
        </p>
      )}
      {!searching && groups?.length === 0 && failures.length === 0 && (
        <p className="text-sm text-muted-foreground">没有找到结果。换个关键词，或粘贴书页链接试试。</p>
      )}
      {!searching && groups && groups.length > 0 && (
        <ul className="flex flex-col divide-y rounded-lg border">
          {groups.map((hits) => {
            // 打开一组时读取优先级最高的源（组内第一个）。
            const result = hits[0]!;
            return (
              <li key={`${result.source}:${result.ref}`}>
                <button type="button" className="flex w-full gap-3 p-3 text-left hover:bg-muted" onClick={() => setPicked(hits)}>
                  <RemoteCover url={hits.find((h) => h.coverUrl)?.coverUrl ?? null} title={result.title} />
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="font-medium">{result.title ?? "（无书名）"}</span>
                    <span className="text-sm text-muted-foreground">
                      {result.author ?? "佚名"}
                      {target.author.trim() && result.author?.trim() === target.author.trim() && (
                        <Badge variant="secondary" className="ml-2">
                          作者一致
                        </Badge>
                      )}
                    </span>
                    <span className="text-xs text-muted-foreground">{platformName(hits.find((h) => h.platform)?.platform ?? "")}</span>
                    <span className="flex flex-wrap gap-1" aria-label="刮削源">
                      {hits.map((h) => {
                        // 点数只与 DaoSearch 有关：详情已缓存时写在它的标签上。
                        const cost = detailCost(h);
                        return (
                          <Badge key={h.source} variant="outline">
                            {sourceNames[h.source]}
                            {cost === "fresh" && " · 已缓存"}
                            {cost === "stale" && " · 已缓存，内容没变时免费"}
                          </Badge>
                        );
                      })}
                    </span>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

/** 读取中的提示：转圈图标加文字，读屏会播报（role="status"）。 */
function Loading({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
      <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
      {children}
    </p>
  );
}

/** 刮削源的封面直接从刮削源加载，不发送来源页地址。showSize 时在下方写出图片的像素尺寸。 */
export function RemoteCover({ url, title, className = "h-20 w-14", showSize = false }: { url: string | null; title: string | null; className?: string; showSize?: boolean }) {
  const [size, setSize] = useState<string | null>(null);
  const box = (
    <div className={`flex shrink-0 items-center justify-center overflow-hidden rounded border bg-muted ${className}`}>
      {url ? (
        <img
          src={url}
          alt={`${title ?? ""} 封面`}
          referrerPolicy="no-referrer"
          className="h-full w-full object-cover"
          onLoad={(e) => setSize(`${e.currentTarget.naturalWidth}×${e.currentTarget.naturalHeight}`)}
          onError={() => setSize(null)}
        />
      ) : (
        <span className="text-xs text-muted-foreground">无封面</span>
      )}
    </div>
  );
  if (!showSize) return box;
  return (
    <div className="flex flex-col items-start gap-1">
      {box}
      {size && <span className="text-xs text-muted-foreground tabular-nums">{size}</span>}
    </div>
  );
}

/** 对比页与详情页共用的参数。rescrape 为 true 表示读的是这本书保存的作品，返回按钮是「重新搜索」。 */
type DetailProps = FlowProps & { rescrape: boolean; onBack: () => void };

/** 读取一个刮削源的作品详情。浏览器内缓存到页面关闭。 */
const bookQuery = (c: ScrapeCandidate) => ({
  queryKey: scrapeBookQueryKey(c.source, c.ref),
  queryFn: () => fetchScrapedBook(c.source, c.ref),
  staleTime: SCRAPE_STALE_MS,
  gcTime: SCRAPE_STALE_MS,
  retry: false,
});

/** 点击候选后才读取详情：先读优先级最高的源（DaoSearch 每本 1 点），读完进入对比页；其他源切换过去时再读。 */
function ScrapeDetail({ group, ...props }: DetailProps & { group: ScrapeCandidate[] }) {
  const { rescrape, onBack } = props;
  const top = group[0]!;
  const detail = useQuery(bookQuery(top));
  if (detail.data) return <ScrapeCompare {...props} group={group} first={detail.data} />;
  const gone = rescrape && detail.isError && isScrapeNotFound(detail.error);
  return (
    <>
      <DialogTitle>{top.title ?? "（无书名）"}</DialogTitle>
      <DialogDescription>
        {gone
          ? `${sourceNames[top.source]}上已经没有这部作品。书的现有数据保留不变；可以重新搜索，换成另一部作品。`
          : detail.isError && scrapeFailureReason(detail.error)}
      </DialogDescription>
      {detail.isPending && <Loading>{rescrape ? "按上次刮削的作品读取最新数据…" : `读取${sourceNames[top.source]}的详情中…`}</Loading>}
      <div className="flex justify-end">
        <Button variant="ghost" onClick={onBack}>
          {rescrape ? "重新搜索" : "返回结果"}
        </Button>
      </div>
    </>
  );
}

/** 来源的文字，例如「起点 · DaoSearch」；平台不明时只写刮削源。 */
const sourceLabel = (c: ScrapeCandidate) => [c.platform && platformName(c.platform), sourceNames[c.source]].filter(Boolean).join(" · ");

const LABELS: Record<SingleField | ListName, string> = {
  title: "书名",
  author: "作者",
  intro: "简介",
  cover: "封面",
  genre: "分类",
  subgenre: "子分类",
  status: "连载状态",
  authorEn: "作者英文名",
  wordCount: "源站字数",
  released: "首发日期",
  sourceUpdatedAt: "源站更新",
  mature: "成人向",
  sourceUrl: "源站链接",
  tags: "标签",
  aliases: "别名",
  facets: "平台标记",
  alsoOn: "其他平台",
};
/** 行的顺序：书名、作者、简介、标签，再到其他。 */
const ROWS: (SingleField | ListName)[] = [
  "title",
  "author",
  "intro",
  "tags",
  "cover",
  "genre",
  "subgenre",
  "status",
  "aliases",
  "authorEn",
  "wordCount",
  "released",
  "sourceUpdatedAt",
  "facets",
  "mature",
  "sourceUrl",
  "alsoOn",
];
const isList = (f: SingleField | ListName): f is ListName => (LISTS as readonly string[]).includes(f);

/** 单值字段的显示。 */
function showValue(f: SingleField, v: unknown, title: string | null): ReactNode {
  if (isEmpty(v)) return null;
  if (f === "cover") return <RemoteCover key={v as string} url={v as string} title={title} className="h-24 w-16" showSize />;
  // 简介在格子里滚动，长简介也能看全；可聚焦，只用键盘也能滚。
  if (f === "intro")
    return (
      <div role="region" aria-labelledby="scrape-intro-label" tabIndex={0} className="max-h-40 overflow-y-auto whitespace-pre-wrap pr-1">
        {v as string}
      </div>
    );
  if (f === "status") return statusText[v as "ongoing" | "completed"];
  // 对比时写精确字数：两个源四舍五入到「万字」相同、实际不同时也看得出来。
  if (f === "wordCount") return `${(v as number).toLocaleString("zh-CN")} 字`;
  if (f === "released") return formatReleased(v as ScrapedBook["released"]);
  if (f === "sourceUpdatedAt") return formatDate(v as string);
  if (f === "mature") return v ? "是" : "否";
  if (f === "sourceUrl") return <span className="break-all">{v as string}</span>;
  return String(v);
}

/** 列表条目的显示。 */
function showItem(name: ListName, item: ListItem): string {
  if (name === "facets") return formatFacet(item as ScrapedBook["facets"][number]) ?? (item as ScrapedBook["facets"][number]).value;
  if (name === "alsoOn") return platformName((item as ScrapedBook["alsoOn"][number]).platform);
  return item as string;
}

/**
 * 对比页（ADR 0009，#332）：左边「预览」就是写入后的结果，右边是正在看的刮削源。每行中间：「←」把右边的值填到左边，
 * 两边相同或右边没有时显示「—」；红色「×」清空左边。标签等列表逐项增删，「←」把右边没有的一次加进来。
 */
function ScrapeCompare({ target, onApply, onDone, group, first, rescrape, onBack, fresh = false }: DetailProps & { group: ScrapeCandidate[]; first: ScrapedBook }) {
  const top = group[0]!;
  const [view, setView] = useState<ScrapeSourceId>(top.source);
  // 切换过的源才读取；优先级最高的源已经读到。
  const [visited, setVisited] = useState<Set<ScrapeSourceId>>(() => new Set([top.source]));
  const results = useQueries({ queries: group.map((c) => ({ ...bookQuery(c), enabled: visited.has(c.source) })) });
  const books: Partial<Record<ScrapeSourceId, ScrapedBook>> = Object.fromEntries(
    group.flatMap((c, i) => (results[i]?.data ? [[c.source, results[i].data]] : [])),
  );
  books[top.source] ??= first;
  const viewQuery = results[group.findIndex((c) => c.source === view)];
  const scraped = books[view];

  const start = () => initialPreview(target, first, top.source, fresh);
  const [preview, setPreview] = useState<Preview>(start);
  const changed = new Set(changedFields(preview, target, books));
  const setSingle = (f: SingleField, origin: Origin | null) => setPreview((p) => ({ ...p, single: { ...p.single, [f]: origin } }));
  const setList = (name: ListName, list: ListPick[]) => setPreview((p) => ({ ...p, lists: { ...p.lists, [name]: list } }));

  const apply = useMutation({
    mutationFn: () => {
      const draft = toSelection(preview, target, books, {});
      // 记下用到的源；读过 DaoSearch 时也记下它，这次读到的快照与来源才会存下（#43）。什么都没用到时只记下优先级最高的源。
      const used = usedSources(draft);
      const sources = group.filter((c) => used.has(c.source) || (c.source === "daosearch" && !!books.daosearch));
      if (sources.length === 0) sources.push(top);
      return onApply({ ...draft, refs: Object.fromEntries(sources.map((c) => [c.source, c.ref])) }, books);
    },
    onSuccess: onDone,
  });

  const switcher = group.length > 1 && (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 p-2 text-sm">
      <span className="font-medium">查看刮削源</span>
      <Segmented
        label="查看刮削源"
        options={group.map((c) => ({ value: c.source, label: sourceNames[c.source] }))}
        value={view}
        disabled={apply.isPending}
        onChange={(s) => {
          setView(s);
          setVisited((prev) => new Set(prev).add(s));
        }}
      />
    </div>
  );

  // 切到还没读到的源时，右边先照旧显示上一个源的内容（变淡、不能操作），窗口不缩（#320）。读取失败时右边显示「—」。
  const [shownView, setShownView] = useState(view);
  if (scraped && shownView !== view) setShownView(view);
  const failed = !scraped && !!viewQuery?.isError;
  const loading = !scraped && !failed;
  const shown = (scraped ?? books[shownView])!;
  const source = group.find((c) => c.source === (scraped ? view : shownView))!;
  const locked = !scraped || apply.isPending;
  const viewError = viewQuery?.isError ? scrapeFailureReason(viewQuery.error) : null;

  const iconButton = "inline-flex size-8 items-center justify-center rounded-md pointer-coarse:size-11 aria-disabled:cursor-default";
  // 两格固定宽：左格清空（垃圾桶），右格「←」或「—」，挨着各自作用的那一列。按钮一直在，没得操作时只是不可用（aria-disabled 仍可聚焦），点完焦点不会丢。
  // has：源有这一项。没有「←」时据此区分「源里没有」和「已与预览相同」。
  const actions = (field: SingleField | ListName, copy: (() => void) | null, clear: (() => void) | null, has: boolean) => {
    const label = LABELS[field];
    const list = isList(field);
    const from = sourceNames[source.source];
    const copyTip = copy
      ? list
        ? `把${from}的${label}加到预览，已有的不重复添加`
        : `用${from}的${label}替换预览`
      : has
        ? list
          ? `${from}的${label}都已在预览中`
          : `与${from}的${label}相同`
        : `${from}没有可填入的${label}`;
    const clearTip = clear ? (list ? `清空预览中的全部${label}` : `清空预览中的${label}`) : `预览中的${label}已经是空的`;
    return (
      <div className="grid grid-cols-[2rem_2rem] gap-1 [grid-area:act] pointer-coarse:grid-cols-[2.75rem_2.75rem]">
        {list || clearable(field) ? (
          <Tip text={clearTip}>
            <button
              type="button"
              className={cn(iconButton, "text-destructive", clear ? "hover:bg-destructive/10" : "opacity-30")}
              aria-disabled={!clear || apply.isPending}
              aria-label={clear ? `清空${label}` : `${label}：已经是空的`}
              onClick={() => clear && !apply.isPending && clear()}
            >
              <Trash2 aria-hidden className="size-4" />
            </button>
          </Tip>
        ) : (
          <span />
        )}
        <Tip text={copyTip}>
          <button
            type="button"
            data-copy
            className={cn(iconButton, copy ? "text-primary hover:bg-muted" : "text-muted-foreground")}
            aria-disabled={!copy || locked}
            aria-label={copy ? `用${from}的${label}` : copyTip}
            onClick={() => copy && !locked && copy()}
          >
            {copy ? (
              <>
                <ArrowLeft aria-hidden className="size-4 max-md:hidden" />
                <ArrowUp aria-hidden className="size-4 md:hidden" />
              </>
            ) : (
              <Minus aria-hidden className="size-4" />
            )}
          </button>
        </Tip>
      </div>
    );
  };

  // 预览与这个源都没有数据的项不逐行列出，合成一行。
  const blank = (f: SingleField | ListName) =>
    isList(f)
      ? preview.lists[f].length === 0 && (failed || sourceList(shown, f).length === 0)
      : isEmpty(previewValue(preview, f, target, books)) && (failed || isEmpty(sourceValue(shown, f)));
  const blanks = ROWS.filter(blank);

  const rowShell = (f: SingleField | ListName, left: ReactNode, middle: ReactNode, right: ReactNode) => (
    // 宽屏一行四格：字段名、预览、操作、刮削源；手机上字段名与操作一行，下面是预览与刮削源。
    <div
      key={f}
      role="group"
      aria-labelledby={`scrape-${f}-label`}
      className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 border-b py-2.5 [grid-template-areas:'label_act''left_left''right_right'] last:border-b-0 md:grid-cols-[5.5rem_1fr_auto_1fr] md:items-start md:[grid-template-areas:'label_left_act_right']"
    >
      <span id={`scrape-${f}-label`} className="flex items-center gap-1.5 font-medium [grid-area:label]">
        {LABELS[f]}
        {!fresh && changed.has(f) && <span className="size-1.5 rounded-full bg-primary" aria-label="（已改动）" role="img" />}
      </span>
      <div className="min-w-0 break-words [grid-area:left]">{left}</div>
      {middle}
      <div className={cn("min-w-0 break-words text-muted-foreground [grid-area:right] max-md:border-l-2 max-md:pl-2", loading && "opacity-40")}>{right}</div>
    </div>
  );

  const singleRow = (f: SingleField) => {
    const mine = previewValue(preview, f, target, books);
    const theirs = failed ? null : sourceValue(shown, f);
    const copy = !isEmpty(theirs) && !sameValue(f, mine, theirs) ? () => setSingle(f, source.source) : null;
    const clear = clearable(f) && !isEmpty(mine) ? () => setSingle(f, null) : null;
    return rowShell(
      f,
      showValue(f, mine, target.title) ?? <span className="text-muted-foreground">（空）</span>,
      actions(f, copy, clear, !isEmpty(theirs)),
      failed ? "—" : showValue(f, theirs, shown.title) ?? "（无）",
    );
  };

  const listRow = (name: ListName) => {
    const mine = previewList(preview, name, target, books);
    const mineIds = new Set(mine.map((m) => m.pick.id));
    const theirs = failed ? [] : sourceList(shown, name);
    const missing = theirs.filter((item) => !mineIds.has(listItemId(name, item)));
    const copy = missing.length > 0 ? () => setList(name, addPicks(preview.lists[name], missing.map((item) => ({ origin: source.source, id: listItemId(name, item) })))) : null;
    const clear = mine.length > 0 ? () => setList(name, []) : null;
    const remove = (id: string) => setList(name, preview.lists[name].filter((p) => p.id !== id));
    // 删掉预览里的一项后按钮随之消失：焦点移到同一行的下一个删除按钮，没有了就给这一行的「←」。
    const removeAndRefocus = (id: string, button: HTMLElement) => {
      const row = button.closest<HTMLElement>("[role=group]");
      remove(id);
      requestAnimationFrame(() => row?.querySelector<HTMLElement>("[data-chip-remove], [data-copy]")?.focus());
    };
    return rowShell(
      name,
      mine.length === 0 ? (
        <span className="text-muted-foreground">（空）</span>
      ) : (
        <ul aria-label={`预览的${LABELS[name]}`} className="flex flex-wrap gap-1.5">
          {mine.map(({ pick, item }) => (
            <li key={pick.id}>
              <Badge variant="secondary" className="gap-0.5 pr-0.5">
                {showItem(name, item)}
                <button
                  type="button"
                  data-chip-remove
                  // 看起来 16px，点击区扩到 24px（WCAG 2.5.8），触屏 32px。
                  className="relative inline-flex size-4 items-center justify-center rounded-full after:absolute after:-inset-1 hover:bg-foreground/10 pointer-coarse:size-8"
                  disabled={apply.isPending}
                  aria-label={`删掉${LABELS[name]}「${showItem(name, item)}」`}
                  onClick={(e) => removeAndRefocus(pick.id, e.currentTarget)}
                >
                  <X aria-hidden className="size-3" />
                </button>
              </Badge>
            </li>
          ))}
        </ul>
      ),
      actions(name, copy, clear, theirs.length > 0),
      failed ? (
        "—"
      ) : theirs.length === 0 ? (
        "（无）"
      ) : (
        <div role="group" aria-label={`${sourceNames[source.source]}的${LABELS[name]}`} className="flex flex-wrap gap-1.5">
          {theirs.map((item) => {
            const id = listItemId(name, item);
            const on = mineIds.has(id);
            return (
              <Button
                key={id}
                size="xs"
                variant={on ? "default" : "outline"}
                aria-pressed={on}
                disabled={locked}
                className={cn("pointer-coarse:h-11", on && "hover:bg-primary")}
                onClick={() => (on ? remove(id) : setList(name, addPicks(preview.lists[name], [{ origin: source.source, id }])))}
              >
                {on && <Check aria-hidden />}
                {showItem(name, item)}
              </Button>
            );
          })}
        </div>
      ),
    );
  };

  const count = changed.size;
  const nothing = !fresh && count === 0;
  return (
    <>
      <DialogTitle>对比并写入</DialogTitle>
      <DialogDescription>
        左边是写入后的样子。来源：
        {!scraped ? (
          sourceNames[view]
        ) : shown.url || source.url ? (
          <a className="underline" href={shown.url || source.url} target="_blank" rel="noreferrer">
            {sourceLabel(shown)}
          </a>
        ) : (
          sourceLabel(shown)
        )}
      </DialogDescription>
      {switcher}
      <div aria-busy={loading} className="max-h-[60vh] overflow-y-auto text-sm">
        <div className="sticky top-0 z-10 grid gap-x-3 border-b bg-background pb-1.5 text-xs text-muted-foreground max-md:hidden md:grid-cols-[5.5rem_1fr_4.25rem_1fr]">
          <span />
          <span>预览</span>
          <span />
          {failed ? (
            <span role="alert" className="text-destructive">
              {viewError}
            </span>
          ) : loading ? (
            <span role="status" className="flex items-center gap-1">
              <LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" aria-hidden />
              读取{sourceNames[view]}…
            </span>
          ) : (
            <span>{sourceNames[view]}</span>
          )}
        </div>
        {/* 手机上没有表头：说明哪个是预览、哪个是刮削源，读取状态也写在这里。 */}
        <p className="pb-1 text-xs text-muted-foreground md:hidden">
          {failed ? (
            <span className="text-destructive">{viewError}</span>
          ) : loading ? (
            `读取${sourceNames[view]}…`
          ) : (
            `每项上面是预览，竖线后是${sourceNames[view]}的值。`
          )}
        </p>
        {ROWS.filter((f) => !blank(f)).map((f) => (isList(f) ? listRow(f) : singleRow(f)))}
        {blanks.length > 0 && <p className="pt-2 text-xs text-muted-foreground">都没有数据：{blanks.map((f) => LABELS[f]).join("、")}</p>}
      </div>
      {apply.isError && (
        <p role="alert" className="text-sm text-destructive">
          {scrapeFailureReason(apply.error)}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {!fresh && (
          <Button variant="ghost" className="mr-auto" disabled={apply.isPending || JSON.stringify(preview) === JSON.stringify(start())} onClick={() => setPreview(start())}>
            重置
          </Button>
        )}
        <Button variant="ghost" disabled={apply.isPending} onClick={onBack}>
          {rescrape ? "重新搜索" : "返回结果"}
        </Button>
        <Button disabled={apply.isPending} onClick={() => apply.mutate()}>
          {apply.isPending ? "写入中…" : nothing ? "只记下来源" : fresh ? "写入" : `写入（${count} 处改动）`}
        </Button>
      </div>
    </>
  );
}
