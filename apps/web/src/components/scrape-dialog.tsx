import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, LoaderCircle } from "lucide-react";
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
  formatWordCount,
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
  type ScrapeField,
  type ScrapeSelection,
  type ScrapeSourceId,
} from "@/api/scrape";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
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
}

/** 刮削对话框（ADR 0006、0009）：同时搜索启用的刮削源，选定作品，逐项勾选后交给 onApply。已刮削过的书直接读取保存的作品。 */
export function ScrapeDialog({
  target,
  onApply,
  open,
  onOpenChange,
}: Omit<FlowProps, "onDone"> & { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        {/* 每次打开都从头开始：已刮削过的书从保存的作品开始，其余从搜索开始。 */}
        {open && <ScrapeFlow target={target} onApply={onApply} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function ScrapeFlow({ target, onApply, onDone }: FlowProps) {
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
    return <ScrapeDetail target={target} onApply={onApply} onDone={onDone} group={group} rescrape onBack={() => setRescrape(false)} />;
  }
  if (picked) {
    return (
      <ScrapeDetail
        target={target}
        onApply={onApply}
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

/** 刮削源的封面直接从刮削源加载，不发送来源页地址。 */
function RemoteCover({ url, title, className = "h-20 w-14" }: { url: string | null; title: string | null; className?: string }) {
  return (
    <div className={`flex shrink-0 items-center justify-center overflow-hidden rounded border bg-muted ${className}`}>
      {url ? (
        <img src={url} alt={`${title ?? ""} 封面`} referrerPolicy="no-referrer" className="h-full w-full object-cover" />
      ) : (
        <span className="text-xs text-muted-foreground">无封面</span>
      )}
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

/** 只读字段：所有者不能编辑，再次刮削时按刮削结果整体替换。 */
const READ_ONLY_FIELDS = new Set<ScrapeField>(["authorEn", "wordCount", "released", "sourceUpdatedAt", "facets", "mature", "sourceUrl", "alsoOn"]);

/** 来源的文字，例如「起点 · DaoSearch」；平台不明时只写刮削源。 */
const sourceLabel = (c: ScrapeCandidate) => [c.platform && platformName(c.platform), sourceNames[c.source]].filter(Boolean).join(" · ");

const matureText = (mature: boolean | null) => (mature === null ? null : mature ? "是" : "否");

/** 书上现有值为空的项。 */
function emptyFields(target: ScrapeTarget): Record<ScrapeField, boolean> {
  return {
    title: !target.title.trim(),
    author: !target.author.trim(),
    intro: !target.intro.trim(),
    tags: target.tags.length === 0,
    cover: !target.coverUrl,
    genre: !target.genre,
    subgenre: !target.subgenre,
    status: !target.serialStatus,
    aliases: target.aliases.length === 0,
    authorEn: !target.authorEn,
    wordCount: target.sourceWordCount === null,
    released: !target.released,
    sourceUpdatedAt: !target.sourceUpdatedAt,
    facets: !target.facets?.length,
    mature: target.mature === null,
    sourceUrl: !target.sourceUrl,
    alsoOn: !target.alsoOn?.length,
  };
}

/** 这一项能不能从这个源选：源有值；只读字段还能用 DaoSearch 的空值清空（源站删了的旧值），免密钥源本来就没有这些字段。 */
function canPick(book: ScrapedBook, source: ScrapeSourceId, f: ScrapeField, empty: Record<ScrapeField, boolean>) {
  return scrapedHas(book)[f] || (source === "daosearch" && READ_ONLY_FIELDS.has(f) && !empty[f]);
}

/**
 * 默认勾选，只看优先级最高的源：它有值、现有值为空的项；所有者能编辑的项有值时默认不选。
 * 刮削过 DaoSearch 的书再次从 DaoSearch 刮削时，有变化的只读字段也默认选上（包括清空）：它们应与这次的作品一致。
 * 值没变的项不选（#320）。
 */
export function defaultPicks(target: ScrapeTarget, first: ScrapedBook, source: ScrapeSourceId): Partial<Record<SingleField, ScrapeSourceId>> {
  const has = scrapedHas(first);
  const same = sameFields(target, first);
  const empty = emptyFields(target);
  const syncReadOnly = source === "daosearch" && !!target.scrapes?.some((s) => s.source === "daosearch");
  return Object.fromEntries(
    (Object.keys(same) as SingleField[])
      .filter((f) => !same[f] && ((has[f] && empty[f]) || (syncReadOnly && READ_ONLY_FIELDS.has(f) && canPick(first, source, f, empty))))
      .map((f) => [f, source]),
  );
}

const text = (s: string | null | undefined) => s?.trim() ?? "";
const json = (v: unknown) => JSON.stringify(v ?? null);
const time = (iso: string | null) => (iso ? new Date(iso).getTime() : null);
/** 列表与书上保存的一致（书上最多存 20 条，见服务端 MAX_LIST_ITEMS）。 */
const sameList = (own: unknown[] | null, scraped: unknown[]) => scraped.length > 0 && json(own ?? []) === json(scraped.slice(0, 20));

/**
 * 刮削到的值与书上现有的值相同的项：写入后不会有变化。双方都为空不算相同（这一项没有数据）。
 * 封面比较不了（地址不同），总是算不同；别名与标签只增不删，没有新值就算相同。
 */
export function sameFields(target: ScrapeTarget, scraped: ScrapedBook): Record<SingleField, boolean> {
  const eq = (own: string | null | undefined, next: string | null | undefined) => !!text(next) && text(own) === text(next);
  return {
    title: eq(target.title, scraped.title),
    author: eq(target.author, scraped.author),
    intro: eq(target.intro, scraped.intro),
    cover: false,
    genre: eq(target.genre, scraped.genre),
    subgenre: eq(target.subgenre, scraped.subgenre),
    status: !!scraped.status && target.serialStatus === scraped.status,
    aliases: scraped.aliases.length > 0 && scraped.aliases.every((a) => target.aliases.includes(a)),
    authorEn: eq(target.authorEn, scraped.authorEn),
    wordCount: scraped.wordCount !== null && target.sourceWordCount === scraped.wordCount,
    released: !!scraped.released && json(target.released) === json(scraped.released),
    sourceUpdatedAt: !!scraped.sourceUpdatedAt && time(target.sourceUpdatedAt) === time(scraped.sourceUpdatedAt),
    facets: sameList(target.facets, scraped.facets),
    mature: scraped.mature !== null && target.mature === scraped.mature,
    sourceUrl: eq(target.sourceUrl, scraped.sourceUrl),
    alsoOn: sameList(target.alsoOn, scraped.alsoOn),
  };
}

/** 刮削结果里有值的项。 */
function scrapedHas(scraped: ScrapedBook): Record<ScrapeField, boolean> {
  return {
    title: !!scraped.title?.trim(),
    author: !!scraped.author?.trim(),
    intro: !!scraped.intro?.trim(),
    tags: scraped.tags.length > 0,
    cover: !!scraped.coverUrl,
    genre: !!scraped.genre?.trim(),
    subgenre: !!scraped.subgenre?.trim(),
    status: !!scraped.status,
    aliases: scraped.aliases.length > 0,
    authorEn: !!scraped.authorEn?.trim(),
    wordCount: scraped.wordCount !== null,
    released: !!scraped.released,
    sourceUpdatedAt: !!scraped.sourceUpdatedAt,
    facets: scraped.facets.length > 0,
    mature: scraped.mature !== null,
    sourceUrl: !!scraped.sourceUrl,
    alsoOn: scraped.alsoOn.length > 0,
  };
}

type SingleField = Exclude<ScrapeField, "tags">;

/**
 * 对比页（ADR 0009）：顶部切换刮削源，看各源的数据。每个字段只取一个源，切换源后已选的不丢，字段旁写明取自哪个源；
 * 标签逐个点选，可以来自多个源。
 */
function ScrapeCompare({ target, onApply, onDone, group, first, rescrape, onBack }: DetailProps & { group: ScrapeCandidate[]; first: ScrapedBook }) {
  const top = group[0]!;
  const [view, setView] = useState<ScrapeSourceId>(top.source);
  // 切换过的源才读取；优先级最高的源已经读到。
  const [visited, setVisited] = useState<Set<ScrapeSourceId>>(() => new Set([top.source]));
  const results = useQueries({ queries: group.map((c) => ({ ...bookQuery(c), enabled: visited.has(c.source) })) });
  const books: Partial<Record<ScrapeSourceId, ScrapedBook>> = Object.fromEntries(
    group.flatMap((c, i) => (results[i]?.data ? [[c.source, results[i].data]] : [])),
  );
  books[top.source] ??= first;
  const viewIndex = group.findIndex((c) => c.source === view);
  const scraped = books[view];

  const empty = emptyFields(target);
  const availableIn = (book: ScrapedBook, source: ScrapeSourceId, f: ScrapeField) => canPick(book, source, f, empty);

  const [picks, setPicks] = useState(() => defaultPicks(target, first, top.source));
  // 选定的标签与它的来源。默认选上优先级最高的源的全部新标签。
  const [tags, setTags] = useState<Map<string, ScrapeSourceId>>(
    () => new Map(first.tags.filter((t) => !target.tags.includes(t)).map((t) => [t, top.source])),
  );
  const used = new Set<ScrapeSourceId>([...Object.values(picks), ...tags.values()]);
  const apply = useMutation({
    mutationFn: () => {
      // 记下用到的源；读过 DaoSearch 时也记下它，这次读到的快照与来源才会存下（#43）。什么都没选时只记下优先级最高的源。
      const sources = group.filter((c) => used.has(c.source) || (c.source === "daosearch" && !!books.daosearch));
      if (sources.length === 0) sources.push(top);
      return onApply(
        {
          refs: Object.fromEntries(sources.map((c) => [c.source, c.ref])),
          fields: picks,
          tags: [...tags].map(([tag, source]) => ({ source, tag })),
        },
        books,
      );
    },
    onSuccess: onDone,
  });
  const toggle = (field: SingleField, on: boolean) =>
    setPicks((prev) => {
      const next = { ...prev };
      if (on) next[field] = view;
      else delete next[field];
      return next;
    });
  const toggleTag = (tag: string) =>
    setTags((prev) => {
      const next = new Map(prev);
      if (next.has(tag)) next.delete(tag);
      else next.set(tag, view);
      return next;
    });
  const count = Object.keys(picks).length + (tags.size > 0 ? 1 : 0);
  const viewQuery = results[viewIndex];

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

  // 切到还没读到的源时，表格先照旧显示上一个源的内容（变淡、不能勾选），窗口不缩（#320）。
  const [shownView, setShownView] = useState(view);
  if (scraped && shownView !== view) setShownView(view);
  const failed = !scraped && !!viewQuery?.isError;
  const loading = !scraped && !failed;
  const shown = (scraped ?? books[shownView])!;
  const source = group.find((c) => c.source === (loading ? shownView : view))!;

  const newAliases = shown.aliases.filter((a) => !target.aliases.includes(a));
  const has = scrapedHas(shown);
  const same = sameFields(target, shown);
  const ownCover = target.coverUrl;
  const otherTags = [...tags].filter(([tag, s]) => s !== source.source && !shown.tags.includes(tag)).map(([tag]) => tag);

  const rows: { field: SingleField; label: string; current: ReactNode; next: ReactNode }[] = [
    { field: "title", label: "书名", current: target.title, next: shown.title },
    { field: "author", label: "作者", current: target.author, next: shown.author },
    {
      field: "intro",
      label: "简介",
      current: <span className="line-clamp-6 whitespace-pre-wrap">{target.intro}</span>,
      next: <span className="line-clamp-6 whitespace-pre-wrap">{shown.intro}</span>,
    },
    {
      field: "cover",
      label: "封面",
      current: ownCover ? <img src={ownCover} alt="现有封面" className="h-24 w-16 rounded border object-cover" /> : null,
      next: shown.coverUrl ? <RemoteCover url={shown.coverUrl} title={shown.title} className="h-24 w-16" /> : null,
    },
    { field: "genre", label: "分类", current: target.genre, next: shown.genre },
    { field: "subgenre", label: "子分类", current: target.subgenre, next: shown.subgenre },
    {
      field: "status",
      label: "连载状态",
      current: target.serialStatus && statusText[target.serialStatus],
      next: shown.status && statusText[shown.status],
    },
    {
      field: "aliases",
      label: "别名",
      current: target.aliases.join("、"),
      next: newAliases.length > 0 ? `合并：${newAliases.join("、")}` : "没有新别名",
    },
    { field: "authorEn", label: "作者英文名", current: target.authorEn, next: shown.authorEn },
    { field: "wordCount", label: "源站字数", current: formatWordCount(target.sourceWordCount), next: formatWordCount(shown.wordCount) },
    { field: "released", label: "首发日期", current: formatReleased(target.released), next: formatReleased(shown.released) },
    { field: "sourceUpdatedAt", label: "源站更新", current: formatDate(target.sourceUpdatedAt), next: formatDate(shown.sourceUpdatedAt) },
    {
      field: "facets",
      label: "平台标记",
      current: target.facets?.map(formatFacet).filter(Boolean).join("、"),
      next: shown.facets.map(formatFacet).filter(Boolean).join("、"),
    },
    { field: "mature", label: "成人向", current: matureText(target.mature), next: matureText(shown.mature) },
    {
      field: "sourceUrl",
      label: "源站链接",
      current: <span className="break-all">{target.sourceUrl}</span>,
      next: <span className="break-all">{shown.sourceUrl}</span>,
    },
    {
      field: "alsoOn",
      label: "其他平台",
      current: target.alsoOn?.map((e) => platformName(e.platform)).join("、"),
      next: shown.alsoOn.map((e) => platformName(e.platform)).join("、"),
    },
  ];

  const shownSource = source.source;
  const locked = !scraped || apply.isPending;
  // 现有值与这个源都没有数据、也没从其他源选的项不逐行列出，合成一行。
  const blank = (f: SingleField) => !has[f] && empty[f] && !availableIn(shown, shownSource, f) && !picks[f];
  // 标签同理：双方都没有、也没选其他源的标签时并进这一行。
  const blankTags = !failed && shown.tags.length === 0 && empty.tags && tags.size === 0;
  const blanks = [...rows.filter((r) => blank(r.field)).map((r) => r.label), ...(blankTags ? ["标签"] : [])];
  const row = (field: SingleField, label: string, current: ReactNode, next: ReactNode) => {
    if (blank(field)) return null;
    const available = availableIn(shown, shownSource, field) && !same[field];
    const from = picks[field];
    return (
      <div key={field} className="contents">
        <Checkbox
          id={`scrape-${field}`}
          aria-describedby={`scrape-${field}-value`}
          checked={from === shownSource}
          disabled={!available || locked}
          onCheckedChange={(c) => toggle(field, c === true)}
        />
        <label htmlFor={`scrape-${field}`} className="font-medium">
          {label}
          {from && <span className="block text-xs font-normal text-muted-foreground">取自{sourceNames[from]}</span>}
        </label>
        <div className="min-w-0 break-words text-muted-foreground">{empty[field] ? "（空）" : current}</div>
        <div id={`scrape-${field}-value`} className={cn("min-w-0 break-words", loading && "opacity-40")}>
          {failed ? (
            <span className="text-muted-foreground">—</span>
          ) : same[field] ? (
            <span className="text-muted-foreground">相同</span>
          ) : has[field] ? (
            next
          ) : (
            <span className="text-muted-foreground">{available ? "（清空）" : "（无）"}</span>
          )}
        </div>
      </div>
    );
  };
  const viewError = viewQuery?.isError ? scrapeFailureReason(viewQuery.error) : null;

  return (
    <>
      <DialogTitle>对比并写入</DialogTitle>
      <DialogDescription>
        勾选要写入的项；标签与别名只增不删。来源：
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
      <div
        aria-busy={loading}
        className="grid max-h-[60vh] grid-cols-[auto_auto_1fr_1fr] items-start gap-x-3 gap-y-3 overflow-y-auto text-sm"
      >
        <span />
        <span />
        <span className="text-xs text-muted-foreground">现有</span>
        {failed ? (
          <span role="alert" className="text-xs text-destructive">
            {viewError}
          </span>
        ) : loading ? (
          <span role="status" className="flex items-center gap-1 text-xs text-muted-foreground">
            <LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" aria-hidden />
            读取{sourceNames[view]}…
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">{sourceNames[view]}</span>
        )}
        {rows.slice(0, 3).map((r) => row(r.field, r.label, r.current, r.next))}
        {!blankTags && (
          <>
            <span />
            <span id="scrape-tags-label" className="font-medium">
              标签
              {tags.size > 0 && <span className="block text-xs font-normal text-muted-foreground">已选 {tags.size} 个</span>}
            </span>
            <div className="min-w-0 break-words text-muted-foreground">{empty.tags ? "（空）" : target.tags.join("、")}</div>
            <div className={cn("flex min-w-0 flex-col gap-1.5", loading && "opacity-40")}>
              {failed ? (
                <span className="text-muted-foreground">—</span>
              ) : shown.tags.length === 0 ? (
                <span className="text-muted-foreground">（无）</span>
              ) : (
                <div role="group" aria-labelledby="scrape-tags-label" className="flex flex-wrap gap-1.5">
                  {shown.tags.map((tag) => {
                    const own = target.tags.includes(tag);
                    const on = tags.has(tag);
                    return (
                      <Button
                        key={tag}
                        size="xs"
                        variant={on ? "default" : "outline"}
                        aria-pressed={own ? undefined : on}
                        disabled={own || locked}
                        className={cn("pointer-coarse:h-11", on && "hover:bg-primary")}
                        onClick={() => toggleTag(tag)}
                      >
                        {on && <Check aria-hidden />}
                        {tag}
                        {own && <span className="text-muted-foreground">已有</span>}
                      </Button>
                    );
                  })}
                </div>
              )}
              {otherTags.length > 0 && <span className="text-xs text-muted-foreground">另选了其他源的：{otherTags.join("、")}</span>}
            </div>
          </>
        )}
        {rows.slice(3).map((r) => row(r.field, r.label, r.current, r.next))}
        {blanks.length > 0 && (
          <p className="col-span-full text-xs text-muted-foreground">
            都没有数据：{blanks.join("、")}
          </p>
        )}
      </div>
      {apply.isError && <p className="text-sm text-destructive">{scrapeFailureReason(apply.error)}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" disabled={apply.isPending} onClick={onBack}>
          {rescrape ? "重新搜索" : "返回结果"}
        </Button>
        <Button disabled={apply.isPending} onClick={() => apply.mutate()}>
          {apply.isPending ? "写入中…" : count > 0 ? `写入 ${count} 项` : "只记下来源"}
        </Button>
      </div>
    </>
  );
}
