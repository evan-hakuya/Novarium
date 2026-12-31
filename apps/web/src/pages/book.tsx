import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowLeftIcon, UsersIcon } from "lucide-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import type { ProcessOptions } from "@novarium/core";
import { aiFixCount } from "@/lib/ai-review";
import { fetchBookFiles } from "@/api/backup";
import {
  ApiError,
  describeError,
  fetchBook,
  fetchChapter,
  formatBytes,
  formatDateTime,
  type BookDetail as BookDetailData,
} from "@/api/books";
import { fetchScrapeStatus, scrapeStatusQueryKey } from "@/api/scrape";
import { ChapterBrowser, ChapterText } from "@/components/chapter-browser";
import { BookMetadataPanel } from "@/components/book-metadata";
import { BookGroupButton } from "@/components/library-groups";
import { Notice } from "@/components/notice";
import { ItemText } from "@/components/number-review-panel";
import { RollbackButton } from "@/components/previous-version";
import { ReadingCard } from "@/components/reading-progress";
import { STEPS } from "@/components/process-options-form";
import { Button, buttonVariants } from "@/components/ui/button";
import { createEpub } from "@/lib/epub-export";
import { ImageSourceContext, serverImageSource } from "@/lib/epub-images";
import { clearJustImported, peekJustImported } from "@/lib/import-notice";
import { namePattern } from "@/lib/names";
import { isAdvisory, itemKind, pendingOrders, reviewNumbers, type ReviewKind } from "@/lib/number-review";
import { saveFile } from "@/lib/save-file";
import { useCan } from "@/lib/use-can";

const route = getRouteApi("/owner/books/$bookId");

export function BookPage() {
  const { bookId } = route.useParams();
  const detail = useQuery({ queryKey: ["books", bookId], queryFn: () => fetchBook(bookId) });
  // 加载中或出错离开时也清空一次性导入提示，避免下次打开同一本书残留。
  useEffect(() => () => clearJustImported(bookId), [bookId]);

  if (detail.isPending || detail.isError) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="font-heading text-3xl font-semibold tracking-tight">书籍详情</h1>
        {detail.isError ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            <span>{describeError(detail.error)}</span>
            <Button size="xs" variant="outline" disabled={detail.isFetching} onClick={() => void detail.refetch()}>
              重试
            </Button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">加载中</p>
        )}
      </div>
    );
  }
  // 按书重新挂载：换书时回到第一章。
  return <BookDetail key={bookId} bookId={bookId} data={detail.data} />;
}

