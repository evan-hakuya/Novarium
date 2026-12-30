import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { CircleCheck, TriangleAlert } from "lucide-react";
import type { BookSummary } from "@/api/books";
import { BookCover } from "@/components/book-metadata";
import { Bar } from "@/components/reading-progress";
import { Checkbox } from "@/components/ui/checkbox";
import { Tip } from "@/components/ui/tooltip";
import { healthTexts, readingText } from "@/lib/library";
import { cn } from "@/lib/utils";

const CARD = "group flex flex-col gap-3 rounded-md";

/** 书名最多两行；被截断时，悬停或键盘聚焦这本书就显示完整书名。 */
const FullTitle = ({ title, children }: { title: string; children: ReactNode }) => (
  <Tip
    text={title}
    side="bottom"
    when={(card) => {
      const el = card.querySelector("[data-title]");
      return !!el && el.scrollHeight > el.clientHeight;
    }}
  >
    {children}
  </Tip>
);

/**
 * 书架里的一本书（#463）。checked 有值时在选择模式：点封面或书名都是勾选。
 * 不在选择模式时，悬停或键盘聚焦会出现勾选框，勾上就进入选择模式；触屏没有悬停，用「选择」按钮。
 */
export function ShelfBook({ book, checked, onToggle }: { book: BookSummary; checked: boolean | undefined; onToggle: () => void }) {
  const { title, reading, chapterCount } = book;
  const selecting = checked !== undefined;
  const { warnings } = healthTexts(book);
  const isReading = reading?.status === "reading";
  const position = isReading && `第 ${reading.order + 1} / ${chapterCount} 章`;
  const checkbox = (className?: string) => (
    <span className={cn("absolute top-1.5 left-1.5 z-10 flex rounded-[5px] bg-background shadow-sm ring-1 ring-black/20 dark:ring-white/50", className)}>
      <Checkbox checked={!!checked} onCheckedChange={onToggle} aria-label={`选择《${title}》`} className="size-5" />
    </span>
  );
  const content = (
    <>
      <span
        className={cn(
          "relative block aspect-3/4 w-full rounded-md transition-[translate,box-shadow] duration-200 motion-reduce:transition-none",
          !selecting && "group-hover:-translate-y-1",
          checked && "ring-3 ring-primary",
        )}
      >
        <BookCover book={book} className={cn("h-full w-full shadow-sm transition-opacity motion-reduce:transition-none", checked === false && "opacity-75 group-hover:opacity-100")} />
        {selecting && checkbox()}
        {warnings.length > 0 && (
          <span className="absolute top-1.5 right-1.5 rounded bg-background p-1 text-amber-700 shadow-sm dark:text-amber-400">
            <TriangleAlert aria-hidden className="size-3.5" />
            <span className="sr-only">{warnings.join("；")}</span>
          </span>
        )}
        {reading?.status === "finished" && (
          <span className="absolute right-1.5 bottom-1.5 flex items-center gap-0.5 rounded bg-black/70 px-1 py-0.5 text-[11px] text-white">
            <CircleCheck aria-hidden className="size-3" />
            读完
          </span>
        )}
        {isReading && (
          <span className="absolute inset-x-0 -bottom-2">
            <Bar reading={reading} count={chapterCount} />
          </span>
        )}
      </span>
      <span className="flex flex-col">
        <span data-title className="line-clamp-2 text-sm leading-5 font-medium break-words">
          {title}
        </span>
        <span className="truncate text-xs leading-5 text-muted-foreground tabular-nums">{position || book.author || "佚名"}</span>
      </span>
    </>
  );
  if (selecting) {
    return (
      <FullTitle title={title}>
        <label className={cn(CARD, "cursor-pointer")}>{content}</label>
      </FullTitle>
    );
  }
  return (
    <div className="group/card relative">
      {checkbox("opacity-0 transition-opacity group-hover/card:opacity-100 focus-within:opacity-100 motion-reduce:transition-none pointer-coarse:hidden")}
      <FullTitle title={title}>
        <Link
          to="/books/$bookId"
          params={{ bookId: book.id }}
          aria-label={[title, book.author || "佚名", position ? `在读，${position}` : readingText(reading), ...warnings].join("，")}
          className={cn(CARD, "outline-none focus-visible:ring-3 focus-visible:ring-ring/50")}
        >
          {content}
        </Link>
      </FullTitle>
    </div>
  );
}
