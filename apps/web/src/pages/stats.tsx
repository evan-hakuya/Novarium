import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { booksQueryKey, describeError, fetchBooks, type BookSummary } from "@/api/books";
import { fetchStats, statsQueryKey, type Stats } from "@/api/stats";
import { BookCover } from "@/components/book-metadata";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { filterOptions, yearValue, type LibraryFilters } from "@/lib/library";
import { aboutChars, dayName, favouriteTags, localDay, readingStats, readingStatusLine, readingTime, releaseYears, repeatAuthors } from "@/lib/stats";
import { cn } from "@/lib/utils";

const TAG_LIMIT = 12;
const AUTHOR_LIMIT = 8;
const RECENT_LIMIT = 4;
const muted = "text-sm text-muted-foreground";

/** 统计页（#418）：书库的几个数字、阅读记录与口味，像一份报告从上往下读。 */
export function StatsPage() {
  const books = useQuery({ queryKey: booksQueryKey, queryFn: fetchBooks });
  const stats = useQuery({ queryKey: statsQueryKey, queryFn: fetchStats });
  const failed = [books, stats].filter((q) => q.isError);
  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-heading text-3xl font-semibold tracking-tight">统计</h1>
      {failed.length > 0 && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          <span>{describeError(failed[0]!.error)}</span>
          <Button size="xs" variant="outline" disabled={failed.some((q) => q.isFetching)} onClick={() => failed.forEach((q) => void q.refetch())}>
            重试
          </Button>
        </div>
      )}
      {books.data?.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>还没有可以统计的书</CardTitle>
            <CardDescription>导入第一本书后，这里会显示书库的统计。</CardDescription>
          </CardHeader>
        </Card>
      ) : books.data && stats.data ? (
        <Report books={books.data} stats={stats.data} />
      ) : (
        failed.length === 0 && <p className={muted}>加载中</p>
      )}
    </div>
  );
}

