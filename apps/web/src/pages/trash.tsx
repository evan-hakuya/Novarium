import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowLeftIcon } from "lucide-react";
import { booksQueryKey, describeError, formatBytes, formatDateTime } from "@/api/books";
import { fetchTrash, purgeTrashed, restoreTrashed, trashedCoverUrl, trashQueryKey, type TrashedBook } from "@/api/trash";
import { BookCover } from "@/components/book-metadata";
import { Notice } from "@/components/notice";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/dialog";
import { daysLeft } from "@/lib/trash";

/** 回收站（ADR 0013）：恢复、彻底删除与清空。 */
export function TrashPage() {
  const queryClient = useQueryClient();
  const trash = useQuery({ queryKey: trashQueryKey, queryFn: fetchTrash });
  const [notice, setNotice] = useState<string | null>(null);
  /** 等待确认彻底删除的书；清空时是全部。 */
  const [target, setTarget] = useState<TrashedBook[] | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: trashQueryKey });
  const restore = useMutation({
    mutationFn: (book: TrashedBook) => restoreTrashed(book.id),
    onMutate: () => setNotice(null),
    onSuccess: async (_, book) => {
      setNotice(`《${book.title}》已放回书库，阅读客户端又能读到它。`);
      await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: booksQueryKey })]);
    },
  });
  const purge = useMutation({
    // 逐本删除：中途失败时，已删的不会回来，剩下的仍在列表里，可以再试。
    mutationFn: async (books: TrashedBook[]) => {
      for (const book of books) await purgeTrashed(book.id);
    },
    onMutate: () => {
      setNotice(null);
      restore.reset();
    },
    onSuccess: () => setTarget(null),
    onSettled: refresh,
  });
  const books = trash.data ?? [];
  const busy = restore.isPending || purge.isPending;
  const askPurge = (list: TrashedBook[]) => {
    purge.reset();
    setTarget(list);
  };

  return (
    <div className="flex flex-col gap-4">
      <Link to="/" className="flex w-fit items-center gap-1 text-sm text-muted-foreground hover:underline">
        <ArrowLeftIcon aria-hidden className="size-4 shrink-0" />
        书库
      </Link>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="font-heading text-3xl font-semibold tracking-tight">回收站</h1>
          <p className="text-sm text-muted-foreground">
            删除的书保留 30 天，到期后自动彻底删除。
            {books.length > 0 && `现在占用 ${formatBytes(books.reduce((n, b) => n + b.size, 0))}。`}
          </p>
        </div>
        {books.length > 0 && (
          <Button variant="outline" className="pointer-coarse:h-11" disabled={busy} onClick={() => askPurge(books)}>
            清空回收站
          </Button>
        )}
      </div>
      {notice && (
        <Notice action={<Button size="xs" variant="ghost" className="pointer-coarse:h-11" onClick={() => setNotice(null)}>关闭</Button>}>{notice}</Notice>
      )}
      {restore.isError && (
        <p role="alert" className="text-sm text-destructive">
          《{restore.variables.title}》恢复失败：{describeError(restore.error)}
        </p>
      )}
      {trash.isPending && <p className="text-sm text-muted-foreground">加载中</p>}
      {trash.isError && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          <span>{describeError(trash.error)}</span>
          <Button size="xs" variant="outline" disabled={trash.isFetching} onClick={() => void trash.refetch()}>
            重试
          </Button>
        </div>
      )}
      {trash.data?.length === 0 && (
        <Card>
          <CardHeader>
            <CardTitle>回收站是空的</CardTitle>
            <CardDescription>从书详情页删除的书会先放到这里。</CardDescription>
          </CardHeader>
        </Card>
      )}
      {books.length > 0 && (
        <ul className="flex flex-col divide-y rounded-xl border">
          {books.map((book) => {
            const days = daysLeft(book.expiresAt);
            return (
              <li key={book.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
                <BookCover book={book} src={trashedCoverUrl(book)} className="h-16 w-12 [&>span]:px-1 [&>span]:text-[10px] [&>span]:leading-tight" />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <p className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-medium">{book.title}</span>
                    <span title={book.author || undefined} className="max-w-full truncate text-sm text-muted-foreground">
                      {book.author || "佚名"}
                    </span>
                  </p>
                  <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                    <span>
                      {book.chapterCount} 章 · {formatBytes(book.size)} · 删除于 {formatDateTime(book.deletedAt)}
                    </span>
                    <span className={days <= 3 ? "text-amber-700 dark:text-amber-400" : undefined}>还剩 {days} 天</span>
                  </p>
                </div>
                <div className="flex gap-2 max-sm:w-full max-sm:justify-end">
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`恢复《${book.title}》`}
                    className="pointer-coarse:h-11"
                    disabled={busy}
                    onClick={() => restore.mutate(book)}
                  >
                    {restore.isPending && restore.variables.id === book.id ? "恢复中…" : "恢复"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`彻底删除《${book.title}》`}
                    className="text-destructive hover:text-destructive pointer-coarse:h-11"
                    disabled={busy}
                    onClick={() => askPurge([book])}
                  >
                    彻底删除
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <ConfirmDialog
        open={target !== null}
        onOpenChange={(open) => !open && setTarget(null)}
        title={target?.length === 1 ? `彻底删除《${target[0]!.title}》？` : `彻底删除回收站里的 ${target?.length ?? 0} 本书？`}
        description="原稿、正文和封面会立即删除，不能恢复。"
        confirmLabel={purge.isPending ? "删除中…" : "彻底删除"}
        confirmVariant="destructive"
        pending={purge.isPending}
        error={purge.isError ? describeError(purge.error) : null}
        // 中途失败后再试时，只删还在列表里的。
        onConfirm={() => target && purge.mutate(target.filter((t) => books.some((b) => b.id === t.id)))}
      />
    </div>
  );
}