function BookDetail({ bookId, data }: { bookId: string; data: BookDetailData }) {
  const { book, version, chapters } = data;
  const search = route.useSearch();
  const [selected, setSelected] = useState(search.chapter ?? 0);
  /** 从角色页来时要标出的名字；换到别的章就不再标。 */
  const [mark, setMark] = useState(search.chapter === undefined ? undefined : search.mark);
  const [reveal, setReveal] = useState(0);
  const [scraping, setScraping] = useState(false);
  // 从角色页来时直接到章节这里，不停在页面顶部。
  const browserRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (search.chapter !== undefined) browserRef.current?.scrollIntoView({ block: "start" });
  }, [search.chapter]);
  const can = useCan();
  const epub = useEpubExport(bookId);
  const [importedNotice, setImportedNotice] = useState(() => peekJustImported(bookId));
  useEffect(() => {
    clearJustImported(bookId);
  }, [bookId]);
  const savedText =
    importedNotice === "savedText"
      ? "已保存。回到阅读 App 刷新本章，就能看到修改。"
      : importedNotice === "savedToc"
        ? "已保存，目录有变化。回到阅读 App 先更新目录，再刷新本章。"
        : null;
  /** 刚回退到的版本的整理时间，用于提示。 */
  const [rolledBack, setRolledBack] = useState<string | null>(null);
  const scrapeStatus = useQuery({ queryKey: scrapeStatusQueryKey, queryFn: fetchScrapeStatus, staleTime: 60_000, enabled: can("metadata") });
  // 只在书的数据变化时重算：选中章节会让页面重新渲染，长书每次重算异常与卷分组太慢。
  const advisory = useMemo(
    () => reviewNumbers(chapters, version.options).filter((i) => i.status === "pending" && isAdvisory(i)),
    [chapters, version.options],
  );
  // 空章节与书库健康度一致：只有标题的作者公告不算。
  const empty = useMemo(() => chapters.filter((c) => c.byteLength === 0 && !c.notice).map((c) => c.order), [chapters]);
  const noted = useMemo(() => new Set([...pendingOrders(advisory), ...empty]), [advisory, empty]);
  const images = useMemo(() => serverImageSource(bookId, version.id), [bookId, version.id]);

  return (
    <div className="flex flex-col gap-4">
      {can("owner") && (
        <Link to="/" className="flex w-fit items-center gap-1 text-sm text-muted-foreground hover:underline">
          <ArrowLeftIcon aria-hidden className="size-4 shrink-0" />
          书库
        </Link>
      )}
      {savedText && (
        <Notice action={<Button size="xs" variant="ghost" className="pointer-coarse:h-11" onClick={() => setImportedNotice(null)}>关闭</Button>}>
          {savedText}
        </Notice>
      )}
      {importedNotice && !savedText && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/40 bg-emerald-50/50 px-4 py-3 text-sm dark:bg-emerald-950/20"
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-medium">
              {importedNotice === "version" ? `已更新《${book.title}》的版本。` : `已导入《${book.title}》。`}
            </span>
            <span className="text-muted-foreground">下一步：</span>
            <Link to="/tokens" className="underline underline-offset-2">
              配置书源
            </Link>
            {scrapeStatus.data?.configured ? (
              <button type="button" className="underline underline-offset-2" onClick={() => setScraping(true)}>
                刮削
              </button>
            ) : (
              <Link to="/settings" className="underline underline-offset-2">
                配置刮削
              </Link>
            )}
          </div>
          <Button size="xs" variant="ghost" onClick={() => setImportedNotice(null)}>
            关闭
          </Button>
        </div>
      )}
      {rolledBack && (
        <Notice action={<Button size="xs" variant="ghost" className="pointer-coarse:h-11" onClick={() => setRolledBack(null)}>关闭</Button>}>
          已换到 {formatDateTime(rolledBack)} 整理的版本。
        </Notice>
      )}
      <BookMetadataPanel
        key={`${book.id}:${book.title}:${book.coverKey}`}
        book={book}
        scrapeOpen={scraping}
        onScrapeOpenChange={setScraping}
        header={
          <div className="min-w-0">
            <h1 className="font-heading text-3xl font-semibold tracking-tight">{book.title}</h1>
            <p className="text-sm text-muted-foreground">
              {book.author || "佚名"} · {chapters.length} 章 · 原稿 {book.originalName}（{formatBytes(book.originalSize)}）
            </p>
            <OptionsSummary options={version.options} />
          </div>
        }
        links={
          can("owner") && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" className="pointer-coarse:h-11" asChild>
                <Link to="/books/$bookId/people" params={{ bookId }}>
                  <UsersIcon aria-hidden />
                  角色
                </Link>
              </Button>
              <BookGroupButton bookId={bookId} title={book.title} group={data.group} />
            </div>
          )
        }
        extraActions={
          <>
            {can("owner") && <DownloadMenu bookId={bookId} originalName={book.originalName} epub={epub} />}
            {can("edit") && (
            <>
            <Button size="sm" variant="outline" asChild>
              <Link to="/books/$bookId/reprocess" params={{ bookId }} search={{ edit: true }}>
                编辑
              </Link>
            </Button>
            <Button size="sm" variant="outline" asChild>
              <Link to="/books/$bookId/reprocess" params={{ bookId }}>
                重新整理
              </Link>
            </Button>
            </>
            )}
            {can("owner") && <RollbackButton data={data} onRolledBack={setRolledBack} />}
          </>
        }
      />
      {can("owner") && <ReadingCard bookId={bookId} versionId={version.id} reading={data.reading} chapters={chapters} />}
      <NumberNotice
        canEdit={can("edit")}
        bookId={bookId}
        items={advisory}
        empty={empty}
        chapterTitle={(order) => chapters[order]?.title ?? `#${order}`}
        onJump={(order) => {
          setMark(undefined);
          setSelected(order);
          setReveal((n) => n + 1);
        }}
      />
      <div ref={browserRef} className="scroll-mt-4">
        <ChapterBrowser
          chapters={chapters}
          selected={Math.min(selected, chapters.length - 1)}
          onSelect={(order) => {
            setMark(undefined);
            setSelected(order);
          }}
          noted={noted}
          revealKey={reveal}
          revealTarget={mark ? "content" : "list"}
          renderContent={(c) => (
            <ImageSourceContext.Provider value={images}>
              <RemoteChapter bookId={bookId} order={c.order} mark={mark} onMarked={() => setReveal((n) => n + 1)} />
            </ImageSourceContext.Provider>
          )}
        />
      </div>
    </div>
  );
}