function Report({ books, stats }: { books: BookSummary[]; stats: Stats }) {
  const byId = new Map(books.map((b) => [b.id, b]));
  const bytes = books.reduce((n, b) => n + b.textSize, 0);
  const chapterCount = books.reduce((n, b) => n + b.chapterCount, 0);
  const authorCount = new Set(books.map((b) => b.author).filter(Boolean)).size;
  const [amount, unit] = aboutChars(bytes).split(" ");
  const longest = books.reduce((a, b) => (b.textSize > a.textSize ? b : a));
  const mostChapters = books.reduce((a, b) => (b.chapterCount > a.chapterCount ? b : a));
  const longestChapterBook = stats.longestChapter && byId.get(stats.longestChapter.bookId);
  const records = [
    { label: "最长的书", book: longest, value: `约 ${aboutChars(longest.textSize)}` },
    { label: "章节最多", book: mostChapters, value: `${mostChapters.chapterCount.toLocaleString("zh-CN")} 章` },
    ...(longestChapterBook ? [{ label: "最长的一章", book: longestChapterBook, value: `约 ${aboutChars(stats.longestChapter!.bytes)}` }] : []),
  ];
  const tags = (filterOptions(books).find((g) => g.key === "tag")?.values ?? []).slice(0, TAG_LIMIT);
  const favourites = favouriteTags(tags);
  const years = releaseYears(books);
  const authors = repeatAuthors(books).slice(0, AUTHOR_LIMIT);

  return (
    <div>
      <section aria-label="总览" className="flex flex-col gap-3 pb-8">
        <p>
          <span className="font-heading text-5xl font-semibold tracking-tight tabular-nums sm:text-6xl">{amount}</span>
          <span className="ml-1.5 text-lg">{unit}</span>
        </p>
        <Headline>每天读 2 小时，要 {readingTime(bytes)}才能读完整个书库。</Headline>
        <p className={muted}>
          {books.length} 本书{authorCount > 0 && ` · ${authorCount} 位作者`} · {chapterCount.toLocaleString("zh-CN")} 章
        </p>
      </section>
      <Section title="阅读">
        <ReadingSection books={books} stats={stats} byId={byId} />
      </Section>
      <Section title="书库之最">
        <ul className="grid grid-cols-3 gap-3 sm:max-w-xl sm:gap-4">
          {records.map(({ label, book, value }) => (
            <li key={label} className="min-w-0 text-sm">
              <Link to="/books/$bookId" params={{ bookId: book.id }} className="group flex flex-col gap-1">
                <BookCover book={book} className="mb-1 aspect-[3/4] w-full transition-opacity group-hover:opacity-85" />
                <span className="text-muted-foreground">{label}</span>
                <span title={book.title} className="truncate font-medium underline-offset-4 group-hover:underline">{book.title}</span>
                <span className="tabular-nums">{value}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Section>
      {tags.length > 0 && (
        <Section title="口味">
          {favourites.length > 0 && <Headline>你最爱收{favourites.map((t) => `「${t.value}」`).join("和")}。</Headline>}
          <ul aria-label="标签与本数" className="flex flex-wrap items-baseline gap-x-5 gap-y-2">
            {tags.map(({ value, count }) => (
              // 字号按本数相对最多的那个标签。
              <li key={value} className={cn("max-w-full break-words", count < tags[0]!.count / 3 && "text-muted-foreground")} style={{ fontSize: `${0.8 + (count / tags[0]!.count) * 1.2}rem` }}>
                <LibraryLink filters={{ tag: [value] }} label={`标签「${value}」，${count} 本，在书库查看`} className="underline-offset-4 hover:text-foreground hover:underline">
                  {value}
                  <span className="ml-1 inline-block text-xs text-muted-foreground tabular-nums">{count}</span>
                </LibraryLink>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {years && (
        <Section title="年代">
          <Headline>{years.headline}</Headline>
          <Years columns={years.columns} />
          <p className={muted}>
            最早的是<TitleLink book={years.oldest.book} />，{years.oldest.year} 年首发{years.oldest.estimated && "（估算）"}。
          </p>
        </Section>
      )}
      {authors.length > 0 && (
        <Section title="常收的作者">
          <ul className="grid gap-x-8 gap-y-1 sm:grid-cols-2">
            {authors.map(({ author, books: list }) => (
              <li key={author} className="min-w-0 text-sm">
                {/* 不用 aria-label：读屏要能读到书名，本数与去向由 title 补充。 */}
                <Link to="/" search={{ author: [author] }} title={`${author}，${list.length} 本，在书库查看`} className="-mx-2 flex items-center gap-3 rounded-lg px-2 py-1.5 transition-colors hover:bg-muted/60">
                  <span className="flex shrink-0 -space-x-5">
                    {list.slice(0, 2).map((b) => (
                      <BookCover key={b.id} book={b} className="h-14 w-10.5 [&>span]:px-0.5 [&>span]:text-[8px]" />
                    ))}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{author}</span>
                    <span className="block truncate text-muted-foreground">{list.map((b) => b.title).join("、")}</span>
                  </span>
                  <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <p className="border-t pt-4 text-xs text-muted-foreground">
        字数按正文大小估算，含标点；阅读时长按每分钟 500 字、每天 2 小时估算。回收站里的书不算。
      </p>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="grid gap-x-8 gap-y-4 border-t py-8 sm:grid-cols-[8rem_1fr]">
      <h2 className="text-sm font-medium text-muted-foreground">{title}</h2>
      <div className="flex min-w-0 flex-col gap-5">{children}</div>
    </section>
  );
}
const Headline = ({ children }: { children: ReactNode }) => <p className="font-heading text-xl font-semibold text-balance sm:text-2xl">{children}</p>;
/** 句子里的书名，打开这本书的详情。 */
const TitleLink = ({ book }: { book: BookSummary }) => (
  <Link to="/books/$bookId" params={{ bookId: book.id }} className="text-foreground underline decoration-muted-foreground/40 underline-offset-4 hover:decoration-foreground">
    《{book.title}》
  </Link>
);
/** 打开书库并按条件筛选。 */
const LibraryLink = ({ filters, label, ...rest }: { filters: LibraryFilters; label: string; className: string; children: ReactNode }) => (
  <Link to="/" search={filters} aria-label={label} title={label} {...rest} />
);

function ReadingSection({ books, stats, byId }: { books: BookSummary[]; stats: Stats; byId: Map<string, BookSummary> }) {
  const today = localDay(new Date());
  const reading = readingStats(stats.days, today);
  if (!reading) {
    return (
      <>
        <Headline>{readingStatusLine(books)}</Headline>
        <p className={muted}>从现在开始记录每天读了哪些章，读过之后这里会有内容。</p>
      </>
    );
  }
  const { chart, activeDays, chapters, paused } = reading;
  const most = stats.mostDays && stats.mostDays.days > 1 ? byId.get(stats.mostDays.bookId) : undefined;
  const recent = reading.books.flatMap((r) => (byId.has(r.bookId) ? [{ ...r, book: byId.get(r.bookId)! }] : [])).slice(0, RECENT_LIMIT);
  // 只读过一天时，结论和书已经说完了，不再写天数与章数。
  const several = activeDays > 1;
  return (
    <>
      <Headline>{reading.headline}</Headline>
      {chart?.kind === "bars" && <DayBars days={chart.days} today={today} />}
      {chart?.kind === "grid" && <DayGrid days={chart.days} />}
      {(several || stats.finishedThisMonth > 0) && (
        <p className={muted}>
          {several && `最近 26 周有 ${activeDays} 天在读，翻开过 ${chapters.toLocaleString("zh-CN")} 章。`}
          {stats.finishedThisMonth > 0 && `本月读完 ${stats.finishedThisMonth} 本。`}
          {most && (
            <>
              读的天数最多的是<TitleLink book={most} />，有 {stats.mostDays!.days} 天。
            </>
          )}
        </p>
      )}
      {recent.length > 0 && (
        <div className="flex flex-col gap-2">
          {(several || paused) && <h3 className="text-sm font-medium">{paused ? "上次在读" : "最近在读"}</h3>}
          <ul className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
            {recent.map(({ book, chapters, last }) => (
              <li key={book.id} className="min-w-0 text-sm">
                <Link to="/books/$bookId" params={{ bookId: book.id }} className="-mx-2 flex items-center gap-3 rounded-lg px-2 py-1.5 transition-colors hover:bg-muted/60">
                  <BookCover book={book} className="h-20 w-15" />
                  <span className="min-w-0">
                    <span title={book.title} className="block truncate font-medium">{book.title}</span>
                    <span className="block text-muted-foreground tabular-nums">
                      {chapters.toLocaleString("zh-CN")} 章{(several || paused) && ` · ${dayName(last, today)}`}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

type DayCount = { day: string; chapters: number };
const readDays = (days: DayCount[]) => days.filter((d) => d.chapters > 0);
/** 图给读屏用的文字版。 */
const DayList = ({ days }: { days: DayCount[] }) => (
  <ul className="sr-only">
    {readDays(days).map(({ day, chapters }) => (
      <li key={day}>
        {day}：{chapters} 章
      </li>
    ))}
  </ul>
);

/** 每天一根柱。7 天时写出章数与星期，28 天时每 7 天写一次日期。 */
function DayBars({ days, today }: { days: DayCount[]; today: string }) {
  const max = Math.max(...days.map((d) => d.chapters));
  const week = days.length === 7;
  const label = (day: string, i: number) => {
    if (day === today) return "今天";
    if (week) return `周${"日一二三四五六"[new Date(day).getUTCDay()]}`;
    return (days.length - 1 - i) % 7 === 0 ? `${Number(day.slice(5, 7))}/${Number(day.slice(8))}` : "";
  };
  return (
    <div className={cn("relative", week && "max-w-md")}>
      <div role="img" aria-label={`最近 ${days.length} 天有 ${readDays(days).length} 天在读`} className="flex h-32 items-end">
        {days.map(({ day, chapters }, i) => (
          <span
            key={day}
            title={`${day}：${chapters} 章`}
            className={cn("flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1 text-xs whitespace-nowrap tabular-nums", week ? "px-1" : "px-px sm:px-[2px]")}
          >
            {week && chapters > 0 && <span>{chapters}</span>}
            <span
              className={cn("w-full rounded-t-sm", chapters === 0 ? "bg-muted" : day === today ? "bg-primary" : "bg-primary/45")}
              style={{ height: chapters ? `${Math.max(4, (chapters / max) * 72)}%` : 2 }}
            />
            {/* 28 天的柱比「今天」两个字窄，靠右对齐才不会超出图的右边。 */}
            <span className={cn("h-4", !week && "self-end", day === today ? "font-medium" : "text-muted-foreground")}>{label(day, i)}</span>
          </span>
        ))}
      </div>
      <DayList days={days} />
    </div>
  );
}

const heatColor = (chapters: number) => (chapters === 0 ? "bg-muted" : chapters < 15 ? "bg-primary/25" : chapters < 25 ? "bg-primary/55" : "bg-primary");

/** 一格一天，一列一周；列数随记录变长，格子不超过固定大小。 */
function DayGrid({ days }: { days: DayCount[] }) {
  const weeks = days.length / 7;
  return (
    <div className="relative flex flex-col gap-2" style={{ maxWidth: weeks * 34 }}>
      <div role="img" aria-label={`最近 ${weeks} 周有 ${readDays(days).length} 天在读`} className="grid grid-flow-col grid-rows-7 gap-[3px]" style={{ gridTemplateColumns: `repeat(${weeks}, minmax(0, 1fr))` }}>
        {days.map(({ day, chapters }) => (
          <span key={day} title={`${day}：${chapters} 章`} className={cn("aspect-square rounded-[2px]", heatColor(chapters))} />
        ))}
      </div>
      <DayList days={days} />
      <p aria-hidden className="flex items-center justify-between text-xs text-muted-foreground">
        <span>最近 {weeks} 周，一格一天</span>
        <span className="flex items-center gap-1">
          少
          {[0, 1, 15, 25].map((n) => (
            <span key={n} className={cn("size-2.5 rounded-[2px]", heatColor(n))} />
          ))}
          多
        </span>
      </p>
    </div>
  );
}

function Years({ columns }: { columns: { label: string; count: number; years: number[]; top: boolean }[] }) {
  const max = Math.max(...columns.map((c) => c.count));
  const columnClass = "group flex h-full flex-col items-center justify-end gap-1 px-[3px]";
  return (
    <ol className="-mx-[3px] flex h-32 items-end">
      {columns.map(({ label, count, years, top }) => {
        const content = (
          <>
            <span className={cn(count === 0 && "sr-only")}>{count}</span>
            <span
              aria-hidden
              className={cn("w-full rounded-t-sm transition-colors", count === 0 ? "bg-muted" : top ? "bg-primary group-hover:bg-primary/80" : "bg-primary/35 group-hover:bg-primary/55")}
              style={{ height: count ? `${(count / max) * 70}%` : 2 }}
            />
            {/* 手机上年份只显示后两位。 */}
            <span className="text-muted-foreground">
              <span className="max-sm:sr-only">{label}</span>
              <span aria-hidden className="sm:hidden">{label.slice(-2)}</span>
            </span>
          </>
        );
        return (
          <li key={label} className="h-full max-w-20 min-w-0 flex-1 text-xs whitespace-nowrap tabular-nums">
            {count === 0 ? (
              <span className={columnClass}>{content}</span>
            ) : (
              <LibraryLink filters={{ year: years.map(yearValue) }} label={`${label === "更早" ? label : yearValue(label)}首发，${count} 本，在书库查看`} className={columnClass}>
                {content}
              </LibraryLink>
            )}
          </li>
        );
      })}
    </ol>
  );
}
