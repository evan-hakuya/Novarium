import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { booksQueryKey, describeError, fetchBooks, formatBytes, type BookSummary } from "@/api/books";
import { fetchHealth } from "@/api/health";
import { formatDate } from "@/api/scrape";
import { BookCover } from "@/components/book-metadata";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export function BooksPage() {
  const books = useQuery({ queryKey: booksQueryKey, queryFn: fetchBooks });

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <h2 className="font-heading text-xl font-semibold">书库</h2>
        <Button asChild>
          <Link to="/import">导入</Link>
        </Button>
      </div>
      {books.isError && <p className="text-sm text-destructive">{describeError(books.error)}</p>}
      {books.data?.length === 0 && (
        <Card>
          <CardHeader>
            <CardTitle>书库还是空的</CardTitle>
            <CardDescription>点「导入」上传第一本 TXT。</CardDescription>
          </CardHeader>
        </Card>
      )}
      <ul className="flex flex-col gap-3">
        {books.data?.map((book) => (
          <li key={book.id}>
            <Link to="/books/$bookId" params={{ bookId: book.id }}>
              <Card className="transition-colors hover:bg-muted/50">
                <div className="flex items-start gap-4 px-6">
                  <BookCover book={book} className="h-20 w-14" />
                  <div className="flex min-w-0 flex-col gap-2">
                    <CardHeader className="px-0">
                      <CardTitle>{book.title}</CardTitle>
                      <CardDescription>{book.author || "佚名"}</CardDescription>
                    </CardHeader>
                    <CardContent className="flex flex-col gap-1 px-0 text-sm text-muted-foreground">
                      <span>
                        {book.chapterCount} 章 · {formatBytes(book.textSize)} · 整理于 {formatDate(book.processedAt)}
                      </span>
                      <HealthLine book={book} />
                    </CardContent>
                  </div>
                </div>
              </Card>
            </Link>
          </li>
        ))}
      </ul>
      <HealthFooter />
    </div>
  );
}

/**
 * 一本书的整理健康度。一半以上的章节没有正文多半是分章失败，乱序会挡住导入：这两种用警告色；
 * 缺号、重复编号、序号笔误与少量空章节只供参考，用中性颜色；都没有时显示「整理正常」。
 */
function HealthLine({ book }: { book: BookSummary }) {
  if (!book.health) return null;
  const { anomalies, emptyChapters } = book.health;
  const splitFailed = book.chapterCount > 0 && emptyChapters * 2 >= book.chapterCount;
  const warnings = [
    splitFailed && `分章可能失败：${book.chapterCount} 章中 ${emptyChapters} 章没有正文`,
    anomalies.outOfOrder && `${anomalies.outOfOrder} 处乱序`,
  ].filter(Boolean);
  const notes = [
    anomalies.missing && `${anomalies.missing} 处缺号`,
    anomalies.duplicate && `${anomalies.duplicate} 处重复编号`,
    anomalies.numberTypo && `${anomalies.numberTypo} 处序号笔误`,
    !splitFailed && emptyChapters > 0 && `${emptyChapters} 个空章节`,
  ].filter(Boolean);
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

function HealthFooter() {
  const health = useQuery({ queryKey: ["health"], queryFn: fetchHealth });
  return (
    <footer className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      服务状态
      {health.isPending && <Badge variant="outline">检查中</Badge>}
      {health.isError && <Badge variant="destructive">无法连接</Badge>}
      {health.data && (
        <>
          <Badge variant={health.data.ok ? "outline" : "destructive"}>{health.data.ok ? "正常" : "异常"}</Badge>
          <span>{health.data.runtime}</span>
        </>
      )}
    </footer>
  );
}
