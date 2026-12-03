import { Fragment, useMemo, useState } from "react";
import { SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { searchChapters, type SearchHit } from "@/lib/search";
import { cn } from "@/lib/utils";

/**
 * 全文搜索章节标题与正文。按回车或「搜索」后才查找（整本书解码一次较慢，不随输入实时查找）。
 * 章节或正文变了（例如重新整理）时自动按原搜索词重新查找。
 */
export function TextSearch({
  chapters,
  textOf,
  onJump,
}: {
  chapters: readonly { order: number; title: string }[];
  /** 传入稳定的函数，否则每次渲染都会重新搜索。 */
  textOf: (order: number) => string;
  onJump: (hit: SearchHit) => void;
}) {
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [active, setActive] = useState<number>();
  const result = useMemo(() => (submitted ? searchChapters(chapters, textOf, submitted) : null), [chapters, textOf, submitted]);
  // 重新整理后自动重新搜索，原来选中的行号指向别的结果。
  const [shownResult, setShownResult] = useState(result);
  if (shownResult !== result) {
    setShownResult(result);
    setActive(undefined);
  }
  const mark = (s: string) => <mark className="rounded-sm bg-amber-200 px-0.5 text-foreground dark:bg-amber-500/40">{s}</mark>;

  return (
    <div className="flex flex-col gap-2">
      <form
        role="search"
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setSubmitted(query.trim());
        }}
      >
        <Input
          type="search"
          aria-label="搜索章节标题和正文"
          placeholder="搜索章节标题和正文"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            // 清空输入框（含搜索框自带的清除按钮）时收起结果。
            if (!e.target.value) setSubmitted("");
          }}
          className="max-w-sm"
        />
        <Button type="submit" variant="outline" disabled={!query.trim()}>
          <SearchIcon aria-hidden />
          搜索
        </Button>
      </form>
      {result && (
        <div className="rounded-xl border text-sm">
          <p aria-live="polite" className="border-b px-3 py-2 text-muted-foreground">
            {result.total === 0
              ? `没有找到「${submitted}」`
              : `找到 ${result.total.toLocaleString()} 处${result.total > result.hits.length ? `，只列出前 ${result.hits.length} 处` : ""}`}
          </p>
          {result.hits.length > 0 && (
            <ol className="max-h-60 overflow-y-auto py-1">
              {result.hits.map((hit, i) => {
                const title = chapters[hit.order]?.title ?? `#${hit.order}`;
                return (
                  <li key={i}>
                    <button
                      type="button"
                      onClick={() => {
                        setActive(i);
                        onJump(hit);
                      }}
                      className={cn("flex w-full flex-col px-3 py-1.5 text-left hover:bg-muted pointer-coarse:py-3", active === i && "bg-muted")}
                    >
                      <span className="truncate text-xs text-muted-foreground">
                        {hit.kind === "title"
                          ? title.split(submitted).map((part, k) => (
                              <Fragment key={k}>
                                {k > 0 && mark(submitted)}
                                {part}
                              </Fragment>
                            ))
                          : title}
                        {hit.kind === "title" && " · 章节标题"}
                      </span>
                      {hit.kind === "body" && (
                        <span className="truncate">
                          {hit.before}
                          {mark(submitted)}
                          {hit.after}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      )}
    </div>
  );
}