/** 生成并保存 EPUB。放在书页而不是菜单里：进入编辑信息时菜单会卸载，生成不能跟着中断。 */
function useEpubExport(bookId: string) {
  const abort = useRef<AbortController | null>(null);
  // 离开这本书就停下，不在别的页面弹出下载。
  useEffect(() => () => abort.current?.abort(), []);
  return useMutation({
    // 离线时直接报错，不停在「正在生成」。
    networkMode: "always",
    mutationFn: async () => {
      const { signal } = (abort.current = new AbortController());
      const files = await fetchBookFiles(bookId, signal);
      if (!files) throw new ApiError(404, "not_found");
      const file = await createEpub(files);
      signal.throwIfAborted();
      const { title, author } = files.record.book;
      saveFile(file, `${title}${author ? ` - ${author}` : ""}.epub`);
    },
  });
}

function epubError(error: unknown): string {
  if (error instanceof ApiError && error.code === "not_found") return "这本书已被删除。";
  // fetch 的网络错误是 TypeError。
  if (error instanceof TypeError) return "网络连接中断，请重试。";
  return describeError(error);
}

/** 「下载」：悬停或点按（含键盘回车）时展开原稿与两种整理稿，Esc 收起。EPUB 在浏览器里生成（ADR 0014）。 */
function DownloadMenu({ bookId, originalName, epub }: { bookId: string; originalName: string; epub: ReturnType<typeof useEpubExport> }) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const button = useRef<HTMLButtonElement>(null);
  // transition-colors：默认的过渡带上 visibility，收起时文字会比底板晚消失。
  const item = `${buttonVariants({ variant: "ghost", size: "sm" })} justify-start transition-colors pointer-coarse:h-11`;
  return (
    <>
      <div
        className="group/download relative"
        onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || !open) return;
          setOpen(false);
          button.current?.focus();
        }}
      >
        <Button ref={button} size="sm" variant="outline" aria-expanded={open} aria-controls={menuId} onClick={() => setOpen((o) => !o)}>
          {epub.isPending ? "正在生成 EPUB…" : "下载"}
        </Button>
        {/* pt-1 让鼠标从按钮移到菜单时不离开悬停区域。 */}
        <div
          id={menuId}
          className={`absolute top-full left-0 z-20 pt-1 group-hover/download:visible ${open ? "visible" : "invisible"}`}
        >
          <div className="flex w-max flex-col rounded-lg border bg-popover p-1 text-popover-foreground shadow-md">
            <a className={item} href={`/api/admin/books/${bookId}/original`} download={originalName} onClick={() => setOpen(false)}>
              下载原稿
            </a>
            <a className={item} href={`/api/admin/books/${bookId}/text`} download onClick={() => setOpen(false)}>
              下载整理稿（TXT）
            </a>
            <button
              type="button"
              className={item}
              disabled={epub.isPending}
              onClick={() => {
                setOpen(false);
                button.current?.focus();
                epub.mutate();
              }}
            >
              下载整理稿（EPUB）
            </button>
          </div>
        </div>
      </div>
      {epub.isError && (
        <p role="alert" className="basis-full text-sm text-destructive">
          EPUB 没有生成：{epubError(epub.error)}
        </p>
      )}
    </>
  );
}

