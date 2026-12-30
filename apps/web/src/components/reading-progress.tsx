import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CircleCheck } from "lucide-react";
import { booksQueryKey, describeError, formatDateTime, markReading, type BookDetail, type BookSummary, type Reading } from "@/api/books";
import { formatDate } from "@/api/scrape";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/** 进度条。旁边已有「第 N / M 章」，读屏不重复读。 */
export function Bar({ reading, count }: { reading: Reading; count: number }) {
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

/** 书详情页的阅读进度：读到哪一章，以及手动设到某一章、标为读完或未读。 */
export function ReadingCard({
  bookId,
  versionId,
  reading,
  chapters,
}: {
  bookId: string;
  versionId: string;
  reading: Reading | null;
  chapters: BookDetail["chapters"];
}) {
  const queryClient = useQueryClient();
  const count = chapters.length;
  const [choosing, setChoosing] = useState(false);
  const chooseButton = useRef<HTMLButtonElement>(null);
  const mark = useMutation({
    mutationFn: (to: Parameters<typeof markReading>[1]) => markReading(bookId, to),
    onSuccess: () => {
      setChoosing(false);
      return queryClient.invalidateQueries({ queryKey: booksQueryKey });
    },
  });
  const error = mark.isError && (
    <p role="alert" className="basis-full text-sm text-destructive">
      没有标记成功：{describeError(mark.error)}
    </p>
  );
  const button = (status: "finished" | "unread", label: string) => (
    <Button size="sm" variant="outline" className="pointer-coarse:h-11" disabled={mark.isPending} onClick={() => mark.mutate({ status })}>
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
      <div className="flex flex-wrap gap-2">
        <Button
          ref={chooseButton}
          size="sm"
          variant="outline"
          className="pointer-coarse:h-11 aria-disabled:opacity-50"
          // 用 aria-disabled 而不是 disabled：弹窗关闭时进度还在刷新，禁用的按钮接不住焦点。
          aria-disabled={mark.isPending || undefined}
          onClick={() => {
            if (mark.isPending) return;
            mark.reset();
            setChoosing(true);
          }}
        >
          选择章节
        </Button>
        {reading?.status !== "finished" && button("finished", "标为读完")}
        {reading && button("unread", "标为未读")}
      </div>
      {!choosing && error}
      <Dialog open={choosing} onOpenChange={setChoosing}>
        <DialogContent
          className="max-w-lg"
          // 触屏上不自动进入输入框：键盘会盖住目录。
          onOpenAutoFocus={(e) => {
            if (!matchMedia("(pointer: coarse)").matches) return;
            e.preventDefault();
            (e.currentTarget as HTMLElement).focus();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            chooseButton.current?.focus();
          }}
        >
          <DialogTitle>读到哪一章</DialogTitle>
          <DialogDescription>点一章，就把阅读进度设到那里。</DialogDescription>
          <ChapterPicker
            chapters={chapters}
            current={reading?.order}
            disabled={mark.isPending}
            onPick={(order) => mark.mutate({ status: "reading", versionId, order })}
          />
          {error}
        </DialogContent>
      </Dialog>
    </section>
  );
}

/** 整本目录，按卷分开，打开时停在 current。可以按章节名或章号查找。 */
function ChapterPicker({
  chapters,
  current,
  disabled,
  onPick,
}: {
  chapters: BookDetail["chapters"];
  current: number | undefined;
  disabled: boolean;
  onPick: (order: number) => void;
}) {
  const [text, setText] = useState("");
  const list = useRef<HTMLOListElement>(null);
  const word = text.trim().toLowerCase();
  // 只输数字时先按章号找，没有这个章号才找标题里的数字。
  const rows = useMemo(() => {
    const numbered = /^\d+$/.test(word) ? chapters.filter((c) => c.number === Number(word)) : [];
    return numbered.length > 0 ? numbered : chapters.filter((c) => c.title.toLowerCase().includes(word));
  }, [chapters, word]);
  useEffect(() => {
    const el = list.current!;
    const row = word ? null : el.querySelector<HTMLElement>("[aria-current]");
    el.scrollTop = row ? row.offsetTop - (el.clientHeight - row.offsetHeight) / 2 : 0;
  }, [word]);
  return (
    <>
      <Input
        type="search"
        aria-label="查找章节"
        placeholder="章节名或章号，例如 219"
        value={text}
        onChange={(e) => setText(e.target.value)}
        className="pointer-coarse:h-11"
      />
      <ol ref={list} className="relative h-[50svh] overflow-y-auto rounded-lg border text-sm">
        {rows.map((c, i) => (
          <li key={c.order}>
            {c.volume && c.volume !== rows[i - 1]?.volume && <p className="border-b bg-muted px-3 py-1.5 text-xs font-medium">{c.volume}</p>}
            <button
              type="button"
              aria-current={c.order === current || undefined}
              // 用 aria-disabled 而不是 disabled：没有保存成功时，焦点还在这一章。
              aria-disabled={disabled || undefined}
              onClick={() => !disabled && onPick(c.order)}
              className={cn(
                "flex w-full items-baseline justify-between gap-2 px-3 py-1.5 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-disabled:opacity-50 pointer-coarse:py-3",
                c.order === current && "bg-muted font-medium",
              )}
            >
              <span className="truncate">{c.title}</span>
              {c.order === current && <span className="shrink-0 text-xs text-muted-foreground">现在读到这里</span>}
            </button>
          </li>
        ))}
        {rows.length === 0 && <li className="p-3 text-muted-foreground">没有找到「{text.trim()}」</li>}
      </ol>
    </>
  );
}
