import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CircleCheck } from "lucide-react";
import { booksQueryKey, describeError, formatDateTime, markReading, type BookSummary, type Reading } from "@/api/books";
import { formatDate } from "@/api/scrape";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** 进度条。旁边已有「第 N / M 章」，读屏不重复读。 */
function Bar({ reading, count }: { reading: Reading; count: number }) {
  return (
    <span aria-hidden className="block h-1 overflow-hidden rounded-full bg-muted">
      <span className="block h-full rounded-full bg-primary" style={{ width: `${Math.max(1, ((reading.order + 1) / count) * 100)}%` }} />
    </span>
  );
}

/** 「在读 · 第 N / M 章」或「读完」。N 是目录里的位置，前言与作者公告也算。 */
function Status({ reading, count }: { reading: Reading; count: number }) {
  if (reading.status === "reading") return <>在读 · 第 {reading.order + 1} / {count} 章</>;
  return (
    <>
      <CircleCheck aria-hidden className="mr-1 inline size-3.5 align-[-2px]" />
      读完
    </>
  );
}

/** 书库行里的进度：宽屏是右侧一栏（column），手机上是书名下的一行（line）。未读的书不显示。 */
export function LibraryReading({ book, variant }: { book: Pick<BookSummary, "reading" | "chapterCount">; variant: "column" | "line" }) {
  const { reading, chapterCount } = book;
  if (!reading) return null;
  const status = (
    <span className="font-medium text-foreground">
      <Status reading={reading} count={chapterCount} />
    </span>
  );
  const at = reading.readAt && `${formatDate(reading.readAt)} 读过`;
  if (variant === "line") {
    return (
      <p className="text-xs text-muted-foreground tabular-nums sm:hidden">
        {status}
        {at && ` · ${at}`}
      </p>
    );
  }
  return (
    <div className="hidden w-40 shrink-0 flex-col gap-1 text-xs text-muted-foreground tabular-nums sm:flex">
      {status}
      {reading.status === "reading" && <Bar reading={reading} count={chapterCount} />}
      {at && <span>{at}</span>}
    </div>
  );
}

/** 书详情页的阅读进度：读到哪一章，以及手动标为读完或未读。 */
export function ReadingCard({ bookId, reading, count }: { bookId: string; reading: Reading | null; count: number }) {
  const queryClient = useQueryClient();
  const mark = useMutation({
    mutationFn: (status: "finished" | "unread") => markReading(bookId, status),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: booksQueryKey }),
  });
  const button = (status: "finished" | "unread", label: string) => (
    <Button size="sm" variant="outline" className="pointer-coarse:h-11" disabled={mark.isPending} onClick={() => mark.mutate(status)}>
      {label}
    </Button>
  );
  return (
    <section aria-label="阅读进度" className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border p-4 text-sm">
      <div className="flex min-w-0 flex-1 basis-60 flex-col gap-1.5">
        <p className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="font-medium">{reading ? <Status reading={reading} count={count} /> : "未读"}</span>
          {reading?.readAt && <span className="text-xs text-muted-foreground tabular-nums">最近阅读 {formatDateTime(reading.readAt)}</span>}
        </p>
        {reading?.status === "reading" && <Bar reading={reading} count={count} />}
        <p className={cn("text-xs break-words text-muted-foreground", reading && !reading.readAt && "hidden")}>
          {reading ? `读到「${reading.title}」` : "在阅读客户端里打开这本书后，这里会显示进度。"}
        </p>
      </div>
      <div className="flex gap-2">
        {reading?.status !== "finished" && button("finished", "标为读完")}
        {reading && button("unread", "标为未读")}
      </div>
      {mark.isError && (
        <p role="alert" className="basis-full text-sm text-destructive">
          没有标记成功：{describeError(mark.error)}
        </p>
      )}
    </section>
  );
}
