import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { cn } from "cn";
import {
  booksQueryKey,
  coverUrl,
  deleteBook,
  describeError,
  MAX_COVER_BYTES,
  removeCover,
  updateBook,
  uploadCover,
  type BookDescription,
  type BookDetail,
  type BookMetadata,
} from "@/api/books";
import { activeSources, applyScrape, facetText, fetchScrapeStatus, scrapeStatusQueryKey, sourceNames } from "@/api/scrape";
import { trashQueryKey } from "@/api/trash";
import { BookDescriptionView } from "@/components/book-description";
import { ChipInput } from "@/components/chip-input";
import { ScrapeDialog } from "@/components/scrape-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useCan } from "@/lib/use-can";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { markJustDeleted } from "@/lib/trash";

type Book = BookDetail["book"];

/** 封面图；没有封面时显示书名占位。src 用于回收站里的书，它们的封面地址不同。 */
export function BookCover({
  book,
  src = coverUrl(book),
  className,
}: {
  book: { id: string; title: string; coverKey: string | null };
  src?: string | null;
  className?: string;
}) {
  return (
    <div className={`flex shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted ${className ?? ""}`}>
      {src ? (
        <img src={src} alt={`${book.title} 封面`} className="h-full w-full object-cover" />
      ) : (
        // 书名在旁边或页面标题里已有，读屏不再读一遍。
        <span aria-hidden className="line-clamp-3 px-2 text-center text-xs text-muted-foreground">{book.title}</span>
      )}
    </div>
  );
}

