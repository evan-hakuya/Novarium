import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { booksQueryKey, describeError, fetchBooks, formatBytes, type BookSummary } from "@/api/books";
import { formatDate } from "@/api/scrape";
import { BookCover } from "@/components/book-metadata";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  filterBooks,
  filterOptions,
  hasHealthIssues,
  healthTexts,
  LIBRARY_SORTS,
  matchesFilters,
  sortBooks,
  type FilterGroup,
  type LibraryFilters,
  type LibrarySort,
} from "@/lib/library";

/** 本次会话中记住的排序方式。 */
const SORT_KEY = "novarium.library.sort";
const savedSort = (): LibrarySort => {
  const v = sessionStorage.getItem(SORT_KEY);
  return LIBRARY_SORTS.some((s) => s.value === v) ? (v as LibrarySort) : "updated";
};

export function BooksPage() {
  const books = useQuery({ queryKey: booksQueryKey, queryFn: fetchBooks });
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<LibrarySort>(savedSort);
  const [issuesOnly, setIssuesOnly] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filters, setFilters] = useState<LibraryFilters>({});
  const options = useMemo(() => filterOptions(books.data ?? []), [books.data]);
  const activeFilters = Object.values(filters).reduce((n, v) => n + (v?.length ?? 0), 0);
  const toggleFilter = (group: FilterGroup, value: string) =>
    setFilters((f) => {
      const current = f[group] ?? [];
      return { ...f, [group]: current.includes(value) ? current.filter((v) => v !== value) : [...current, value] };
    });
  const issueCount = useMemo(() => (books.data ?? []).filter(hasHealthIssues).length, [books.data]);
  const shown = useMemo(() => {
    const filtered = filterBooks(books.data ?? [], query).filter((b) => matchesFilters(b, filters));
    return sortBooks(issuesOnly ? filtered.filter(hasHealthIssues) : filtered, sort);
  }, [books.data, query, filters, issuesOnly, sort]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <h1 className="font-heading text-3xl font-semibold tracking-tight">书库</h1>
        <Button asChild>
          <Link to="/import">导入</Link>
        </Button>
      </div>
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
            <CardDescription>点「导入」上传第一本 TXT。</CardDescription>
          </CardHeader>
        </Card>
      )}
      {!!books.data?.length && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Input
            type="search"
            aria-label="搜索书库"
            placeholder="搜索书名、作者或别名"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="max-w-xs flex-1 basis-48"
          />
          {/* 已选值可能因删书或改字段而不在任何书上，仍要能打开面板清除。 */}
          {(options.length > 0 || activeFilters > 0) && (
            <Button
              size="sm"
              variant={activeFilters > 0 ? "secondary" : "outline"}
              aria-expanded={filtersOpen}
              aria-controls={filtersOpen ? "library-filters" : undefined}
              className="pointer-coarse:h-11"
              onClick={() => setFiltersOpen((v) => !v)}
            >
              筛选{activeFilters > 0 && `（${activeFilters}）`}
            </Button>
          )}
          {(issueCount > 0 || issuesOnly) && (
            <Button
              size="sm"
              variant={issuesOnly ? "secondary" : "outline"}
              aria-pressed={issuesOnly}
              className="pointer-coarse:h-11"
              onClick={() => setIssuesOnly((v) => !v)}
            >
              只看有异常（{issueCount}）
            </Button>
          )}
          {/* 排序是一组互斥的按钮（aria-pressed），不是切换面板的标签页。 */}
          <div role="group" aria-label="排序" className="flex items-center gap-1 text-sm">
            <span className="mr-1 text-muted-foreground">排序</span>
            {LIBRARY_SORTS.map((s) => (
              <Button
                key={s.value}
                size="sm"
                variant={sort === s.value ? "secondary" : "ghost"}
                aria-pressed={sort === s.value}
                className="pointer-coarse:h-11"
                onClick={() => {
                  setSort(s.value);
                  sessionStorage.setItem(SORT_KEY, s.value);
                }}
              >
                {s.label}
              </Button>
            ))}
          </div>
        </div>
      )}
      {filtersOpen && (options.length > 0 || activeFilters > 0) && (
        <section id="library-filters" aria-label="按书目信息筛选" className="flex flex-col gap-3 rounded-xl border p-3 text-sm">
          {options.map((group) => (
            <div key={group.key} role="group" aria-label={group.label} className="flex flex-wrap items-center gap-1.5">
              <span className="w-16 shrink-0 text-muted-foreground">{group.label}</span>
              {group.values.map(({ value, count }) => {
                const on = !!filters[group.key]?.includes(value);
                return (
                  <Button
                    key={value}
                    size="xs"
                    variant={on ? "secondary" : "ghost"}
                    aria-pressed={on}
                    className="pointer-coarse:h-11"
                    onClick={() => toggleFilter(group.key, value)}
                  >
                    {value}
                    <span className="text-muted-foreground tabular-nums">{count}</span>
                  </Button>
                );
              })}
            </div>
          ))}
          <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            同一组内满足任一项，不同组同时满足。
            {activeFilters > 0 && (
              <Button size="xs" variant="outline" onClick={() => setFilters({})}>
                清除筛选
              </Button>
            )}
          </p>
        </section>
      )}
      {!!books.data?.length && shown.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {query.trim()
            ? `没有书名、作者或别名包含「${query.trim()}」${issuesOnly ? "且有异常" : ""}${activeFilters > 0 ? "且符合所选筛选" : ""}的书。`
            : activeFilters > 0
              ? `没有符合所选筛选${issuesOnly ? "且有异常" : ""}的书。`
              : "当前没有有异常的书。"}
        </p>
      )}
      {shown.length > 0 && (
        <ul className="flex flex-col divide-y rounded-xl border">
          {shown.map((book) => (
            <li key={book.id}>
              <Link
                to="/books/$bookId"
                params={{ bookId: book.id }}
                className="flex items-center gap-3 px-3 py-2 transition-colors hover:bg-muted/50"
              >
                {/* 没有封面时占位框里的书名太挤，书名已在旁边显示。 */}
                <BookCover book={book} className="h-12 w-9 [&>span]:hidden" />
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
                </div>
              </Link>
            </li>
          ))}
        </ul>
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
          <span aria-hidden>⚠ </span>
          {warnings.join("；")}
        </span>
      )}
      {notes.length > 0 && (
        <span>
          <span aria-hidden>ⓘ </span>供参考：{notes.join("、")}
        </span>
      )}
    </>
  );
}