function RemoteChapter({ bookId, order, mark, onMarked }: { bookId: string; order: number; mark?: string[]; onMarked: () => void }) {
  const chapter = useQuery({
    queryKey: ["books", bookId, "chapters", order],
    queryFn: () => fetchChapter(bookId, order),
    staleTime: Infinity,
  });
  const text = chapter.data?.content;
  const highlight = useMemo(() => {
    const m = mark && text ? namePattern(mark).exec(text) : null;
    return m ? { start: m.index, end: m.index + m[0].length } : undefined;
  }, [text, mark]);
  // 正文读到后才能滚到名字那里；没有找到时停在本章开头。
  useEffect(() => {
    if (mark && text !== undefined) onMarked();
  }, [text, mark]);
  if (chapter.isPending) return <p className="text-sm text-muted-foreground">加载中</p>;
  if (chapter.isError) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
        <span>{describeError(chapter.error)}</span>
        <Button size="xs" variant="outline" disabled={chapter.isFetching} onClick={() => void chapter.refetch()}>
          重试
        </Button>
      </div>
    );
  }
  return <ChapterText key={mark ? "marked" : "plain"} text={chapter.data.content} highlight={highlight} />;
}

/** 当前版本中还没忽略的缺号、重复编号、序号笔误与空章节：只供参考，逐条列出并可跳到对应章节。 */
function NumberNotice({
  canEdit,
  bookId,
  items,
  empty,
  chapterTitle,
  onJump,
}: {
  canEdit: boolean;
  bookId: string;
  items: ReturnType<typeof reviewNumbers>;
  empty: readonly number[];
  chapterTitle: (order: number) => string;
  onJump: (order: number) => void;
}) {
  const count = (kind: ReviewKind) => items.filter((i) => itemKind(i) === kind).length;
  const parts = [
    [count("missing"), "缺号"],
    [count("duplicate"), "重复编号"],
    [count("numberTypo"), "序号笔误"],
  ].flatMap(([n, label]) => (n ? [`${n} 处${label}`] : []));
  if (empty.length) parts.push(`${empty.length} 个空章节`);
  if (parts.length === 0) return null;
  const jump = (order: number) => (
    <button type="button" className="text-left underline underline-offset-2 hover:text-foreground" onClick={() => onJump(order)}>
      {chapterTitle(order)}
    </button>
  );
  return (
    <section aria-label="供参考的章节异常" className="flex flex-col gap-1 rounded-xl border p-4 text-sm text-muted-foreground">
      <p>
        供参考：当前版本有 {parts.join("、")}，多半来自原稿本身，不影响阅读。点章节名查看
        {canEdit && (
          <>
            ；要修复或忽略，到
            <Link to="/books/$bookId/reprocess" params={{ bookId }} className="underline underline-offset-2">
              重新整理
            </Link>
          </>
        )}
        。
      </p>
      <ul className="flex flex-col gap-0.5">
        {items.map((item) => (
          <li key={item.key}>
            <ItemText item={item} jump={jump} />
          </li>
        ))}
        {empty.map((order) => (
          <li key={`empty|${order}`}>空章节：{jump(order)}</li>
        ))}
      </ul>
    </section>
  );
}

/** 当前版本的整理选项摘要。 */
function OptionsSummary({ options }: { options: Partial<ProcessOptions> }) {
  const steps = STEPS.filter((s) => options[s.key]).map((s) => s.label);
  const parts = [
    `清洗：${steps.join("、") || "无"}`,
    `章节正则：${
      !options.chapterPattern
        ? "内置规则"
        : options.chapterPatternMode === "extend"
          ? `内置规则 + ${options.chapterPattern}`
          : options.chapterPattern
    }`,
    ...(options.numberFixes?.length ? [`修复序号异常 ${options.numberFixes.length} 处`] : []),
    ...(options.numberIgnores?.length ? [`忽略序号异常 ${options.numberIgnores.length} 处`] : []),
    ...(aiFixCount(options) ? [`AI 修正 ${aiFixCount(options)} 处`] : []),
    `过滤词 ${options.filterWords?.length ?? 0} 个（阈值 ${options.filterMaxLineLength || "不限"}）`,
  ];
  return (
    <details className="mt-1 text-xs text-muted-foreground">
      <summary className="cursor-pointer select-none hover:text-foreground">整理选项</summary>
      <p className="mt-1">{parts.join(" · ")}</p>
    </details>
  );
}