/** 分类、平台标记与标签。书详情页和导入页的刮削预览共用。 */
export function BookLabels({ book }: { book: BookDescription & { tags: string[] } }) {
  // 「首发」标记（年月）与描述中的「首发日期」重复，DaoSearch 书页的标签区也不显示它。
  const facets = (book.facets ?? []).filter((f) => f.key !== "first_published");
  return (
    <>
      {(book.genre || book.subgenre) && (
        // 分类比标签醒目，排在最上面（#323）。
        <p className="text-sm font-semibold">
          <span className="sr-only">分类：</span>
          {[book.genre, book.subgenre].filter(Boolean).join(" / ")}
        </p>
      )}
      {facets.length > 0 && (
        // 平台标记：源站给的特殊标签，排在标签上方，与 DaoSearch 书页一致。
        <ul className="flex flex-wrap gap-1.5" aria-label="平台标记">
          {facets.map((facet) => {
            const text = facetText(facet);
            if (!text) return null;
            const { name, value } = text;
            return (
              // 同一个 key 可能有多个值，例如多个主题。
              <li key={`${facet.key}:${facet.raw ?? facet.value}`}>
                <Badge variant="outline">
                  {name && <span className="font-normal text-muted-foreground">{name}</span>}
                  <span className="font-semibold">{value}</span>
                </Badge>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap gap-1.5">
        {book.tags.length > 0 ? (
          book.tags.map((tag) => (
            <Badge key={tag} variant="secondary">
              {tag}
            </Badge>
          ))
        ) : (
          <span className="text-xs text-muted-foreground">没有标签</span>
        )}
      </div>
    </>
  );
}

/** 书的元数据：查看、编辑书名、作者、简介、标签与封面，以及删除书。 */
export function BookMetadataPanel({
  book,
  scrapeOpen,
  onScrapeOpenChange,
  header,
  links,
  extraActions,
}: {
  book: Book;
  scrapeOpen: boolean;
  onScrapeOpenChange: (open: boolean) => void;
  header?: ReactNode;
  /** 资料来源下面、编辑类按钮上面的一行，通往这本书的其他页面。 */
  links?: ReactNode;
  extraActions?: ReactNode;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<BookMetadata>(() => pick(book));
  const scraping = scrapeOpen;
  const setScraping = onScrapeOpenChange;
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [coverError, setCoverError] = useState<string | null>(null);
  const introRef = useRef<HTMLParagraphElement>(null);
  const [expandedIntro, setExpandedIntro] = useState<string | null>(null);
  const introExpanded = expandedIntro === book.intro;
  const [introOverflow, setIntroOverflow] = useState(false);
  // 没有填写刮削源密钥时不显示刮削入口。
  const can = useCan();
  const scrapeStatus = useQuery({ queryKey: scrapeStatusQueryKey, queryFn: fetchScrapeStatus, staleTime: 60_000, enabled: can("metadata") });
  const refresh = () => queryClient.invalidateQueries({ queryKey: booksQueryKey });

  useLayoutEffect(() => {
    if (introExpanded || editing) return;
    const el = introRef.current;
    if (!el) {
      setIntroOverflow(false);
      return;
    }
    const check = () => setIntroOverflow(el.scrollHeight > el.clientHeight + 1);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, [book.intro, introExpanded, editing]);

  const save = useMutation({
    mutationFn: (m: BookMetadata) => updateBook(book.id, m),
    onMutate: () => setCoverError(null),
    onSuccess: async () => {
      await refresh();
      setEditing(false);
    },
  });
  const cover = useMutation({ mutationFn: (file: File) => uploadCover(book.id, file), onSuccess: refresh });
  const uncover = useMutation({ mutationFn: () => removeCover(book.id), onSuccess: refresh });
  const remove = useMutation({
    mutationFn: () => deleteBook(book.id),
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: ["books", book.id] });
      markJustDeleted(book);
      await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: trashQueryKey })]);
      await navigate({ to: "/" });
    },
  });
  const error = [save, cover, uncover].find((m) => m.isError)?.error;
  const errorMessage = coverError ?? (error ? describeError(error) : null);

  function onCoverFile(file: File | undefined) {
    if (!file) return;
    if (file.size > MAX_COVER_BYTES) {
      cover.reset();
      setCoverError("封面不能超过 5 MB。");
      return;
    }
    setCoverError(null);
    cover.mutate(file);
  }

  const busy = save.isPending || cover.isPending || uncover.isPending || remove.isPending;
  function closeDelete() {
    if (remove.isPending) return;
    remove.reset();
    setConfirmDelete(false);
  }

  return (
    <section className="flex flex-col gap-4 rounded-xl border p-4">
      <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-3 sm:gap-x-4">
        <div className="flex flex-col items-center gap-1.5 sm:row-span-2 sm:gap-2">
          <BookCover book={book} className="h-24 w-16 sm:h-40 sm:w-28" />
          {editing && (
            <label className="cursor-pointer text-xs text-primary hover:underline">
              {book.coverKey ? "更换封面" : "上传封面"}
              <input
                type="file"
                accept="image/jpeg,image/png,image/gif,image/webp"
                className="hidden"
                disabled={busy}
                onChange={(e) => {
                  onCoverFile(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
            </label>
          )}
          {editing && book.coverKey && (
            <button
              type="button"
              className="text-xs text-muted-foreground hover:underline"
              disabled={busy}
              onClick={() => {
                setCoverError(null);
                uncover.mutate();
              }}
            >
              移除封面
            </button>
          )}
        </div>
        {header && <div className="min-w-0">{header}</div>}
        <div className={cn("col-span-2 flex min-w-0 flex-col gap-3 sm:col-span-1", !header && "col-span-1")}>
        {editing ? (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="meta-title">书名</Label>
                <Input id="meta-title" value={draft.title} maxLength={200} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="meta-author">作者</Label>
                <Input id="meta-author" value={draft.author} maxLength={100} onChange={(e) => setDraft({ ...draft, author: e.target.value })} />
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="meta-intro">简介</Label>
              <Textarea id="meta-intro" rows={4} maxLength={5000} value={draft.intro} onChange={(e) => setDraft({ ...draft, intro: e.target.value })} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="meta-tags">标签</Label>
              <ChipInput id="meta-tags" values={draft.tags} maxLength={20} removeLabel="移除标签" onChange={(tags) => setDraft({ ...draft, tags })} />
              <span className="text-xs text-muted-foreground">
                最多 20 个，每个不超过 20 字。阅读客户端的「分类」一栏依次显示分类、子分类与标签；发现页可以按标签筛选，新增标签后在客户端刷新发现页就会出现（较早导入的阅读书源要先重新导入一次）。
              </span>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="meta-genre">分类</Label>
                <Input id="meta-genre" value={draft.genre ?? ""} maxLength={50} onChange={(e) => setDraft({ ...draft, genre: e.target.value })} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="meta-subgenre">子分类</Label>
                <Input
                  id="meta-subgenre"
                  value={draft.subgenre ?? ""}
                  maxLength={50}
                  onChange={(e) => setDraft({ ...draft, subgenre: e.target.value })}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="meta-status">连载状态</Label>
                <select
                  id="meta-status"
                  className="h-8 rounded-lg border bg-transparent px-2 text-sm"
                  value={draft.serialStatus ?? ""}
                  onChange={(e) => setDraft({ ...draft, serialStatus: (e.target.value || null) as BookMetadata["serialStatus"] })}
                >
                  <option value="">未知</option>
                  <option value="ongoing">连载</option>
                  <option value="completed">完结</option>
                </select>
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="meta-aliases">别名</Label>
              <ChipInput
                id="meta-aliases"
                values={draft.aliases}
                maxLength={200}
                removeLabel="移除别名"
                onChange={(aliases) => setDraft({ ...draft, aliases })}
              />
              <span className="text-xs text-muted-foreground">最多 20 个。阅读客户端搜索时也匹配别名。</span>
            </div>
            <div className="flex gap-2">
              <Button size="sm" disabled={busy || !draft.title.trim()} onClick={() => save.mutate(draft)}>
                {save.isPending ? "保存中…" : "保存"}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setDraft(pick(book));
                  setEditing(false);
                  // 封面按钮随编辑收起，它的错误提示也一起清掉。
                  setCoverError(null);
                  cover.reset();
                  uncover.reset();
                }}
              >
                取消
              </Button>
            </div>
          </>
        ) : (
          <>
            <BookLabels book={book} />
            {book.intro ? (
              <div className="flex flex-col items-start gap-1">
                <p
                  ref={introRef}
                  className={cn(
                    "whitespace-pre-wrap text-sm text-muted-foreground",
                    !introExpanded && "line-clamp-3",
                  )}
                >
                  {book.intro}
                </p>
                {(introOverflow || introExpanded) && (
                  <button
                    type="button"
                    aria-expanded={introExpanded}
                    className="text-xs font-medium text-primary hover:underline pointer-coarse:py-1"
                    onClick={() => setExpandedIntro(introExpanded ? null : book.intro)}
                  >
                    {introExpanded ? "收起" : "展开"}
                  </button>
                )}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">没有简介。</p>
            )}
            <BookDescriptionView book={book} />
            {book.scrapes.length > 0 && (
              <p className="text-xs text-muted-foreground">
                资料来源：
                {book.scrapes.map((s, i) => (
                  <span key={s.source}>
                    {i > 0 && "、"}
                    {s.url ? (
                      <a className="underline" href={s.url} target="_blank" rel="noreferrer">
                        {sourceNames[s.source]}
                      </a>
                    ) : (
                      sourceNames[s.source]
                    )}
                  </span>
                ))}
                （{new Date(Math.max(...book.scrapes.map((s) => Date.parse(s.scrapedAt)))).toLocaleDateString("zh-CN")} 刮削）
              </p>
            )}
            {links}
            <div className="flex flex-wrap gap-2">
              {can("metadata") && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setDraft(pick(book));
                    setEditing(true);
                  }}
                >
                  编辑信息
                </Button>
              )}
              {activeSources(scrapeStatus.data).length > 0 && (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => setScraping(true)}>
                  刮削
                </Button>
              )}
              {extraActions}
            </div>
          </>
        )}
        {errorMessage && (
          <p role="alert" className="text-sm text-destructive">
            {errorMessage}
          </p>
        )}
      </div>
      </div>
      {!editing && can("owner") && (
        <div className="flex justify-end border-t pt-3">
          <Button
            size="sm"
            variant="destructive"
            disabled={busy}
            onClick={() => {
              remove.reset();
              setConfirmDelete(true);
            }}
          >
            {remove.isPending ? "删除中…" : "删除这本书"}
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={(open) => !open && closeDelete()}
        title={`删除《${book.title}》？`}
        description="这本书会移到回收站，保留 30 天，期间可以恢复。阅读客户端将读不到这本书。"
        confirmLabel={remove.isPending ? "删除中…" : "移到回收站"}
        confirmVariant="destructive"
        pending={remove.isPending}
        error={remove.isError ? describeError(remove.error) : null}
        onConfirm={() => remove.mutate()}
      />
      <ScrapeDialog
        target={{ ...book, coverUrl: coverUrl(book) }}
        onApply={async (selection) => {
          setCoverError(null);
          const { coverFailed } = await applyScrape(book.id, selection);
          await refresh();
          if (coverFailed) setCoverError("封面下载失败，其他刮削信息已写入。可以重新刮削封面。");
        }}
        open={scraping}
        onOpenChange={setScraping}
      />
    </section>
  );
}

const pick = (book: Book): BookMetadata => ({
  title: book.title,
  author: book.author,
  intro: book.intro,
  tags: book.tags,
  genre: book.genre,
  subgenre: book.subgenre,
  serialStatus: book.serialStatus,
  aliases: book.aliases,
});
