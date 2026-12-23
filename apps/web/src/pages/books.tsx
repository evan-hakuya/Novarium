import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { Check, ChevronDown, Info, ListChecks, Trash2, TriangleAlert, Undo2, X } from "lucide-react";
import { ApiError, batchBooks, booksQueryKey, describeError, fetchBooks, formatBytes, type BookSummary } from "@/api/books";
import { formatDate } from "@/api/scrape";
import { fetchTrash, trashQueryKey } from "@/api/trash";
import { BookCover } from "@/components/book-metadata";
import { LibraryBatchBar, SelectableRow } from "@/components/library-batch";
import { Notice } from "@/components/notice";
import { LibraryReading } from "@/components/reading-progress";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { clearJustDeleted, peekJustDeleted } from "@/lib/trash";
import { cn } from "@/lib/utils";
import {
  filterBooks,
  FILTER_GROUPS,
  filterOptions,
  healthTexts,
  LIBRARY_SORTS,
  matchesFilters,
  parseFilters,
  pickFilters,
  reachableValues,
  sortBooks,
  visibleTags,
  type FilterGroup,
  type LibraryFilters,
  type LibrarySort,
} from "@/lib/library";

/** 本次会话中记住的排序、搜索词与筛选：点进一本书再返回时还在。 */
const SORT_KEY = "novarium.library.sort";
const QUERY_KEY = "novarium.library.query";
const FILTERS_KEY = "novarium.library.filters";
const savedSort = (): LibrarySort => {
  const v = sessionStorage.getItem(SORT_KEY);
  return LIBRARY_SORTS.some((s) => s.value === v) ? (v as LibrarySort) : "updated";
};
/** 标签组默认只列书数最多的这么多个，其余收进「更多」。 */
const TAG_LIMIT = 12;

