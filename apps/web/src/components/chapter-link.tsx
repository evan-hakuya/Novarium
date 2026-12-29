import { Link } from "@tanstack/react-router";
import type { BookDetail } from "@/api/books";

/** 「第一卷 初雪」只留「初雪」，窄处放得下。 */
export const shortVolume = (volume: string) => volume.replace(/^第.{1,4}[部卷]\s+/, "");

/** 从角色页打开书里的一章，标出 mark 中最先出现的名字。 */
export function ChapterLink({ bookId, chapters, order, mark }: { bookId: string; chapters: BookDetail["chapters"]; order: number; mark: string[] }) {
  const { title, volume } = chapters[order]!;
  return (
    <Link
      to="/books/$bookId"
      params={{ bookId }}
      search={{ chapter: order, mark }}
      // 书页自己滚到章节那里，不让路由滚回页面顶部。
      resetScroll={false}
      className="max-w-full truncate rounded-sm text-foreground underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-2"
    >
      {volume ? `${shortVolume(volume)} · ${title}` : title}
    </Link>
  );
}