export function BooksPage() {
  const books = useQuery({ queryKey: booksQueryKey, queryFn: fetchBooks });
  const queryClient = useQueryClient();
  const trash = useQuery({ queryKey: trashQueryKey, queryFn: fetchTrash });
  /** 最近一次移到回收站的书：从书详情页删除的一本，或批量移走的多本。 */
  const [deleted, setDeleted] = useState<{ ids: string[]; text: string } | null>(() => {
    const book = peekJustDeleted();
    return book && { ids: [book.id], text: `《${book.title}》已移到回收站，保留 30 天。` };
  });
  useEffect(clearJustDeleted, []);
  const undo = useMutation({
    mutationFn: (ids: string[]) => batchBooks(ids, "restore"),
    onSuccess: () => setDeleted(null),
    // 有的书已经放回或彻底删除：再撤销也不会成功，不留着按钮。
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) setDeleted(null);
    },
    onSettled: () => Promise.all([booksQueryKey, trashQueryKey].map((queryKey) => queryClient.invalidateQueries({ queryKey }))),
  });
  const undoError = !undo.isError
    ? null
    : undo.error instanceof ApiError && undo.error.status === 409
      ? "没有撤销：有的书已经放回或不在回收站里。其余的书请到回收站恢复。"
      : `撤销失败：${describeError(undo.error)}`;
  // 从统计页的链接进来：换掉记住的筛选与搜索词，本数才和统计页一致；随后去掉网址参数，刷新时不再覆盖之后的选择。
  // 路由会把 validateSearch 丢掉的参数并回来，所以这里再筛一次。
  const linked = pickFilters(useSearch({ from: "/owner/" }));
  const isLinked = Object.keys(linked).length > 0;
  const navigate = useNavigate();
  useEffect(() => {
    if (isLinked) void navigate({ to: "/", replace: true });
  }, [isLinked, navigate]);
  const [query, setQuery] = useState(() => (isLinked ? "" : (sessionStorage.getItem(QUERY_KEY) ?? "")));
  const [sort, setSort] = useState<LibrarySort>(savedSort);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filters, setFilters] = useState<LibraryFilters>(() => (isLinked ? linked : parseFilters(sessionStorage.getItem(FILTERS_KEY))));
  const [allTags, setAllTags] = useState(false);
  /** 选择模式里勾选的书；null 表示不在选择模式。 */
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null);
  const toggleSelected = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  useEffect(() => sessionStorage.setItem(QUERY_KEY, query), [query]);
  useEffect(() => sessionStorage.setItem(FILTERS_KEY, JSON.stringify(filters)), [filters]);
  const options = useMemo(() => filterOptions(books.data ?? []), [books.data]);
  const activeFilters = Object.values(filters).reduce((n, v) => n + (v?.length ?? 0), 0);
  const toggleFilter = (group: FilterGroup, value: string) =>
    setFilters((f) => {
      const current = f[group] ?? [];
      return { ...f, [group]: current.includes(value) ? current.filter((v) => v !== value) : [...current, value] };
    });
  const searched = useMemo(() => filterBooks(books.data ?? [], query), [books.data, query]);
  const reachable = useMemo(() => reachableValues(searched, filters), [searched, filters]);
  const shown = useMemo(() => sortBooks(searched.filter((b) => matchesFilters(b, filters)), sort), [searched, filters, sort]);
  const chooseSort = (value: LibrarySort) => {
    setSort(value);
    sessionStorage.setItem(SORT_KEY, value);
  };
  const selectedGroups = FILTER_GROUPS.filter(({ key }) => filters[key]?.length);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="font-heading text-3xl font-semibold tracking-tight">书库</h1>
        <div className="flex items-center gap-2">
          {/* 回收站空着时不显示入口。 */}
          {!!trash.data?.length && (
            <Button asChild variant="ghost" className="text-muted-foreground pointer-coarse:h-11">
              <Link to="/trash">
                <Trash2 aria-hidden />
                回收站（{trash.data.length}）
              </Link>
            </Button>
          )}
          <Button asChild className="pointer-coarse:h-11">
            <Link to="/import">导入</Link>
          </Button>
        </div>
      </div>
      {deleted && !selected && (
        <Notice
          action={
            <Button size="sm" variant="outline" className="pointer-coarse:h-11" disabled={undo.isPending} onClick={() => undo.mutate(deleted.ids)}>
              <Undo2 aria-hidden />
              {undo.isPending ? "撤销中…" : "撤销"}
            </Button>
          }
        >
          {deleted.text}
        </Notice>
      )}
      {undoError && !selected && (
        <p role="alert" className="text-sm text-destructive">
          {undoError}
        </p>
      )}
      {books.isError && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          <span>{describeError(books.error)}</span>
          <Button size="xs" variant="outline" disabled={books.isFetching} onClick={() => void books.refetch()}>
            重试
          </Button>
        </div>
      )}
      {books.data?.length === 0 && (
        <Card>
          <CardHeader>
            <CardTitle>书库还是空的</CardTitle>
            <CardDescription>点「导入」上传第一本 TXT 或 EPUB。</CardDescription>
          </CardHeader>
        </Card>
      )}
      {/* 选择模式里移走了全部的书时，仍要能点「完成」。 */}
      {(!!books.data?.length || selected) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Input
            type="search"
            aria-label="搜索书库"
            placeholder="搜索书名、作者或别名"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="basis-full pointer-coarse:h-11 sm:max-w-xs sm:flex-1 sm:basis-48"
          />
          {/* 已选值可能因删书或改字段而不在任何书上，仍要能打开面板清除。 */}
          {(options.length > 0 || activeFilters > 0) && (
            <Button
              size="sm"
              variant="outline"
              aria-expanded={filtersOpen}
              aria-controls={filtersOpen ? "library-filters" : undefined}
              aria-label={activeFilters > 0 ? `筛选（${activeFilters}）` : undefined}
              className="pointer-coarse:h-11"
              onClick={() => setFiltersOpen((v) => !v)}
            >
              筛选
              {activeFilters > 0 && <Badge className="h-4 min-w-4 px-1 tabular-nums">{activeFilters}</Badge>}
              <ChevronDown className={cn("transition-transform", filtersOpen && "rotate-180")} aria-hidden />
            </Button>
          )}
          <Button size="sm" variant="outline" className="pointer-coarse:h-11" onClick={() => setSelected(selected ? null : new Set())}>
            <ListChecks aria-hidden />
            {selected ? "完成" : "选择"}
          </Button>
          {/* 排序是三选一的分段控件（aria-pressed），不是切换面板的标签页；靠右放，筛选按钮变宽时不挤动它。 */}
          <div role="group" aria-label="排序" className="ml-auto hidden items-center gap-2 text-sm sm:flex">
            <span className="text-muted-foreground">排序</span>
            <Segmented options={LIBRARY_SORTS} value={sort} onChange={chooseSort} />
          </div>
          {/* 手机上排序收成下拉，和「筛选」同一行。 */}
          <label className="ml-auto flex items-center gap-2 text-sm text-muted-foreground sm:hidden">
            排序
            <select
              value={sort}
              onChange={(e) => chooseSort(e.target.value as LibrarySort)}
              className="h-8 rounded-lg border bg-transparent px-2 text-sm text-foreground pointer-coarse:h-11 dark:bg-input/30"
            >
              {LIBRARY_SORTS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {!!books.data?.length && (activeFilters > 0 || query.trim()) && (
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm">
          {selectedGroups.map(({ key, label }, i) => (
            <span key={key} className="contents">
              {i > 0 && <span className="px-0.5 text-muted-foreground">且</span>}
              {filters[key]!.map((value, j) => (
                <span key={value} className="contents">
                  {j > 0 && <span className="px-0.5 text-muted-foreground">或</span>}
                  <Button
                    size="xs"
                    variant="outline"
                    aria-label={`移除筛选：${label} ${value}`}
                    className="pointer-coarse:h-11"
                    onClick={() => toggleFilter(key, value)}
                  >
                    {value}
                    <X aria-hidden />
                  </Button>
                </span>
              ))}
            </span>
          ))}
          {activeFilters > 0 && (
            <Button size="xs" variant="ghost" className="text-muted-foreground pointer-coarse:h-11" onClick={() => setFilters({})}>
              清除
            </Button>
          )}
          <span aria-live="polite" className="ml-auto text-muted-foreground tabular-nums">
            显示 {shown.length} / {books.data.length} 本
          </span>
        </div>
      )}
      {filtersOpen && (options.length > 0 || activeFilters > 0) && (
        <section id="library-filters" aria-label="筛选书库" className="flex flex-col gap-3 rounded-xl border p-3 text-sm">
          {options.map((group) => {
            const capped = group.key === "tag" && !allTags && group.values.length > TAG_LIMIT;
            const values = capped ? visibleTags(group.values, filters.tag, TAG_LIMIT) : group.values;
            return (
              <div key={group.key} role="group" aria-label={group.label} className="flex items-start gap-1.5">
                <span className="flex h-6 w-16 shrink-0 items-center text-muted-foreground pointer-coarse:h-11">{group.label}</span>
                {/* 选项单独换行，第二行与第一行对齐，不退到组名下。 */}
                <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
                  {values.map(({ value }) => {
                    const on = !!filters[group.key]?.includes(value);
                    // 和其他组的已选条件组合后没有书：变淡，但仍可以点。
                    const empty = !on && !reachable[group.key].has(value);
                    return (
                      <Button
                        key={value}
                        size="xs"
                        variant={on ? "default" : "outline"}
                        aria-pressed={on}
                        title={empty ? "和其他已选条件组合后没有书" : undefined}
                        className={cn("pointer-coarse:h-11", on && "hover:bg-primary", empty && "opacity-50")}
                        onClick={() => toggleFilter(group.key, value)}
                      >
                        {on && <Check aria-hidden />}
                        {value}
                        {empty && <span className="sr-only">（和其他已选条件组合后没有书）</span>}
                      </Button>
                    );
                  })}
                  {group.key === "tag" && group.values.length > TAG_LIMIT && (
                    <Button size="xs" variant="ghost" className="text-muted-foreground pointer-coarse:h-11" onClick={() => setAllTags((v) => !v)}>
                      {allTags ? "收起" : `更多（${group.values.length - values.length}）`}
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </section>
      )}
      {!!books.data?.length && shown.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {query.trim()
            ? `没有书名、作者或别名包含「${query.trim()}」${activeFilters > 0 ? "且符合所选筛选" : ""}的书。`
            : "没有符合所选筛选的书。"}
          {activeFilters > 0 && (
            <Button variant="link" size="xs" className="pointer-coarse:h-11" onClick={() => setFilters({})}>
              清除筛选
            </Button>
          )}
        </p>
      )}
      {shown.length > 0 && (
        <ul className="flex flex-col divide-y rounded-xl border">
          {shown.map((book) => {
            const content = (
              <>
                {/* 没有封面时占位框里写书名，小字最多三行（#301）。 */}
                <BookCover book={book} className="h-16 w-12 [&>span]:px-1 [&>span]:text-[10px] [&>span]:leading-tight" />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <p className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-medium">{book.title}</span>
                    {/* 作者名不折行；比整行还长时截断，不撑出横向滚动。 */}
                    <span title={book.author || undefined} className="max-w-full truncate text-sm text-muted-foreground">
                      {book.author || "佚名"}
                    </span>
                  </p>
                  <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                    <span>
                      {book.chapterCount} 章 · {formatBytes(book.textSize)} · 整理于 {formatDate(book.processedAt)}
                    </span>
                    <HealthLine book={book} />
                  </p>
                  <LibraryReading book={book} variant="line" />
                </div>
                <LibraryReading book={book} variant="column" />
              </>
            );
            return (
              <li key={book.id}>
                {selected ? (
                  <SelectableRow title={book.title} checked={selected.has(book.id)} onToggle={() => toggleSelected(book.id)}>
                    {content}
                  </SelectableRow>
                ) : (
                  <Link to="/books/$bookId" params={{ bookId: book.id }} className="flex items-center gap-3 px-3 py-2 transition-colors hover:bg-muted/50">
                    {content}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {selected && (
        <LibraryBatchBar
          books={books.data ?? []}
          shown={shown}
          selected={selected}
          onSelect={setSelected}
          trashed={deleted}
          onTrashed={(ids, text) => setDeleted({ ids, text })}
          onStart={undo.reset}
          onUndo={(onDone) => deleted && undo.mutate(deleted.ids, { onSuccess: () => onDone(deleted.ids.length) })}
          undoing={undo.isPending}
          undoError={undoError}
        />
      )}
    </div>
  );
}

/** 一本书的整理健康度：警告用警告色，供参考的用中性颜色；都没有时显示「整理正常」（规则见 healthTexts）。 */
function HealthLine({ book }: { book: BookSummary }) {
  if (!book.health) return null;
  const { warnings, notes } = healthTexts(book);
  if (warnings.length === 0 && notes.length === 0) return <span>整理正常</span>;
  return (
    <>
      {warnings.length > 0 && (
        <span className="text-amber-700 dark:text-amber-400">
          <TriangleAlert aria-hidden className="mr-1 inline size-3.5 align-[-2px]" />
          {warnings.join("；")}
        </span>
      )}
      {notes.length > 0 && (
        <span>
          <Info aria-hidden className="mr-1 inline size-3.5 align-[-2px]" />
          供参考：{notes.join("、")}
        </span>
      )}
    </>
  );
}
